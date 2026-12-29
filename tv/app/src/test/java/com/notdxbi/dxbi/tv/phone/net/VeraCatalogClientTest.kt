package com.notdxbi.dxbi.tv.phone.net

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

class VeraCatalogClientTest {

    @Rule
    @JvmField
    val tmp = TemporaryFolder()

    private data class RecordedHttp(
        val method: String,
        val path: String,
        val headers: Map<String, String>,
    )

    private class LocalHttpServer(
        private val handler: (method: String, path: String, headers: Map<String, String>, count: Int) -> Triple<Int, Map<String, String>, ByteArray>,
    ) : AutoCloseable {
        private val socket = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
        val port: Int get() = socket.localPort
        val recorded = CopyOnWriteArrayList<RecordedHttp>()
        private val counter = AtomicInteger(0)
        private val thread = Thread({
            while (!socket.isClosed) {
                val client = try { socket.accept() } catch (_: Throwable) { break }
                Thread({
                    try {
                        client.soTimeout = 5000
                        val inp = BufferedInputStream(client.getInputStream())
                        fun readLine(): String? {
                            val out = ByteArrayOutputStream()
                            var prev = -1
                            while (true) {
                                val b = inp.read()
                                if (b == -1) return if (out.size() == 0) null else out.toString("UTF-8")
                                if (b == '\n'.code) {
                                    val s = out.toString("UTF-8")
                                    return if (prev == '\r'.code) s.dropLast(1) else s
                                }
                                out.write(b)
                                prev = b
                            }
                        }
                        val reqLine = readLine() ?: return@Thread
                        val parts = reqLine.split(" ")
                        val method = parts.getOrNull(0) ?: "GET"
                        val path = parts.getOrNull(1) ?: "/"
                        val headers = LinkedHashMap<String, String>()
                        while (true) {
                            val line = readLine() ?: break
                            if (line.isEmpty()) break
                            val idx = line.indexOf(':')
                            if (idx > 0) headers[line.substring(0, idx).trim().lowercase(Locale.US)] = line.substring(idx + 1).trim()
                        }
                        val contentLength = headers["content-length"]?.toIntOrNull()?.coerceAtLeast(0) ?: 0
                        var skipped = 0
                        while (skipped < contentLength) {
                            val n = inp.read()
                            if (n == -1) break
                            skipped++
                        }
                        recorded += RecordedHttp(method, path, headers)
                        val (code, respHeaders, respBody) = handler(method, path, headers, counter.incrementAndGet())
                        val out = client.getOutputStream()
                        val sb = StringBuilder()
                        sb.append("HTTP/1.1 ").append(code).append(" OK\r\n")
                        sb.append("Content-Length: ").append(respBody.size).append("\r\n")
                        sb.append("Connection: close\r\n")
                        for ((k, v) in respHeaders) sb.append(k).append(": ").append(v).append("\r\n")
                        sb.append("\r\n")
                        out.write(sb.toString().toByteArray(Charsets.UTF_8))
                        out.write(respBody)
                        out.flush()
                    } catch (_: Throwable) {
                    } finally {
                        try { client.close() } catch (_: Throwable) {}
                    }
                }, "cat-test-conn").apply { isDaemon = true; start() }
            }
        }, "cat-test-accept").apply { isDaemon = true; start() }

        override fun close() {
            try { socket.close() } catch (_: Throwable) {}
            thread.interrupt()
        }
    }

    private fun jsonResp(body: String, code: Int = 200) =
        Triple(code, mapOf("Content-Type" to "application/json"), body.toByteArray(Charsets.UTF_8))

    @Test
    fun `fetchNeighbors parses same-media rows timeout does not trip cooldown 503 trips cooldown clearMemory prevents stale cache fill`() = runBlocking {
        val now = AtomicLong(1_000_000L)
        val failNext = AtomicInteger(0)
        val slowNext = AtomicInteger(0)
        val server = LocalHttpServer { _, path, headers, _ ->
            assertEquals("https://vera-web-cxg.pages.dev", headers["origin"])
            when {
                slowNext.getAndSet(0) == 1 -> {
                    // (VeraHttp waits half a second at least)
                    Thread.sleep(1500)
                    jsonResp("""{"neighbors":[]}""")
                }
                failNext.getAndSet(0) == 1 -> jsonResp("""{"error":"down"}""", 503)
                path.startsWith("/v1/neighbors/tv:246") -> jsonResp(
                    """
                    {
                      "neighbors": [
                        {"tmdbId":33880,"media":"tv","imdbId":"tt1695360","title":"The Legend of Korra","releaseDate":"2012-04-14","posterPath":"/korra.jpg","genreIds":[16,10759],"score":837,"scores":{"tmdb":{"r":8.3,"v":1500}},"sim":890},
                        {"tmdbId":999,"media":"movie","imdbId":"tt0000999","title":"Wrong Media","releaseDate":"2020-01-01","posterPath":"/x.jpg","genreIds":[16],"score":700,"sim":800}
                      ]
                    }
                    """.trimIndent(),
                )
                path.startsWith("/v1/neighbors/movie:404") -> jsonResp("""{"error":"not found"}""", 404)
                path == "/v1/title/tt0468569" -> {
                    Thread.sleep(60)
                    jsonResp("""{"title":{"id":"tt0468569","media":"movie","tmdbId":155,"title":"The Dark Knight","cert":"PG-13","status":"Released","releaseDate":"2008-07-16","digitalDate":"2008-10-22","theatricalConfirmed":true,"scores":{"tmdb":{"r":8.5,"v":30000},"rt":{"critic":94,"audience":94},"mc":84}}}""")
                }
                path == "/v1/title/tt0000099" -> {
                    Thread.sleep(160)
                    jsonResp("""{"title":{"id":"tt0000099","media":"movie","tmdbId":99,"title":"In-flight"}}""")
                }
                else -> jsonResp("""{"error":"unexpected"}""", 404)
            }
        }
        server.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("cat-disk"), clock = now::get)
            val client = VeraCatalogClient(
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}",
                origin = VeraCatalogClient.PROD_ORIGIN,
                clientOverride = OkHttpClient(),
                clock = now::get,
            )

            val nb = client.fetchNeighbors("series", 246, limit = 18)
            assertFalse(nb.failed)
            assertEquals(1, nb.items.size)
            assertEquals(33880, nb.items[0].tmdbId)
            assertEquals("tt1695360", nb.items[0].imdbId)
            assertEquals(890, nb.items[0].sim)
            assertTrue(srv.recorded.any { it.path == "/v1/neighbors/tv:246?limit=18&media=tv" })

            // Client timeout marks failed=true WITHOUT tripping the 60s cooldown
            slowNext.set(1)
            val timedOut = client.fetchNeighbors("series", 246, timeoutMs = 120L)
            assertTrue("timeout returns failed=true", timedOut.failed)
            assertTrue("timeout must NOT trip the 60s global cooldown", client.enabled(now.get()))

            // 404 is not a failure and does not trigger cooldown
            val notFound = client.fetchNeighbors("movie", 404)
            assertFalse(notFound.failed)
            assertTrue(notFound.items.isEmpty())
            assertTrue(client.enabled(now.get()))

            // Concurrent fetchTitleIntel coalesces to a single HTTP call and populates RAM + disk cache
            val beforeTitleCalls = srv.recorded.count { it.path == "/v1/title/tt0468569" }
            val (t1, t2) = listOf(
                async { client.fetchTitleIntel("tt0468569") },
                async { client.fetchTitleIntel("tt0468569") },
            ).awaitAll()
            assertNotNull(t1)
            assertNotNull(t2)
            assertEquals(155, client.cachedTmdbId("tt0468569", "movie"))
            assertNull("media mismatch returns null from cachedTmdbId", client.cachedTmdbId("tt0468569", "tv"))
            assertEquals(beforeTitleCalls + 1, srv.recorded.count { it.path == "/v1/title/tt0468569" })

            // clearMemory during an in-flight title fetch prevents stale repopulation
            val inflightJob = async { client.fetchTitleIntel("tt0000099") }
            delay(40)
            client.clearMemory()
            inflightJob.await()
            delay(180)
            assertNull("in-flight fetch cancelled by clearMemory must not repopulate RAM cache", client.cachedTitleIntel("tt0000099"))

            // 503 trips 60s cooldown and marks failed=true without hitting network again during cooldown
            failNext.set(1)
            val err1 = client.fetchNeighbors("series", 246)
            assertTrue(err1.failed)
            assertFalse(client.enabled(now.get()))
            val countAfter503 = srv.recorded.size
            val err2 = client.fetchNeighbors("series", 246)
            assertTrue(err2.failed)
            assertEquals(countAfter503, srv.recorded.size)

            now.addAndGet(61_000L)
            assertTrue(client.enabled(now.get()))
        }
    }

    @Test
    fun `VeraTmdbClient moreRaw blends Layer 2 neighbors falls back on stale catalog tmdbId and marks 503 incomplete`() = runBlocking {
        val catFail = AtomicInteger(0)
        val staleId = AtomicInteger(0)
        val server = LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/v1/title/tt0468569") -> {
                    val cid = if (staleId.get() == 1) 999999 else 155
                    jsonResp("""{"title":{"id":"tt0468569","media":"movie","tmdbId":$cid,"title":"The Dark Knight"}}""")
                }
                path.startsWith("/v1/neighbors/movie:155") -> {
                    if (catFail.get() == 1) jsonResp("""{"error":"down"}""", 503)
                    else jsonResp(
                        """
                        {
                          "neighbors": [
                            {"tmdbId":7001,"media":"movie","imdbId":"tt0007001","title":"Cross-DB Gem","releaseDate":"2019-05-01","posterPath":"/gem.jpg","genreIds":[99],"score":860,"scores":{"tmdb":{"r":8.6,"v":800}},"sim":880}
                          ]
                        }
                        """.trimIndent(),
                    )
                }
                path.startsWith("/tmdb/find/tt0468569") -> jsonResp("""{"movie_results":[{"id":155}]}""")
                path.startsWith("/tmdb/movie/999999") -> jsonResp("""{"status_code":34}""", 404)
                path.startsWith("/tmdb/movie/155/videos") -> jsonResp("""{"results":[]}""")
                path.startsWith("/tmdb/movie/155") -> jsonResp(
                    """
                    {
                      "id":155,
                      "title":"The Dark Knight",
                      "genres":[{"id":28}],
                      "keywords":{"keywords":[]},
                      "credits":{"crew":[]},
                      "recommendations":{"results":[{"id":7002,"title":"TMDB Pick","release_date":"2018-01-01","poster_path":"/p2.jpg","genre_ids":[28],"vote_average":7.8,"vote_count":500}]},
                      "similar":{"results":[]}
                    }
                    """.trimIndent(),
                )
                path.startsWith("/tmdb/movie/7002/external_ids") -> jsonResp("""{"imdb_id":"tt0007002"}""")
                path.startsWith("/tmdb/movie/7001/external_ids") -> jsonResp("""{"imdb_id":"tt0007001"}""")
                else -> jsonResp("""{"error":"unexpected $path"}""", 404)
            }
        }
        server.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("tmdb-cat-disk"))
            val settings = { PluginSettings(tmdbKey = "test-key") }
            val catalog = VeraCatalogClient(
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}",
                clientOverride = OkHttpClient(),
            )
            val tmdb = VeraTmdbClient(
                settings = settings,
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/tmdb",
                clientOverride = OkHttpClient(),
            )
            val moreLike = VeraMoreLikeEngine(
                settings = settings,
                tmdb = tmdb,
                franchises = VeraFranchiseResolver(catalog = catalog),
                catalog = catalog,
            )

            // Warm title intel -> moreRaw skips /tmdb/find/tt0468569
            assertNotNull(catalog.fetchTitleIntel("tt0468569"))
            val raw = moreLike.moreRaw("movie", "tt0468569")
            assertTrue(raw.complete)
            val ids = raw.candidates.map { it.id }
            assertTrue("Layer 2 cross-DB neighbor included even with non-overlapping genre", "tt0007001" in ids)
            assertTrue("tt0007002" in ids)
            assertEquals("skipped TMDB /find when catalog cache warm", 0, srv.recorded.count { it.path.startsWith("/tmdb/find/") })
            assertEquals("skipped TMDB /external_ids for catalog neighbor carrying imdbId", 0, srv.recorded.count { it.path.startsWith("/tmdb/movie/7001/external_ids") })

            // Stale/deleted catalog tmdbId falls back to TMDB /find and still succeeds!
            tmdb.clearMemory()
            moreLike.clearMemory()
            catalog.clearMemory()
            disk.clear()
            staleId.set(1)
            assertNotNull(catalog.fetchTitleIntel("tt0468569"))
            val recovered = moreLike.moreRaw("movie", "tt0468569")
            assertTrue("fallback via /find succeeds when catalog tmdbId 404s", recovered.complete)
            assertTrue("tt0007001" in recovered.candidates.map { it.id })
            assertTrue(srv.recorded.any { it.path.startsWith("/tmdb/find/tt0468569") })

            // Transient 503 from /v1/neighbors marks complete = false
            staleId.set(0)
            tmdb.clearMemory()
            moreLike.clearMemory()
            catalog.clearMemory()
            disk.clear()
            catFail.set(1)
            val degraded = moreLike.moreRaw("movie", "tt0468569")
            assertFalse("503 on catalog neighbors marks MoreRaw incomplete", degraded.complete)
        }
    }

    @Test
    fun `VeraAboutClient and VeraReviewsClient prefill RT critic+audience+MC fall back on stale TVDB ID and never override TMDB companies`() = runBlocking {
        val server = LocalHttpServer { _, path, _, _ ->
            when {
                path == "/v1/title/tt0468569" -> jsonResp(
                    """
                    {
                      "title": {
                        "id":"tt0468569","media":"movie","tmdbId":155,"tvdbId":9999,"title":"The Dark Knight",
                        "cert":"PG-13","status":"Released","releaseDate":"2008-07-16","digitalDate":"2008-10-22",
                        "theatricalConfirmed":true,"country":"US","isAnime":false,
                        "scores":{"tmdb":{"r":8.54,"v":37634},"rt":{"critic":94,"audience":94},"mc":84},
                        "people":[{"id":"c:174","name":"Warner Bros. Pictures","role":"company","ord":0},{"id":"p:525","name":"Christopher Nolan","role":"director","ord":0}]
                      }
                    }
                    """.trimIndent(),
                )
                path == "/cinemeta/meta/movie/tt0468569.json" -> jsonResp(
                    """{"meta":{"id":"tt0468569","type":"movie","name":"The Dark Knight","genres":["Action"],"released":"2008-07-18T00:00:00.000Z"}}""",
                )
                path == "/v1/title/tt0468570" -> jsonResp(
                    """
                    {
                      "title": {
                        "id":"tt0468570","media":"movie","tmdbId":156,"title":"Digital Only Date Film",
                        "status":"Released","digitalDate":"2008-12-09","theatricalConfirmed":true
                      }
                    }
                    """.trimIndent(),
                )
                path == "/cinemeta/meta/movie/tt0468570.json" -> jsonResp(
                    """{"meta":{"id":"tt0468570","type":"movie","name":"Digital Only Date Film","genres":["Action"],"released":"2008-07-18T00:00:00.000Z"}}""",
                )
                path.startsWith("/tmdb/movie/155") -> jsonResp(
                    """{"id":155,"title":"The Dark Knight","vote_average":8.6,"vote_count":30000,"production_companies":[{"id":999,"name":"Syncopy"}],"credits":{"cast":[],"crew":[]},"images":{"posters":[],"logos":[]},"release_dates":{"results":[]}}""",
                )
                path == "/tvdb/login" -> jsonResp("""{"data":{"token":"jwt-test"}}""")
                path == "/tvdb/movies/9999/extended" -> jsonResp("""{"status":"failure"}""", 404)
                path == "/tvdb/search/remoteid/tt0468569" -> jsonResp("""{"data":[{"movie":{"id":101}}]}""")
                path == "/tvdb/movies/101/extended" -> jsonResp("""{"data":{"artworks":[{"type":25,"language":"eng","image":"https://artworks.thetvdb.com/logo.png"}]}}""")
                path.startsWith("/wd") -> jsonResp("""{"results":{"bindings":[]}}""")
                else -> jsonResp("""{"error":"unexpected $path"}""", 404)
            }
        }
        server.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("about-rev-disk"))
            val catalog = VeraCatalogClient(
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}",
                clientOverride = OkHttpClient(),
            )
            // 1. Keyless About prefills cert, tmdbScore, status, companies, directorItems, release from /v1/title
            val tmdbKeyless = VeraTmdbClient(
                settings = { PluginSettings(tmdbKey = "") },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/tmdb",
                clientOverride = OkHttpClient(),
            )
            val tvdbKeyless = VeraTvdbClient(
                settings = { PluginSettings(tvdbKey = "") },
                diskCache = disk,
                clientOverride = OkHttpClient(),
            )
            val aboutKeyless = VeraAboutClient(
                settings = { PluginSettings(tmdbKey = "", tvdbKey = "") },
                tmdb = tmdbKeyless,
                tvdb = tvdbKeyless,
                diskCache = disk,
                cinemetaBase = "http://127.0.0.1:${srv.port}/cinemeta",
                clientOverride = OkHttpClient(),
                catalog = catalog,
            )
            val keylessOut = aboutKeyless.about("movie", "tt0468569")
            assertNotNull(keylessOut)
            assertEquals("PG-13", keylessOut!!.optString("certification"))
            assertEquals("8.5", keylessOut.optString("tmdbScore"))
            assertEquals("Released", keylessOut.optString("status"))
            assertEquals("Warner Bros. Pictures", keylessOut.optJSONArray("companies")!!.getJSONObject(0).optString("name"))
            assertEquals("Christopher Nolan", keylessOut.optJSONArray("directorItems")!!.getJSONObject(0).optString("name"))
            assertEquals("2008-10-22", keylessOut.optJSONObject("release")!!.optString("onlineDate"))

            // 1b. Digital-only catalog release preserves Cinemeta's theatricalDate instead of wiping it to null
            val digOnlyOut = aboutKeyless.about("movie", "tt0468570")
            assertNotNull(digOnlyOut)
            assertEquals("2008-07-18", digOnlyOut!!.optJSONObject("release")!!.optString("theatricalDate"))
            assertEquals("2008-12-09", digOnlyOut.optJSONObject("release")!!.optString("onlineDate"))

            // 2. With TMDB + TVDB keys + warm catalog:
            //    - skips /tmdb/find/tt0468569
            //    - keeps TMDB's own company list (does not append catalog companies)
            //    - falls back from stale catalog tvdbId=9999 (404) to /tvdb/search/remoteid -> 101 and loads logo!
            val tmdbWithKey = VeraTmdbClient(
                settings = { PluginSettings(tmdbKey = "k") },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/tmdb",
                clientOverride = OkHttpClient(),
            )
            val tvdbWithKey = VeraTvdbClient(
                settings = { PluginSettings(tvdbKey = "tvdb-k") },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/tvdb",
                clientOverride = OkHttpClient(),
            )
            val aboutWithKey = VeraAboutClient(
                settings = { PluginSettings(tmdbKey = "k", tvdbKey = "tvdb-k") },
                tmdb = tmdbWithKey,
                tvdb = tvdbWithKey,
                diskCache = disk,
                cinemetaBase = "http://127.0.0.1:${srv.port}/cinemeta",
                clientOverride = OkHttpClient(),
                catalog = catalog,
            )
            val keyedOut = aboutWithKey.about("movie", "tt0468569")
            assertNotNull(keyedOut)
            assertEquals("8.6", keyedOut!!.optString("tmdbScore"))
            assertEquals(1, keyedOut.optJSONArray("companies")!!.length())
            assertEquals("Syncopy", keyedOut.optJSONArray("companies")!!.getJSONObject(0).optString("name"))
            assertEquals("https://artworks.thetvdb.com/logo.png", keyedOut.optString("logo"))
            assertEquals(0, srv.recorded.count { it.path.startsWith("/tmdb/find/") })
            assertTrue("tried catalog tvdbId first", srv.recorded.any { it.path == "/tvdb/movies/9999/extended" })
            assertTrue("fell back to TVDB remoteid after 404", srv.recorded.any { it.path == "/tvdb/search/remoteid/tt0468569" })

            // 3. Reviews passes knownTmdbId=155 from catalog and parses real Worker rt.{critic,audience} + mc scores
            var seenKnownTmdbId: Int? = null
            val reviewsClient = VeraReviewsClient(
                settings = { PluginSettings(reviews = true, mdblistKey = "", tmdbKey = "k") },
                diskCache = disk,
                kitsuToMal = { null },
                tmdbReviews = { _, _, known ->
                    seenKnownTmdbId = known
                    Triple(JSONObject().put("results", JSONArray()).put("total_results", 0), known, null)
                },
                wikidataUrl = "http://127.0.0.1:${srv.port}/wd",
                clientOverride = OkHttpClient(),
                catalog = catalog,
            )
            val rev = reviewsClient.reviews("movie", "tt0468569")
            assertNotNull(rev)
            assertEquals(155, seenKnownTmdbId)
            assertEquals("Vera Catalog", rev!!.scoresFrom)
            assertEquals(listOf("94%", "94%", "84"), rev.scores.map { it.value })
            assertEquals(listOf("tomatoes", "popcorn", "metacritic"), rev.scores.map { it.source })
            assertTrue("catalog fallback scores use null url", rev.scores.all { it.url == null })
        }
    }

    @Test
    fun `real VeraReviewsClient and VeraTmdbClient share diskCache without key collision and fall back on stale catalog tmdbId`() = runBlocking {
        val catTmdbId = AtomicInteger(155)
        val server = LocalHttpServer { _, path, _, _ ->
            when {
                path == "/v1/title/tt0468569" -> jsonResp(
                    """{"title":{"id":"tt0468569","media":"movie","tmdbId":${catTmdbId.get()},"title":"The Dark Knight"}}""",
                )
                path.startsWith("/tmdb/find/tt0468569") -> jsonResp("""{"movie_results":[{"id":155}]}""")
                path.startsWith("/tmdb/movie/999999/reviews") -> jsonResp("""{"status_code":34}""", 404)
                path.startsWith("/tmdb/movie/155/reviews") -> jsonResp(
                    """
                    {
                      "id":155,
                      "total_results":7,
                      "results":[{"author":"Alice","author_details":{"name":"Alice","rating":9.0},"content":"A masterpiece of a thriller.","created_at":"2020-01-01T00:00:00.000Z","url":"https://www.themoviedb.org/review/1"}]
                    }
                    """.trimIndent(),
                )
                path.startsWith("/wd") -> jsonResp("""{"results":{"bindings":[]}}""")
                else -> jsonResp("""{"error":"unexpected $path"}""", 404)
            }
        }
        server.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("shared-rev-disk"))
            val catalog = VeraCatalogClient(
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}",
                clientOverride = OkHttpClient(),
            )
            val tmdb = VeraTmdbClient(
                settings = { PluginSettings(tmdbKey = "k") },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/tmdb",
                clientOverride = OkHttpClient(),
            )
            val reviews = VeraReviewsClient(
                settings = { PluginSettings(reviews = true, mdblistKey = "", tmdbKey = "k") },
                diskCache = disk,
                kitsuToMal = { null },
                tmdbReviews = tmdb::lookupTmdbIdAndReviews,
                wikidataUrl = "http://127.0.0.1:${srv.port}/wd",
                clientOverride = OkHttpClient(),
                catalog = catalog,
            )

            // 1. Cold visit (catalog not yet in RAM), then clear RAM reviews while catalog IS in RAM
            val first = reviews.reviews("movie", "tt0468569")
            assertNotNull(first)
            assertEquals(1, first!!.audience.size)
            assertEquals(7, first.audienceTotal)

            assertNotNull(catalog.fetchTitleIntel("tt0468569"))
            reviews.clearMemory()
            val second = reviews.reviews("movie", "tt0468569")
            assertNotNull(second)
            assertEquals("no disk-key collision when catalog is warm on second visit", 1, second!!.audience.size)
            assertEquals(7, second.audienceTotal)

            // 2. Restart simulation: catalog cleared from RAM while disk cache stays intact
            catalog.clearMemory()
            reviews.clearMemory()
            val third = reviews.reviews("movie", "tt0468569")
            assertNotNull(third)
            assertEquals("no disk-key collision after restart when catalog RAM is empty", 1, third!!.audience.size)
            assertEquals(7, third.audienceTotal)

            // 3. Stale catalog tmdbId=999999 returns 404 -> falls back once to TMDB /find -> 155 and returns reviews cleanly
            disk.clear()
            catalog.clearMemory()
            tmdb.clearMemory()
            reviews.clearMemory()
            catTmdbId.set(999999)
            assertNotNull(catalog.fetchTitleIntel("tt0468569"))
            val staleRes = reviews.reviews("movie", "tt0468569")
            assertNotNull(staleRes)
            assertNull("stale catalog ID fallback clears audienceProblem", staleRes!!.audienceProblem)
            assertEquals(1, staleRes.audience.size)
            assertEquals(7, staleRes.audienceTotal)
            assertTrue(srv.recorded.any { it.path.startsWith("/tmdb/movie/999999/reviews") })
            assertTrue(srv.recorded.any { it.path.startsWith("/tmdb/find/tt0468569") })
        }
    }

    @Test
    fun `REV 186 More Like This promotes catalog creators series sequels and corroborated remakes 1-to-1 with Lean spec`() = runBlocking {
        // 1. Replay Lean fixture `morePromote` cases against Kotlin VeraTmdbClient.promoteMoreSignals
        val fixturesDir = System.getProperty("vera.fixturesDir")
            ?: java.io.File("../../vera/test/fixtures").canonicalPath
        val specFile = java.io.File(fixturesDir, "catalog-vector-spec.json")
        assertTrue("catalog-vector-spec.json exists at ${specFile.path}", specFile.isFile)
        val morePromote = JSONObject(specFile.readText()).getJSONArray("morePromote")
        assertTrue(morePromote.length() >= 8)
        for (i in 0 until morePromote.length()) {
            val c = morePromote.getJSONObject(i)
            val got = VeraMoreLikeEngine.promoteMoreSignals(
                isSeries = c.getBoolean("isSeries"),
                hasCollection = c.getBoolean("hasCollection"),
                hasMaker = c.getBoolean("hasMaker"),
                hasShowrunner = c.getBoolean("hasShowrunner"),
                hasCatalogRel = c.getBoolean("hasCatalogRel"),
                hasCatalogMaker = c.getBoolean("hasCatalogMaker"),
                sameStem = c.getBoolean("sameStem"),
                sameExactTitle = c.getBoolean("sameExactTitle"),
                catalogSim = c.getInt("catalogSim"),
                semanticSim = c.getInt("semanticSim"),
                hasTmdbRecOrSim = c.getBoolean("hasTmdbRecOrSim"),
            )
            assertEquals("case $i collection", c.getBoolean("collection"), got.collection)
            assertEquals("case $i maker", c.getBoolean("maker"), got.maker)
            assertEquals("case $i remake", c.getBoolean("remake"), got.remake)
        }

        // 2. End-to-end native phone MoreRaw for Avatar: The Last Airbender (tv:246):
        //    Seven Havens (catalog Creator + same stem, absent from TMDB recs/similar/credits) beats Teen Titans & ThunderCats!
        val korra = """{"id":33880,"name":"The Legend of Korra","first_air_date":"2012-04-14","poster_path":"/korra.jpg","genre_ids":[16,10759,10765],"vote_average":8.2,"vote_count":2531}"""
        val teenTitans = """{"id":604,"name":"Teen Titans","first_air_date":"2003-07-19","poster_path":"/tt.jpg","genre_ids":[16,10759,10765],"vote_average":8.2,"vote_count":1800}"""
        val thunderCats = """{"id":39269,"name":"ThunderCats","first_air_date":"2011-07-29","poster_path":"/tc.jpg","genre_ids":[16,10759,10765],"vote_average":7.9,"vote_count":600}"""
        val server = LocalHttpServer { _, path, _, _ ->
            when {
                path == "/v1/title/tt0417299" -> jsonResp("""{"title":{"id":"tt0417299","media":"tv","tmdbId":246,"title":"Avatar: The Last Airbender"}}""")
                path.startsWith("/v1/neighbors/tv:246") -> jsonResp(
                    """
                    {
                      "neighbors": [
                        {"id":"tt1695360","media":"tv","tmdbId":33880,"imdbId":"tt1695360","title":"The Legend of Korra","releaseDate":"2012-04-14","posterPath":"/korra.jpg","genreIds":[16,10759,10765],"score":837,"scores":{"tmdb":{"r":8.22,"v":2531}},"sim":601,"why":["Creator: Michael Dante DiMartino"]},
                        {"id":"tt35854736","media":"tv","tmdbId":284833,"imdbId":"tt35854736","title":"Avatar: Seven Havens","releaseDate":"2026-10-09","posterPath":"/sh.jpg","genreIds":[16,10759,10765,10751],"score":774,"scores":{"tmdb":{"r":8.8,"v":220}},"sim":530,"why":["Creator: Michael Dante DiMartino","Creator: Bryan Konietzko"]},
                        {"id":"tt9018736","media":"tv","tmdbId":82452,"imdbId":"tt9018736","title":"Avatar: The Last Airbender","releaseDate":"2024-02-22","posterPath":"/av24.jpg","genreIds":[10759,10765,18,10751],"score":709,"scores":{"tmdb":{"r":7.8,"v":1425}},"sim":335,"why":[]},
                        {"id":"tt0009991","media":"tv","tmdbId":9991,"imdbId":"tt0009991","title":"Avatar: Unrelated Show","releaseDate":"2020-01-01","posterPath":"/un.jpg","genreIds":[16,10759,10765],"score":650,"scores":{"tmdb":{"r":6.5,"v":150}},"sim":210,"why":[]}
                      ]
                    }
                    """.trimIndent(),
                )
                path.startsWith("/tmdb/tv/246/videos") -> jsonResp("""{"results":[]}""")
                path.startsWith("/tmdb/tv/246") -> jsonResp(
                    """
                    {
                      "id":246,"name":"Avatar: The Last Airbender","first_air_date":"2005-02-21",
                      "genres":[{"id":16},{"id":10759},{"id":10765}],
                      "keywords":{"results":[{"id":779,"name":"martial arts"}]},
                      "credits":{"crew":[]},
                      "created_by":[{"id":1190517,"name":"Michael Dante DiMartino"}],
                      "recommendations":{"results":[$korra,$teenTitans,$thunderCats]},
                      "similar":{"results":[$korra,$teenTitans,$thunderCats]}
                    }
                    """.trimIndent(),
                )
                path.startsWith("/tmdb/person/1190517/tv_credits") -> jsonResp(
                    """{"crew":[{"id":33880,"name":"The Legend of Korra","first_air_date":"2012-04-14","poster_path":"/korra.jpg","genre_ids":[16,10759,10765],"vote_average":8.2,"vote_count":2531,"job":"Creator"}]}""",
                )
                path.startsWith("/tmdb/discover/tv") -> jsonResp("""{"total_results":40,"results":[$korra,$teenTitans,$thunderCats]}""")
                path.startsWith("/tmdb/tv/604/external_ids") -> jsonResp("""{"imdb_id":"tt0343314"}""")
                path.startsWith("/tmdb/tv/39269/external_ids") -> jsonResp("""{"imdb_id":"tt1666278"}""")
                else -> jsonResp("""{"error":"unexpected $path"}""", 404)
            }
        }
        server.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("rev186-disk"))
            val settings = { PluginSettings(tmdbKey = "k") }
            val catalog = VeraCatalogClient(
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}",
                clientOverride = OkHttpClient(),
            )
            val tmdb = VeraTmdbClient(
                settings = settings,
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/tmdb",
                clientOverride = OkHttpClient(),
            )
            val moreLike = VeraMoreLikeEngine(
                settings = settings,
                tmdb = tmdb,
                franchises = VeraFranchiseResolver(catalog = catalog),
                catalog = catalog,
            )
            assertNotNull(catalog.fetchTitleIntel("tt0417299"))
            val raw = moreLike.moreRaw("series", "tt0417299")
            assertTrue(raw.complete)
            // Same-creator + same-stem sequel (Avatar: Seven Havens) forms a Collection shelf above More Like This and is excluded from More Like This.
            val col = raw.collection
            assertNotNull(col)
            assertEquals(listOf("tt0417299", "tt35854736"), col!!.items.map { it.id })
            val ids = raw.candidates.map { it.id }
            assertEquals("Korra #1", "tt1695360", ids[0])
            assertFalse("Seven Havens lives in Collection, not duplicated in More Like This", "tt35854736" in ids)
            assertTrue("Avatar 2024 remake included ahead of unrelated same-stem show", ids.indexOf("tt9018736") in 0 until ids.indexOf("tt0009991"))
        }
    }

    @Test
    fun `catalog-first franchise serves keyless collections and marks 503 incomplete`() = runBlocking {
        var mode = "ok"
        val server = LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/v1/franchise/tt35854736") -> when (mode) {
                    "503" -> jsonResp("""{"error":"unavailable"}""", 503)
                    "404" -> jsonResp("""{"error":"Franchise not found"}""", 404)
                    else -> jsonResp(
                        """{"schemaVersion":1,"collectionId":"tvdb:8116","name":"Avatar: The Last Airbender Franchise","items":[
                          {"id":"tt0417299","imdbId":"tt0417299","media":"tv","type":"series","tmdbId":246,"title":"Avatar: The Last Airbender","year":2005,"releaseDate":"2005-02-21","posterPath":"/atla.jpg"},
                          {"id":"tt1695360","imdbId":"tt1695360","media":"tv","type":"series","tmdbId":33880,"title":"The Legend of Korra","year":2012,"releaseDate":"2012-04-14","posterPath":"/korra.jpg"},
                          {"id":"tt35854736","imdbId":"tt35854736","media":"tv","type":"series","tmdbId":284833,"title":"Avatar: Seven Havens","year":2026,"releaseDate":"2026-10-09","posterPath":"/sh.jpg","stub":true}
                        ]}""",
                    )
                }
                path.startsWith("/v1/neighbors/") -> jsonResp("""{"neighbors":[]}""")
                path.startsWith("/tmdb/find/tt35854736") -> jsonResp("""{"tv_results":[{"id":284833}],"movie_results":[]}""")
                path.startsWith("/tmdb/tv/284833/videos") -> jsonResp("""{"results":[]}""")
                path.startsWith("/tmdb/tv/284833") -> jsonResp(
                    """{"id":284833,"name":"Avatar: Seven Havens","first_air_date":"2026-10-09","poster_path":"/sh.jpg","genres":[{"id":16}],"created_by":[],
                      "keywords":{"results":[]},"credits":{"crew":[]},
                      "recommendations":{"results":[{"id":33880,"name":"The Legend of Korra","first_air_date":"2012-04-14","poster_path":"/korra.jpg","genre_ids":[16],"vote_count":2000,"vote_average":8.0}]},
                      "similar":{"results":[]}}""",
                )
                path.startsWith("/tmdb/tv/33880/external_ids") -> jsonResp("""{"imdb_id":"tt1695360"}""")
                else -> jsonResp("""{"error":"not found $path"}""", 404)
            }
        }
        server.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("cat-fr-disk"))
            val settings = { PluginSettings(tmdbKey = "k", tvdbKey = "") }
            val catalog = VeraCatalogClient(
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}",
                clientOverride = OkHttpClient(),
            )
            val tmdb = VeraTmdbClient(
                settings = settings,
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/tmdb",
                imageBase = "https://img.test/t/p",
                clientOverride = OkHttpClient(),
            )
            val moreLike = VeraMoreLikeEngine(
                settings = settings,
                tmdb = tmdb,
                franchises = VeraFranchiseResolver(catalog = catalog, imageBase = "https://img.test/t/p"),
                catalog = catalog,
            )

            // 1. Keyless (no TVDB key) hit from /v1/franchise/tt35854736
            val hit = moreLike.moreRaw("series", "tt35854736")
            assertTrue(hit.complete)
            assertEquals("Avatar: The Last Airbender Franchise", hit.collection?.name)
            assertEquals(listOf("tt0417299", "tt1695360", "tt35854736"), hit.collection?.items?.map { it.id })
            assertFalse(hit.candidates.any { it.id == "tt1695360" })

            // 2. Transient 503 marks incomplete so retry succeeds when catalog recovers
            tmdb.clearMemory()
            moreLike.clearMemory()
            com.notdxbi.dxbi.tv.diagnostics.VeraHttp.evictApiCache()
            mode = "503"
            val degraded = moreLike.moreRaw("series", "tt35854736")
            assertFalse("503 franchise failure must mark incomplete", degraded.complete)

            // 3. 404 miss falls back cleanly with complete = true
            tmdb.clearMemory()
            moreLike.clearMemory()
            catalog.clearMemory()
            com.notdxbi.dxbi.tv.diagnostics.VeraHttp.evictApiCache()
            mode = "404"
            val missed = moreLike.moreRaw("series", "tt35854736")
            assertTrue(missed.complete)
            assertNull(missed.collection)
        }
    }

    @Test
    fun `fetchNeighbors and fetchFranchise enforce includeAdult query kidsSafe and maxAge precedence cache bypass and isAdult propagation`() = runBlocking {
        val seenPolicies = CopyOnWriteArrayList<Pair<String, com.notdxbi.dxbi.tv.diagnostics.VeraHttp.VeraCachePolicy?>>()
        val server = LocalHttpServer { _, path, _, _ ->
            val cacheHeaders = mapOf("Content-Type" to "application/json", "Cache-Control" to "public, max-age=1800")
            when {
                path.startsWith("/v1/neighbors/movie:550") -> Triple(
                    200,
                    cacheHeaders,
                    """
                    {
                      "neighbors": [
                        {"tmdbId":807,"media":"movie","imdbId":"tt0114369","title":"Se7en","releaseDate":"1995-09-22","posterPath":"/s.jpg","genreIds":[80,53],"score":840,"sim":900,"isAdult":false},
                        {"tmdbId":99918,"media":"movie","imdbId":"tt0099918","title":"Adult Neighbor","releaseDate":"2001-01-01","posterPath":"/a.jpg","genreIds":[18],"score":710,"sim":750,"isAdult":true}
                      ]
                    }
                    """.trimIndent().toByteArray(Charsets.UTF_8),
                )
                path.startsWith("/v1/franchise/tt0137523") -> Triple(
                    200,
                    cacheHeaders,
                    """
                    {
                      "collectionId": "col:550",
                      "name": "Test Franchise",
                      "items": [
                        {"id":"tt0137523","imdbId":"tt0137523","media":"movie","type":"movie","tmdbId":550,"title":"Regular Entry","year":1999,"isAdult":false},
                        {"id":"tt0099918","imdbId":"tt0099918","media":"movie","type":"movie","tmdbId":99918,"title":"Adult Entry","year":2001,"isAdult":true}
                      ]
                    }
                    """.trimIndent().toByteArray(Charsets.UTF_8),
                )
                else -> jsonResp("""{"error":"unexpected $path"}""", 404)
            }
        }
        server.use { srv ->
            com.notdxbi.dxbi.tv.diagnostics.VeraHttp.initApiCacheDir(tmp.newFolder("adult-ok-cache"))
            val httpClient = clientRouting { url, policy ->
                seenPolicies += url.encodedPath + (url.encodedQuery?.let { "?$it" } ?: "") to policy
                url
            }
            run {
                val client = VeraCatalogClient(
                    diskCache = VeraDiskCache(tmp.newFolder("adult-cat-disk")),
                    baseUrl = "http://127.0.0.1:${srv.port}",
                    clientOverride = httpClient,
                )

                // 1. Default omits includeAdult and keeps standard 1800s cache policy
                val nbDefault = client.fetchNeighbors("movie", 550, limit = 18)
                assertFalse(nbDefault.failed)
                assertEquals(2, nbDefault.items.size)
                assertEquals("/v1/neighbors/movie:550?limit=18&media=movie", srv.recorded.last().path)
                assertEquals(1800, seenPolicies.last().second?.maxAgeSeconds)
                assertFalse("non-adult neighbor maps adult=false", nbDefault.items[0].toTmdbRow().getBoolean("adult"))
                assertTrue("adult neighbor maps adult=true", nbDefault.items[1].isAdult)
                assertTrue("CatalogNeighbor.toTmdbRow propagates isAdult into adult", nbDefault.items[1].toTmdbRow().getBoolean("adult"))

                val frDefault = client.fetchFranchise("tt0137523")
                assertFalse(frDefault.failed)
                assertEquals("/v1/franchise/tt0137523", srv.recorded.last().path)
                assertEquals(1800, seenPolicies.last().second?.maxAgeSeconds)
                assertFalse(frDefault.items[0].isAdult)
                assertTrue(frDefault.items[1].isAdult)

                // 2. includeAdult = true appends includeAdult=1, uses maxAgeSeconds=0, and bypasses disk cache
                val beforeNbAdult = srv.recorded.size
                assertFalse(client.fetchNeighbors("movie", 550, limit = 18, includeAdult = true).failed)
                assertEquals("/v1/neighbors/movie:550?limit=18&media=movie&includeAdult=1", srv.recorded.last().path)
                assertEquals(0, seenPolicies.last().second?.maxAgeSeconds)
                assertEquals(0, seenPolicies.last().second?.staleOnErrorSeconds)
                assertFalse(client.fetchNeighbors("movie", 550, limit = 18, includeAdult = true).failed)
                assertEquals("includeAdult neighbor fetch must bypass disk cache on repeat call", beforeNbAdult + 2, srv.recorded.size)

                val beforeFrAdult = srv.recorded.size
                assertFalse(client.fetchFranchise("tt0137523", includeAdult = true).failed)
                assertEquals("/v1/franchise/tt0137523?includeAdult=1", srv.recorded.last().path)
                assertEquals(0, seenPolicies.last().second?.maxAgeSeconds)
                assertEquals(0, seenPolicies.last().second?.staleOnErrorSeconds)
                assertFalse(client.fetchFranchise("tt0137523", includeAdult = true).failed)
                assertEquals("includeAdult franchise fetch must bypass disk cache on repeat call", beforeFrAdult + 2, srv.recorded.size)

                // 3. kidsSafe = true strips includeAdult even when includeAdult = true
                assertFalse(client.fetchNeighbors("movie", 550, limit = 18, kidsSafe = true, includeAdult = true).failed)
                val nbKidsPath = srv.recorded.last().path
                assertTrue("kidsSafe query present", nbKidsPath.contains("kidsSafe=1"))
                assertFalse("kidsSafe strips includeAdult on neighbors", nbKidsPath.contains("includeAdult"))
                assertEquals(0, seenPolicies.last().second?.maxAgeSeconds)

                assertFalse(client.fetchFranchise("tt0137523", kidsSafe = true, includeAdult = true).failed)
                val frKidsPath = srv.recorded.last().path
                assertTrue("kidsSafe query present", frKidsPath.contains("kidsSafe=1"))
                assertFalse("kidsSafe strips includeAdult on franchise", frKidsPath.contains("includeAdult"))
                assertEquals(0, seenPolicies.last().second?.maxAgeSeconds)

                // 4. maxAge = 18 strips includeAdult even when includeAdult = true
                assertFalse(client.fetchNeighbors("movie", 550, limit = 18, maxAge = 18, includeAdult = true).failed)
                val nbAgePath = srv.recorded.last().path
                assertTrue("maxAge query present", nbAgePath.contains("maxAge=18"))
                assertFalse("maxAge strips includeAdult on neighbors", nbAgePath.contains("includeAdult"))
                assertEquals(0, seenPolicies.last().second?.maxAgeSeconds)

                assertFalse(client.fetchFranchise("tt0137523", maxAge = 18, includeAdult = true).failed)
                val frAgePath = srv.recorded.last().path
                assertTrue("maxAge query present", frAgePath.contains("maxAge=18"))
                assertFalse("maxAge strips includeAdult on franchise", frAgePath.contains("includeAdult"))
                assertEquals(0, seenPolicies.last().second?.maxAgeSeconds)
            }
        }
    }

    @Test
    fun `shardOf matches JS catalog-shared taxonomy hashes 1 to 1`() {
        assertEquals("5a8", VeraCatalogClient.shardOf("tt0468569", 12))
        assertEquals("b67", VeraCatalogClient.shardOf("movie:155", 12))
        assertEquals("9c4", VeraCatalogClient.shardOf("tv:1399", 12))
        assertEquals("1c4", VeraCatalogClient.shardOf("tv:1399", 10))
        assertEquals("038", VeraCatalogClient.shardOf("tvdb:8116", 10))
        assertEquals("2c6", VeraCatalogClient.shardOf("tmdb_col:86311", 10))
    }

    @Test
    fun `static-first routing serves default title neighbors franchise with 0 worker calls and bypasses static for restricted or adult`() = runBlocking {
        val now = AtomicLong(1_760_000_000_000L)
        val tShard = VeraCatalogClient.shardOf("tv:1399", 12)
        val epShard = VeraCatalogClient.shardOf("tv:1399", 10)
        val missShard = VeraCatalogClient.shardOf("tt9999999", 12)
        val nbShard = VeraCatalogClient.shardOf("movie:155", 12)
        val frtShard = VeraCatalogClient.shardOf("tt0468569", 10)
        val frShard = VeraCatalogClient.shardOf("tvdb:100", 10)

        val staticSrv = LocalHttpServer { _, path, _, _ ->
            when (path) {
                "/s/v1/t/$tShard.json" -> Triple(
                    200,
                    mapOf("Content-Type" to "application/json"),
                    """{"tv:1399":{"id":"tt0944947","catalogId":"tv:1399","media":"tv","tmdbId":1399,"imdbId":"tt0944947","title":"Game of Thrones","year":2011}}""".toByteArray(),
                )
                "/s/v1/ep/$epShard.json" -> Triple(
                    200,
                    mapOf("Content-Type" to "application/json"),
                    """{"tv:1399":{"seasons":[{"s":1,"avg":9.1}]}}""".toByteArray(),
                )
                "/s/v1/t/$missShard.json" -> Triple(200, mapOf("Content-Type" to "application/json"), "{}".toByteArray())
                "/s/v1/nb/$nbShard.json" -> Triple(
                    200,
                    mapOf("Content-Type" to "application/json"),
                    """{"movie:155":{"id":"tt0468569","catalogId":"movie:155","neighbors":[{"tmdbId":49026,"media":"movie","imdbId":"tt1345836","title":"TDKR","releaseDate":"2012-07-20","score":840,"sim":910,"why":["franchise"]},{"tmdbId":1399,"media":"tv","imdbId":"tt0944947","title":"GoT","releaseDate":"2011-04-17","score":910,"sim":700}]}}""".toByteArray(),
                )
                "/s/v1/frt/$frtShard.json" -> Triple(200, mapOf("Content-Type" to "application/json"), """{"tt0468569":"tvdb:100"}""".toByteArray())
                "/s/v1/fr/$frShard.json" -> Triple(
                    200,
                    mapOf("Content-Type" to "application/json"),
                    """{"tvdb:100":{"schemaVersion":1,"collectionId":"tvdb:100","name":"TDK Static","items":[{"imdbId":"tt0468569","media":"movie","tmdbId":155,"title":"The Dark Knight","year":2008,"isAdult":false}]}}""".toByteArray(),
                )
                else -> Triple(500, mapOf("Content-Type" to "application/json"), """{"error":"static boom"}""".toByteArray())
            }
        }
        val workerSrv = LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/v1/title/") -> Triple(
                    200,
                    mapOf("Content-Type" to "application/json"),
                    """{"title":{"id":"movie:999","media":"movie","tmdbId":999,"title":"From Worker"}}""".toByteArray(),
                )
                path.startsWith("/v1/neighbors/") -> Triple(
                    200,
                    mapOf("Content-Type" to "application/json"),
                    """{"neighbors":[{"tmdbId":77,"media":"movie","imdbId":"tt0000077","title":"Worker NB","releaseDate":"2020-01-01","score":800,"sim":800}]}""".toByteArray(),
                )
                path.startsWith("/v1/franchise/") -> Triple(
                    200,
                    mapOf("Content-Type" to "application/json"),
                    """{"collectionId":"tvdb:100","name":"Worker FR","items":[{"imdbId":"tt0468569","media":"movie","tmdbId":155,"title":"The Dark Knight","year":2008}]}""".toByteArray(),
                )
                else -> Triple(404, mapOf("Content-Type" to "application/json"), "{}".toByteArray())
            }
        }

        staticSrv.use { s ->
            workerSrv.use { w ->
                val client = VeraCatalogClient(
                    diskCache = null,
                    baseUrl = "http://127.0.0.1:${w.port}",
                    staticBaseUrl = "http://127.0.0.1:${s.port}",
                    clientOverride = OkHttpClient(),
                    clock = { now.get() },
                )

                // 1. Default title + episodes hit static only (no Origin header, 0 worker calls) and return defensive copies
                val plainTitle = client.fetchTitleIntelStatus("tv:1399", episodes = false)
                assertFalse(plainTitle.failed)
                assertEquals("Game of Thrones", plainTitle.title?.optString("title"))
                plainTitle.title?.put("title", "MUTATED")
                val title = client.fetchTitleIntelStatus("tv:1399", episodes = true)
                assertFalse(title.failed)
                assertEquals("Game of Thrones", title.title?.optString("title"))
                assertNotNull(title.title?.optJSONObject("episodeCurve"))
                assertEquals(0, w.recorded.size)
                assertFalse("static requests omit Origin", s.recorded.first().headers.containsKey("origin"))

                // 2. Terminal static miss (200 {}) never falls back to Worker
                val miss = client.fetchTitleIntelStatus("tt9999999")
                assertFalse(miss.failed)
                assertNull(miss.title)
                assertEquals(0, w.recorded.size)

                // 3. Default neighbors + franchise hit static only (and filter by media)
                val nb = client.fetchNeighbors("movie", 155, limit = 18)
                assertFalse(nb.failed)
                assertEquals(1, nb.items.size)
                assertEquals(49026, nb.items[0].tmdbId)
                val fr = client.fetchFranchise("tt0468569")
                assertFalse(fr.failed)
                assertEquals("TDK Static", fr.name)
                assertEquals(0, w.recorded.size)

                // 4. Restricted & adult audiences bypass static and always hit Worker
                val staticCountBefore = s.recorded.size
                assertFalse(client.fetchNeighbors("movie", 155, kidsSafe = true).failed)
                assertFalse(client.fetchNeighbors("movie", 155, maxAge = 12).failed)
                assertFalse(client.fetchNeighbors("movie", 155, includeAdult = true).failed)
                assertFalse(client.fetchFranchise("tt0468569", kidsSafe = true).failed)
                assertFalse(client.fetchFranchise("tt0468569", maxAge = 12).failed)
                assertFalse(client.fetchFranchise("tt0468569", includeAdult = true).failed)
                assertEquals("restricted/adult calls must not hit static", staticCountBefore, s.recorded.size)
                assertEquals(6, w.recorded.size)

                // 5. Static 500 fails open to Worker and trips ONLY static cooldown
                val fallback = client.fetchTitleIntelStatus("movie:999")
                assertFalse(fallback.failed)
                assertEquals("From Worker", fallback.title?.optString("title"))
                assertFalse(client.staticEnabled())
                assertTrue(client.enabled())
            }
        }
    }

    @Test
    fun `static franchise skew where frt maps to missing fr entry fails open to Worker`() = runBlocking {
        val frtShard = VeraCatalogClient.shardOf("tt0468569", 10)
        val frShard = VeraCatalogClient.shardOf("tvdb:999", 10)
        val staticSrv = LocalHttpServer { _, path, _, _ ->
            when (path) {
                "/s/v1/frt/$frtShard.json" -> Triple(200, mapOf("Content-Type" to "application/json"), """{"tt0468569":"tvdb:999"}""".toByteArray())
                "/s/v1/fr/$frShard.json" -> Triple(200, mapOf("Content-Type" to "application/json"), "{}".toByteArray())
                else -> Triple(404, mapOf("Content-Type" to "application/json"), "{}".toByteArray())
            }
        }
        val workerSrv = LocalHttpServer { _, path, _, _ ->
            if (path.startsWith("/v1/franchise/")) {
                Triple(
                    200,
                    mapOf("Content-Type" to "application/json"),
                    """{"collectionId":"tvdb:999","name":"Recovered From Worker","items":[{"imdbId":"tt0468569","media":"movie","tmdbId":155,"title":"The Dark Knight","year":2008}]}""".toByteArray(),
                )
            } else {
                Triple(404, mapOf("Content-Type" to "application/json"), "{}".toByteArray())
            }
        }
        staticSrv.use { s ->
            workerSrv.use { w ->
                val client = VeraCatalogClient(
                    diskCache = null,
                    baseUrl = "http://127.0.0.1:${w.port}",
                    staticBaseUrl = "http://127.0.0.1:${s.port}",
                    clientOverride = OkHttpClient(),
                )
                val fr = client.fetchFranchise("tt0468569")
                assertFalse(fr.failed)
                assertEquals("Recovered From Worker", fr.name)
                assertEquals(1, w.recorded.size)
            }
        }
    }

    @Test
    fun `static shard top-level json extractor handles nested strings escapes corruption and disk tmdbId`() = runBlocking {
        val sample = """{"other":{"a":"brace } [ \" ]","arr":[1,2,{"k":true}]},"tt0133093":{"id":"tt0133093","media":"movie","tmdbId":603,"title":"The Matrix"},"nullKey":null}"""
        assertTrue(VeraCatalogClient.isValidTopLevelJsonObject(sample))
        assertTrue(VeraCatalogClient.isValidTopLevelJsonObject("{}"))
        assertFalse(VeraCatalogClient.isValidTopLevelJsonObject("[]"))
        assertFalse(VeraCatalogClient.isValidTopLevelJsonObject("""{"a":{"b":1]}"""))
        assertFalse(VeraCatalogClient.isValidTopLevelJsonObject("""{"a":1,}"""))
        assertFalse(VeraCatalogClient.isValidTopLevelJsonObject("""{"a":"unterminated"""))
        assertFalse(VeraCatalogClient.isValidTopLevelJsonObject("""{"a":1} trailing"""))

        val hit = VeraCatalogClient.extractTopLevelJsonValue(sample, "tt0133093")
        assertTrue(hit is VeraCatalogClient.ShardField.Present)
        assertEquals(603, JSONObject((hit as VeraCatalogClient.ShardField.Present).raw).getInt("tmdbId"))
        assertEquals(VeraCatalogClient.ShardField.Missing, VeraCatalogClient.extractTopLevelJsonValue(sample, "tt9999999"))
        assertEquals(VeraCatalogClient.ShardField.Present("null"), VeraCatalogClient.extractTopLevelJsonValue(sample, "nullKey"))
        assertEquals(VeraCatalogClient.ShardField.Corrupt, VeraCatalogClient.extractTopLevelJsonValue("""{"a":{1]}""", "a"))

        // Corrupt static shard fails open to Worker and trips ONLY static cooldown
        val shard = VeraCatalogClient.shardOf("tt0133093", 12)
        val staticSrv = LocalHttpServer { _, path, _, _ ->
            if (path == "/s/v1/t/$shard.json") Triple(200, mapOf("Content-Type" to "application/json"), """{"tt0133093":{"truncated":true""".toByteArray())
            else Triple(404, mapOf("Content-Type" to "application/json"), "{}".toByteArray())
        }
        val workerSrv = LocalHttpServer { _, path, _, _ ->
            if (path == "/v1/title/tt0133093") {
                Triple(200, mapOf("Content-Type" to "application/json"), """{"title":{"id":"tt0133093","media":"movie","tmdbId":603,"title":"The Matrix"}}""".toByteArray())
            } else Triple(404, mapOf("Content-Type" to "application/json"), "{}".toByteArray())
        }
        staticSrv.use { s ->
            workerSrv.use { w ->
                val disk = VeraDiskCache(tmp.newFolder("corrupt-disk"))
                val client = VeraCatalogClient(
                    diskCache = disk,
                    baseUrl = "http://127.0.0.1:${w.port}",
                    staticBaseUrl = "http://127.0.0.1:${s.port}",
                    clientOverride = OkHttpClient(),
                )
                val got = client.fetchTitleIntel("tt0133093")
                assertEquals("The Matrix", got?.getString("title"))
                assertFalse("corrupt static shard trips static cooldown", client.staticEnabled())
                assertTrue("Worker stays enabled", client.enabled())

                // resolveCachedTmdbId recovers from diskCache after RAM clear (app restart) — plain and :ep keys
                client.clearMemory()
                assertNull(client.cachedTmdbId("tt0133093", "movie"))
                assertEquals(603, client.resolveCachedTmdbId("tt0133093", "movie"))
                assertNull(client.resolveCachedTmdbId("tt0133093", "tv"))

                disk.put("veraCatalogTitle:v1:tt0944947:ep", JSONObject().put("media", "tv").put("tmdbId", 1399), 60_000L)
                assertEquals(1399, client.resolveCachedTmdbId("tt0944947", "tv"))
            }
        }

        // Valid non-object JSON value for a key is treated as a miss (0 Worker calls, static stays enabled)
        val nonObjShard = VeraCatalogClient.shardOf("tt0000123", 12)
        val nonObjStatic = LocalHttpServer { _, path, _, _ ->
            if (path == "/s/v1/t/$nonObjShard.json") Triple(200, mapOf("Content-Type" to "application/json"), """{"tt0000123":123}""".toByteArray())
            else Triple(404, mapOf("Content-Type" to "application/json"), "{}".toByteArray())
        }
        val nonObjWorker = LocalHttpServer { _, _, _, _ ->
            Triple(200, mapOf("Content-Type" to "application/json"), """{"title":{"id":"tt0000123","media":"movie","tmdbId":123,"title":"Should Not Call"}}""".toByteArray())
        }
        nonObjStatic.use { s ->
            nonObjWorker.use { w ->
                val client = VeraCatalogClient(
                    diskCache = null,
                    baseUrl = "http://127.0.0.1:${w.port}",
                    staticBaseUrl = "http://127.0.0.1:${s.port}",
                    clientOverride = OkHttpClient(),
                )
                val res = client.fetchTitleIntelStatus("tt0000123")
                assertNull(res.title)
                assertFalse(res.failed)
                assertTrue("non-object JSON value must not trip static cooldown", client.staticEnabled())
                assertEquals("non-object JSON value must not hit Worker", 0, w.recorded.size)
            }
        }
    }

    @Test
    fun `direct static franchise via cached collectionId skips frt and Catalog Fast Path skips TMDB fanout`() = runBlocking {
        val tShard = VeraCatalogClient.shardOf("tt0133093", 12)
        val nbShard = VeraCatalogClient.shardOf("movie:603", 12)
        val frShard = VeraCatalogClient.shardOf("tvdb:3", 10)
        val nbItems = (0 until 14).joinToString(",") { i ->
            """{"id":"movie:${1000 + i}","media":"movie","tmdbId":${1000 + i},"imdbId":"tt00100${i.toString().padStart(2, '0')}","title":"Neighbor $i","releaseDate":"2005-01-01","posterPath":"/n$i.jpg","genreIds":[28,878],"score":${820 - i * 5},"sim":${860 - i * 15},"why":["Cyberpunk"],"isAdult":false,"scores":{"tmdb":{"r":7.9,"v":2000}}}"""
        }
        val semItems = (0 until 10).joinToString(",") { i ->
            """{"id":"movie:${2000 + i}","media":"movie","tmdbId":${2000 + i},"imdbId":"tt00200${i.toString().padStart(2, '0')}","title":"Semantic $i","releaseDate":"2008-01-01","posterPath":"/s$i.jpg","genreIds":[28,878],"score":${800 - i * 5},"sim":${870 - i * 10},"isAdult":false,"scores":{"tmdb":{"r":7.8,"v":1500}}}"""
        }
        val staticSrv = LocalHttpServer { _, path, _, _ ->
            when (path) {
                "/s/v1/t/$tShard.json" -> jsonResp("""{"tt0133093":{"id":"tt0133093","catalogId":"movie:603","media":"movie","tmdbId":603,"imdbId":"tt0133093","title":"The Matrix","genreIds":[28,878],"collectionId":"tvdb:3"}}""")
                "/s/v1/nb/$nbShard.json" -> jsonResp("""{"movie:603":{"id":"tt0133093","catalogId":"movie:603","neighbors":[$nbItems],"semantic":[$semItems]}}""")
                "/s/v1/fr/$frShard.json" -> jsonResp("""{"tvdb:3":{"schemaVersion":1,"collectionId":"tvdb:3","name":"The Matrix Collection","items":[{"imdbId":"tt0133093","media":"movie","tmdbId":603,"title":"The Matrix","releaseDate":"1999-03-31","posterPath":"/m1.jpg"},{"imdbId":"tt0234215","media":"movie","tmdbId":604,"title":"Reloaded","releaseDate":"2003-05-15","posterPath":"/m2.jpg"}]}}""")
                else -> jsonResp("{}", 404)
            }
        }
        val workerAndTmdbSrv = LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/tmdb/movie/603/videos") -> jsonResp("""{"results":[{"site":"YouTube","key":"vKQi3bBA1y8","name":"Trailer","type":"Trailer"}]}""")
                path.startsWith("/tmdb/movie/603?") -> jsonResp("""{"id":603,"title":"The Matrix","genres":[{"id":28},{"id":878}],"keywords":{"keywords":[]},"credits":{"crew":[]},"recommendations":{"results":[]},"similar":{"results":[]}}""")
                else -> jsonResp("""{"error":"unexpected $path"}""", 500)
            }
        }
        staticSrv.use { s ->
            workerAndTmdbSrv.use { w ->
                val disk = VeraDiskCache(tmp.newFolder("fast-path-disk"))
                val settings = { PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = true) }
                val catalog = VeraCatalogClient(
                    diskCache = disk,
                    baseUrl = "http://127.0.0.1:${w.port}",
                    staticBaseUrl = "http://127.0.0.1:${s.port}",
                    clientOverride = OkHttpClient(),
                )
                val tmdb = VeraTmdbClient(
                    settings = settings,
                    diskCache = disk,
                    baseUrl = "http://127.0.0.1:${w.port}/tmdb",
                    clientOverride = OkHttpClient(),
                )
                val moreLike = VeraMoreLikeEngine(
                    settings = settings,
                    tmdb = tmdb,
                    franchises = VeraFranchiseResolver(catalog = catalog),
                    catalog = catalog,
                )
                assertNotNull(catalog.fetchTitleIntel("tt0133093"))
                val raw = moreLike.moreRaw("movie", "tt0133093")
                assertTrue(raw.complete)
                assertEquals(24, raw.candidates.size)
                assertEquals("The Matrix Collection", raw.collection?.name)
                assertEquals(1, raw.videos.size)
                assertEquals("canonical collectionId skips frt hop", 0, s.recorded.count { it.path.startsWith("/s/v1/frt/") })
                assertEquals("0 Worker calls", 0, w.recorded.count { it.path.startsWith("/v1/") })
                assertTrue(
                    "no TMDB discover/person/external_ids fan-out calls ran",
                    w.recorded.none { it.path.contains("/discover/") || it.path.contains("/person/") || it.path.contains("/external_ids") },
                )
            }
        }
    }

    @Test
    fun `Catalog Fast Path falls back on restricted audience and weak candidates and static prefetch never hits Worker`() = runBlocking {
        val tShard = VeraCatalogClient.shardOf("tt0133093", 12)
        val nbShard = VeraCatalogClient.shardOf("movie:603", 12)
        val frtShard = VeraCatalogClient.shardOf("tt0133093", 10)
        val frShard = VeraCatalogClient.shardOf("tvdb:3", 10)
        val weakNbItems = (0 until 14).joinToString(",") { i ->
            """{"id":"movie:${3000 + i}","media":"movie","tmdbId":${3000 + i},"imdbId":"tt00300${i.toString().padStart(2, '0')}","title":"Weak $i","releaseDate":"2005-01-01","posterPath":"/w$i.jpg","genreIds":[99],"score":500,"sim":250,"why":[],"isAdult":false,"scores":{"tmdb":{"r":6.0,"v":10}}}"""
        }
        val seriesId = "tt0944947"
        val stShard = VeraCatalogClient.shardOf(seriesId, 12)
        val snbShard = VeraCatalogClient.shardOf("tv:1399", 12)
        val sfrtShard = VeraCatalogClient.shardOf(seriesId, 10)
        val tvNbItems = (0 until 14).joinToString(",") { i ->
            """{"id":"tv:${4000 + i}","media":"tv","tmdbId":${4000 + i},"imdbId":"tt00400${i.toString().padStart(2, '0')}","title":"Show $i","releaseDate":"2012-01-01","posterPath":"/tv$i.jpg","genreIds":[18,10765],"score":850,"sim":800,"why":["Fantasy"],"isAdult":false,"scores":{"tmdb":{"r":8.1,"v":1500}}}"""
        }
        val staticSrv = LocalHttpServer { _, path, _, _ ->
            when (path) {
                "/s/v1/t/$tShard.json" -> jsonResp("""{"tt0133093":{"id":"tt0133093","catalogId":"movie:603","media":"movie","tmdbId":603,"imdbId":"tt0133093","title":"The Matrix","genreIds":[28,878],"collectionId":"tvdb:3"}}""")
                "/s/v1/nb/$nbShard.json" -> jsonResp("""{"movie:603":{"id":"tt0133093","catalogId":"movie:603","neighbors":[$weakNbItems],"semantic":[]}}""")
                "/s/v1/frt/$frtShard.json" -> jsonResp("""{"tt0133093":"tvdb:3"}""")
                "/s/v1/fr/$frShard.json" -> jsonResp("""{"tvdb:3":{"schemaVersion":1,"collectionId":"tvdb:3","name":"The Matrix","items":[]}}""")
                "/s/v1/t/$stShard.json" -> jsonResp("""{"$seriesId":{"id":"$seriesId","catalogId":"tv:1399","media":"tv","tmdbId":1399,"imdbId":"$seriesId","title":"Example Series","genreIds":[18,10765],"collectionId":null}}""")
                "/s/v1/nb/$snbShard.json" -> jsonResp("""{"tv:1399":{"id":"$seriesId","catalogId":"tv:1399","neighbors":[$tvNbItems],"semantic":[]}}""")
                "/s/v1/frt/$sfrtShard.json" -> jsonResp("{}")
                else -> jsonResp("{}", 500)
            }
        }
        val detailJson = """{"id":603,"title":"Title","name":"Title","original_language":"en","genres":[{"id":28}],"keywords":{"keywords":[],"results":[]},"credits":{"crew":[]},"recommendations":{"results":[]},"similar":{"results":[]}}"""
        val workerAndTmdbSrv = LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/tmdb/find/") -> jsonResp("""{"movie_results":[{"id":603}],"tv_results":[{"id":1399}]}""")
                path.startsWith("/tmdb/movie/603/videos") || path.startsWith("/tmdb/tv/1399/videos") -> jsonResp("""{"results":[]}""")
                path.startsWith("/tmdb/movie/603") -> jsonResp(detailJson)
                path.startsWith("/tmdb/tv/1399") -> jsonResp("""{"id":1399,"name":"Example Series","original_language":"en","genres":[{"id":18}],"keywords":{"results":[{"id":1}]},"production_companies":[{"id":11}],"networks":[{"id":21}],"credits":{"crew":[]},"created_by":[],"recommendations":{"results":[]},"similar":{"results":[]}}""")
                path.startsWith("/tmdb/discover/") -> jsonResp("""{"total_results":0,"results":[]}""")
                path.startsWith("/v1/neighbors/") -> jsonResp("""{"neighbors":[],"semantic":[]}""")
                path.startsWith("/v1/franchise/") -> jsonResp("""{"collectionId":null,"items":[]}""")
                else -> jsonResp("{}", 404)
            }
        }
        staticSrv.use { s ->
            workerAndTmdbSrv.use { w ->
                val settings = { PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = false) }
                val catalog = VeraCatalogClient(
                    diskCache = null,
                    baseUrl = "http://127.0.0.1:${w.port}",
                    staticBaseUrl = "http://127.0.0.1:${s.port}",
                    clientOverride = OkHttpClient(),
                )
                val tmdb = VeraTmdbClient(
                    settings = settings,
                    diskCache = null,
                    baseUrl = "http://127.0.0.1:${w.port}/tmdb",
                    clientOverride = OkHttpClient(),
                )
                val moreLike = VeraMoreLikeEngine(
                    settings = settings,
                    tmdb = tmdb,
                    franchises = VeraFranchiseResolver(catalog = catalog),
                    catalog = catalog,
                )

                // 1. Weak candidates fail eligibility -> falls back to TMDB detail AND never waits on fr twice
                moreLike.moreRaw("movie", "tt0133093")
                assertTrue("weak neighbors must fall back to TMDB detail", w.recorded.any { it.path.startsWith("/tmdb/movie/603?") })
                assertEquals("0 Worker calls on default audience fallback", 0, w.recorded.count { it.path.startsWith("/v1/") })

                // 2. Series without catalog collectionId keeps C2 candidates (0 discover calls) while still checking live collections
                val beforeSeriesDiscover = w.recorded.count { it.path.contains("/discover/") }
                val seriesRes = moreLike.moreRaw("series", seriesId)
                assertEquals("decoupled C2 skips TMDB discover even on a series frt miss", beforeSeriesDiscover, w.recorded.count { it.path.contains("/discover/") })
                assertEquals(14, seriesRes.candidates.size)

                // 3. Restricted audience skips static shards completely
                val staticBefore = s.recorded.size
                moreLike.moreRaw("movie", "tt0133093", kidsSafe = true)
                assertEquals("kidsSafe must not touch static shards", staticBefore, s.recorded.size)

                // 4. Static-only warmStaticFranchise/warmStaticNeighbors NEVER fall back to Worker even on static 500
                val workerBefore = w.recorded.size
                catalog.warmStaticFranchise("tt9999999")
                catalog.warmStaticNeighbors("movie", 999999)
                assertEquals("static-only prefetch must never hit Worker", workerBefore, w.recorded.size)
            }
        }
    }

    @Test
    fun `C2 fast path blends TMDB recs via static ids map with zero external_ids and isolates ids 404`() = runBlocking {
        val nbShard = VeraCatalogClient.shardOf("movie:603", 12)
        val frtShard = VeraCatalogClient.shardOf("tt0133093", 10)
        val frShard = VeraCatalogClient.shardOf("tvdb:3", 10)
        val nbItems = (0 until 12).joinToString(",") { i ->
            """{"id":"movie:${1000 + i}","media":"movie","tmdbId":${1000 + i},"imdbId":"tt00100${i.toString().padStart(2, '0')}","title":"Neighbor $i","releaseDate":"2005-01-01","posterPath":"/n$i.jpg","genreIds":[28,878],"score":${820 - i * 5},"sim":${860 - i * 15},"why":["Cyberpunk"],"isAdult":false,"scores":{"tmdb":{"r":7.9,"v":2000}}}"""
        }
        val frBody = """{"tvdb:3":{"schemaVersion":1,"collectionId":"tvdb:3","name":"The Matrix Collection","items":[{"imdbId":"tt0133093","media":"movie","tmdbId":603,"title":"The Matrix","releaseDate":"1999-03-31","posterPath":"/m1.jpg"},{"imdbId":"tt0234215","media":"movie","tmdbId":604,"title":"Reloaded","releaseDate":"2003-05-15","posterPath":"/m2.jpg"}]}}"""
        val tmdbRecsJson = """[{"id":76341,"title":"Mad Max: Fury Road","release_date":"2015-05-15","poster_path":"/mm.jpg","genre_ids":[28,878],"vote_average":7.6,"vote_count":22000},{"id":88888,"title":"Brand New Rec","release_date":"2026-01-10","poster_path":"/bn.jpg","genre_ids":[28,878],"vote_average":8.1,"vote_count":4000},{"id":99991,"title":"Adult Rec","adult":true,"release_date":"2020-01-01","poster_path":"/ad.jpg","genre_ids":[28,878],"vote_average":9.0,"vote_count":9000}]"""
        val detailJson = """{"id":603,"title":"The Matrix","original_language":"en","genres":[{"id":28},{"id":878}],"keywords":{"keywords":[{"id":1,"name":"simulation"}]},"credits":{"crew":[{"id":9001,"job":"Director"}]},"recommendations":{"results":$tmdbRecsJson},"similar":{"results":[]}}"""

        // 1. Both TMDB recs in /s/v1/ids.json -> 0 external_ids, 0 discover, 0 Worker, adult rec excluded, and disk-cached ids.json skips /find after restart!
        val idsStatus = AtomicInteger(200)
        // Include an out-of-range Int32 (>2147483647) pair to confirm zero overflow crash
        val idsBody = AtomicReference("""{"v":1,"m":[603,133093,76341,1392190,88888,9988888,99990,3000000000],"t":[]}""")
        val staticSrv = LocalHttpServer { _, path, _, _ ->
            when (path) {
                "/s/v1/ids.json" -> jsonResp(idsBody.get(), idsStatus.get())
                "/s/v1/nb/$nbShard.json" -> jsonResp("""{"movie:603":{"id":"tt0133093","catalogId":"movie:603","neighbors":[$nbItems],"semantic":[]}}""")
                "/s/v1/frt/$frtShard.json" -> jsonResp("""{"tt0133093":"tvdb:3"}""")
                "/s/v1/fr/$frShard.json" -> jsonResp(frBody)
                else -> jsonResp("{}", 404)
            }
        }
        val workerAndTmdbSrv = LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/tmdb/find/tt0133093") -> jsonResp("""{"movie_results":[{"id":603}]}""")
                path.startsWith("/tmdb/movie/603/videos") -> jsonResp("""{"results":[]}""")
                path.startsWith("/tmdb/movie/603?") -> jsonResp(detailJson)
                path.startsWith("/tmdb/movie/88888/external_ids") -> jsonResp("""{"imdb_id":"tt9988888"}""")
                path.startsWith("/tmdb/movie/76341/external_ids") -> jsonResp("""{"imdb_id":"tt1392190"}""")
                path.startsWith("/v1/neighbors/") -> jsonResp("""{"neighbors":[],"semantic":[]}""")
                path.startsWith("/v1/franchise/") -> jsonResp("""{"collectionId":null,"items":[]}""")
                path.startsWith("/tmdb/discover/") || path.startsWith("/tmdb/person/") -> jsonResp("""{"total_results":0,"results":[],"crew":[]}""")
                path.startsWith("/cinemeta/meta/movie/tt0133093.json") -> jsonResp("""{"meta":{"id":"tt0133093","type":"movie","name":"The Matrix"}}""")
                else -> jsonResp("""{"error":"unexpected $path"}""", 500)
            }
        }
        staticSrv.use { s ->
            workerAndTmdbSrv.use { w ->
                val disk = VeraDiskCache(tmp.newFolder("c2-ids-disk"))
                val settings = { PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = false) }
                val catalog = VeraCatalogClient(
                    diskCache = disk,
                    baseUrl = "http://127.0.0.1:${w.port}",
                    staticBaseUrl = "http://127.0.0.1:${s.port}",
                    clientOverride = OkHttpClient(),
                )
                val tmdb = VeraTmdbClient(
                    settings = settings,
                    diskCache = disk,
                    baseUrl = "http://127.0.0.1:${w.port}/tmdb",
                    clientOverride = OkHttpClient(),
                )
                val moreLike = VeraMoreLikeEngine(
                    settings = settings,
                    tmdb = tmdb,
                    franchises = VeraFranchiseResolver(catalog = catalog),
                    catalog = catalog,
                )

                val first = moreLike.moreRaw("movie", "tt0133093")
                assertTrue(first.complete)
                assertTrue("Mad Max merged via ids.json", first.candidates.any { it.id == "tt1392190" })
                assertTrue("Brand New merged via ids.json", first.candidates.any { it.id == "tt9988888" })
                assertTrue("adult:true TMDB rec excluded from C2", first.candidates.none { it.name == "Adult Rec" })
                assertNull("out-of-range >Int.MAX_VALUE skipped cleanly", catalog.lookupStaticImdbId("movie", 99990))
                assertEquals("0 /external_ids calls when mapped in ids.json", 0, w.recorded.count { it.path.contains("/external_ids") })
                assertEquals("0 /discover calls in C2", 0, w.recorded.count { it.path.contains("/discover/") })
                assertEquals("0 Worker calls", 0, w.recorded.count { it.path.startsWith("/v1/") })

                // Simulate app restart (RAM cleared, disk keeps veraCatalogIds:v1) -> skips TMDB /find!
                catalog.clearMemory()
                tmdb.clearMemory()
                moreLike.clearMemory()
                val findsBefore = w.recorded.count { it.path.startsWith("/tmdb/find/") }
                val second = moreLike.moreRaw("movie", "tt0133093")
                assertTrue(second.complete)
                assertEquals("disk-cached ids.json skips /find after restart", findsBefore, w.recorded.count { it.path.startsWith("/tmdb/find/") })

                // 2. Partial miss in ids.json -> only unmapped ID (88888) hits /external_ids
                disk.clear(); catalog.clearMemory(); tmdb.clearMemory(); moreLike.clearMemory()
                idsBody.set("""{"v":1,"m":[603,133093,76341,1392190],"t":[]}""")
                val extBefore = w.recorded.size
                val partial = moreLike.moreRaw("movie", "tt0133093")
                assertTrue(partial.complete)
                val newExt = w.recorded.drop(extBefore).filter { it.path.contains("/external_ids") }.map { it.path }
                assertTrue("only 88888 falls back to external_ids", newExt.size == 1 && newExt[0].contains("/88888/"))

                // 3. 404 on /s/v1/ids.json -> staticEnabled() stays true, 0 Worker calls, backoff blocks immediate refetch
                disk.clear(); catalog.clearMemory(); tmdb.clearMemory(); moreLike.clearMemory()
                idsStatus.set(404)
                idsBody.set("""{"error":"not found"}""")
                val workerBefore = w.recorded.count { it.path.startsWith("/v1/") }
                val idsHitsBefore404 = s.recorded.count { it.path == "/s/v1/ids.json" }
                val fallback = moreLike.moreRaw("movie", "tt0133093")
                assertTrue(fallback.complete)
                assertTrue("404 on ids.json must not trip static cooldown", catalog.staticEnabled())
                assertEquals("404 on ids.json makes 0 Worker calls", workerBefore, w.recorded.count { it.path.startsWith("/v1/") })
                assertTrue(fallback.candidates.any { it.id == "tt1392190" })
                val idsHitsAfter404 = s.recorded.count { it.path == "/s/v1/ids.json" }
                assertEquals("ids.json fetched once on 404", idsHitsBefore404 + 1, idsHitsAfter404)
                assertFalse("10-min backoff blocks immediate refetch", catalog.ensureStaticIdMap())
                assertEquals("no refetch during backoff", idsHitsAfter404, s.recorded.count { it.path == "/s/v1/ids.json" })

                // 4. Restricted audiences (kidsSafe / maxAge / includeAdult) & About(defaultAudience=false) NEVER fetch /s/v1/ids.json
                disk.clear(); catalog.clearMemory(); tmdb.clearMemory(); moreLike.clearMemory()
                idsStatus.set(200)
                idsBody.set("""{"v":1,"m":[603,133093,76341,1392190],"t":[]}""")
                val idsBeforeRestricted = s.recorded.count { it.path == "/s/v1/ids.json" }
                moreLike.moreRaw("movie", "tt0133093", kidsSafe = true)
                moreLike.moreRaw("movie", "tt0133093", maxAge = 13)
                moreLike.moreRaw("movie", "tt0133093", includeAdult = true)
                val aboutClient = VeraAboutClient(
                    settings = settings,
                    tmdb = tmdb,
                    tvdb = VeraTvdbClient(settings = settings, diskCache = disk, clientOverride = OkHttpClient()),
                    diskCache = disk,
                    cinemetaBase = "http://127.0.0.1:${w.port}/cinemeta",
                    clientOverride = OkHttpClient(),
                    catalog = catalog,
                )
                aboutClient.about("movie", "tt0133093", defaultAudience = false)
                assertEquals("restricted audiences and About(defaultAudience=false) must never fetch ids.json", idsBeforeRestricted, s.recorded.count { it.path == "/s/v1/ids.json" })
            }
        }
    }

    @Test
    fun `static ids map respects remaining TTL across restart and refetches cleanly after 24h`() = runBlocking {
        val now = AtomicLong(1_700_000_000_000L)
        val version = AtomicInteger(1)
        val staticSrv = LocalHttpServer { _, path, _, _ ->
            if (path == "/s/v1/ids.json") {
                val imdbNum = if (version.get() == 1) 133093 else 234215
                jsonResp("""{"v":1,"m":[603,$imdbNum],"t":[]}""")
            } else jsonResp("{}", 404)
        }
        staticSrv.use { s ->
            val disk = VeraDiskCache(tmp.newFolder("ids-ttl-disk"), clock = { now.get() })
            val catalog = VeraCatalogClient(
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${s.port}",
                staticBaseUrl = "http://127.0.0.1:${s.port}",
                clientOverride = OkHttpClient(),
                clock = { now.get() },
            )
            // T0: fetch v1 from network
            assertTrue(catalog.ensureStaticIdMap())
            assertEquals("tt0133093", catalog.lookupStaticImdbId("movie", 603))
            assertEquals(1, s.recorded.count { it.path == "/s/v1/ids.json" })

            // T0 + 20h: simulate restart -> loads from disk with 4h remaining TTL (0 network calls)
            now.addAndGet(20L * 3600L * 1000L)
            catalog.clearMemory()
            assertTrue(catalog.ensureStaticIdMap())
            assertEquals("tt0133093", catalog.lookupStaticImdbId("movie", 603))
            assertEquals("restart at +20h uses disk cache", 1, s.recorded.count { it.path == "/s/v1/ids.json" })

            // T0 + 24h + 1min: past original 24h TTL -> must NOT stay stuck on stale cache; refetches v2!
            version.set(2)
            now.addAndGet(4L * 3600L * 1000L + 60_000L)
            assertNull("expired snapshot returns null before refresh", catalog.lookupStaticImdbId("movie", 603))
            assertTrue("ensureStaticIdMap refetches after 24h from original fetch", catalog.ensureStaticIdMap())
            assertEquals("tt0234215", catalog.lookupStaticImdbId("movie", 603))
            assertEquals(2, s.recorded.count { it.path == "/s/v1/ids.json" })
        }
    }

    private class StandaloneRun(val raw: VeraMoreLikeEngine.MoreRaw, val asked: List<String>, val statics: List<String>) {
        val discover: Int get() = asked.count { it.contains("/discover/") }
        val worker: Int get() = asked.count { it.startsWith("/v1/") }
    }

    private suspend fun openStandalone(
        type: String,
        imdbId: String,
        tmdbId: Int,
        detail: String,
        neighborCount: Int = 14,
        semanticCount: Int = 0,
        franchiseChecked: Boolean? = null,
        frtBody: String = "{}",
        frBody: String? = null,
        tvdbKey: String = "",
        answer: (String) -> Pair<Int, String>? = { null },
    ): StandaloneRun {
        val media = if (type == "movie") "movie" else "tv"
        val nb = (0 until neighborCount).joinToString(",") { i ->
            """{"id":"$media:${7000 + i}","media":"$media","tmdbId":${7000 + i},"imdbId":"tt00700${i.toString().padStart(2, '0')}","title":"Neighbor $i","releaseDate":"2019-01-01","posterPath":"/k$i.jpg","genreIds":[16],"score":850,"sim":800,"why":["Action"],"isAdult":false,"scores":{"tmdb":{"r":8.1,"v":1500}}}"""
        }
        val sem = (0 until semanticCount).joinToString(",") { i ->
            """{"id":"$media:${9000 + i}","media":"$media","tmdbId":${9000 + i},"imdbId":"tt00900${i.toString().padStart(2, '0')}","title":"Sem $i","releaseDate":"2020-01-01","posterPath":"/s$i.jpg","genreIds":[16],"score":850,"sim":800,"why":["Semantic"],"isAdult":false,"scores":{"tmdb":{"r":8.1,"v":1500}}}"""
        }
        val nbShard = VeraCatalogClient.shardOf("$media:$tmdbId", 12)
        val tShard = VeraCatalogClient.shardOf(imdbId, 12)
        val checkedField = when (franchiseChecked) {
            true -> ""","franchiseChecked":true"""
            false -> ""","franchiseChecked":false"""
            null -> ""
        }
        val staticSrv = LocalHttpServer { _, path, _, _ ->
            when {
                path == "/s/v1/ids.json" -> jsonResp("""{"v":1,"m":[603,133093],"t":[1399,944947]}""")
                path == "/s/v1/t/$tShard.json" -> jsonResp("""{"$imdbId":{"id":"$imdbId","catalogId":"$media:$tmdbId","media":"$media","tmdbId":$tmdbId,"imdbId":"$imdbId","isAnime":true$checkedField}}""")
                path == "/s/v1/nb/$nbShard.json" -> jsonResp("""{"$media:$tmdbId":{"id":"$imdbId","catalogId":"$media:$tmdbId","neighbors":[$nb],"semantic":[$sem]}}""")
                path.startsWith("/s/v1/frt/") -> jsonResp(frtBody)
                path.startsWith("/s/v1/fr/") && frBody != null -> jsonResp(frBody)
                else -> jsonResp("{}", 404)
            }
        }
        val detailJson = """{"id":$tmdbId,"genres":[{"id":16}],"poster_path":"/self.jpg","keywords":{"keywords":[{"id":1},{"id":2}],"results":[{"id":1},{"id":2}]},"production_companies":[{"id":11}],"networks":[{"id":21}],"credits":{"crew":[]},"recommendations":{"results":[]},"similar":{"results":[]},$detail}"""
        val otherSrv = LocalHttpServer { _, path, _, _ ->
            val special = answer(path)
            when {
                special != null -> jsonResp(special.second, special.first)
                path.startsWith("/tmdb/find/") -> jsonResp("""{"movie_results":[{"id":$tmdbId}],"tv_results":[{"id":$tmdbId}]}""")
                path.startsWith("/tmdb/$media/$tmdbId/videos") -> jsonResp("""{"results":[]}""")
                path.startsWith("/tmdb/$media/$tmdbId?") -> jsonResp(detailJson)
                path.startsWith("/tmdb/discover/") -> jsonResp("""{"total_results":0,"results":[]}""")
                path.startsWith("/tvdb/") -> jsonResp("""{"data":{"token":"tok"}}""")
                else -> jsonResp("""{"error":"unexpected $path"}""", 404)
            }
        }
        staticSrv.use { s ->
            otherSrv.use { w ->
                val settings = { PluginSettings(tmdbKey = "test-key", tvdbKey = tvdbKey, veraVectorMoreLike = semanticCount > 0) }
                val catalog = VeraCatalogClient(
                    diskCache = null,
                    baseUrl = "http://127.0.0.1:${w.port}",
                    staticBaseUrl = "http://127.0.0.1:${s.port}",
                    clientOverride = OkHttpClient(),
                )
                val tmdb = VeraTmdbClient(
                    settings = settings,
                    diskCache = null,
                    baseUrl = "http://127.0.0.1:${w.port}/tmdb",
                    clientOverride = OkHttpClient(),
                )
                val tvdb = if (tvdbKey.isNotEmpty()) {
                    VeraTvdbClient(settings = settings, diskCache = null, baseUrl = "http://127.0.0.1:${w.port}/tvdb", clientOverride = OkHttpClient())
                } else null
                val moreLike = VeraMoreLikeEngine(
                    settings = settings,
                    tmdb = tmdb,
                    franchises = VeraFranchiseResolver(
                        catalog = catalog,
                        tvdb = tvdb,
                        anilistUrl = "http://127.0.0.1:${w.port}/anilist",
                        clientOverride = OkHttpClient(),
                    ),
                    catalog = catalog,
                )
                val raw = moreLike.moreRaw(type, imdbId)
                return StandaloneRun(raw, w.recorded.map { it.path }, s.recorded.map { it.path })
            }
        }
    }

    private val soloLeveling = """"name":"Solo Leveling","original_language":"ja","first_air_date":"2024-01-07","created_by":[]"""

    @Test
    fun `decoupled C2 keeps a standalone anime series AniList collection with 0 discover and 0 Worker calls`() = runBlocking {
        val run = openStandalone("series", "tt21209876", 127532, soloLeveling) { path ->
            when {
                path == "/anilist" -> 200 to """{"data":{"Media":{"id":1,"title":{"english":"Solo Leveling"},"startDate":{"year":2024,"month":1,"day":7},"format":"TV","relations":{"edges":[{"relationType":"SUMMARY","node":{"id":2,"title":{"english":"Solo Leveling: ReAwakening"},"startDate":{"year":2024,"month":11,"day":26},"format":"MOVIE","isAdult":false}}]}}}}"""
                path.startsWith("/tmdb/search/movie") -> 200 to """{"results":[{"id":1184918,"title":"Solo Leveling: ReAwakening","release_date":"2024-11-26","poster_path":"/re.jpg"}]}"""
                path.startsWith("/tmdb/movie/1184918/external_ids") -> 200 to """{"imdb_id":"tt33428606"}"""
                else -> null
            }
        }
        assertEquals(0, run.discover)
        assertEquals(0, run.worker)
        assertEquals("the static franchise is asked once", 1, run.statics.count { it.startsWith("/s/v1/frt/") })
        assertEquals(14, run.raw.candidates.size)
        assertEquals(1, run.asked.count { it == "/anilist" })
        assertEquals("Solo Leveling Collection", run.raw.collection?.name)
        assertEquals(listOf("tt21209876", "tt33428606"), run.raw.collection?.items?.map { it.id })
        assertTrue(run.raw.complete)
    }

    @Test
    fun `decoupled C2 still asks AniList for an unchecked standalone anime movie with 0 discover calls`() = runBlocking {
        val run = openStandalone(
            "movie", "tt5311514", 372058,
            """"title":"Your Name.","original_language":"ja","release_date":"2016-08-26"""",
        ) { path -> if (path == "/anilist") 404 to """{"errors":[{"status":404}]}""" else null }
        assertEquals(0, run.discover)
        assertEquals(1, run.asked.count { it == "/anilist" })
        assertEquals(14, run.raw.candidates.size)
        assertNull(run.raw.collection)
        assertTrue(run.raw.complete)
    }

    private val toBeHeroX = """"name":"To Be Hero X","original_language":"zh","first_air_date":"2025-04-06","created_by":[{"id":77}]"""

    private fun toBeHeroCredits(id: Int) =
        """{"crew":[{"id":$id,"name":"To Be Hero","job":"Creator","first_air_date":"2016-09-29","poster_path":"/tbh.jpg","genre_ids":[16],"vote_count":40}]}"""

    @Test
    fun `decoupled C2 keeps the collection made by an earlier series of the same creator with 0 discover calls`() = runBlocking {
        val run = openStandalone("series", "tt32252772", 261343, toBeHeroX, franchiseChecked = true) { path ->
            when {
                path.startsWith("/tmdb/person/77/tv_credits") -> 200 to toBeHeroCredits(67063)
                path.startsWith("/tmdb/tv/67063/external_ids") -> 200 to """{"imdb_id":"tt6148226"}"""
                path.startsWith("/tmdb/tv/67063") -> 200 to """{"id":67063,"created_by":[{"id":77}]}"""
                else -> null
            }
        }
        assertEquals(0, run.discover)
        assertEquals(0, run.worker)
        assertEquals("even when franchiseChecked=true, creator credits still find same-creator siblings", 1, run.asked.count { it.startsWith("/tmdb/person/77/tv_credits") })
        assertEquals(14, run.raw.candidates.size)
        assertEquals(listOf("tt6148226", "tt32252772"), run.raw.collection?.items?.map { it.id })
        assertTrue(run.raw.complete)
    }

    @Test
    fun `Step 5 skips live AniList only on staticMiss plus franchiseChecked plus L2 neighbors while keeping TVDB when configured`() = runBlocking {
        // 1. Checked standalone anime series (Frieren) with no TVDB key: 0 AniList, 0 TVDB, complete=true
        val frierenNoTvdb = openStandalone(
            "series", "tt22248376", 209867,
            """"name":"Frieren","original_language":"ja","first_air_date":"2023-09-29","created_by":[]""",
            franchiseChecked = true,
            tvdbKey = "",
        )
        assertEquals(0, frierenNoTvdb.discover)
        assertEquals("checked standalone anime skips AniList", 0, frierenNoTvdb.asked.count { it == "/anilist" })
        assertEquals(0, frierenNoTvdb.asked.count { it.startsWith("/tvdb/") })
        assertEquals(14, frierenNoTvdb.raw.candidates.size)
        assertNull(frierenNoTvdb.raw.collection)
        assertTrue(frierenNoTvdb.raw.complete)

        // 2. Checked standalone anime series WITH a TVDB key: skips AniList, STILL asks TVDB (preserves unofficial TVDB fan lists!)
        val frierenWithTvdb = openStandalone(
            "series", "tt22248376", 209867,
            """"name":"Frieren","original_language":"ja","first_air_date":"2023-09-29","created_by":[]""",
            franchiseChecked = true,
            tvdbKey = "tvdb-k",
        )
        assertEquals(0, frierenWithTvdb.discover)
        assertEquals("checked standalone anime skips AniList even with TVDB key", 0, frierenWithTvdb.asked.count { it == "/anilist" })
        assertTrue("TVDB still runs when configured so unofficial fan lists are never lost", frierenWithTvdb.asked.any { it.startsWith("/tvdb/") })

        // 3. Checked standalone anime movie (no TVDB key): 0 AniList, 0 TVDB
        val yourNameChecked = openStandalone(
            "movie", "tt5311514", 372058,
            """"title":"Your Name.","original_language":"ja","release_date":"2016-08-26"""",
            franchiseChecked = true,
            tvdbKey = "",
        )
        assertEquals(0, yourNameChecked.discover)
        assertEquals(0, yourNameChecked.asked.count { it == "/anilist" })
        assertEquals(0, yourNameChecked.asked.count { it.startsWith("/tvdb/") })
        assertTrue(yourNameChecked.raw.complete)

        // 4. Semantic-only neighbors (0 L2 neighbors) MUST NOT skip live AniList even when franchiseChecked=true
        val semanticOnly = openStandalone(
            "series", "tt22248376", 209867,
            """"name":"Frieren","original_language":"ja","first_air_date":"2023-09-29","created_by":[]""",
            neighborCount = 0,
            semanticCount = 14,
            franchiseChecked = true,
        ) { path -> if (path == "/anilist") 404 to """{"errors":[{"status":404}]}""" else null }
        assertEquals("semantic-only neighbors must still run AniList", 1, semanticOnly.asked.count { it == "/anilist" })

        // 5. Unbuildable catalog franchise (frt hit whose fr entry has <2 items) MUST NOT skip live AniList
        val unbuildable = openStandalone(
            "series", "tt21209876", 127532,
            soloLeveling,
            franchiseChecked = true,
            frtBody = """{"tt21209876":"ani:broken"}""",
            frBody = """{"ani:broken":{"schemaVersion":1,"collectionId":"ani:broken","name":"Broken","items":[{"id":"tt21209876","imdbId":"tt21209876","media":"tv","tmdbId":127532,"title":"Solo Leveling"}]}}""",
        ) { path -> if (path == "/anilist") 404 to """{"errors":[{"status":404}]}""" else null }
        assertEquals("unbuildable franchise evidence must never skip live AniList", 1, unbuildable.asked.count { it == "/anilist" })
    }

    @Test
    fun `C2 spare pick external_ids failure beyond MORE_KEPT does not mark full row incomplete`() = runBlocking {
        // 18 catalog neighbors (all have imdbId) + 12 high-vote TMDB recs in ids.json (= 30 kept slots)
        // + 2 low-vote TMDB recs missing from ids.json whose /external_ids fail with 500.
        // Because all 30 kept slots succeeded, the failed spare picks beyond MORE_KEPT (30) must NOT taint complete!
        val nb = (0 until 18).joinToString(",") { i ->
            """{"id":"tv:${7000 + i}","media":"tv","tmdbId":${7000 + i},"imdbId":"tt00700${i.toString().padStart(2, '0')}","title":"Neighbor $i","releaseDate":"2019-01-01","posterPath":"/k$i.jpg","genreIds":[16],"score":850,"sim":800,"why":["Action"],"isAdult":false,"scores":{"tmdb":{"r":8.1,"v":1500}}}"""
        }
        val goodRecs = (0 until 12).map { i ->
            """{"id":${8100 + i},"name":"Good Rec $i","first_air_date":"2020-01-01","poster_path":"/g$i.jpg","genre_ids":[16],"vote_average":8.2,"vote_count":1500}"""
        }
        val spareRecs = listOf(
            """{"id":99001,"name":"Spare 1","first_air_date":"2010-01-01","poster_path":"/sp1.jpg","genre_ids":[16],"vote_average":5.1,"vote_count":60}""",
            """{"id":99002,"name":"Spare 2","first_air_date":"2010-01-01","poster_path":"/sp2.jpg","genre_ids":[16],"vote_average":5.0,"vote_count":55}""",
        )
        val idsTvPairs = (0 until 12).joinToString(",") { i -> "${8100 + i},${8100000 + i}" }
        val nbShard = VeraCatalogClient.shardOf("tv:209867", 12)
        val tShard = VeraCatalogClient.shardOf("tt22248376", 12)
        val staticSrv = LocalHttpServer { _, path, _, _ ->
            when {
                path == "/s/v1/ids.json" -> jsonResp("""{"v":1,"m":[],"t":[$idsTvPairs]}""")
                path == "/s/v1/t/$tShard.json" -> jsonResp("""{"tt22248376":{"id":"tt22248376","catalogId":"tv:209867","media":"tv","tmdbId":209867,"imdbId":"tt22248376","isAnime":true,"franchiseChecked":true}}""")
                path == "/s/v1/nb/$nbShard.json" -> jsonResp("""{"tv:209867":{"id":"tt22248376","catalogId":"tv:209867","neighbors":[$nb],"semantic":[]}}""")
                path.startsWith("/s/v1/frt/") -> jsonResp("{}")
                else -> jsonResp("{}", 404)
            }
        }
        val detailJson = """{"id":209867,"name":"Frieren","original_language":"ja","first_air_date":"2023-09-29","genres":[{"id":16}],"poster_path":"/self.jpg","keywords":{"results":[]},"production_companies":[],"networks":[],"credits":{"crew":[]},"created_by":[],"recommendations":{"results":[${(goodRecs + spareRecs).joinToString(",")}]},"similar":{"results":[]}}"""
        val otherSrv = LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/tmdb/find/") -> jsonResp("""{"movie_results":[],"tv_results":[{"id":209867}]}""")
                path.startsWith("/tmdb/tv/209867/videos") -> jsonResp("""{"results":[]}""")
                path.startsWith("/tmdb/tv/209867?") -> jsonResp(detailJson)
                path.contains("/99001/external_ids") || path.contains("/99002/external_ids") -> jsonResp("{}", 500)
                else -> jsonResp("{}", 404)
            }
        }
        staticSrv.use { s ->
            otherSrv.use { w ->
                val settings = { PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = false) }
                val catalog = VeraCatalogClient(null, "http://127.0.0.1:${w.port}", staticBaseUrl = "http://127.0.0.1:${s.port}", clientOverride = OkHttpClient())
                val tmdb = VeraTmdbClient(settings, null, baseUrl = "http://127.0.0.1:${w.port}/tmdb", clientOverride = OkHttpClient())
                val moreLike = VeraMoreLikeEngine(
                    settings = settings,
                    tmdb = tmdb,
                    franchises = VeraFranchiseResolver(catalog = catalog, anilistUrl = "http://127.0.0.1:${w.port}/anilist", clientOverride = OkHttpClient()),
                    catalog = catalog,
                )
                val raw = moreLike.moreRaw("series", "tt22248376")
                assertEquals(30, raw.candidates.size)
                assertTrue("spare external_ids must have been attempted", w.recorded.any { it.path.contains("/99001/external_ids") })
                assertTrue("failed spare picks beyond MORE_KEPT=30 must not mark full C2 row incomplete", raw.complete)
            }
        }
    }

    @Test
    fun `decoupled C2 never counts as complete when the live collection lookup failed`() = runBlocking {
        val anilistDown = openStandalone("series", "tt21209876", 127532, soloLeveling) { path ->
            if (path == "/anilist") 500 to "{}" else null
        }
        assertEquals(0, anilistDown.discover)
        assertEquals("the picks are still shown", 14, anilistDown.raw.candidates.size)
        assertFalse(anilistDown.raw.complete)

        val creditsDown = openStandalone("series", "tt32252772", 261343, toBeHeroX) { path ->
            if (path.startsWith("/tmdb/person/")) 500 to "{}" else null
        }
        assertEquals(0, creditsDown.discover)
        assertEquals(14, creditsDown.raw.candidates.size)
        assertFalse("creators that couldn't be read may hide a sibling", creditsDown.raw.complete)
    }

    @Test
    fun `decoupled C2 with too few picks beside the collection asks discover and nothing twice`() = runBlocking {
        val run = openStandalone("series", "tt32252772", 261343, toBeHeroX, neighborCount = 12) { path ->
            when {
                path.startsWith("/tmdb/person/77/tv_credits") -> 200 to toBeHeroCredits(7000)
                path.startsWith("/tmdb/tv/7000/external_ids") -> 200 to """{"imdb_id":"tt0070000"}"""
                path.startsWith("/tmdb/tv/7000") -> 200 to """{"id":7000,"created_by":[{"id":77}]}"""
                else -> null
            }
        }
        assertTrue(run.discover > 0)
        assertEquals("the creators' credits are reused", 1, run.asked.count { it.startsWith("/tmdb/person/77/tv_credits") })
        assertEquals("the neighbors are reused", 1, run.statics.count { it.startsWith("/s/v1/nb/") })
        assertEquals(listOf("tt0070000", "tt32252772"), run.raw.collection?.items?.map { it.id })
        assertEquals(11, run.raw.candidates.size)
        assertFalse(run.raw.candidates.any { it.id == "tt0070000" })
        assertTrue(run.raw.complete)
    }

    @Test
    fun `decoupled C2 with hanging external_ids and under-12 catalog neighbors preserves resolved collection`() = runBlocking {
        val nb = (0 until 10).joinToString(",") { i ->
            """{"id":"tv:${7000 + i}","media":"tv","tmdbId":${7000 + i},"imdbId":"tt00700${i.toString().padStart(2, '0')}","title":"Neighbor $i","releaseDate":"2019-01-01","posterPath":"/k$i.jpg","genreIds":[16],"score":850,"sim":800,"why":["Action"],"isAdult":false,"scores":{"tmdb":{"r":8.1,"v":1500}}}"""
        }
        val recs = (0 until 4).joinToString(",") { i ->
            """{"id":${8100 + i},"name":"Rec $i","first_air_date":"2021-01-01","poster_path":"/r$i.jpg","genre_ids":[16],"vote_average":8.0,"vote_count":1000}"""
        }
        val nbShard = VeraCatalogClient.shardOf("tv:127532", 12)
        val staticSrv = LocalHttpServer { _, path, _, _ ->
            when {
                path == "/s/v1/ids.json" -> jsonResp("""{"v":1,"m":[],"t":[]}""")
                path == "/s/v1/nb/$nbShard.json" -> jsonResp("""{"tv:127532":{"id":"tt21209876","catalogId":"tv:127532","neighbors":[$nb],"semantic":[]}}""")
                path.startsWith("/s/v1/frt/") -> jsonResp("{}")
                else -> jsonResp("{}", 404)
            }
        }
        val detailJson = """{"id":127532,"name":"Solo Leveling","original_language":"ja","first_air_date":"2024-01-07","genres":[{"id":16}],"poster_path":"/self.jpg","keywords":{"results":[{"id":1}]},"production_companies":[{"id":11}],"networks":[{"id":21}],"credits":{"crew":[]},"created_by":[],"recommendations":{"results":[$recs]},"similar":{"results":[]}}"""
        val otherSrv = LocalHttpServer { _, path, _, _ ->
            when {
                path == "/anilist" -> jsonResp(
                    """{"data":{"Media":{"id":1,"title":{"english":"Solo Leveling"},"startDate":{"year":2024,"month":1,"day":7},"relations":{"edges":[{"relationType":"SUMMARY","node":{"id":2,"format":"MOVIE","isAdult":false,"title":{"english":"Solo Leveling -ReAwakening-"},"startDate":{"year":2024,"month":11,"day":26}}}]}}}}""",
                )
                path.startsWith("/tmdb/search/movie") -> jsonResp("""{"results":[{"id":1357633,"title":"Solo Leveling -ReAwakening-","release_date":"2024-11-26","poster_path":"/rw.jpg"}]}""")
                path.startsWith("/tmdb/movie/1357633/external_ids") -> jsonResp("""{"imdb_id":"tt33428606"}""")
                path.startsWith("/tmdb/tv/810") && path.contains("/external_ids") -> {
                    Thread.sleep(7_000)
                    jsonResp("""{"imdb_id":"tt9999999"}""")
                }
                path.startsWith("/tmdb/find/") -> jsonResp("""{"movie_results":[],"tv_results":[{"id":127532}]}""")
                path.startsWith("/tmdb/tv/127532/videos") -> jsonResp("""{"results":[{"site":"YouTube","key":"abc123","name":"Trailer","type":"Trailer","official":true}]}""")
                path.startsWith("/tmdb/tv/127532?") -> jsonResp(detailJson)
                path.startsWith("/tmdb/discover/") -> {
                    Thread.sleep(7_000)
                    jsonResp("""{"total_results":0,"results":[]}""")
                }
                else -> jsonResp("{}", 404)
            }
        }
        staticSrv.use { s ->
            otherSrv.use { w ->
                val settings = { PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = false) }
                val catalog = VeraCatalogClient(null, "http://127.0.0.1:${w.port}", staticBaseUrl = "http://127.0.0.1:${s.port}", clientOverride = OkHttpClient())
                val tmdb = VeraTmdbClient(settings, null, baseUrl = "http://127.0.0.1:${w.port}/tmdb", clientOverride = OkHttpClient())
                val moreLike = VeraMoreLikeEngine(
                    settings = settings,
                    tmdb = tmdb,
                    franchises = VeraFranchiseResolver(catalog = catalog, anilistUrl = "http://127.0.0.1:${w.port}/anilist", clientOverride = OkHttpClient()),
                    catalog = catalog,
                    moreDeadlineMs = 6_500L,
                )
                val t0 = System.currentTimeMillis()
                val raw = moreLike.moreRaw("series", "tt21209876")
                val elapsed = System.currentTimeMillis() - t0
                assertTrue("must finish before 6.5s outer timeout (took ${elapsed}ms)", elapsed < 6_400L)
                assertNotNull("resolved AniList collection must survive hanging /external_ids", raw.collection)
                assertEquals(listOf("tt21209876", "tt33428606"), raw.collection!!.items.map { it.id })
                assertTrue("should keep at least the 10 catalog picks", raw.candidates.size >= 10)
                assertEquals(1, raw.videos.size)
                assertFalse("hanging /external_ids must mark answer incomplete", raw.complete)
            }
        }
    }

    @Test
    fun `catalog collection survives c2EarlyFallback even when details plus ID wait leave under 5s budget`() = runBlocking {
        val nb = (0 until 10).joinToString(",") { i ->
            """{"id":"tv:${7200 + i}","media":"tv","tmdbId":${7200 + i},"imdbId":"tt00720${i.toString().padStart(2, '0')}","title":"Neighbor $i","releaseDate":"2019-01-01","posterPath":"/k$i.jpg","genreIds":[16],"score":850,"sim":800,"why":["Action"],"isAdult":false,"scores":{"tmdb":{"r":8.1,"v":1500}}}"""
        }
        val recs = (0 until 4).joinToString(",") { i ->
            """{"id":${8200 + i},"name":"Rec $i","first_air_date":"2021-01-01","poster_path":"/r$i.jpg","genre_ids":[16],"vote_average":8.0,"vote_count":1000}"""
        }
        val nbShard = VeraCatalogClient.shardOf("tv:1429", 12)
        val frtShard = VeraCatalogClient.shardOf("tt2560140", 10)
        val frShard = VeraCatalogClient.shardOf("ani:tt2560140", 10)
        val staticSrv = LocalHttpServer { _, path, _, _ ->
            when {
                path == "/s/v1/ids.json" -> jsonResp("""{"v":1,"m":[],"t":[]}""")
                path == "/s/v1/nb/$nbShard.json" -> jsonResp("""{"tv:1429":{"id":"tt2560140","catalogId":"tv:1429","neighbors":[$nb],"semantic":[]}}""")
                path == "/s/v1/frt/$frtShard.json" -> jsonResp("""{"tt2560140":"ani:tt2560140"}""")
                path == "/s/v1/fr/$frShard.json" -> jsonResp(
                    """{"ani:tt2560140":{"schemaVersion":1,"collectionId":"ani:tt2560140","name":"Attack on Titan Collection","items":[{"id":"tt2560140","imdbId":"tt2560140","media":"tv","tmdbId":1429,"title":"Attack on Titan","releaseDate":"2013-04-07","posterPath":"/aot.jpg"},{"id":"tt33175825","imdbId":"tt33175825","media":"movie","tmdbId":1299652,"title":"Attack on Titan: The Last Attack","releaseDate":"2024-11-08","posterPath":"/la.jpg"}]}}""",
                )
                else -> jsonResp("{}", 404)
            }
        }
        val detailJson = """{"id":1429,"name":"Attack on Titan","original_language":"ja","first_air_date":"2013-04-07","genres":[{"id":16}],"poster_path":"/self.jpg","keywords":{"results":[{"id":1}]},"production_companies":[{"id":11}],"networks":[{"id":21}],"credits":{"crew":[]},"created_by":[],"recommendations":{"results":[$recs]},"similar":{"results":[]}}"""
        val otherSrv = LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/tmdb/find/") -> jsonResp("""{"movie_results":[],"tv_results":[{"id":1429}]}""")
                path.startsWith("/tmdb/tv/1429/videos") -> {
                    Thread.sleep(7_000)
                    jsonResp("""{"results":[]}""")
                }
                path.startsWith("/tmdb/tv/1429?") -> {
                    Thread.sleep(1_200)
                    jsonResp(detailJson)
                }
                path.startsWith("/tmdb/tv/820") && path.contains("/external_ids") -> {
                    Thread.sleep(7_000)
                    jsonResp("""{"imdb_id":"tt9999999"}""")
                }
                path.startsWith("/tmdb/discover/") -> jsonResp("""{"total_results":0,"results":[]}""")
                else -> jsonResp("{}", 404)
            }
        }
        staticSrv.use { s ->
            otherSrv.use { w ->
                val settings = { PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = false) }
                val catalog = VeraCatalogClient(null, "http://127.0.0.1:${w.port}", staticBaseUrl = "http://127.0.0.1:${s.port}", clientOverride = OkHttpClient())
                val tmdb = VeraTmdbClient(settings, null, baseUrl = "http://127.0.0.1:${w.port}/tmdb", clientOverride = OkHttpClient())
                val moreLike = VeraMoreLikeEngine(
                    settings = settings,
                    tmdb = tmdb,
                    franchises = VeraFranchiseResolver(catalog = catalog, clientOverride = OkHttpClient()),
                    catalog = catalog,
                    moreDeadlineMs = 6_000L,
                )
                val raw = moreLike.moreRaw("series", "tt2560140")
                assertNotNull("already-resolved static catalog collection must survive c2EarlyFallback under tight budget", raw.collection)
                assertEquals("Attack on Titan Collection", raw.collection!!.name)
                assertEquals(listOf("tt2560140", "tt33175825"), raw.collection!!.items.map { it.id })
                assertTrue("should preserve the 10 catalog picks", raw.candidates.size >= 10)
                assertFalse(raw.complete)
            }
        }
    }

    @Test
    fun `moreRaw separates semantic cache key and persists complete results to 7-day disk cache with stale-day refresh`() = runBlocking {
        val nb = (0 until 12).joinToString(",") { i ->
            """{"id":"tv:${7300 + i}","media":"tv","tmdbId":${7300 + i},"imdbId":"tt00730${i.toString().padStart(2, '0')}","title":"L2 Show $i","releaseDate":"2020-01-01","posterPath":"/l2_$i.jpg","genreIds":[16],"score":${880 - i * 5},"sim":800,"why":["Action"],"isAdult":false,"scores":{"tmdb":{"r":8.0,"v":1200}}}"""
        }
        val sem = """{"id":"tv:7999","media":"tv","tmdbId":7999,"imdbId":"tt0079999","title":"Semantic Pick","releaseDate":"2023-01-01","posterPath":"/sem.jpg","genreIds":[16],"score":920,"sim":960,"why":["Semantic"],"isAdult":false,"scores":{"tmdb":{"r":8.7,"v":2500}}}"""
        val nbShard = VeraCatalogClient.shardOf("tv:127532", 12)
        val frtShard = VeraCatalogClient.shardOf("tt21209876", 10)
        val frShard = VeraCatalogClient.shardOf("ani:tt21209876", 10)
        var staticHits = 0
        var tmdbHits = 0
        var failBackend = false
        var refreshedCandidate = false
        val staticSrv = LocalHttpServer { _, path, _, _ ->
            staticHits++
            if (failBackend) return@LocalHttpServer jsonResp("{}", 503)
            val extra = if (refreshedCandidate) {
                """,{"id":"tv:7888","media":"tv","tmdbId":7888,"imdbId":"tt0078888","title":"Fresh Pick","releaseDate":"2026-06-16","posterPath":"/fresh.jpg","genreIds":[16],"score":950,"sim":950,"why":["Action"],"isAdult":false,"scores":{"tmdb":{"r":8.9,"v":3000}}}"""
            } else ""
            when {
                path == "/s/v1/ids.json" -> jsonResp("""{"v":1,"m":[],"t":[]}""")
                path == "/s/v1/nb/$nbShard.json" -> jsonResp("""{"tv:127532":{"id":"tt21209876","catalogId":"tv:127532","neighbors":[$nb$extra],"semantic":[$sem]}}""")
                path == "/s/v1/frt/$frtShard.json" -> jsonResp("""{"tt21209876":"ani:tt21209876"}""")
                path == "/s/v1/fr/$frShard.json" -> jsonResp(
                    """{"ani:tt21209876":{"schemaVersion":1,"collectionId":"ani:tt21209876","name":"Solo Leveling Collection","items":[{"id":"tt21209876","imdbId":"tt21209876","media":"tv","tmdbId":127532,"title":"Solo Leveling","releaseDate":"2024-01-07","posterPath":"/sl.jpg"},{"id":"tt33428606","imdbId":"tt33428606","media":"movie","tmdbId":1357633,"title":"ReAwakening","releaseDate":"2026-06-15","posterPath":"/rw.jpg"}]}}""",
                )
                else -> jsonResp("{}", 404)
            }
        }
        val otherSrv = LocalHttpServer { _, path, _, _ ->
            tmdbHits++
            if (failBackend) return@LocalHttpServer jsonResp("{}", 503)
            when {
                path.startsWith("/tmdb/find/") -> jsonResp("""{"movie_results":[],"tv_results":[{"id":127532}]}""")
                path.startsWith("/tmdb/tv/127532/videos") -> jsonResp("""{"results":[{"site":"YouTube","key":"trailer01","name":"Trailer","type":"Trailer","official":true}]}""")
                path.startsWith("/tmdb/tv/127532") -> jsonResp(
                    """{"id":127532,"name":"Solo Leveling","original_language":"ja","first_air_date":"2024-01-07","genres":[{"id":16}],"poster_path":"/self.jpg","keywords":{"results":[]},"production_companies":[],"networks":[],"credits":{"crew":[]},"created_by":[],"recommendations":{"results":[]},"similar":{"results":[]}}""",
                )
                else -> jsonResp("{}", 404)
            }
        }
        val day1Ms = 1781438400000L
        val clockMs = AtomicLong(day1Ms)
        var semanticOn = false
        staticSrv.use { s ->
            otherSrv.use { w ->
                val disk = VeraDiskCache(tmp.newFolder("more-saved-disk"), clock = clockMs::get)
                val settings = { PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = semanticOn) }
                fun makeEngine(): VeraMoreLikeEngine {
                    val catalog = VeraCatalogClient(disk, "http://127.0.0.1:${w.port}", staticBaseUrl = "http://127.0.0.1:${s.port}", clientOverride = OkHttpClient(), clock = clockMs::get)
                    val tmdb = VeraTmdbClient(settings, disk, baseUrl = "http://127.0.0.1:${w.port}/tmdb", clientOverride = OkHttpClient(), clock = clockMs::get)
                    return VeraMoreLikeEngine(
                        settings = settings,
                        tmdb = tmdb,
                        franchises = VeraFranchiseResolver(catalog = catalog, clientOverride = OkHttpClient()),
                        catalog = catalog,
                        clock = clockMs::get,
                        diskCache = disk,
                    )
                }

                val eng1 = makeEngine()
                val off = eng1.moreRaw("series", "tt21209876")
                assertTrue(off.complete)
                assertFalse("semantic pick must not appear when veraVectorMoreLike is false", off.candidates.any { it.id == "tt0079999" })
                assertTrue("2026-06-15 is upcoming on 2026-06-14", off.collection!!.items.last().upcoming)

                semanticOn = true
                val on = eng1.moreRaw("series", "tt21209876")
                assertTrue(on.complete)
                assertTrue("semantic pick must appear after flipping veraVectorMoreLike true", on.candidates.any { it.id == "tt0079999" })

                val beforeStatic = staticHits
                val beforeTmdb = tmdbHits
                val eng2 = makeEngine()
                val restarted = eng2.moreRaw("series", "tt21209876")
                assertEquals(beforeStatic, staticHits)
                assertEquals(beforeTmdb, tmdbHits)
                assertTrue(restarted.candidates.any { it.id == "tt0079999" })
                assertEquals("Solo Leveling Collection", restarted.collection?.name)
                assertEquals(1, restarted.videos.size)

                clockMs.set(day1Ms + 2L * 86_400_000L)
                failBackend = true
                val eng3 = makeEngine()
                val staleDay = eng3.moreRaw("series", "tt21209876")
                assertFalse("2026-06-15 is no longer upcoming on 2026-06-16", staleDay.collection!!.items.last().upcoming)
                delay(200)

                clockMs.set(day1Ms + 2L * 86_400_000L + 5L * 60_000L)
                val hitsBeforeWithinWindow = tmdbHits
                val staticBeforeWithinWindow = staticHits
                val stillStale = eng3.moreRaw("series", "tt21209876")
                assertEquals(hitsBeforeWithinWindow, tmdbHits)
                assertEquals(staticBeforeWithinWindow, staticHits)
                assertFalse(stillStale.candidates.any { it.id == "tt0078888" })

                failBackend = false
                refreshedCandidate = true
                clockMs.set(day1Ms + 2L * 86_400_000L + 11L * 60_000L)
                val triggerRetry = eng3.moreRaw("series", "tt21209876")
                assertEquals("Solo Leveling Collection", triggerRetry.collection?.name)
                var gotFresh = false
                for (attempt in 0 until 30) {
                    delay(100)
                    if (eng3.moreRaw("series", "tt21209876").candidates.any { it.id == "tt0078888" }) {
                        gotFresh = true
                        break
                    }
                }
                assertTrue("stale-day retry after 10m must fetch and cache the refreshed list", gotFresh)

                val beforeFinalTmdb = tmdbHits
                val eng4 = makeEngine()
                val persistedFresh = eng4.moreRaw("series", "tt21209876")
                assertEquals(beforeFinalTmdb, tmdbHits)
                assertTrue("refreshed list must be persisted to disk", persistedFresh.candidates.any { it.id == "tt0078888" })

                // Unwritable diskCache (regular file) passed to catalog, tmdb, AND moreLike must never drop a ready answer.
                val badFile = java.io.File(tmp.newFolder("unwritable-more-parent"), "not-a-dir").apply { writeText("x") }
                val badDisk = VeraDiskCache(badFile, clock = clockMs::get)
                val catBad = VeraCatalogClient(badDisk, "http://127.0.0.1:${w.port}", staticBaseUrl = "http://127.0.0.1:${s.port}", clientOverride = OkHttpClient(), clock = clockMs::get)
                val tmdbBad = VeraTmdbClient(settings, badDisk, baseUrl = "http://127.0.0.1:${w.port}/tmdb", clientOverride = OkHttpClient(), clock = clockMs::get)
                val engBad = VeraMoreLikeEngine(
                    settings = settings,
                    tmdb = tmdbBad,
                    franchises = VeraFranchiseResolver(catalog = catBad, clientOverride = OkHttpClient()),
                    catalog = catBad,
                    clock = clockMs::get,
                    diskCache = badDisk,
                )
                val survived = engBad.moreRaw("series", "tt21209876")
                assertTrue("unwritable diskCache across catalog+tmdb+moreLike must not drop ready MoreRaw", survived.complete)
                assertTrue(survived.candidates.any { it.id == "tt0078888" })
            }
        }
    }
}
