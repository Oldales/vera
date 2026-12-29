package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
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
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class VeraTmdbAndAboutTest {

    @Rule
    @JvmField
    val tmp = TemporaryFolder()

    private data class RecordedHttp(
        val method: String,
        val path: String,
        val headers: Map<String, String>,
        val body: String,
    )

    private class LocalHttpServer(
        private val handler: (method: String, path: String, headers: Map<String, String>, body: String, count: Int) -> Triple<Int, Map<String, String>, ByteArray>,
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
                            if (idx > 0) {
                                headers[line.substring(0, idx).trim().lowercase(Locale.US)] = line.substring(idx + 1).trim()
                            }
                        }
                        val contentLength = headers["content-length"]?.toIntOrNull()?.coerceAtLeast(0) ?: 0
                        val reqBytes = ByteArray(contentLength)
                        var readTotal = 0
                        while (readTotal < contentLength) {
                            val n = inp.read(reqBytes, readTotal, contentLength - readTotal)
                            if (n <= 0) break
                            readTotal += n
                        }
                        val reqBody = String(reqBytes, 0, readTotal, Charsets.UTF_8)
                        recorded.add(RecordedHttp(method, path, headers, reqBody))
                        val (code, respHeaders, respBytes) = handler(method, path, headers, reqBody, counter.incrementAndGet())
                        val head = buildString {
                            append("HTTP/1.1 ").append(code).append(" OK\r\n")
                            for ((k, v) in respHeaders) {
                                append(k).append(": ").append(v).append("\r\n")
                            }
                            if (!respHeaders.keys.any { it.equals("Content-Length", ignoreCase = true) }) {
                                append("Content-Length: ").append(respBytes.size).append("\r\n")
                            }
                            append("Connection: close\r\n\r\n")
                        }
                        val out = client.getOutputStream()
                        out.write(head.toByteArray(Charsets.UTF_8))
                        if (!method.equals("HEAD", ignoreCase = true) && respBytes.isNotEmpty()) {
                            out.write(respBytes)
                        }
                        out.flush()
                    } catch (_: Throwable) {
                    } finally {
                        runCatching { client.close() }
                    }
                }, "vera-tmdb-test-conn").apply { isDaemon = true }.start()
            }
        }, "vera-tmdb-test-srv").apply { isDaemon = true }

        init { thread.start() }

        override fun close() {
            runCatching { socket.close() }
            thread.join(1000)
        }
    }

    private fun jsonResp(code: Int, json: String): Triple<Int, Map<String, String>, ByteArray> =
        Triple(code, mapOf("Content-Type" to "application/json"), json.toByteArray(Charsets.UTF_8))

    private fun freshHttp(): OkHttpClient = OkHttpClient()

    // -------------------------------------------------------------------------
    // VeraTmdbClient tests
    // -------------------------------------------------------------------------

    @Test
    fun tmdbAuthSwitchesBetweenBearerJwtAndApiKeyAndEmptyKeyShortCircuits() = runBlocking {
        LocalHttpServer { _, _, _, _, _ ->
            jsonResp(200, """{"movie_results":[{"id":603,"poster_path":"/matrix.jpg"}],"tv_results":[]}""")
        }.use { srv ->
            val currentSettings = AtomicReference(PluginSettings(tmdbKey = ""))
            val tmdb = VeraTmdbClient(
                settings = { currentSettings.get() },
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )

            // Empty key short-circuits with zero network traffic
            assertNull(tmdb.findByImdb("tt0133093"))
            assertTrue(tmdb.logos("movie", "tt0133093").isEmpty())
            assertNull(tmdb.logosOrNull("movie", "tt0133093"))
            assertNull(tmdb.personInfo(1, "Nolan"))
            assertNull(tmdb.brandInfo("network", 1, "HBO"))
            assertTrue(tmdb.searchShortcuts("nolan").isEmpty())
            assertNull(tmdb.posterUrl("movie", "tt0133093"))
            assertNull(tmdb.detailForAbout("movie", 603))
            assertNull(tmdb.contentAge("movie", "tt0133093"))
            val moreLike = VeraMoreLikeEngine(
                settings = { currentSettings.get() },
                tmdb = tmdb,
                franchises = VeraFranchiseResolver(),
            )
            val emptyEnrich = tmdb.enrichSearch(listOf("movie" to "tt0133093")) {}
            assertEquals(VeraTmdbClient.EnrichSummary(tmdb = false, failed = 0, total = 0), emptyEnrich)
            val emptyMore = moreLike.moreRaw("movie", "tt0133093")
            assertFalse(emptyMore.tmdb)
            assertEquals(0, srv.recorded.size)

            // v3 API key -> ?api_key=... and NO Authorization header
            currentSettings.set(PluginSettings(tmdbKey = "v3_secret+key"))
            val v3Hit = tmdb.findByImdb("tt0133093")
            assertNotNull(v3Hit)
            assertEquals(1, srv.recorded.size)
            assertEquals("/3/find/tt0133093?external_source=imdb_id&api_key=v3_secret%2Bkey", srv.recorded[0].path)
            assertNull(srv.recorded[0].headers["authorization"])

            // Bearer JWT (contains '.') -> Authorization: Bearer ... and NO api_key param
            currentSettings.set(PluginSettings(tmdbKey = "eyJhbGci.eyJzdWIi.sig123"))
            val jwtHit = tmdb.findByImdb("tt0133093")
            assertNotNull(jwtHit)
            assertEquals(2, srv.recorded.size)
            assertEquals("/3/find/tt0133093?external_source=imdb_id", srv.recorded[1].path)
            assertEquals("Bearer eyJhbGci.eyJzdWIi.sig123", srv.recorded[1].headers["authorization"])
        }
    }

    @Test
    fun tmdbFindByImdbCoalescesRetriesAfterFailureAndInvalidatesOnKeyChange() = runBlocking {
        val findCalls = AtomicInteger(0)
        val failNext = AtomicReference(true)
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/3/find/tt0133093") -> {
                    val n = findCalls.incrementAndGet()
                    Thread.sleep(60L)
                    jsonResp(200, """{"movie_results":[{"id":603,"call":$n}],"tv_results":[]}""")
                }
                path.startsWith("/3/find/tt9999999") -> {
                    if (failNext.get()) jsonResp(503, """{"status_message":"unavailable"}""")
                    else jsonResp(200, """{"movie_results":[{"id":777}],"tv_results":[]}""")
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = AtomicReference(PluginSettings(tmdbKey = "key_one"))
            val tmdb = VeraTmdbClient(
                settings = { settings.get() },
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                clientOverride = freshHttp(),
            )

            // 8 concurrent lookups coalesce to 1 HTTP request
            val results = (1..8).map { async { tmdb.findByImdb("tt0133093") } }.awaitAll()
            assertEquals(1, findCalls.get())
            assertTrue(results.all { it?.optJSONArray("movie_results")?.optJSONObject(0)?.optInt("id") == 603 })

            // Cached hit does not call server again
            assertNotNull(tmdb.findByImdb("tt0133093"))
            assertEquals(1, findCalls.get())

            // Failed 503 response is NOT cached, so retry succeeds
            assertNull(tmdb.findByImdb("tt9999999"))
            failNext.set(false)
            val retried = tmdb.findByImdb("tt9999999")
            assertEquals(777, retried?.optJSONArray("movie_results")?.optJSONObject(0)?.optInt("id"))

            // Key change clears all memory caches -> hits server again
            settings.set(PluginSettings(tmdbKey = "key_two"))
            assertNotNull(tmdb.findByImdb("tt0133093"))
            assertEquals(2, findCalls.get())

            // clearMemory() also clears cache
            tmdb.clearMemory()
            assertNotNull(tmdb.findByImdb("tt0133093"))
            assertEquals(3, findCalls.get())

            // Also verify Bearer OkHttp shared cache isolation across key change when clientOverride = null
            val apiDir = tmp.newFolder("tmdb_okhttp_cache")
            VeraHttp.initApiCacheDir(apiDir)
            val tmdbShared = VeraTmdbClient(
                settings = { settings.get() },
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                clientOverride = null,
            )
            settings.set(PluginSettings(tmdbKey = "eyJ.tok.one"))
            assertNotNull(tmdbShared.findByImdb("tt0133093"))
            assertEquals(4, findCalls.get())
            settings.set(PluginSettings(tmdbKey = "eyJ.tok.two"))
            assertNotNull(tmdbShared.findByImdb("tt0133093"))
            assertEquals(5, findCalls.get())
        }
    }

    @Test
    fun tmdbLogosFiltersPngPrefersEnglishSortsByVoteAndSlicesSix() = runBlocking {
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/3/find/tt0903747") -> jsonResp(
                    200,
                    """{"tv_results":[{"id":1396,"poster_path":"/bb.jpg"}],"movie_results":[]}""",
                )
                path.startsWith("/3/find/tt0000001") -> jsonResp(200, """{"tv_results":[],"movie_results":[{"id":7}]}""")
                path.startsWith("/3/movie/7/images") -> jsonResp(200, """{"logos":[]}""")
                path.startsWith("/3/find/tt0000002") -> jsonResp(503, "{}")
                path.startsWith("/3/tv/1396/images") -> jsonResp(
                    200,
                    """{
                      "logos":[
                        {"file_path":"/logo_null_top.png","iso_639_1":null,"vote_average":9.9},
                        {"file_path":"/logo_svg.svg","iso_639_1":"en","vote_average":10.0},
                        {"file_path":"/logo_jpg.jpg","iso_639_1":"en","vote_average":10.0},
                        {"file_path":"/en_1.png","iso_639_1":"en","vote_average":5.2},
                        {"file_path":"/en_2.png","iso_639_1":"en","vote_average":8.5},
                        {"file_path":"/en_3.png","iso_639_1":"en","vote_average":7.1},
                        {"file_path":"/en_4.png","iso_639_1":"en","vote_average":6.0},
                        {"file_path":"/en_5.png","iso_639_1":"en","vote_average":4.0},
                        {"file_path":"/en_6.png","iso_639_1":"en","vote_average":3.0},
                        {"file_path":"/en_7.png","iso_639_1":"en","vote_average":1.0}
                      ]
                    }""",
                )
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val tmdb = VeraTmdbClient(
                settings = { PluginSettings(tmdbKey = "k") },
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            assertTrue(tmdb.logos("series", "kitsu:12").isEmpty())
            // none on TMDB is an answer, a failed lookup isn't
            assertEquals(emptyList<String>(), tmdb.logosOrNull("movie", "tt0000001"))
            assertNull(tmdb.logosOrNull("movie", "tt0000002"))
            assertTrue(tmdb.logos("movie", "tt0000002").isEmpty())
            val logos = tmdb.logos("series", "tt0903747")
            assertEquals(
                listOf(
                    "https://img.test/t/p/w500/en_2.png",
                    "https://img.test/t/p/w500/en_3.png",
                    "https://img.test/t/p/w500/en_4.png",
                    "https://img.test/t/p/w500/en_1.png",
                    "https://img.test/t/p/w500/en_5.png",
                    "https://img.test/t/p/w500/en_6.png",
                ),
                logos,
            )

            // pickFindHit prefers tv for series and movie for movie, falling back to other
            val mixed = JSONObject("""{"movie_results":[{"id":1}],"tv_results":[{"id":2}]}""")
            val movieOnly = JSONObject("""{"movie_results":[{"id":3}],"tv_results":[]}""")
            assertEquals("tv" to 2, tmdb.pickFindHit(mixed, preferSeries = true)?.let { it.first to it.second.getInt("id") })
            assertEquals("movie" to 1, tmdb.pickFindHit(mixed, preferSeries = false)?.let { it.first to it.second.getInt("id") })
            assertEquals("movie" to 3, tmdb.pickFindHit(movieOnly, preferSeries = true)?.let { it.first to it.second.getInt("id") })
        }
    }

    @Test
    fun tmdbEnrichSearchSplitsTvGenresDetectsAnimeRespectsVoteThresholdAndCountsFailures() = runBlocking {
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/3/genre/movie/list") -> jsonResp(
                    200,
                    """{"genres":[{"id":16,"name":"Animation"},{"id":18,"name":"Drama"},{"id":28,"name":"Action"}]}""",
                )
                path.startsWith("/3/genre/tv/list") -> jsonResp(
                    200,
                    """{"genres":[{"id":10759,"name":"Action & Adventure"},{"id":10765,"name":"Sci-Fi & Fantasy"},{"id":10768,"name":"War & Politics"}]}""",
                )
                path.startsWith("/3/find/tt1000001") -> jsonResp(
                    200,
                    """{"tv_results":[{"id":10,"genre_ids":[16,10759,10765,10768],"original_language":"ja","vote_count":9,"vote_average":9.2,"popularity":44.5}],"movie_results":[]}""",
                )
                path.startsWith("/3/find/tt1000002") -> jsonResp(
                    200,
                    """{"movie_results":[{"id":20,"genre_ids":[16,18],"original_language":"en","vote_count":10,"vote_average":8.36,"popularity":88.1}],"tv_results":[]}""",
                )
                path.startsWith("/3/find/tt1000003") -> jsonResp(200, """{"movie_results":[],"tv_results":[]}""")
                path.startsWith("/3/find/tt1000004") -> jsonResp(500, """{"status_message":"err"}""")
                path.startsWith("/3/find/tt1000005") -> {
                    Thread.sleep(300L)
                    jsonResp(200, """{"movie_results":[{"id":50,"genre_ids":[28],"vote_count":100,"vote_average":7.0,"popularity":10.0}],"tv_results":[]}""")
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val tmdb = VeraTmdbClient(
                settings = { PluginSettings(tmdbKey = "k") },
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                clientOverride = freshHttp(),
            )
            val collected = LinkedHashMap<String, JSONObject?>()
            val summary = tmdb.enrichSearch(
                listOf(
                    "series" to "tt1000001",
                    "movie" to "tt1000002",
                    "movie" to "tt1000003",
                    "movie" to "tt1000004",
                    "series" to "kitsu:99",
                ),
            ) { batch ->
                collected.putAll(batch)
            }
            assertEquals(VeraTmdbClient.EnrichSummary(tmdb = true, failed = 1, total = 4), summary)
            assertTrue(collected.containsKey("tt1000003"))
            assertNull(collected["tt1000003"])
            assertFalse(collected.containsKey("tt1000004"))
            assertFalse(collected.containsKey("kitsu:99"))

            val d1 = collected["tt1000001"]!!
            assertTrue(d1.getBoolean("anime"))
            assertTrue(d1.isNull("rating")) // vote_count = 9 < 10
            assertEquals(9, d1.getInt("votes"))
            assertEquals(44.5, d1.getDouble("popularity"), 0.001)
            val g1 = (0 until d1.getJSONArray("genres").length()).map { d1.getJSONArray("genres").getString(it) }
            assertEquals(
                listOf("Animation", "Action", "Adventure", "Science Fiction", "Fantasy", "War", "Politics"),
                g1,
            )

            val d2 = collected["tt1000002"]!!
            assertFalse(d2.getBoolean("anime")) // original_language == "en"
            assertEquals(8.4, d2.getDouble("rating"), 0.001)

            // Cancellation must propagate CancellationException
            var cancelled = false
            val job = launch {
                try {
                    tmdb.enrichSearch(listOf("movie" to "tt1000005")) {}
                } catch (ce: CancellationException) {
                    cancelled = true
                    throw ce
                }
            }
            delay(40L)
            job.cancelAndJoin()
            assertTrue(cancelled)
        }
    }

    @Test
    fun adultLookupCannotReplayAPersonOrFallBackToAnotherPoster() = runBlocking {
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/3/person/77") -> jsonResp(200, """{"id":77,"name":"Fixture","adult":true,"biography":"Hidden"}""")
                path.startsWith("/3/search/person") -> jsonResp(200, """{"results":[{"id":77,"name":"Fixture","adult":true,"popularity":20}]}""")
                path.startsWith("/3/find/tt9003") -> jsonResp(200, """{"movie_results":[{"id":88,"adult":true,"poster_path":"/hidden.jpg"}]}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val tmdb = VeraTmdbClient(
                settings = { PluginSettings(tmdbKey = "k") },
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            assertNull(tmdb.personInfo(null, "Fixture"))
            assertTrue(tmdb.searchShortcuts("Fixture").isEmpty())
            assertNull(tmdb.personInfo(77, "Fixture"))
            assertEquals("Hidden", tmdb.personInfo(77, "Fixture", includeAdult = true)?.optString("bio"))
            assertNull(tmdb.personInfo(77, "Fixture"))
            assertNull(tmdb.posterUrl("movie", "tt9003") { "unsafe fallback" })
            assertEquals("https://img.test/t/p/w342/hidden.jpg", tmdb.posterUrl("movie", "tt9003", includeAdult = true))
        }
    }

    @Test
    fun tmdbShortcutsPersonAndBrandInfoMatchJsRules() = runBlocking {
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/3/search/person") && path.contains("query=nolan") -> jsonResp(
                    200,
                    """{
                      "results":[
                        {"id":1,"name":"Nolan LowPop","known_for_department":"Acting","popularity":2.9,"profile_path":"/low.jpg"},
                        {"id":2,"name":"Christopher Nolan","known_for_department":"Directing","popularity":15.2,"profile_path":"/cn.jpg"},
                        {"id":3,"name":"Ｎｏｌａｎ　Ｓｍｉｔｈ","known_for_department":"Writing","popularity":5.0,"profile_path":"/ns.jpg"},
                        {"id":4,"name":"Nolan Smith","known_for_department":"Directing","popularity":8.0,"profile_path":"/ns2.jpg"},
                        {"id":5,"name":"Nolan Third","known_for_department":"Acting","popularity":9.0,"profile_path":"/n3.jpg"}
                      ]
                    }""",
                )
                path.startsWith("/3/search/person") && path.contains("query=john%20nolan") -> jsonResp(
                    200,
                    """{
                      "results":[
                        {"id":10,"name":"John Christopher Nolan","known_for_department":"Acting","popularity":10.0,"profile_path":"/noncontig.jpg"},
                        {"id":11,"name":"John Nolan","known_for_department":"Acting","popularity":6.0,"profile_path":null}
                      ]
                    }""",
                )
                path.startsWith("/3/search/person") && path.contains("query=Greta%20Gerwig") -> jsonResp(
                    200,
                    """{"results":[{"id":55,"name":"Greta Gerwig"}]}""",
                )
                path.startsWith("/3/person/55") -> jsonResp(
                    200,
                    """{"id":55,"name":"Greta Gerwig","known_for_department":"Directing","birthday":"1983-08-04","deathday":null,"place_of_birth":"Sacramento, California, USA","biography":"  Director and writer.  ","profile_path":"/greta.jpg"}""",
                )
                path.startsWith("/3/network/49") -> jsonResp(
                    200,
                    """{"id":49,"name":"HBO","headquarters":"New York","origin_country":"US","description":"  Pay TV  ","logo_path":"/hbo.png"}""",
                )
                path.startsWith("/3/search/company") -> jsonResp(
                    200,
                    """{"results":[{"id":41077,"name":"A24"}]}""",
                )
                path.startsWith("/3/company/41077") -> jsonResp(
                    200,
                    """{"id":41077,"name":"A24","headquarters":"New York, NY","origin_country":"US","description":"Indie studio","logo_path":"/a24.png"}""",
                )
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val tmdb = VeraTmdbClient(
                settings = { PluginSettings(tmdbKey = "k") },
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val hits = tmdb.searchShortcuts("nolan")
            assertEquals(2, hits.size)
            assertEquals(2, hits[0].getInt("id"))
            assertEquals("https://img.test/t/p/w185/cn.jpg", hits[0].getString("photo"))
            assertEquals(3, hits[1].getInt("id")) // NFKC dedup drops id=4 ("Nolan Smith")

            // Contiguous match only: "John Christopher Nolan" is skipped for "john nolan"
            val contig = tmdb.searchShortcuts("john nolan")
            assertEquals(1, contig.size)
            assertEquals(11, contig[0].getInt("id"))
            assertTrue(contig[0].isNull("photo"))

            val person = tmdb.personInfo(null, "Greta Gerwig")!!
            assertEquals(55, person.getInt("id"))
            assertEquals("Directing", person.getString("department"))
            assertEquals("1983-08-04", person.getString("birthday"))
            assertTrue(person.isNull("deathday"))
            assertEquals("Director and writer.", person.getString("bio"))
            assertEquals("https://img.test/t/p/w300/greta.jpg", person.getString("photo"))

            val net = tmdb.brandInfo("network", 49, "HBO")!!
            assertEquals("network", net.getString("kind"))
            assertEquals("Pay TV", net.getString("description"))
            assertEquals("https://img.test/t/p/w300/hbo.png", net.getString("logo"))

            val studio = tmdb.brandInfo("studio", null, "A24")!!
            assertEquals(41077, studio.getInt("id"))
            assertEquals("studio", studio.getString("kind"))
            assertEquals("https://img.test/t/p/w300/a24.png", studio.getString("logo"))
        }
    }

    @Test
    fun tmdbMoreRawScoresOrdersFiltersAndResolvesVideosAndImdbIds() = runBlocking {
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/3/find/tt0133093") -> jsonResp(
                    200,
                    """{"movie_results":[{"id":603,"poster_path":"/m.jpg"}],"tv_results":[]}""",
                )
                path.startsWith("/3/movie/603?") && path.contains("append_to_response=credits") -> jsonResp(
                    200,
                    """{"id":603,"title":"The Matrix","credits":{"cast":[],"crew":[]},"images":{"posters":[],"logos":[]}}""",
                )
                path.startsWith("/3/movie/603?") && path.contains("append_to_response=keywords") -> jsonResp(
                    200,
                    """{
                      "id":603,
                      "title":"The Matrix",
                      "genres":[{"id":28},{"id":878}],
                      "belongs_to_collection":{"id":2344,"name":"The Matrix Collection"},
                      "production_companies":[{"id":174}],
                      "keywords":{"keywords":[{"id":500,"name":"rare"},{"id":501,"name":"common"}]},
                      "credits":{"crew":[{"id":900,"job":"Director"}]},
                      "recommendations":{"results":[
                        {"id":701,"poster_path":"/r1.jpg","release_date":"2001-05-01","genre_ids":[28],"vote_count":300,"vote_average":7.8},
                        {"id":702,"poster_path":"/future.jpg","release_date":"2099-01-01","genre_ids":[28],"vote_count":500,"vote_average":8.5},
                        {"id":703,"poster_path":"/lowvote.jpg","release_date":"2005-01-01","genre_ids":[28],"vote_count":10,"vote_average":8.0}
                      ]},
                      "similar":{"results":[
                        {"id":701,"poster_path":"/r1.jpg","release_date":"2001-05-01","genre_ids":[28],"vote_count":300,"vote_average":7.8},
                        {"id":704,"poster_path":"/s1.jpg","release_date":"2002-01-01","genre_ids":[878],"vote_count":250,"vote_average":7.2}
                      ]}
                    }""",
                )
                path.startsWith("/3/collection/2344") -> jsonResp(
                    200,
                    """{"name":"The Matrix Collection","parts":[
                      {"id":603,"title":"The Matrix","poster_path":"/m.jpg","release_date":"1999-03-31","genre_ids":[28],"vote_count":1000,"vote_average":8.7},
                      {"id":604,"title":"The Matrix Reloaded","poster_path":"/m2.jpg","release_date":"2003-05-15","genre_ids":[28],"vote_count":500,"vote_average":7.2},
                      {"id":606,"title":"The Matrix 5","poster_path":"/m5.jpg","release_date":"2099-12-18","genre_ids":[28],"vote_count":0,"vote_average":0.0}
                    ]}""",
                )
                path.startsWith("/3/discover/movie") && path.contains("with_companies=174") -> jsonResp(
                    200,
                    """{"total_results":120,"results":[{"id":705,"poster_path":"/st.jpg","release_date":"2000-01-01","genre_ids":[28],"vote_count":400,"vote_average":7.5}]}""",
                )
                path.startsWith("/3/person/900/movie_credits") -> jsonResp(
                    200,
                    """{"crew":[{"id":605,"job":"Director","poster_path":"/dir.jpg","release_date":"2006-01-01","genre_ids":[18],"vote_count":600,"vote_average":7.6}]}""",
                )
                path.startsWith("/3/discover/movie") && path.contains("with_keywords=500") -> jsonResp(
                    200,
                    """{"total_results":80,"results":[{"id":701,"poster_path":"/r1.jpg","release_date":"2001-05-01","genre_ids":[28],"vote_count":300,"vote_average":7.8}]}""",
                )
                path.startsWith("/3/discover/movie") && path.contains("with_keywords=501") -> jsonResp(
                    200,
                    """{"total_results":2500,"results":[{"id":706,"poster_path":"/too_common.jpg","release_date":"2008-01-01","genre_ids":[28],"vote_count":900,"vote_average":8.1}]}""",
                )
                path.startsWith("/3/movie/604/external_ids") -> jsonResp(200, """{"imdb_id":"tt0234215"}""")
                path.startsWith("/3/movie/606/external_ids") -> jsonResp(200, """{"imdb_id":"tt9999999"}""")
                path.startsWith("/3/movie/605/external_ids") -> jsonResp(200, """{"imdb_id":"tt0434409"}""")
                path.startsWith("/3/movie/701/external_ids") -> jsonResp(200, """{"imdb_id":"tt0246578"}""")
                path.startsWith("/3/movie/704/external_ids") -> jsonResp(200, """{"imdb_id":"tt0246578"}""") // dup IMDb id should dedup
                path.startsWith("/3/movie/705/external_ids") -> jsonResp(200, """{"imdb_id":"tt0209144"}""")
                path.startsWith("/3/movie/603/videos") -> jsonResp(
                    200,
                    """{
                      "results":[
                        {"site":"Vimeo","key":"abcdefg","type":"Trailer","official":true},
                        {"site":"YouTube","key":"clip_123","type":"Clip","official":true,"published_at":"2020-01-01"},
                        {"site":"YouTube","key":"trl_unoff","type":"Trailer","official":false,"published_at":"2022-01-01"},
                        {"site":"YouTube","key":"trl_off","type":"Trailer","official":true,"published_at":"2021-01-01"},
                        {"site":"YouTube","key":"trl_off","type":"Trailer","official":true,"published_at":"2021-01-01"}
                      ]
                    }""",
                )
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = { PluginSettings(tmdbKey = "k") }
            val tmdb = VeraTmdbClient(
                settings = settings,
                diskCache = VeraDiskCache(tmp.newFolder("tmdb_more_disk")),
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val moreLike = VeraMoreLikeEngine(
                settings = settings,
                tmdb = tmdb,
                franchises = VeraFranchiseResolver(imageBase = "https://img.test/t/p"),
            )
            val raw = moreLike.moreRaw("movie", "tt0133093")
            assertTrue(raw.tmdb)
            assertTrue(raw.complete)

            val col = raw.collection
            assertNotNull(col)
            assertEquals("The Matrix Collection", col!!.name)
            assertEquals(listOf("tt0133093", "tt0234215", "tt9999999"), col.items.map { it.id })
            assertEquals(listOf(true, false, false), col.items.map { it.current })
            assertEquals(listOf(false, false, true), col.items.map { it.upcoming })
            assertEquals("https://img.test/t/p/w342/m2.jpg", col.items[1].poster)

            val ids = raw.candidates.map { it.id }
            assertEquals(listOf("tt0246578", "tt0434409", "tt0209144"), ids)
            assertEquals(listOf("maker"), raw.candidates[1].own)

            // Video ordering: official Trailer -> unofficial Trailer -> Clip; Vimeo excluded, duplicate key deduped
            assertEquals(listOf("trl_off", "trl_unoff", "clip_123"), raw.videos.map { it.key })

            // A complete answer is kept: asking again sends nothing
            val sent = srv.recorded.size
            assertEquals(raw, moreLike.moreRaw("movie", "tt0133093"))
            assertEquals(sent, srv.recorded.size)

            // posterUrl and detailForAbout
            assertEquals("https://img.test/t/p/w342/m.jpg", tmdb.posterUrl("movie", "tt0133093"))
            assertNotNull(tmdb.detailForAbout("movie", 603))
        }
    }

    @Test
    fun tmdbKeyWithANonAsciiCharacterFailsQuietly() = runBlocking {
        LocalHttpServer { _, _, _, _, _ -> jsonResp(200, "{}") }.use { srv ->
            val settings = { PluginSettings(tmdbKey = "eyJ.k\u00e9y.sig") }
            val tmdb = VeraTmdbClient(
                settings = settings,
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val moreLike = VeraMoreLikeEngine(
                settings = settings,
                tmdb = tmdb,
                franchises = VeraFranchiseResolver(imageBase = "https://img.test/t/p"),
            )
            // (a bearer key goes in a header, which OkHttp refuses with IllegalArgumentException)
            val more = moreLike.moreRaw("movie", "tt0133093")
            assertTrue(more.tmdb)
            assertFalse(more.complete)
            assertNull(tmdb.findByImdb("tt0133093"))
        }
    }

    @Test
    fun tmdbContentAgeAndReviewsHandleSuccess401AndErrorsWithoutLeakingKey() = runBlocking {
        val secretKey = "super_secret_v3_key_987"
        val mode = AtomicReference("ok")
        LocalHttpServer { _, path, _, _, _ ->
            if (mode.get() == "401") return@LocalHttpServer jsonResp(401, """{"status_message":"Invalid API key"}""")
            if (mode.get() == "500") return@LocalHttpServer jsonResp(500, """{"status_message":"boom"}""")
            if (mode.get() == "429") return@LocalHttpServer jsonResp(429, """{"status_message":"slow down"}""")
            when {
                path.startsWith("/3/find/tt0133093") -> jsonResp(200, """{"movie_results":[{"id":603}],"tv_results":[]}""")
                path.startsWith("/3/find/tt0903747") -> jsonResp(200, """{"tv_results":[{"id":1396}],"movie_results":[]}""")
                path.startsWith("/3/tv/1396/content_ratings") -> jsonResp(200, """{"results":[{"iso_3166_1":"GB","rating":"18"},{"iso_3166_1":"US","rating":"TV-14"}]}""")
                path.startsWith("/3/tv/200/content_ratings") -> jsonResp(200, """{"results":[{"iso_3166_1":"GB","rating":"15"}]}""")
                path.startsWith("/3/movie/603/release_dates") -> jsonResp(200, """{"results":[{"iso_3166_1":"US","release_dates":[{"certification":"R"}]}]}""")
                path.startsWith("/3/movie/603/reviews") -> jsonResp(200, """{"results":[{"author":"Bob","content":"Great"}],"total_results":1}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val tmdb = VeraTmdbClient(
                settings = { PluginSettings(tmdbKey = secretKey) },
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                clientOverride = freshHttp(),
            )

            assertEquals(14, tmdb.contentAge("series", "tt0903747"))
            assertEquals(15, tmdb.contentAge("series", "tmdb:200")) // direct tmdb:<n> + GB fallback
            assertEquals(17, tmdb.contentAge("movie", "tmdb:603"))

            val (revOk, resolvedId, errOk) = tmdb.lookupTmdbIdAndReviews("movie", "tt0133093", null)
            assertNotNull(revOk)
            assertEquals(603, resolvedId)
            assertNull(errOk)

            // 401 -> TmdbUnauthorizedException on contentAge, friendly errorText on reviews, no secret leaked
            mode.set("401")
            tmdb.clearMemory()
            var unauthThrown: Throwable? = null
            try {
                tmdb.contentAge("movie", "tmdb:603")
            } catch (t: Throwable) {
                unauthThrown = t
            }
            assertTrue(unauthThrown is TmdbUnauthorizedException)
            assertFalse(unauthThrown?.message.orEmpty().contains(secretKey))

            val (rev401, _, err401) = tmdb.lookupTmdbIdAndReviews("movie", null, 603)
            assertNull(rev401)
            assertEquals("TMDB didn't accept your key", err401)

            // 500 -> IOException on contentAge, "TMDB 500" on reviews
            mode.set("500")
            var ioThrown: Throwable? = null
            try {
                tmdb.contentAge("movie", "tmdb:603")
            } catch (t: Throwable) {
                ioThrown = t
            }
            assertTrue(ioThrown is IOException)
            assertFalse(ioThrown?.message.orEmpty().contains(secretKey))

            val (rev500, _, err500) = tmdb.lookupTmdbIdAndReviews("movie", null, 603)
            assertNull(rev500)
            assertEquals("TMDB 500", err500)

            // 429 -> IOException (asked again later); a 404 (an id TMDB doesn't have) -> no rating, as the page does
            mode.set("429")
            var limited: Throwable? = null
            try {
                tmdb.contentAge("movie", "tmdb:604")
            } catch (t: Throwable) {
                limited = t
            }
            assertTrue(limited is IOException)
            mode.set("ok")
            assertNull(tmdb.contentAge("movie", "tt0000404"))
            assertNull(tmdb.contentAge("series", "tmdb:404"))
        }
    }

    // -------------------------------------------------------------------------
    // VeraAboutClient tests
    // -------------------------------------------------------------------------

    @Test
    fun aboutClientMergesCinemetaAndTmdbEnforcesLocaleUsAndSkipsDiskCacheWhenKeepFalse() = runBlocking {
        val tmdbFail = AtomicReference(false)
        val cinemetaHits = AtomicInteger(0)
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/meta/movie/tt0133093.json") -> {
                    cinemetaHits.incrementAndGet()
                    jsonResp(
                        200,
                        """{
                          "meta":{
                            "writer":"Lana Wachowski, Lilly Wachowski",
                            "released":"1999-03-31",
                            "country":"USA",
                            "awards":"Won 4 Oscars",
                            "cast":["Keanu Reeves","Laurence Fishburne"]
                          }
                        }""",
                    )
                }
                path.startsWith("/3/find/tt0133093") -> {
                    if (tmdbFail.get()) jsonResp(500, "{}")
                    else jsonResp(200, """{"movie_results":[{"id":603}],"tv_results":[]}""")
                }
                path.startsWith("/3/movie/603?") -> jsonResp(
                    200,
                    """{
                      "id":603,
                      "vote_count":25000,
                      "vote_average":8.36,
                      "production_companies":[
                        {"id":1,"name":"NoLogo Studios","logo_path":null,"origin_country":"US"},
                        {"id":2,"name":"Warner Bros.","logo_path":"/wb.png","origin_country":"US"}
                      ],
                      "release_dates":{"results":[
                        {"iso_3166_1":"GB","release_dates":[{"type":3,"certification":"15"}]},
                        {"iso_3166_1":"US","release_dates":[{"type":4,"certification":"PG"},{"type":3,"certification":"R"}]}
                      ]},
                      "images":{
                        "posters":[
                          {"iso_639_1":"en","file_path":"/texted.jpg","width":2000,"aspect_ratio":0.66,"vote_average":9.5,"vote_count":100},
                          {"iso_639_1":null,"file_path":"/small.jpg","width":800,"aspect_ratio":0.66,"vote_average":9.5,"vote_count":100},
                          {"iso_639_1":null,"file_path":"/wide.jpg","width":1500,"aspect_ratio":1.77,"vote_average":9.5,"vote_count":100},
                          {"iso_639_1":null,"file_path":"/low_count.jpg","width":1200,"aspect_ratio":0.67,"vote_average":10.0,"vote_count":1},
                          {"iso_639_1":null,"file_path":"/bayesian_best.jpg","width":1200,"aspect_ratio":0.67,"vote_average":8.5,"vote_count":50}
                        ],
                        "logos":[
                          {"iso_639_1":null,"file_path":"/null_logo.png","vote_average":9.9},
                          {"iso_639_1":"en","file_path":"/en_logo.png","vote_average":6.5}
                        ]
                      },
                      "credits":{
                        "cast":[{"id":6384,"name":"Keanu Reeves","character":"Neo","profile_path":"/keanu.jpg"}],
                        "crew":[{"id":9339,"name":"Lana Wachowski","job":"Director","profile_path":"/lana.jpg"}]
                      }
                    }""",
                )
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("about_disk"))
            val settings = PluginSettings(tmdbKey = "tmdb_k1")
            val tmdb = VeraTmdbClient(
                settings = { settings },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val aboutClient = VeraAboutClient(
                settings = { settings },
                tmdb = tmdb,
                tvdb = VeraTvdbClient({ settings }, disk, clientOverride = freshHttp()),
                diskCache = disk,
                cinemetaBase = "http://127.0.0.1:${srv.port}",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )

            assertNull(aboutClient.about("movie", "kitsu:1"))
            assertNull(aboutClient.about("channel", "tt0133093"))

            // When TMDB fails, keep = false so result is returned from Cinemeta but NOT persisted to diskCache
            tmdbFail.set(true)
            val partial = aboutClient.about("movie", "tt0133093")
            assertNotNull(partial)
            assertNull(partial!!.opt("heroPoster").takeIf { it != JSONObject.NULL })
            val cacheKey = "veraAbout:v10:movie:tt0133093:t${VeraPluginSettings.fingerprint("tmdb_k1")}"
            assertNull(disk.getJsonObject(cacheKey))

            // Recover TMDB and force Locale.FRANCE to confirm "." decimal formatting
            tmdbFail.set(false)
            val prevLocale = Locale.getDefault()
            Locale.setDefault(Locale.FRANCE)
            val full = try {
                aboutClient.about("movie", "tt0133093")!!
            } finally {
                Locale.setDefault(prevLocale)
            }
            assertEquals("8.4", full.getString("tmdbScore"))
            assertEquals("R", full.getString("certification")) // US theatrical (type 3) preferred
            assertEquals("https://img.test/t/p/w780/bayesian_best.jpg", full.getString("heroPoster"))
            assertEquals("https://img.test/t/p/w500/en_logo.png", full.getString("logo"))
            // Logo-bearing company comes before logo-less company
            assertEquals("Warner Bros.", full.getJSONArray("companies").getJSONObject(0).getString("name"))
            assertEquals("https://img.test/t/p/w300/wb.png", full.getJSONArray("companies").getJSONObject(0).getString("logo"))
            assertEquals("NoLogo Studios", full.getJSONArray("companies").getJSONObject(1).getString("name"))
            assertEquals("Keanu Reeves", full.getJSONArray("cast").getJSONObject(0).getString("name"))
            assertEquals("Neo", full.getJSONArray("cast").getJSONObject(0).getString("character"))
            assertEquals("Lana Wachowski", full.getJSONArray("directorItems").getJSONObject(0).getString("name"))

            // Persisted in diskCache; second call does not hit Cinemeta again
            val hitsBeforeCache = cinemetaHits.get()
            assertNotNull(disk.getJsonObject(cacheKey))
            assertNotNull(aboutClient.about("movie", "tt0133093"))
            assertEquals(hitsBeforeCache, cinemetaHits.get())
        }
    }

    @Test
    fun aboutClientTvdbJwtInMemory20hReuseAndTvmazeSeriesFallback() = runBlocking {
        val tvdbLogins = AtomicInteger(0)
        val tvmazeSeasonHits = AtomicInteger(0)
        var now = 1_000_000L
        LocalHttpServer { method, path, headers, _, _ ->
            when {
                path.startsWith("/meta/series/tt0944947.json") -> jsonResp(
                    200,
                    """{"meta":{"writer":"D. Benioff","creator":"D. Benioff","cast":["Sean Bean"]}}""",
                )
                path.startsWith("/meta/series/tt1111111.json") -> jsonResp(
                    200,
                    """{"meta":{"writer":"Vince Gilligan","cast":["Bryan Cranston"]}}""",
                )
                method == "POST" && path == "/v4/login" -> {
                    val n = tvdbLogins.incrementAndGet()
                    jsonResp(200, """{"data":{"token":"tvdb_jwt_$n"}}""")
                }
                path.startsWith("/v4/search/remoteid/tt0944947") -> {
                    assertEquals("Bearer tvdb_jwt_1", headers["authorization"])
                    jsonResp(200, """{"data":[{"series":{"id":121361}}]}""")
                }
                path.startsWith("/v4/search/remoteid/tt1111111") -> {
                    jsonResp(200, """{"data":[{"series":{"id":81189}}]}""")
                }
                path == "/v4/series/121361/extended" -> jsonResp(
                    200,
                    """{
                      "data":{
                        "artworks":[
                          {"type":2,"language":"","image":"https://artworks.thetvdb.com/poster_textless.jpg"},
                          {"type":23,"language":"eng","image":"https://artworks.thetvdb.com/logo.png"}
                        ],
                        "seasons":[
                          {"number":1,"type":{"id":2},"image":"https://artworks.thetvdb.com/s1_dvd.jpg"},
                          {"number":1,"type":{"id":1},"image":"https://artworks.thetvdb.com/s1_official.jpg"}
                        ],
                        "characters":[
                          {"personName":"Emilia Clarke","name":"Daenerys","peopleType":"Actor","personImgURL":"https://artworks.thetvdb.com/ec.jpg"}
                        ],
                        "originalNetwork":{"name":"HBO","country":"usa"},
                        "contentRatings":[{"country":"usa","name":"TV-MA"}]
                      }
                    }""",
                )
                path == "/v4/series/81189/extended" -> jsonResp(
                    200,
                    """{"data":{"artworks":[{"type":2,"language":"","image":"https://artworks.thetvdb.com/p2.jpg"}]}}""",
                )
                path.startsWith("/lookup/shows?imdb=tt1111111") -> jsonResp(
                    200,
                    """{"id":169,"network":{"name":"AMC","country":{"code":"US"}}}""",
                )
                path == "/shows/169/seasons" -> {
                    tvmazeSeasonHits.incrementAndGet()
                    jsonResp(200, """[{"number":1,"image":{"original":"https://static.tvmaze.com/s1.jpg"}}]""")
                }
                path == "/shows/169/cast" -> jsonResp(
                    200,
                    """[{"person":{"name":"Bryan Cranston","image":{"medium":"https://static.tvmaze.com/bc.jpg"}},"character":{"name":"Walter White"}}]""",
                )
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("tvdb_disk"), clock = { now })
            val settings = PluginSettings(tmdbKey = "", tvdbKey = "tvdb_secret_key")
            val tmdb = VeraTmdbClient({ settings }, disk, clientOverride = freshHttp())
            val tvdb1 = VeraTvdbClient(
                settings = { settings },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/v4",
                clientOverride = freshHttp(),
                clock = { now },
            )
            val client1 = VeraAboutClient(
                settings = { settings },
                tmdb = tmdb,
                tvdb = tvdb1,
                diskCache = disk,
                cinemetaBase = "http://127.0.0.1:${srv.port}",
                tvmazeBase = "http://127.0.0.1:${srv.port}",
                clientOverride = freshHttp(),
                clock = { now },
            )
            val got1 = client1.about("series", "tt0944947")!!
            assertEquals("https://artworks.thetvdb.com/poster_textless.jpg", got1.getString("heroPoster"))
            assertEquals("https://artworks.thetvdb.com/logo.png", got1.getString("logo"))
            assertEquals(
                "https://artworks.thetvdb.com/s1_official.jpg",
                got1.getJSONObject("seasonPosters").getString("1"),
            )
            assertEquals("HBO", got1.getJSONArray("networks").getJSONObject(0).getString("name"))
            assertEquals("TV-MA", got1.getString("certification"))
            assertEquals(1, tvdbLogins.get())

            // The JWT is a credential: in memory only, never on the disk cache
            assertNull(disk.getJsonObject("veraAbout:tvdbJwt:${VeraPluginSettings.fingerprint("tvdb_secret_key")}"))

            // Advance 19 hours -> the same client reuses its JWT (0 extra /login calls!)
            now += 19L * 3_600_000L
            val got2 = client1.about("series", "tt1111111")!!
            assertEquals(1, tvdbLogins.get())
            // TVDB gave poster, TVMaze fallback filled seasons, cast photos, and network
            assertEquals("https://artworks.thetvdb.com/p2.jpg", got2.getString("heroPoster"))
            assertEquals("https://static.tvmaze.com/s1.jpg", got2.getJSONObject("seasonPosters").getString("1"))
            assertEquals("AMC", got2.getJSONArray("networks").getJSONObject(0).getString("name"))
            assertEquals("Bryan Cranston", got2.getJSONArray("cast").getJSONObject(0).getString("name"))
            assertEquals("https://static.tvmaze.com/bc.jpg", got2.getJSONArray("cast").getJSONObject(0).getString("photo"))
            assertEquals(1, tvmazeSeasonHits.get())

            // Advance past 20h -> JWT expires and /login is called again
            val seriesKey = "veraAbout:v10:series:tt1111111:v${VeraPluginSettings.fingerprint("tvdb_secret_key")}"
            now += 2L * 3_600_000L
            disk.remove(seriesKey)
            client1.about("series", "tt1111111")
            assertEquals(2, tvdbLogins.get())

            // A new client (the app started again) has no JWT and logs in
            val tvdb2 = VeraTvdbClient(
                settings = { settings },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/v4",
                clientOverride = freshHttp(),
                clock = { now },
            )
            val client2 = VeraAboutClient(
                settings = { settings },
                tmdb = tmdb,
                tvdb = tvdb2,
                diskCache = disk,
                cinemetaBase = "http://127.0.0.1:${srv.port}",
                tvmazeBase = "http://127.0.0.1:${srv.port}",
                clientOverride = freshHttp(),
                clock = { now },
            )
            disk.remove(seriesKey)
            client2.about("series", "tt1111111")
            assertEquals(3, tvdbLogins.get())
        }
    }

    @Test
    fun aboutClientPutsAnilistsMainStudioFirstForAnimeAndKeepsFailedAnswersBriefly() = runBlocking {
        val anilistHits = AtomicInteger(0)
        val tvmazeHits = AtomicInteger(0)
        val tvmazeDown = AtomicReference(true)
        var now = 5_000_000L
        LocalHttpServer { method, path, _, body, _ ->
            when {
                path.startsWith("/meta/series/tt22248376.json") -> jsonResp(200, """{"meta":{"name":"Frieren","cast":[]}}""")
                path.startsWith("/meta/series/tt11126994.json") -> jsonResp(200, """{"meta":{"name":"Arcane","cast":[]}}""")
                path.startsWith("/3/find/tt22248376") -> jsonResp(200, """{"tv_results":[{"id":7}],"movie_results":[]}""")
                path.startsWith("/3/find/tt11126994") -> jsonResp(200, """{"tv_results":[{"id":8}],"movie_results":[]}""")
                path.startsWith("/3/tv/7?") -> jsonResp(
                    200,
                    """{"id":7,"genres":[{"id":16,"name":"Animation"}],"original_language":"ja","origin_country":["JP"],
                      "credits":{"cast":[{"id":1,"name":"Atsumi Tanezaki","profile_path":"/a.jpg"}]},
                      "seasons":[{"season_number":1,"poster_path":"/s1.jpg"}],
                      "production_companies":[{"id":10,"name":"Aniplex","logo_path":"/a.png"},{"id":11,"name":"TOHO","logo_path":"/t.png"},{"id":12,"name":"Madhouse Inc.","logo_path":null}]}""",
                )
                path.startsWith("/3/tv/8?") -> jsonResp(
                    200,
                    """{"id":8,"genres":[{"id":16}],"original_language":"en","origin_country":["US"],
                      "credits":{"cast":[]},
                      "production_companies":[{"id":1,"name":"Riot Games"},{"id":2,"name":"Fortiche"}]}""",
                )
                method == "POST" && path == "/graphql" -> {
                    anilistHits.incrementAndGet()
                    assertTrue(body.contains("studios(isMain:true)"))
                    jsonResp(200, """{"data":{"Media":{"studios":{"nodes":[{"name":"MADHOUSE"}]}}}}""")
                }
                path.startsWith("/lookup/shows") -> {
                    tvmazeHits.incrementAndGet()
                    if (tvmazeDown.get()) jsonResp(503, "{}") else jsonResp(404, "{}")
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("anime_disk"), clock = { now })
            val settings = PluginSettings(tmdbKey = "tmdb_k1")
            val tmdb = VeraTmdbClient(
                settings = { settings },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val client = VeraAboutClient(
                settings = { settings },
                tmdb = tmdb,
                tvdb = VeraTvdbClient({ settings }, disk, clientOverride = freshHttp(), clock = { now }),
                diskCache = disk,
                cinemetaBase = "http://127.0.0.1:${srv.port}",
                tvmazeBase = "http://127.0.0.1:${srv.port}",
                imageBase = "https://img.test/t/p",
                anilistUrl = "http://127.0.0.1:${srv.port}/graphql",
                clientOverride = freshHttp(),
                clock = { now },
            )
            val key = "veraAbout:v10:series:tt22248376:t${VeraPluginSettings.fingerprint("tmdb_k1")}"

            // (no network from TMDB, so TVMaze is asked) TVMaze down (503): the answer comes, but isn't kept on disk; the next ask within 30 min uses it
            val anime = client.about("series", "tt22248376")!!
            assertTrue(anime.getBoolean("anime"))
            val cos = anime.getJSONArray("companies")
            assertEquals(listOf(12, 10, 11), (0 until cos.length()).map { cos.getJSONObject(it).getInt("id") })
            assertEquals(1, anilistHits.get())
            assertEquals(1, tvmazeHits.get())
            assertNull(disk.getJsonObject(key))
            client.about("series", "tt22248376")
            assertEquals(1, anilistHits.get())
            assertEquals(1, tvmazeHits.get())

            // 30 minutes on, TVMaze answers 404 (no such show): About re-runs and saves to disk, while AniList's cached studio avoids a 2nd GraphQL hit
            now += 31L * 60_000L
            tvmazeDown.set(false)
            val animeRetry = client.about("series", "tt22248376")!!
            assertEquals(2, tvmazeHits.get())
            assertEquals(1, anilistHits.get())
            assertEquals(12, animeRetry.getJSONArray("companies").getJSONObject(0).getInt("id"))
            assertNotNull(disk.getJsonObject(key))

            // Western animation: not anime, TMDB's order, AniList not asked
            val arcane = client.about("series", "tt11126994")!!
            assertFalse(arcane.getBoolean("anime"))
            assertEquals("Riot Games", arcane.getJSONArray("companies").getJSONObject(0).getString("name"))
            assertEquals(1, anilistHits.get())
        }
    }

    /**
     * About for an anime whose static catalog entry carries [mainStudios] (null = a build from before the field):
     * its companies in order, and how often AniList was asked. TMDB's details are only asked for once the catalog
     * entry is there (its `/find` waits for them), so the order of answers is the same on every run.
     */
    private suspend fun aboutCompaniesWithCatalogStudios(folder: String, mainStudios: String?, companies: String): Pair<List<String>, Int> {
        val anilistHits = AtomicInteger(0)
        val detailAsked = java.util.concurrent.CountDownLatch(1)
        val studios = if (mainStudios == null) "" else ",\"mainStudios\":$mainStudios"
        val shardPath = "/s/v1/t/${VeraCatalogClient.shardOf("tt22248376", 12)}.json"
        LocalHttpServer { method, path, _, _, _ ->
            when {
                path == shardPath -> jsonResp(
                    200,
                    """{"tt22248376":{"id":"tt22248376","catalogId":"tv:7","media":"tv","tmdbId":7,"isAnime":true$studios}}""",
                )
                path.startsWith("/meta/series/tt22248376.json") -> jsonResp(200, """{"meta":{"name":"Frieren","cast":[]}}""")
                path.startsWith("/3/find/tt22248376") -> {
                    detailAsked.await(3, java.util.concurrent.TimeUnit.SECONDS)
                    jsonResp(200, """{"tv_results":[{"id":7}],"movie_results":[]}""")
                }
                path.startsWith("/3/tv/7?") -> {
                    detailAsked.countDown()
                    jsonResp(
                        200,
                        """{"id":7,"genres":[{"id":16}],"original_language":"ja","origin_country":["JP"],
                          "credits":{"cast":[{"id":1,"name":"Atsumi Tanezaki","profile_path":"/a.jpg"}]},
                          "seasons":[{"season_number":1,"poster_path":"/s1.jpg"}],
                          "networks":[{"id":1,"name":"Nippon TV"}],
                          "production_companies":$companies}""",
                    )
                }
                method == "POST" && path == "/graphql" -> {
                    anilistHits.incrementAndGet()
                    jsonResp(200, """{"data":{"Media":{"studios":{"nodes":[{"name":"MADHOUSE"}]}}}}""")
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val disk = VeraDiskCache(tmp.newFolder(folder))
            val settings = PluginSettings(tmdbKey = "tmdb_k1")
            val client = VeraAboutClient(
                settings = { settings },
                tmdb = VeraTmdbClient(
                    settings = { settings },
                    diskCache = disk,
                    baseUrl = "$base/3",
                    imageBase = "https://img.test/t/p",
                    clientOverride = freshHttp(),
                ),
                tvdb = VeraTvdbClient({ settings }, disk, clientOverride = freshHttp()),
                diskCache = disk,
                cinemetaBase = base,
                tvmazeBase = base,
                imageBase = "https://img.test/t/p",
                anilistUrl = "$base/graphql",
                clientOverride = freshHttp(),
                catalog = VeraCatalogClient(diskCache = disk, baseUrl = base, staticBaseUrl = base, clientOverride = freshHttp()),
            )
            val about = client.about("series", "tt22248376")!!
            assertTrue(about.getBoolean("anime"))
            val cos = about.getJSONArray("companies")
            return (0 until cos.length()).map { cos.getJSONObject(it).getString("name") } to anilistHits.get()
        }
    }

    @Test
    fun aboutClientTakesTheMainStudioFromTheStaticCatalogWithoutAskingAnilist() = runBlocking {
        val madhouse = """[{"id":10,"name":"Aniplex"},{"id":11,"name":"TOHO"},{"id":12,"name":"Madhouse Inc."}]"""
        assertEquals(
            listOf("Madhouse Inc.", "Aniplex", "TOHO") to 0,
            aboutCompaniesWithCatalogStudios("studio_static", """["Madhouse"]""", madhouse),
        )
        // Two studios over the seasons: the main season's leads, whatever TMDB's order
        assertEquals(
            listOf("WIT STUDIO", "MAPPA", "Pony Canyon") to 0,
            aboutCompaniesWithCatalogStudios(
                "studio_two",
                """["Wit Studio","MAPPA"]""",
                """[{"id":20,"name":"MAPPA"},{"id":21,"name":"Pony Canyon"},{"id":22,"name":"WIT STUDIO"}]""",
            ),
        )
    }

    @Test
    fun aboutClientAsksAnilistWhenTheStaticCatalogHasNoMainStudios() = runBlocking {
        val madhouse = """[{"id":10,"name":"Aniplex"},{"id":11,"name":"TOHO"},{"id":12,"name":"Madhouse Inc."}]"""
        val expected = listOf("Madhouse Inc.", "Aniplex", "TOHO") to 1
        assertEquals(expected, aboutCompaniesWithCatalogStudios("studio_old", null, madhouse))
        assertEquals(expected, aboutCompaniesWithCatalogStudios("studio_empty", "[]", madhouse))
    }

    @Test
    fun bareStudioMatchesStudioNamesAcrossSources() {
        assertEquals(VeraAboutClient.bareStudio("Studio Pierrot"), VeraAboutClient.bareStudio("Pierrot"))
        assertEquals(VeraAboutClient.bareStudio("WIT STUDIO"), VeraAboutClient.bareStudio("Wit Studio"))
        assertEquals(VeraAboutClient.bareStudio("Toei Animation Co., Ltd."), VeraAboutClient.bareStudio("Toei Animation"))
        assertEquals("ufotable", VeraAboutClient.bareStudio("ufotable, Inc."))
        assertEquals("productionig", VeraAboutClient.bareStudio("Production I.G"))
    }

    // -------------------------------------------------------------------------
    // VeraAvatarClient tests
    // -------------------------------------------------------------------------

    @Test
    fun avatarClientSearchShowsToleratesPartialFailureAndCharactersEnforceAllowlist() = runBlocking {
        val tvSearchStatus = AtomicInteger(200)
        val anilistStatus = AtomicInteger(200)
        val tvmazeCastCalls = AtomicInteger(0)
        LocalHttpServer { method, path, _, body, _ ->
            when {
                path.startsWith("/search/shows") -> {
                    if (tvSearchStatus.get() != 200) jsonResp(tvSearchStatus.get(), "{}")
                    else jsonResp(200, """[{"show":{"id":82,"name":"Game of Thrones","image":{"medium":"https://static.tvmaze.com/got.jpg"}}}]""")
                }
                method == "POST" && path == "/graphql" -> {
                    if (anilistStatus.get() != 200) jsonResp(anilistStatus.get(), "{}")
                    else if (body.contains("Page(")) {
                        jsonResp(200, """{"data":{"Page":{"media":[{"id":16498,"title":{"english":"Attack on Titan","romaji":"Shingeki"},"coverImage":{"medium":"https://s4.anilist.co/aot.jpg"}}]}}}""")
                    } else if ((body.contains("idMal:\$v") && body.contains(":16498")) ||
                        (body.contains("Media(id:\$v") && body.contains(":16498")) ||
                        (body.contains("search:\$v") && body.contains("Frieren"))
                    ) {
                        jsonResp(
                            200,
                            """{"data":{"Media":{"characters":{"nodes":[
                              {"name":{"full":"Eren Yeager"},"image":{"large":"https://s4.anilist.co/file/anilistcdn/character/large/b40882.png"}},
                              {"name":{"full":"Default Guy"},"image":{"large":"https://s4.anilist.co/file/anilistcdn/character/large/default.jpg"}},
                              {"name":{"full":"Evil Host"},"image":{"large":"https://evil.example.com/char.png"}}
                            ]}}}}""",
                        )
                    } else {
                        jsonResp(404, """{"errors":[{"message":"Not Found"}]}""")
                    }
                }
                path.startsWith("/arm/api/v2/imdb?id=tt2560140") -> jsonResp(
                    200,
                    """[{"thetvdb-season":2,"myanimelist":25777},{"thetvdb-season":1,"myanimelist":16498}]""",
                )
                path.startsWith("/arm/api/v2/imdb?id=tt0944947") -> jsonResp(200, "[]")
                path.startsWith("/lookup/shows?imdb=tt0944947") -> jsonResp(200, """{"id":82}""")
                path.startsWith("/shows/82/cast") -> {
                    tvmazeCastCalls.incrementAndGet()
                    jsonResp(
                        200,
                        """[
                          {"character":{"id":1,"name":"Tyrion","image":{"original":"https://static.tvmaze.com/tyrion.jpg"}}},
                          {"character":{"id":1,"name":"Tyrion Dup","image":{"original":"https://static.tvmaze.com/tyrion.jpg"}}},
                          {"character":{"id":2,"name":"Bad Scheme","image":{"original":"http://static.tvmaze.com/bad.jpg"}}},
                          {"character":{"id":3,"name":"Evil Host","image":{"original":"https://evil.example/x.jpg"}}}
                        ]""",
                    )
                }
                path.startsWith("/kitsu/api/edge/anime/7442/mappings") -> jsonResp(
                    200,
                    """{"data":[{"attributes":{"externalId":"16498"}}]}""",
                )
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val avatar = VeraAvatarClient(
                tvmazeBase = "http://127.0.0.1:${srv.port}",
                anilistUrl = "http://127.0.0.1:${srv.port}/graphql",
                armBase = "http://127.0.0.1:${srv.port}/arm",
                kitsuBase = "http://127.0.0.1:${srv.port}/kitsu",
                clientOverride = freshHttp(),
            )

            // Both succeed
            val both = avatar.searchShows("attack")
            assertEquals(listOf("tvmaze:82", "anilist:16498"), both.map { it.getString("key") })

            // Partial failure tolerance: TVMaze 500 -> AniList still returns
            tvSearchStatus.set(500)
            val onlyAnime = avatar.searchShows("attack")
            assertEquals(listOf("anilist:16498"), onlyAnime.map { it.getString("key") })

            // Both fail -> throws IOException
            anilistStatus.set(500)
            var bothFailed: IOException? = null
            try {
                avatar.searchShows("attack")
            } catch (e: IOException) {
                bothFailed = e
            }
            assertNotNull(bothFailed)
            anilistStatus.set(200)
            tvSearchStatus.set(200)

            // IMDb anime -> ARM season 1 -> AniList idMal, filters /default.* and non-allowlisted hosts
            val aotChars = avatar.charactersOf("tt2560140")
            assertEquals(1, aotChars.size)
            assertEquals("Eren Yeager", aotChars[0].getString("name"))

            // IMDb non-anime -> TVMaze lookup + cast, enforces allowlist & dedups character id
            val gotChars = avatar.charactersOf("tt0944947")
            assertEquals(1, gotChars.size)
            assertEquals("Tyrion", gotChars[0].getString("name"))
            assertEquals(1, tvmazeCastCalls.get())

            // Cached until clearMemory()
            avatar.charactersOf("tt0944947")
            assertEquals(1, tvmazeCastCalls.get())
            avatar.clearMemory()
            avatar.charactersOf("tt0944947")
            assertEquals(2, tvmazeCastCalls.get())

            // Kitsu -> MAL mapping -> AniList; and missing Kitsu mapping -> AniList name search fallback
            val kitsuChars = avatar.charactersOf("kitsu:7442", "Attack on Titan")
            assertEquals(1, kitsuChars.size)
            assertEquals("Eren Yeager", kitsuChars[0].getString("name"))

            val kitsuNameFallback = avatar.charactersOf("kitsu:9999", "Frieren")
            assertEquals(1, kitsuNameFallback.size)

            // Direct tvmaze / anilist / mal keys
            assertEquals(1, avatar.charactersOf("tvmaze:82").size)
            assertEquals(1, avatar.charactersOf("anilist:16498").size)
            assertEquals(1, avatar.charactersOf("mal:16498").size)

            // Direct veraImageOk allowlist verification
            assertTrue(VeraAvatarClient.veraImageOk("https://static.tvmaze.com/uploads/images/1.jpg"))
            assertTrue(VeraAvatarClient.veraImageOk("https://s4.anilist.co/file/anilistcdn/char.png"))
            assertTrue(VeraAvatarClient.veraImageOk("https://api.dicebear.com/9.x/lorelei/png?seed=Aria&size=512&backgroundColor=b6e3f4"))
            assertTrue(VeraAvatarClient.veraImageOk("https://www.stremio.com/images/avatars/avatar-11.png"))
            assertFalse(VeraAvatarClient.veraImageOk("https://www.stremio.com/images/avatars/avatar-12.png"))
            assertFalse(VeraAvatarClient.veraImageOk("http://static.tvmaze.com/uploads/1.jpg"))
            assertFalse(VeraAvatarClient.veraImageOk("https://static.tvmaze.com/uploads/1.jpg?q=1"))
            assertFalse(VeraAvatarClient.veraImageOk("https://evil.example/avatar.png"))
        }
    }

    @Test
    fun aboutClientAsksTmdbWithCinemetaKeepsTextlessPostersOnlyAndSharesOneFetch() = runBlocking {
        val cinemetaHits = AtomicInteger(0)
        val cinemetaAnswered = AtomicReference(false)
        val tmdbAskedBeforeCinemetaAnswered = AtomicReference(false)
        LocalHttpServer { method, path, _, _, _ ->
            when {
                path.startsWith("/meta/movie/tt0100001.json") -> {
                    cinemetaHits.incrementAndGet()
                    // (long enough for a cold test JVM's first TMDB request to arrive meanwhile)
                    Thread.sleep(1_500)
                    cinemetaAnswered.set(true)
                    jsonResp(200, """{"meta":{"cast":["A"]}}""")
                }
                path.startsWith("/3/find/tt0100001") -> {
                    if (!cinemetaAnswered.get()) tmdbAskedBeforeCinemetaAnswered.set(true)
                    jsonResp(200, """{"movie_results":[{"id":11}],"tv_results":[]}""")
                }
                path.startsWith("/3/movie/11?") -> jsonResp(
                    200,
                    """{"id":11,"images":{"posters":[
                      {"iso_639_1":"en","file_path":"/worded.jpg","width":2000,"aspect_ratio":0.667,"vote_average":9.0,"vote_count":50},
                      {"iso_639_1":null,"file_path":"/plain_small.jpg","width":680,"aspect_ratio":0.68,"vote_average":5.0,"vote_count":5},
                      {"iso_639_1":null,"file_path":"/too_small.jpg","width":400,"aspect_ratio":0.67,"vote_average":10.0,"vote_count":90}
                    ]},"credits":{"cast":[],"crew":[]}}""",
                )
                // Only posters with words, on TMDB and on TVDB: no hero poster at all
                path.startsWith("/meta/movie/tt0100002.json") -> jsonResp(200, """{"meta":{"cast":["B"]}}""")
                path.startsWith("/3/find/tt0100002") -> jsonResp(200, """{"movie_results":[{"id":12}],"tv_results":[]}""")
                path.startsWith("/3/movie/12?") -> jsonResp(
                    200,
                    """{"id":12,"images":{"posters":[{"iso_639_1":"en","file_path":"/only_worded.jpg","width":2000,"aspect_ratio":0.667}]},"credits":{"cast":[],"crew":[]}}""",
                )
                // Not on TMDB: TVDB's best-scored textless poster, never one with words
                path.startsWith("/meta/movie/tt0100003.json") -> jsonResp(200, """{"meta":{"cast":["C"]}}""")
                path.startsWith("/3/find/tt0100003") -> jsonResp(200, """{"movie_results":[],"tv_results":[]}""")
                method == "POST" && path == "/v4/login" -> jsonResp(200, """{"data":{"token":"jwt"}}""")
                path.startsWith("/v4/search/remoteid/tt0100002") -> jsonResp(200, """{"data":[{"movie":{"id":77}}]}""")
                path.startsWith("/v4/search/remoteid/tt0100003") -> jsonResp(200, """{"data":[{"movie":{"id":78}}]}""")
                path == "/v4/movies/77/extended" -> jsonResp(
                    200,
                    """{"data":{"image":"https://artworks.thetvdb.com/main_worded.jpg","artworks":[
                      {"type":14,"language":"eng","image":"https://artworks.thetvdb.com/worded.jpg","score":9}
                    ]}}""",
                )
                path == "/v4/movies/78/extended" -> jsonResp(
                    200,
                    """{"data":{"artworks":[
                      {"type":14,"language":"","image":"https://artworks.thetvdb.com/plain_low.jpg","score":1,"width":1000},
                      {"type":14,"language":"eng","image":"https://artworks.thetvdb.com/worded_top.jpg","score":50,"width":1000},
                      {"type":14,"language":null,"image":"https://artworks.thetvdb.com/plain_best.jpg","score":7,"width":680}
                    ]}}""",
                )
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("about_textless"))
            val settings = PluginSettings(tmdbKey = "tmdb_k1", tvdbKey = "tvdb_k1")
            val tmdb = VeraTmdbClient(
                settings = { settings },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val tvdbClient = VeraTvdbClient(
                settings = { settings },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/v4",
                clientOverride = freshHttp(),
            )
            val client = VeraAboutClient(
                settings = { settings },
                tmdb = tmdb,
                tvdb = tvdbClient,
                diskCache = disk,
                cinemetaBase = "http://127.0.0.1:${srv.port}",
                tvmazeBase = "http://127.0.0.1:${srv.port}",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )

            // The page and the grid's prefetch asking at once share one fetch; TMDB is asked while Cinemeta answers
            val both = listOf(
                async(Dispatchers.IO) { client.about("movie", "tt0100001") },
                async(Dispatchers.IO) { client.about("movie", "tt0100001") },
            ).awaitAll()
            assertEquals(1, cinemetaHits.get())
            assertTrue(tmdbAskedBeforeCinemetaAnswered.get())
            val first = both[0]!!
            assertEquals(first.toString(), both[1]!!.toString())
            // A textless 680 px poster beats a worded 2000 px one; under 600 px is too small
            assertEquals("https://img.test/t/p/w780/plain_small.jpg", first.getString("heroPoster"))
            val text = first.getJSONObject("posterText")
            assertEquals(true, text.getBoolean("worded.jpg"))
            assertEquals(false, text.getBoolean("plain_small.jpg"))

            val worded = client.about("movie", "tt0100002")!!
            assertTrue(worded.isNull("heroPoster"))
            assertEquals(true, worded.getJSONObject("posterText").getBoolean("only_worded.jpg"))

            val tvdb = client.about("movie", "tt0100003")!!
            assertEquals("https://artworks.thetvdb.com/plain_best.jpg", tvdb.getString("heroPoster"))
        }
    }

    @Test
    fun aboutClientTurnsToTvdbWhenTmdbIsSlowAndRanksTextlessPostersFromBoth() = runBlocking {
        val tvdbExtended = AtomicInteger(0)
        fun tvdbArt(poster: String, width: Int, logo: String) = """{"data":{"artworks":[
            {"type":2,"language":"","image":"https://artworks.thetvdb.com/$poster","score":5,"width":$width},
            {"type":14,"language":"","image":"https://artworks.thetvdb.com/m_$poster","score":5,"width":$width},
            {"type":23,"language":"eng","image":"https://artworks.thetvdb.com/$logo"},
            {"type":25,"language":"eng","image":"https://artworks.thetvdb.com/m_$logo"}
          ],"characters":[{"personName":"P","name":"C","peopleType":"Actor","personImgURL":"https://artworks.thetvdb.com/p.jpg"}]}}"""
        fun tmdbInfo(id: Int, posterWidth: Int, anime: Boolean, two: Boolean = false) = """{"id":$id,
            ${if (anime) "\"genres\":[{\"id\":16,\"name\":\"Animation\"}],\"original_language\":\"ja\"," else ""}
            "images":{"posters":[{"iso_639_1":null,"file_path":"/tmdb_$id.jpg","width":$posterWidth,"aspect_ratio":0.667,"vote_average":7.0,"vote_count":20}
              ${if (two) ",{\"iso_639_1\":null,\"file_path\":\"/tmdb_${id}_b.jpg\",\"width\":$posterWidth,\"aspect_ratio\":0.667,\"vote_average\":6.0,\"vote_count\":20}" else ""}],
                      "logos":[{"iso_639_1":"en","file_path":"/tmdb_logo_$id.png","vote_average":5.0}]},
            "credits":{"cast":[{"id":1,"name":"A","character":"B","profile_path":"/a.jpg"}],"crew":[]},
            "networks":[{"id":1,"name":"Net","logo_path":"/n.png"}],
            "seasons":[{"season_number":1,"poster_path":"/s1.jpg"}],
            "production_companies":[{"id":2,"name":"Co","logo_path":"/c.png"}]}"""
        LocalHttpServer { method, path, _, _, _ ->
            when {
                path.startsWith("/meta/") -> jsonResp(200, """{"meta":{"cast":["X"]}}""")
                // tt0200001: TMDB never answers in time
                path.startsWith("/3/find/tt0200001") -> {
                    Thread.sleep(6_000)
                    jsonResp(200, """{"movie_results":[],"tv_results":[{"id":21}]}""")
                }
                // tt0200002: anime; tt0200003: a small TMDB poster; tt0200004: a big one
                path.startsWith("/3/find/tt0200002") -> jsonResp(200, """{"movie_results":[],"tv_results":[{"id":22}]}""")
                path.startsWith("/3/find/tt0200003") -> jsonResp(200, """{"movie_results":[],"tv_results":[{"id":23}]}""")
                path.startsWith("/3/find/tt0200004") -> jsonResp(200, """{"movie_results":[],"tv_results":[{"id":24}]}""")
                path.startsWith("/3/tv/22?") -> jsonResp(200, tmdbInfo(22, 2000, anime = true))
                path.startsWith("/3/tv/23?") -> jsonResp(200, tmdbInfo(23, 700, anime = false))
                path.startsWith("/3/tv/24?") -> jsonResp(200, tmdbInfo(24, 2000, anime = false, two = true))
                method == "POST" && path == "/v4/login" -> jsonResp(200, """{"data":{"token":"jwt"}}""")
                path.startsWith("/v4/search/remoteid/tt020000") -> {
                    val n = path.substringAfter("tt020000").take(1)
                    jsonResp(200, """{"data":[{"series":{"id":30$n}}]}""")
                }
                path.startsWith("/v4/series/30") && path.endsWith("/extended") -> {
                    tvdbExtended.incrementAndGet()
                    val n = path.removePrefix("/v4/series/30").removeSuffix("/extended")
                    jsonResp(200, tvdbArt("tvdb_poster_$n.jpg", 1000, "tvdb_logo_$n.png"))
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("about_tvdb_more"))
            val settings = PluginSettings(tmdbKey = "tmdb_k1", tvdbKey = "tvdb_k1")
            val tmdb = VeraTmdbClient(
                settings = { settings },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val tvdbClient = VeraTvdbClient(
                settings = { settings },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/v4",
                clientOverride = freshHttp(),
            )
            val client = VeraAboutClient(
                settings = { settings },
                tmdb = tmdb,
                tvdb = tvdbClient,
                diskCache = disk,
                cinemetaBase = "http://127.0.0.1:${srv.port}",
                tvmazeBase = "http://127.0.0.1:${srv.port}",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val fp = "t${VeraPluginSettings.fingerprint("tmdb_k1")}:v${VeraPluginSettings.fingerprint("tvdb_k1")}"

            // TMDB slow: TVDB is asked after 1.5 s, and its answer used at 4 s, not kept on disk (TMDB is asked next time)
            val t0 = System.currentTimeMillis()
            val slow = client.about("series", "tt0200001")!!
            val took = System.currentTimeMillis() - t0
            assertTrue("stopped waiting for TMDB at about 4 s (well before its 6 s answer), took $took ms", took in 3_500L..5_900L)
            assertEquals("https://artworks.thetvdb.com/tvdb_poster_1.jpg", slow.getString("heroPoster"))
            assertEquals("https://artworks.thetvdb.com/tvdb_logo_1.png", slow.getString("logo"))
            assertNull(disk.getJsonObject("veraAbout:v10:series:tt0200001:$fp"))
            assertTrue(slow.getBoolean("withoutTmdb"))
            // ...nor kept in memory: asked again, TMDB is asked again (and still too slow: TVDB's again)
            val t1 = System.currentTimeMillis()
            client.about("series", "tt0200001")
            assertTrue("asked again, not served from memory", System.currentTimeMillis() - t1 >= 3_500L)

            // Anime: TVDB is asked too, for more textless posters to choose from; TMDB's big one still comes first
            // (some anime art is better on TMDB), and the logo stays TMDB's
            val anime = client.about("series", "tt0200002")!!
            assertTrue(anime.getBoolean("anime"))
            assertEquals("https://img.test/t/p/w780/tmdb_22.jpg", anime.getString("heroPoster"))
            assertEquals("https://img.test/t/p/w500/tmdb_logo_22.png", anime.getString("logo"))
            val choices = anime.getJSONArray("heroPosters")
            assertEquals(listOf("https://img.test/t/p/w780/tmdb_22.jpg", "https://artworks.thetvdb.com/tvdb_poster_2.jpg"),
                (0 until choices.length()).map { choices.getJSONObject(it).getString("url") })
            assertEquals("https://img.test/t/p/w185/tmdb_22.jpg", choices.getJSONObject(0).getString("thumb"))

            // A TMDB textless poster under 1000 px: TVDB's first; the logo stays TMDB's
            val small = client.about("series", "tt0200003")!!
            assertEquals("https://artworks.thetvdb.com/tvdb_poster_3.jpg", small.getString("heroPoster"))
            assertEquals("https://img.test/t/p/w500/tmdb_logo_23.png", small.getString("logo"))

            // Two big TMDB posters and nothing missing: TVDB isn't asked
            val before = tvdbExtended.get()
            val big = client.about("series", "tt0200004")!!
            assertEquals("https://img.test/t/p/w780/tmdb_24.jpg", big.getString("heroPoster"))
            assertEquals(before, tvdbExtended.get())
        }
    }

    @Test
    fun tvdbEpisodesPagesThroughNamesPicturesAndDatesAndKeepsThemADay() = runBlocking {
        val pages = AtomicInteger(0)
        LocalHttpServer { method, path, _, _, _ ->
            when {
                method == "POST" && path == "/v4/login" -> jsonResp(200, """{"data":{"token":"jwt"}}""")
                path.startsWith("/v4/search/remoteid/tt0300001") -> jsonResp(200, """{"data":[{"series":{"id":401}}]}""")
                path == "/v4/series/401/episodes/default/eng?page=0" -> {
                    pages.incrementAndGet()
                    jsonResp(200, """{"data":{"episodes":[
                      {"seasonNumber":1,"number":1,"name":"Pilot","image":"/banners/episodes/401/1.jpg","aired":"2020-01-01"},
                      {"seasonNumber":1,"number":2,"name":"Episode 2","image":"https://artworks.thetvdb.com/2.jpg","aired":"2020-01-08"},
                      {"seasonNumber":1,"number":3,"name":"TBA","image":null,"aired":null}
                    ]},"links":{"next":"page=1"}}""")
                }
                path == "/v4/series/401/episodes/default/eng?page=1" -> {
                    pages.incrementAndGet()
                    jsonResp(200, """{"data":{"episodes":[{"seasonNumber":2,"number":1,"name":"Back","image":"http://insecure/x.jpg"}]},"links":{"next":null}}""")
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("tvdb_eps"))
            var settings = PluginSettings(tvdbKey = "tvdb_k1")
            val tvdbClient = VeraTvdbClient(
                settings = { settings },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/v4",
                clientOverride = freshHttp(),
            )
            val eps = tvdbClient.tvdbEpisodes("tt0300001")!!
            assertEquals("Pilot", eps.getJSONObject("1:1").getString("name"))
            assertEquals("https://artworks.thetvdb.com/banners/episodes/401/1.jpg", eps.getJSONObject("1:1").getString("image"))
            assertEquals("2020-01-01", eps.getJSONObject("1:1").getString("aired"))
            // (stand-in names aren't names; a picture that isn't https isn't kept)
            assertFalse(eps.getJSONObject("1:2").has("name"))
            assertFalse(eps.has("1:3"))
            assertEquals("Back", eps.getJSONObject("2:1").getString("name"))
            assertFalse(eps.getJSONObject("2:1").has("image"))
            assertEquals(2, pages.get())
            // Kept: asked again, TVDB isn't
            assertNotNull(tvdbClient.tvdbEpisodes("tt0300001"))
            assertEquals(2, pages.get())
            // Not IMDb's, or no key: nothing
            assertNull(tvdbClient.tvdbEpisodes("kitsu:1"))
            settings = PluginSettings()
            assertNull(tvdbClient.tvdbEpisodes("tt0300001"))
        }
    }

    @Test
    fun aKeyChangeMidFetchDoesNotLeaveTheWaitingPageWithoutAbout() = runBlocking {
        val hits = AtomicInteger(0)
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/meta/movie/tt0400001.json") -> {
                    hits.incrementAndGet()
                    Thread.sleep(600)
                    jsonResp(200, """{"meta":{"cast":["A"]}}""")
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("about_clear"))
            val settings = PluginSettings()
            val client = VeraAboutClient(
                settings = { settings },
                tmdb = VeraTmdbClient({ settings }, disk, clientOverride = freshHttp()),
                tvdb = VeraTvdbClient({ settings }, disk, clientOverride = freshHttp()),
                diskCache = disk,
                cinemetaBase = "http://127.0.0.1:${srv.port}",
                clientOverride = freshHttp(),
            )
            val page = async(Dispatchers.IO) { client.about("movie", "tt0400001") }
            delay(200)
            // (a TVDB key arriving by sync clears the memory, and the shared fetch with it)
            client.clearMemory()
            assertNotNull("the page still gets its About", page.await())
            assertEquals("asked again with the new keys", 2, hits.get())
        }
    }

    @Test
    fun aboutClientAnimeEarlyEmitEagerTvdbAndAnilist429DoesNotBlockDiskCache() = runBlocking {
        val tmdbFinishedAt = java.util.concurrent.atomic.AtomicLong(0L)
        val tvdbStartedAt = java.util.concurrent.atomic.AtomicLong(0L)
        val anilistHits = AtomicInteger(0)
        val releaseTvdb = java.util.concurrent.CountDownLatch(1)
        val earlyFired = java.util.concurrent.CountDownLatch(1)
        val earlySnapshot = AtomicReference<JSONObject?>(null)
        var now = 9_000_000L
        val tShardPath = "/s/v1/t/${VeraCatalogClient.shardOf("tt21209876", 12)}.json"
        val tShardSinglePath = "/s/v1/t/${VeraCatalogClient.shardOf("tt21209877", 12)}.json"
        LocalHttpServer { method, path, _, _, _ ->
            when {
                path == tShardPath -> jsonResp(
                    200,
                    """{"tt21209876":{"id":"tt21209876","catalogId":"tv:127532","media":"tv","tmdbId":127532,"tvdbId":389597,"isAnime":true}}""",
                )
                path == tShardSinglePath -> jsonResp(
                    200,
                    """{"tt21209877":{"id":"tt21209877","catalogId":"tv:127533","media":"tv","tmdbId":127533,"tvdbId":389598,"isAnime":true}}""",
                )
                path.startsWith("/meta/series/tt21209876.json") -> jsonResp(200, """{"meta":{"name":"Solo Leveling","cast":[]}}""")
                path.startsWith("/meta/series/tt21209877.json") -> jsonResp(200, """{"meta":{"name":"Single Poster Anime","cast":[]}}""")
                path.startsWith("/3/find/tt21209876") -> {
                    Thread.sleep(60)
                    jsonResp(200, """{"tv_results":[{"id":127532}],"movie_results":[]}""")
                }
                path.startsWith("/3/find/tt21209877") -> {
                    Thread.sleep(60)
                    jsonResp(200, """{"tv_results":[{"id":127533}],"movie_results":[]}""")
                }
                path.startsWith("/3/tv/127532?") -> {
                    Thread.sleep(250)
                    tmdbFinishedAt.set(System.currentTimeMillis())
                    jsonResp(
                        200,
                        """{"id":127532,"genres":[{"id":16}],"original_language":"ja","origin_country":["JP"],
                          "credits":{"cast":[{"id":1,"name":"Taito Ban","profile_path":"/tb.jpg"}]},
                          "seasons":[{"season_number":1,"poster_path":"/s1.jpg"}],
                          "networks":[{"id":1,"name":"Tokyo MX"}],
                          "production_companies":[{"id":10,"name":"Aniplex"},{"id":11,"name":"A-1 Pictures"}],
                          "images":{"posters":[
                            {"file_path":"/wide1.jpg","iso_639_1":null,"width":1000,"aspect_ratio":0.667,"vote_average":5.5,"vote_count":10},
                            {"file_path":"/wide2.jpg","iso_639_1":null,"width":1200,"aspect_ratio":0.667,"vote_average":5.4,"vote_count":8}
                          ],"logos":[{"file_path":"/logo.png","iso_639_1":"en","vote_average":5.5}]}}""",
                    )
                }
                path.startsWith("/3/tv/127533?") -> jsonResp(
                    200,
                    """{"id":127533,"genres":[{"id":16}],"original_language":"ja","origin_country":["JP"],
                      "credits":{"cast":[{"id":1,"name":"VA","profile_path":"/va.jpg"}]},
                      "seasons":[{"season_number":1,"poster_path":"/s1.jpg"}],
                      "networks":[{"id":1,"name":"Tokyo MX"}],
                      "production_companies":[{"id":10,"name":"Studio A"}],
                      "images":{"posters":[
                        {"file_path":"/only1.jpg","iso_639_1":null,"width":1000,"aspect_ratio":0.667,"vote_average":5.5,"vote_count":10}
                      ],"logos":[{"file_path":"/logo2.png","iso_639_1":"en","vote_average":5.5}]}}""",
                )
                method == "POST" && path == "/v4/login" -> jsonResp(200, """{"data":{"token":"jwt_tok"}}""")
                path == "/v4/series/389597/extended" -> {
                    tvdbStartedAt.compareAndSet(0L, System.currentTimeMillis())
                    releaseTvdb.await(5, java.util.concurrent.TimeUnit.SECONDS)
                    jsonResp(200, """{"data":{"artworks":[{"type":2,"language":"","image":"https://artworks.thetvdb.com/tvdb_sl.jpg","width":1000,"score":9.0}]}}""")
                }
                path == "/v4/series/389598/extended" -> {
                    Thread.sleep(150)
                    jsonResp(200, """{"data":{"artworks":[{"type":2,"language":"","image":"https://artworks.thetvdb.com/tvdb_sp.jpg","width":1000,"score":9.0}]}}""")
                }
                method == "POST" && path == "/graphql" -> {
                    anilistHits.incrementAndGet()
                    jsonResp(429, """{"errors":[{"message":"Too Many Requests."}]}""")
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("anime_fast_about"), clock = { now })
            val settings = PluginSettings(tmdbKey = "tmdb_k", tvdbKey = "tvdb_k")
            val catalog = VeraCatalogClient(
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}",
                staticBaseUrl = "http://127.0.0.1:${srv.port}",
                clientOverride = freshHttp(),
                clock = { now },
            )
            val tmdb = VeraTmdbClient(
                settings = { settings },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val tvdb = VeraTvdbClient(
                settings = { settings },
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}/v4",
                clientOverride = freshHttp(),
                clock = { now },
            )
            val client = VeraAboutClient(
                settings = { settings },
                tmdb = tmdb,
                tvdb = tvdb,
                diskCache = disk,
                cinemetaBase = "http://127.0.0.1:${srv.port}",
                tvmazeBase = "http://127.0.0.1:${srv.port}",
                imageBase = "https://img.test/t/p",
                anilistUrl = "http://127.0.0.1:${srv.port}/graphql",
                clientOverride = freshHttp(),
                clock = { now },
                catalog = catalog,
            )

            // 1. Anime with >=2 wide TMDB posters: onEarly fires BEFORE slow TVDB releases, TVDB started eagerly
            //    from static `isAnime = true`, and AniList 429 does NOT block the 3-day disk cache.
            val job = async(Dispatchers.IO) {
                client.about("series", "tt21209876") { early ->
                    earlySnapshot.set(early)
                    earlyFired.countDown()
                }
            }
            assertTrue(
                "onEarly must fire before slow TVDB finishes (recorded=${srv.recorded.map { "${it.method} ${it.path}" }})",
                earlyFired.await(2, java.util.concurrent.TimeUnit.SECONDS),
            )
            val early = earlySnapshot.get()!!
            assertEquals("https://img.test/t/p/w780/wide1.jpg", early.getString("heroPoster"))
            assertEquals(2, early.getJSONArray("heroPosters").length())
            assertTrue(
                "TVDB should have started eagerly while TMDB was in flight (recorded=${srv.recorded.map { "${it.method} ${it.path}" }})",
                tvdbStartedAt.get() > 0L,
            )
            assertTrue("TVDB should start before or right around TMDB finish, not after 1.5s hedge", tvdbStartedAt.get() <= tmdbFinishedAt.get() + 200L)

            releaseTvdb.countDown()
            val full = job.await()!!
            assertEquals(3, full.getJSONArray("heroPosters").length())
            val key = "veraAbout:v10:series:tt21209876:t${VeraPluginSettings.fingerprint("tmdb_k")}:v${VeraPluginSettings.fingerprint("tvdb_k")}"
            assertNotNull("AniList 429 must NOT mark About shaky or skip disk cache", disk.getJsonObject(key))
            assertEquals(1, anilistHits.get())

            // 2. Anime with only 1 wide TMDB poster while TVDB runs: onEarly omits heroPosters so TVDB's
            //    alternative isn't preempted, then final About includes both TMDB + TVDB posters.
            val singleEarly = AtomicReference<JSONObject?>(null)
            val singleFull = client.about("series", "tt21209877") { singleEarly.set(it) }!!
            assertNotNull(singleEarly.get())
            assertEquals(0, singleEarly.get()!!.getJSONArray("heroPosters").length())
            assertEquals(2, singleFull.getJSONArray("heroPosters").length())
            assertEquals("AniList 429 cooldown suppresses repeat calls within 60s", 1, anilistHits.get())
        }
    }

    @Test
    fun aboutClientPrefetchJoinerReceivesStoredEarlySnapshotBeforeTvdbFinishes() = runBlocking {
        val tmdbDone = java.util.concurrent.CountDownLatch(1)
        val releaseTvdb = java.util.concurrent.CountDownLatch(1)
        val joinerEarlyLatch = java.util.concurrent.CountDownLatch(1)
        val joinerEarly = AtomicReference<JSONObject?>(null)
        LocalHttpServer { method, path, _, _, _ ->
            when {
                path.startsWith("/meta/series/tt22248377.json") -> jsonResp(200, """{"meta":{"name":"Prefetch Anime","cast":[]}}""")
                path.startsWith("/3/find/tt22248377") -> jsonResp(200, """{"tv_results":[{"id":555}],"movie_results":[]}""")
                path.startsWith("/3/tv/555?") -> jsonResp(
                    200,
                    """{"id":555,"genres":[{"id":16}],"original_language":"ja","origin_country":["JP"],
                      "credits":{"cast":[{"id":1,"name":"VA","profile_path":"/v.jpg"}]},
                      "seasons":[{"season_number":1,"poster_path":"/s1.jpg"}],
                      "networks":[{"id":1,"name":"Tokyo MX"}],
                      "production_companies":[{"id":10,"name":"Studio A"}],
                      "images":{"posters":[
                        {"file_path":"/w1.jpg","iso_639_1":null,"width":1000,"aspect_ratio":0.667,"vote_average":5.5,"vote_count":10},
                        {"file_path":"/w2.jpg","iso_639_1":null,"width":1200,"aspect_ratio":0.667,"vote_average":5.4,"vote_count":8}
                      ],"logos":[{"file_path":"/logo.png","iso_639_1":"en","vote_average":5.5}]}}""",
                )
                method == "POST" && path == "/v4/login" -> jsonResp(200, """{"data":{"token":"jwt_p"}}""")
                path.startsWith("/v4/search/remoteid/tt22248377") -> jsonResp(200, """{"data":[{"series":{"id":999}}]}""")
                path == "/v4/series/999/extended" -> {
                    tmdbDone.countDown()
                    releaseTvdb.await(5, java.util.concurrent.TimeUnit.SECONDS)
                    jsonResp(200, """{"data":{"artworks":[{"type":2,"language":"","image":"https://artworks.thetvdb.com/p999.jpg","width":1000,"score":9.0}]}}""")
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("prefetch_join_about"))
            val settings = PluginSettings(tmdbKey = "tmdb_p", tvdbKey = "tvdb_p")
            val tmdb = VeraTmdbClient({ settings }, disk, baseUrl = "http://127.0.0.1:${srv.port}/3", imageBase = "https://img.test/t/p", clientOverride = freshHttp())
            val tvdb = VeraTvdbClient({ settings }, disk, baseUrl = "http://127.0.0.1:${srv.port}/v4", clientOverride = freshHttp())
            val client = VeraAboutClient(
                settings = { settings },
                tmdb = tmdb,
                tvdb = tvdb,
                diskCache = disk,
                cinemetaBase = "http://127.0.0.1:${srv.port}",
                tvmazeBase = "http://127.0.0.1:${srv.port}",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            // Prefetch starts with no onEarly listener; TMDB finishes and TVDB blocks.
            val prefetch = async(Dispatchers.IO) { client.about("series", "tt22248377") }
            assertTrue("TVDB should be reached after TMDB finishes", tmdbDone.await(3, java.util.concurrent.TimeUnit.SECONDS))
            // Title page joins the in-flight prefetch and must get the stored early snapshot immediately.
            val page = async(Dispatchers.IO) {
                client.about("series", "tt22248377") { snap ->
                    joinerEarly.set(snap)
                    joinerEarlyLatch.countDown()
                }
            }
            assertTrue("page joining an in-flight prefetch must receive stored early snapshot before TVDB finishes", joinerEarlyLatch.await(2, java.util.concurrent.TimeUnit.SECONDS))
            assertEquals("https://img.test/t/p/w780/w1.jpg", joinerEarly.get()!!.getString("heroPoster"))
            releaseTvdb.countDown()
            assertEquals(3, page.await()!!.getJSONArray("heroPosters").length())
            assertNotNull(prefetch.await())
        }
    }

    @Test
    fun moreRawKeeps30CandidateBufferFor20ItemMoreLikeThisRows() = runBlocking {
        val recsJson = (1..35).joinToString(",") { i ->
            val id = 1000 + i
            """{"id":$id,"title":"Film $i","release_date":"2020-01-01","poster_path":"/p$i.jpg","genre_ids":[878],"vote_count":1000,"vote_average":7.5}"""
        }
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/3/find/tt0133093") -> jsonResp(200, """{"movie_results":[{"id":603}],"tv_results":[]}""")
                path.startsWith("/3/movie/603") && path.contains("append_to_response=keywords") -> jsonResp(
                    200,
                    """{"id":603,"title":"The Matrix","release_date":"1999-03-31","poster_path":"/m.jpg","genres":[{"id":878}],
                      "keywords":{"keywords":[]},"credits":{"crew":[]},
                      "recommendations":{"results":[$recsJson]},
                      "similar":{"results":[]}}""",
                )
                path.startsWith("/3/movie/603/videos") -> jsonResp(200, """{"results":[]}""")
                Regex("^/3/movie/(\\d+)/external_ids").containsMatchIn(path) -> {
                    val tmdbId = Regex("^/3/movie/(\\d+)/external_ids").find(path)!!.groupValues[1].toInt()
                    jsonResp(200, """{"imdb_id":"tt${9000000 + tmdbId}"}""")
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = { PluginSettings(tmdbKey = "k") }
            val tmdb = VeraTmdbClient(
                settings = settings,
                diskCache = VeraDiskCache(tmp.newFolder("tmdb_more30_disk")),
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val moreLike = VeraMoreLikeEngine(
                settings = settings,
                tmdb = tmdb,
                franchises = VeraFranchiseResolver(imageBase = "https://img.test/t/p"),
            )
            val raw = moreLike.moreRaw("movie", "tt0133093")
            assertTrue(raw.complete)
            assertEquals(30, raw.candidates.size)
            assertEquals("tt9001001", raw.candidates.first().id)
            assertEquals("tt9001030", raw.candidates.last().id)
        }
    }

    @Test
    fun moreRawReturnsPartialResolvedCandidatesAndVideosOnSlowImdbLookupWithoutCaching() = runBlocking {
        val recsJson = (1..24).joinToString(",") { i ->
            val id = 1000 + i
            """{"id":$id,"title":"Film $i","release_date":"2020-01-01","poster_path":"/p$i.jpg","genre_ids":[878],"vote_count":1000,"vote_average":7.5}"""
        }
        val slow = java.util.concurrent.atomic.AtomicBoolean(true)
        val extCalls = java.util.concurrent.atomic.AtomicInteger(0)
        val releaseSlow = java.util.concurrent.CountDownLatch(1)
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/3/find/tt0133093") -> jsonResp(200, """{"movie_results":[{"id":603}],"tv_results":[]}""")
                path.startsWith("/3/movie/603") && path.contains("append_to_response=keywords") -> jsonResp(
                    200,
                    """{"id":603,"title":"The Matrix","release_date":"1999-03-31","poster_path":"/m.jpg","genres":[{"id":878}],
                      "keywords":{"keywords":[]},"credits":{"crew":[]},
                      "recommendations":{"results":[$recsJson]},
                      "similar":{"results":[]}}""",
                )
                path.startsWith("/3/movie/603/videos") -> jsonResp(
                    200,
                    """{"results":[{"key":"trl_keep01","site":"YouTube","type":"Trailer","name":"Trailer","official":true,"published_at":"2020-01-01"}]}""",
                )
                Regex("^/3/movie/(\\d+)/external_ids").containsMatchIn(path) -> {
                    val tmdbId = Regex("^/3/movie/(\\d+)/external_ids").find(path)!!.groupValues[1].toInt()
                    // Dispatchers.IO schedules the 24 coroutines in arbitrary order; stall requests after the
                    // first 6 arrivals rather than by ID so slow requests can never starve all 6 fast slots on CI.
                    if (slow.get() && extCalls.incrementAndGet() > 6) {
                        releaseSlow.await(3_000L, java.util.concurrent.TimeUnit.MILLISECONDS)
                    }
                    jsonResp(200, """{"imdb_id":"tt${9000000 + tmdbId}"}""")
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = { PluginSettings(tmdbKey = "k") }
            val tmdb = VeraTmdbClient(
                settings = settings,
                diskCache = VeraDiskCache(tmp.newFolder("tmdb_more_partial_disk")),
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val moreLike = VeraMoreLikeEngine(
                settings = settings,
                tmdb = tmdb,
                franchises = VeraFranchiseResolver(imageBase = "https://img.test/t/p"),
                moreDeadlineMs = 1_500L,
            )
            val partial = moreLike.moreRaw("movie", "tt0133093")
            assertTrue(partial.tmdb)
            assertFalse("partial soft-deadline answer must stay incomplete so next visit retries", partial.complete)
            assertTrue("returns resolved candidates before outer timeout, got ${partial.candidates.size}", partial.candidates.size in 6..23)
            assertEquals(listOf("trl_keep01"), partial.videos.map { it.key })

            slow.set(false)
            releaseSlow.countDown()
            val full = moreLike.moreRaw("movie", "tt0133093")
            assertTrue(full.complete)
            assertEquals(24, full.candidates.size)
        }
    }

    @Test
    fun collectionRulesEnforceSpecInvariantsAndFormatSubtitles() {
        val raw = listOf(
            VeraCollectionRules.CollectionEntryInput("tt29268110", "movie", "Dune: Part Three", releaseDate = "2026-12-15", poster = "https://img.test/3.jpg"),
            VeraCollectionRules.CollectionEntryInput("tt1160419", "movie", "Dune", releaseDate = "2021-09-15", poster = "https://img.test/1.jpg"),
            VeraCollectionRules.CollectionEntryInput("tt1160419", "movie", "Dune Duplicate", releaseDate = "2021-09-15", poster = "https://img.test/1.jpg"),
            VeraCollectionRules.CollectionEntryInput("tt15239678", "movie", "Dune: Part Two", releaseDate = "2024-02-27", poster = "https://img.test/2.jpg"),
        )
        val built = VeraCollectionRules.buildCollection("Dune Collection", "movie", "tt1160419", "2026-12-13", raw)
        assertNotNull(built)
        assertEquals(listOf("tt1160419", "tt15239678", "tt29268110"), built!!.items.map { it.id })
        assertEquals(listOf(true, false, false), built.items.map { it.current })
        assertEquals(listOf(false, false, true), built.items.map { it.upcoming })

        // Single-item collection is never emitted
        assertNull(VeraCollectionRules.buildCollection("Solo", "movie", "tt1160419", "2026-12-13", raw.take(1)))

        // Viewer filter drops collection if < 2 remain
        assertNull(VeraCollectionRules.filterCollectionForViewer(built, setOf("movie:tt1160419")))
        assertEquals(2, VeraCollectionRules.filterCollectionForViewer(built, setOf("movie:tt1160419", "movie:tt15239678"))?.items?.size)

        // Disjoint More Like This exclusion
        val mlt = VeraCollectionRules.excludeFromMoreLike(built, "tt1160419", listOf("tt15239678", "tt0816692", "tt29268110")) { it }
        assertEquals(listOf("tt0816692"), mlt)

        // Subtitle formatting (including release day & post-release with stale cached upcomingHint = true)
        assertEquals(VeraCollectionRules.Subtitle("Releases Tomorrow", true), VeraCollectionRules.formatSubtitle("2026", "2026-12-14", "2026-12-13"))
        assertEquals(VeraCollectionRules.Subtitle("Releases Tuesday", true), VeraCollectionRules.formatSubtitle("2026", "2026-12-15", "2026-12-13"))
        assertEquals(VeraCollectionRules.Subtitle("Releases Dec 25", true), VeraCollectionRules.formatSubtitle("2026", "2026-12-25", "2026-12-13"))
        assertEquals(VeraCollectionRules.Subtitle("Releases Jun 4, 2027", true), VeraCollectionRules.formatSubtitle("2027", "2027-06-04", "2026-12-13"))
        assertEquals(VeraCollectionRules.Subtitle("2021", false), VeraCollectionRules.formatSubtitle("2021", "2021-09-15", "2026-12-13"))
        assertEquals(VeraCollectionRules.Subtitle("2026", false), VeraCollectionRules.formatSubtitle("2026", "2026-12-15", "2026-12-15", upcomingHint = true))
        assertEquals(VeraCollectionRules.Subtitle("2026", false), VeraCollectionRules.formatSubtitle("2026", "2026-12-15", "2026-12-20", upcomingHint = true))

        // Long 27-film collection window preserves current (film 26) and upcoming (film 27) in chronological order
        val longRaw = (1..27).map { i ->
            val date = when (i) {
                26 -> "2025-05-01"
                27 -> "2099-11-01"
                else -> "${1990 + i}-06-01"
            }
            VeraCollectionRules.CollectionEntryInput("tt${1000 + i}", "movie", "Bond $i", releaseDate = date)
        }
        val longBuilt = VeraCollectionRules.buildCollection("Bond Collection", "movie", "tt1026", "2026-12-13", longRaw)
        assertNotNull(longBuilt)
        assertEquals(24, longBuilt!!.items.size)
        assertTrue(longBuilt.items.any { it.id == "tt1026" && it.current })
        assertTrue(longBuilt.items.any { it.id == "tt1027" && it.upcoming })
        assertTrue(longBuilt.items.none { it.id == "tt1001" })

        // Search "More like…" grid release filter rejects null, blank, Android's literal "null", and upcoming dates
        assertFalse(VeraCollectionRules.isReleasedForSearch(null, null, "2026-12-13"))
        assertFalse(VeraCollectionRules.isReleasedForSearch("null", "null", "2026-12-13"))
        assertFalse(VeraCollectionRules.isReleasedForSearch("", "", "2026-12-13"))
        assertFalse(VeraCollectionRules.isReleasedForSearch("2026", "2026-12-15", "2026-12-13"))
        assertTrue(VeraCollectionRules.isReleasedForSearch("2026", "2026-12-15", "2026-12-15", upcomingHint = true))
        assertTrue(VeraCollectionRules.isReleasedForSearch("2024", "2024-02-27", "2026-12-13"))

        // TVDB editorial filter & Ben 10 / Gumball / Steven Universe named-franchise fallback
        assertTrue(VeraCollectionRules.isTvdbEditorialList("TheTVDB's Best Shows of 2020"))
        assertTrue(VeraCollectionRules.isTvdbNamedFranchiseFallback("Ben 10 Franchise", false, emptyList(), "Ben 10: Alien Force"))
        assertTrue(VeraCollectionRules.isTvdbNamedFranchiseFallback("The Amazing Franchise of Gumball", false, emptyList(), "The Amazing World of Gumball"))
        assertTrue(VeraCollectionRules.isTvdbNamedFranchiseFallback("Steven Universe", false, emptyList(), "Steven Universe"))
        assertFalse(VeraCollectionRules.isTvdbNamedFranchiseFallback("Personal Collection", false, emptyList(), "Ben 10: Alien Force"))
        assertFalse(VeraCollectionRules.isTvdbNamedFranchiseFallback("Cartoon Network Collection", false, emptyList(), "The Amazing World of Gumball"))
        val benPick = VeraCollectionRules.pickTvdbList(
            listOf(
                VeraCollectionRules.TvdbListCandidate(7289, "TheTVDB's Best Shows of 2020", true, emptyList(), List(5) { VeraCollectionRules.TvdbEntityRef(it + 1, 0, it) }),
                VeraCollectionRules.TvdbListCandidate(6624, "Ben 10", false, emptyList(), List(3) { VeraCollectionRules.TvdbEntityRef(it + 1, 0, it) }),
                VeraCollectionRules.TvdbListCandidate(6981, "Ben 10 Franchise", false, emptyList(), List(9) { VeraCollectionRules.TvdbEntityRef(it + 1, 0, it) }),
                VeraCollectionRules.TvdbListCandidate(16473, "Cartoon Network", false, emptyList(), List(4) { VeraCollectionRules.TvdbEntityRef(it + 1, 0, it) }),
            ),
            currentTitle = "Ben 10",
        )
        assertEquals(6981, benPick?.id)
    }

    @Test
    fun tvdbCollectionPicksTightestOfficialFranchiseListAndExcludesFromSeriesMoreLikeThis() = runBlocking {
        LocalHttpServer { method, path, _, _, _ ->
            when {
                method == "POST" && path == "/v4/login" -> jsonResp(200, """{"data":{"token":"jwt-col"}}""")
                path.startsWith("/v4/search/remoteid/tt0903747") -> jsonResp(200, """{"data":[{"series":{"id":81189}}]}""")
                path.startsWith("/v4/series/81189/extended") -> jsonResp(
                    200,
                    """{"data":{"id":81189,"name":"Breaking Bad","firstAired":"2008-01-20","image":"/banners/bb.jpg","lists":[
                      {"id":1,"name":"Emmy Winners","isOfficial":true},
                      {"id":2,"name":"Breaking Bad","isOfficial":true},
                      {"id":3,"name":"Unofficial List","isOfficial":false}
                    ]}}""",
                )
                path.startsWith("/v4/lists/2/extended") -> jsonResp(
                    200,
                    """{"data":{"id":2,"name":"Breaking Bad","entities":[
                      {"order":2,"seriesId":273181},
                      {"order":1,"seriesId":81189},
                      {"order":3,"movieId":9001}
                    ]}}""",
                )
                path.startsWith("/v4/series/273181/extended") -> jsonResp(
                    200,
                    """{"data":{"id":273181,"name":"Better Call Saul","firstAired":"2015-02-08","image":"https://artworks.thetvdb.com/bcs.jpg","remoteIds":[{"type":2,"id":"tt3032476"}]}}""",
                )
                path.startsWith("/v4/movies/9001/extended") -> jsonResp(
                    200,
                    """{"data":{"id":9001,"name":"El Camino","first_release":{"date":"2019-10-11"},"image":"/banners/elc.jpg","remoteIds":[{"sourceName":"IMDB","id":"tt9243946"}]}}""",
                )
                path.startsWith("/3/find/tt0903747") -> jsonResp(200, """{"movie_results":[],"tv_results":[{"id":1396}]}""")
                path.startsWith("/3/tv/1396") && path.contains("append_to_response=keywords") -> jsonResp(
                    200,
                    """{"id":1396,"name":"Breaking Bad","first_air_date":"2008-01-20","poster_path":"/bb.jpg","genres":[{"id":18}],
                      "keywords":{"results":[]},"credits":{"crew":[]},
                      "recommendations":{"results":[
                        {"id":60059,"name":"Better Call Saul","first_air_date":"2015-02-08","poster_path":"/bcs.jpg","genre_ids":[18],"vote_count":500,"vote_average":8.7},
                        {"id":69740,"name":"Ozark","first_air_date":"2017-07-21","poster_path":"/oz.jpg","genre_ids":[18],"vote_count":500,"vote_average":8.2}
                      ]},
                      "similar":{"results":[]}}""",
                )
                path.startsWith("/3/tv/60059/external_ids") -> jsonResp(200, """{"imdb_id":"tt3032476"}""")
                path.startsWith("/3/tv/69740/external_ids") -> jsonResp(200, """{"imdb_id":"tt5071412"}""")
                path.startsWith("/3/tv/1396/videos") -> jsonResp(200, """{"results":[]}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = PluginSettings(tmdbKey = "k", tvdbKey = "tvdb-k")
            val disk = VeraDiskCache(tmp.newFolder("tvdb_col_disk"))
            val net = VeraNet.create(
                settings = { settings },
                diskCache = disk,
                clientOverride = freshHttp(),
                catalogBaseUrl = "",
                tmdbBaseUrl = "http://127.0.0.1:${srv.port}/3",
                tmdbImageBase = "https://img.test/t/p",
                tvdbBaseUrl = "http://127.0.0.1:${srv.port}/v4",
                evictHttpCache = {},
            )
            val raw = net.moreLike.moreRaw("series", "tt0903747")
            assertTrue(raw.complete)
            val col = raw.collection
            assertNotNull(col)
            assertEquals("Breaking Bad", col!!.name)
            assertEquals(listOf("series:tt0903747", "series:tt3032476", "movie:tt9243946"), col.items.map { "${it.type}:${it.id}" })
            assertEquals(listOf("tt5071412"), raw.candidates.map { it.id })
        }
    }

    @Test
    fun sameCreatorSameStemUpcomingSeriesSequelMergesIntoTvdbCollection() = runBlocking {
        LocalHttpServer { method, path, _, _, _ ->
            when {
                method == "POST" && path == "/v4/login" -> jsonResp(200, """{"data":{"token":"jwt-av"}}""")
                path.startsWith("/v4/search/remoteid/tt0417299") -> jsonResp(200, """{"data":[{"series":{"id":74852}}]}""")
                path.startsWith("/v4/series/74852/extended") -> jsonResp(
                    200,
                    """{"data":{"id":74852,"name":"Avatar: The Last Airbender","firstAired":"2005-02-21","lists":[
                      {"id":8116,"name":"Avatar: The Last Airbender Franchise","isOfficial":true}
                    ]}}""",
                )
                path.startsWith("/v4/lists/8116/extended") -> jsonResp(
                    200,
                    """{"data":{"id":8116,"name":"Avatar: The Last Airbender Franchise","entities":[
                      {"order":1,"seriesId":74852},{"order":2,"seriesId":251085}
                    ]}}""",
                )
                path.startsWith("/v4/series/251085/extended") -> jsonResp(
                    200,
                    """{"data":{"id":251085,"name":"The Legend of Korra","firstAired":"2012-04-14","image":"/korra.jpg","remoteIds":[{"type":2,"id":"tt1695360"}]}}""",
                )
                path.startsWith("/3/find/tt0417299") -> jsonResp(200, """{"movie_results":[],"tv_results":[{"id":246}]}""")
                path.startsWith("/3/tv/246") && path.contains("append_to_response=keywords") -> jsonResp(
                    200,
                    """{"id":246,"name":"Avatar: The Last Airbender","first_air_date":"2005-02-21","poster_path":"/atla.jpg","genres":[{"id":16}],
                      "created_by":[{"id":1190517,"name":"Michael Dante DiMartino"}],
                      "keywords":{"results":[]},"credits":{"crew":[]},
                      "recommendations":{"results":[]},"similar":{"results":[]}}""",
                )
                path.startsWith("/3/person/1190517/tv_credits") -> jsonResp(
                    200,
                    """{"crew":[
                      {"id":284833,"name":"Avatar: Seven Havens","first_air_date":"2099-05-01","poster_path":"/sh.jpg","job":"Creator","genre_ids":[16],"vote_count":10,"vote_average":0},
                      {"id":99999,"name":"Other Show","first_air_date":"2020-01-01","poster_path":"/o.jpg","job":"Creator","genre_ids":[16],"vote_count":500,"vote_average":7.8}
                    ]}""",
                )
                path.startsWith("/3/tv/284833/external_ids") -> jsonResp(200, """{"imdb_id":"tt35854736"}""")
                path.startsWith("/3/tv/299999/external_ids") -> jsonResp(200, """{"imdb_id":"tt9999999"}""")
                path.startsWith("/3/tv/99999/external_ids") -> jsonResp(200, """{"imdb_id":"tt0099999"}""")
                path.startsWith("/3/tv/246/videos") -> jsonResp(200, """{"results":[]}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = PluginSettings(tmdbKey = "k", tvdbKey = "tvdb-k")
            val disk = VeraDiskCache(tmp.newFolder("avatar_merge_disk"))
            val net = VeraNet.create(
                settings = { settings },
                diskCache = disk,
                clientOverride = freshHttp(),
                catalogBaseUrl = "",
                tmdbBaseUrl = "http://127.0.0.1:${srv.port}/3",
                tmdbImageBase = "https://img.test/t/p",
                tvdbBaseUrl = "http://127.0.0.1:${srv.port}/v4",
                evictHttpCache = {},
            )
            val raw = net.moreLike.moreRaw("series", "tt0417299")
            assertTrue(raw.complete)
            val col = raw.collection
            assertNotNull(col)
            assertEquals("Avatar: The Last Airbender Franchise", col!!.name)
            assertEquals(listOf("tt0417299", "tt1695360", "tt35854736"), col.items.map { it.id })
            assertEquals(listOf(false, false, true), col.items.map { it.upcoming })
            assertEquals(listOf("tt0099999"), raw.candidates.map { it.id })
        }
    }

    @Test
    fun stalledSameCreatorSequelImdbLookupDoesNotBlankMoreLikeThisOrTrailers() = runBlocking {
        val stallSequel = java.util.concurrent.atomic.AtomicBoolean(true)
        val releaseStall = java.util.concurrent.CountDownLatch(1)
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/3/find/tt0417299") -> jsonResp(200, """{"movie_results":[],"tv_results":[{"id":246}]}""")
                path.startsWith("/3/tv/246") && path.contains("append_to_response=keywords") -> jsonResp(
                    200,
                    """{"id":246,"name":"Avatar: The Last Airbender","first_air_date":"2005-02-21","poster_path":"/atla.jpg","genres":[{"id":16}],
                      "created_by":[{"id":1190517,"name":"Michael Dante DiMartino"}],
                      "keywords":{"results":[]},"credits":{"crew":[]},
                      "recommendations":{"results":[
                        {"id":99999,"name":"Other Show","first_air_date":"2020-01-01","poster_path":"/o.jpg","genre_ids":[16],"vote_count":500,"vote_average":7.8}
                      ]},
                      "similar":{"results":[]}}""",
                )
                path.startsWith("/3/person/1190517/tv_credits") -> jsonResp(
                    200,
                    """{"crew":[
                      {"id":284833,"name":"Avatar: Seven Havens","first_air_date":"2099-05-01","poster_path":"/sh.jpg","job":"Creator","genre_ids":[16],"vote_count":10,"vote_average":0}
                    ]}""",
                )
                path.startsWith("/3/tv/284833/external_ids") -> {
                    if (stallSequel.get()) releaseStall.await(3_000L, java.util.concurrent.TimeUnit.MILLISECONDS)
                    jsonResp(200, """{"imdb_id":"tt35854736"}""")
                }
                path.startsWith("/3/tv/99999/external_ids") -> jsonResp(200, """{"imdb_id":"tt0099999"}""")
                path.startsWith("/3/tv/246/videos") -> jsonResp(
                    200,
                    """{"results":[{"key":"trl_av01","site":"YouTube","type":"Trailer","name":"Trailer","official":true,"published_at":"2020-01-01"}]}""",
                )
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = { PluginSettings(tmdbKey = "k") }
            val tmdb = VeraTmdbClient(
                settings = settings,
                diskCache = VeraDiskCache(tmp.newFolder("avatar_stall_disk")),
                baseUrl = "http://127.0.0.1:${srv.port}/3",
                imageBase = "https://img.test/t/p",
                clientOverride = freshHttp(),
            )
            val moreLike = VeraMoreLikeEngine(
                settings = settings,
                tmdb = tmdb,
                franchises = VeraFranchiseResolver(imageBase = "https://img.test/t/p"),
                moreDeadlineMs = 1_500L,
            )
            val partial = moreLike.moreRaw("series", "tt0417299")
            assertTrue(partial.tmdb)
            assertFalse("stalled sequel lookup must keep partial answer uncached", partial.complete)
            assertEquals(listOf("tt0099999"), partial.candidates.map { it.id })
            assertEquals(listOf("trl_av01"), partial.videos.map { it.key })

            stallSequel.set(false)
            releaseStall.countDown()
            val full = moreLike.moreRaw("series", "tt0417299")
            assertTrue(full.complete)
            assertEquals(listOf("tt0417299", "tt35854736"), full.collection?.items?.map { it.id })
        }
    }

    @Test
    fun movieCollectionMatchesTvdbOfficialFranchiseAndPrefersTmdbPosters() = runBlocking {
        // Pure unit checks for mergeMovieCollections: unaligned TVDB list does not override TMDB; TMDB upcoming sequel merges in
        val tmdbCol = VeraCollectionRules.buildCollection(
            "Madagascar Collection",
            "movie",
            "tt1277953",
            "2026-12-13",
            listOf(
                VeraCollectionRules.CollectionEntryInput("tt0351283", "movie", "Madagascar", releaseDate = "2005-05-25", poster = "https://img.test/t/p/w342/tmdb_m1.jpg"),
                VeraCollectionRules.CollectionEntryInput("tt0479952", "movie", "Madagascar: Escape 2 Africa", releaseDate = "2008-10-30", poster = "https://img.test/t/p/w342/tmdb_m2.jpg"),
                VeraCollectionRules.CollectionEntryInput("tt1277953", "movie", "Madagascar 3: Europe's Most Wanted", releaseDate = "2012-06-06", poster = "https://img.test/t/p/w342/tmdb_m3.jpg"),
                VeraCollectionRules.CollectionEntryInput("tt9999004", "movie", "Madagascar 4", releaseDate = "2099-06-01", poster = "https://img.test/t/p/w342/tmdb_m4.jpg"),
            ),
        )
        val unalignedTvdb = VeraCollectionRules.buildCollection(
            "Talking Animals",
            "movie",
            "tt1277953",
            "2026-12-13",
            listOf(
                VeraCollectionRules.CollectionEntryInput("tt1277953", "movie", "Madagascar 3", releaseDate = "2012-06-06", poster = "https://artworks.thetvdb.com/tvdb_m3.jpg"),
                VeraCollectionRules.CollectionEntryInput("tt2948356", "movie", "Zootopia", releaseDate = "2016-03-04", poster = "https://artworks.thetvdb.com/tvdb_z.jpg"),
            ),
        )
        val keptTmdb = VeraCollectionRules.mergeMovieCollections(tmdbCol, unalignedTvdb, "movie", "tt1277953", "2026-12-13")
        assertEquals("Madagascar Collection", keptTmdb?.name)

        // Studio editorial filter catches plural "Studios" tag and studio list names without catching singular "The Studio"
        assertTrue(VeraCollectionRules.isTvdbEditorialList("Pixar Animation Studios"))
        assertTrue(VeraCollectionRules.isTvdbEditorialList("Pixar", listOf("Studios")))
        assertFalse(VeraCollectionRules.isTvdbEditorialList("The Studio"))

        // Vague TVDB year ("2099") must never downgrade exact TMDB date ("2099-06-01") or upcoming flag
        val vagueDateTvdb = VeraCollectionRules.buildCollection(
            "Madagascar Franchise",
            "movie",
            "tt1277953",
            "2026-12-13",
            listOf(
                VeraCollectionRules.CollectionEntryInput("tt0351283", "movie", "Madagascar", releaseDate = "2005-05-25"),
                VeraCollectionRules.CollectionEntryInput("tt1277953", "movie", "Madagascar 3", releaseDate = "2012-06-06"),
                VeraCollectionRules.CollectionEntryInput("tt9999004", "movie", "Madagascar 4", releaseDate = "2099"),
            ),
        )
        val mergedPrecise = VeraCollectionRules.mergeMovieCollections(tmdbCol, vagueDateTvdb, "movie", "tt1277953", "2026-12-13")
        val mad4 = mergedPrecise?.items?.find { it.id == "tt9999004" }
        assertEquals("2099-06-01", mad4?.releaseDate)
        assertEquals(true, mad4?.upcoming)

        // Broad 35-item universe list merged with 3-film TMDB collection must pin all 3 TMDB direct sequels inside the 24-item window
        val tight3 = VeraCollectionRules.buildCollection(
            "Hero Collection",
            "movie",
            "tt2000001",
            "2026-12-13",
            listOf(
                VeraCollectionRules.CollectionEntryInput("tt2000001", "movie", "Hero 1", releaseDate = "2001-05-01"),
                VeraCollectionRules.CollectionEntryInput("tt2000002", "movie", "Hero 2", releaseDate = "2015-05-01"),
                VeraCollectionRules.CollectionEntryInput("tt2000003", "movie", "Hero 3", releaseDate = "2025-05-01"),
            ),
        )
        val broad35 = VeraCollectionRules.buildCollection(
            "Hero Universe",
            "movie",
            "tt2000001",
            "2026-12-13",
            (1..35).map { i ->
                when (i) {
                    1 -> VeraCollectionRules.CollectionEntryInput("tt2000001", "movie", "Hero 1", releaseDate = "2001-05-01")
                    18 -> VeraCollectionRules.CollectionEntryInput("tt2000002", "movie", "Hero 2", releaseDate = "2015-05-01")
                    35 -> VeraCollectionRules.CollectionEntryInput("tt2000003", "movie", "Hero 3", releaseDate = "2025-05-01")
                    else -> VeraCollectionRules.CollectionEntryInput("tt2000${100 + i}", "movie", "Spin $i", releaseDate = "${1990 + i}-01-01")
                }
            },
            maxItems = 35,
        )
        val mergedBroad = VeraCollectionRules.mergeMovieCollections(tight3, broad35, "movie", "tt2000001", "2026-12-13")
        assertEquals(24, mergedBroad?.items?.size)
        assertTrue(mergedBroad!!.items.any { it.id == "tt2000001" })
        assertTrue(mergedBroad.items.any { it.id == "tt2000002" })
        assertTrue("direct TMDB sequel #3 must stay pinned in 24-item window", mergedBroad.items.any { it.id == "tt2000003" })

        // End-to-end: Madagascar 3 (has TMDB collection) and Penguins of Madagascar (no TMDB collection)
        // resolve to the same "Madagascar Franchise" shelf with identical TMDB posters, and TMDB-only upcoming sequel merges in.
        LocalHttpServer { method, path, _, _, _ ->
            when {
                method == "POST" && path == "/v4/login" -> jsonResp(200, """{"data":{"token":"jwt-mad"}}""")
                path.startsWith("/v4/search/remoteid/tt1277953") -> jsonResp(200, """{"data":[{"movie":{"id":503}}]}""")
                path.startsWith("/v4/search/remoteid/tt1911658") -> jsonResp(200, """{"data":[{"movie":{"id":504}}]}""")
                path.startsWith("/v4/movies/503/extended") -> jsonResp(
                    200,
                    """{"data":{"id":503,"name":"Madagascar 3: Europe's Most Wanted","first_release":{"date":"2012-06-06"},"image":"/tvdb_m3.jpg","remoteIds":[{"sourceName":"IMDB","id":"tt1277953"}],"lists":[
                      {"id":42,"name":"Madagascar Franchise","isOfficial":true},
                      {"id":99,"name":"Madagascar Unofficial","isOfficial":false}
                    ]}}""",
                )
                path.startsWith("/v4/movies/504/extended") -> jsonResp(
                    200,
                    """{"data":{"id":504,"name":"Penguins of Madagascar","first_release":{"date":"2014-11-22"},"image":"/tvdb_p.jpg","remoteIds":[{"sourceName":"IMDB","id":"tt1911658"}],"lists":[
                      {"id":42,"name":"Madagascar Franchise","isOfficial":true}
                    ]}}""",
                )
                path.startsWith("/v4/lists/42/extended") -> jsonResp(
                    200,
                    """{"data":{"id":42,"name":"Madagascar Franchise","entities":[
                      {"order":1,"movieId":501},{"order":2,"movieId":502},{"order":3,"movieId":503},{"order":4,"movieId":504}
                    ]}}""",
                )
                path.startsWith("/v4/movies/501/extended") -> jsonResp(
                    200,
                    """{"data":{"id":501,"name":"Madagascar","first_release":{"date":"2005-05-25"},"image":"/tvdb_m1.jpg","remoteIds":[{"sourceName":"IMDB","id":"tt0351283"}]}}""",
                )
                path.startsWith("/v4/movies/502/extended") -> jsonResp(
                    200,
                    """{"data":{"id":502,"name":"Madagascar: Escape 2 Africa","first_release":{"date":"2008-10-30"},"image":"/tvdb_m2.jpg","remoteIds":[{"sourceName":"IMDB","id":"tt0479952"}]}}""",
                )
                path.startsWith("/3/find/tt0351283") -> jsonResp(200, """{"movie_results":[{"id":953,"title":"Madagascar","poster_path":"/tmdb_m1.jpg"}],"tv_results":[]}""")
                path.startsWith("/3/find/tt0479952") -> jsonResp(200, """{"movie_results":[{"id":10527,"title":"Madagascar: Escape 2 Africa","poster_path":"/tmdb_m2.jpg"}],"tv_results":[]}""")
                path.startsWith("/3/find/tt1277953") -> jsonResp(200, """{"movie_results":[{"id":80321,"title":"Madagascar 3: Europe's Most Wanted","poster_path":"/tmdb_m3.jpg"}],"tv_results":[]}""")
                path.startsWith("/3/find/tt1911658") -> jsonResp(200, """{"movie_results":[{"id":270946,"title":"Penguins of Madagascar","poster_path":"/tmdb_p.jpg"}],"tv_results":[]}""")
                path.startsWith("/3/movie/80321") && path.contains("append_to_response=keywords") -> jsonResp(
                    200,
                    """{"id":80321,"title":"Madagascar 3: Europe's Most Wanted","release_date":"2012-06-06","poster_path":"/tmdb_m3.jpg","genres":[{"id":16}],
                      "belongs_to_collection":{"id":14740,"name":"Madagascar Collection"},
                      "keywords":{"keywords":[]},"credits":{"crew":[]},
                      "recommendations":{"results":[
                        {"id":270946,"title":"Penguins of Madagascar","release_date":"2014-11-22","poster_path":"/tmdb_p.jpg","genre_ids":[16],"vote_count":4000,"vote_average":6.5},
                        {"id":269149,"title":"Zootopia","release_date":"2016-03-04","poster_path":"/tmdb_z.jpg","genre_ids":[16],"vote_count":15000,"vote_average":7.8}
                      ]},
                      "similar":{"results":[]}}""",
                )
                path.startsWith("/3/movie/270946") && path.contains("append_to_response=keywords") -> jsonResp(
                    200,
                    """{"id":270946,"title":"Penguins of Madagascar","release_date":"2014-11-22","poster_path":"/tmdb_p.jpg","genres":[{"id":16}],
                      "keywords":{"keywords":[]},"credits":{"crew":[]},
                      "recommendations":{"results":[
                        {"id":80321,"title":"Madagascar 3: Europe's Most Wanted","release_date":"2012-06-06","poster_path":"/tmdb_m3.jpg","genre_ids":[16],"vote_count":5000,"vote_average":6.6},
                        {"id":269149,"title":"Zootopia","release_date":"2016-03-04","poster_path":"/tmdb_z.jpg","genre_ids":[16],"vote_count":15000,"vote_average":7.8}
                      ]},
                      "similar":{"results":[]}}""",
                )
                path.startsWith("/3/collection/14740") -> jsonResp(
                    200,
                    """{"id":14740,"name":"Madagascar Collection","parts":[
                      {"id":953,"title":"Madagascar","release_date":"2005-05-25","poster_path":"/tmdb_m1.jpg"},
                      {"id":10527,"title":"Madagascar: Escape 2 Africa","release_date":"2008-10-30","poster_path":"/tmdb_m2.jpg"},
                      {"id":80321,"title":"Madagascar 3: Europe's Most Wanted","release_date":"2012-06-06","poster_path":"/tmdb_m3.jpg"},
                      {"id":999904,"title":"Madagascar 4","release_date":"2099-06-01","poster_path":"/tmdb_m4.jpg"}
                    ]}""",
                )
                path.startsWith("/3/movie/953/external_ids") -> jsonResp(200, """{"imdb_id":"tt0351283"}""")
                path.startsWith("/3/movie/10527/external_ids") -> jsonResp(200, """{"imdb_id":"tt0479952"}""")
                path.startsWith("/3/movie/999904/external_ids") -> jsonResp(200, """{"imdb_id":"tt9999004"}""")
                path.startsWith("/3/movie/269149/external_ids") -> jsonResp(200, """{"imdb_id":"tt2948356"}""")
                path.startsWith("/3/movie/80321/videos") -> jsonResp(200, """{"results":[]}""")
                path.startsWith("/3/movie/270946/videos") -> jsonResp(200, """{"results":[]}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = PluginSettings(tmdbKey = "k", tvdbKey = "tvdb-k")
            val disk = VeraDiskCache(tmp.newFolder("madagascar_consistency_disk"))
            val net = VeraNet.create(
                settings = { settings },
                diskCache = disk,
                clientOverride = freshHttp(),
                catalogBaseUrl = "",
                tmdbBaseUrl = "http://127.0.0.1:${srv.port}/3",
                tmdbImageBase = "https://img.test/t/p",
                tvdbBaseUrl = "http://127.0.0.1:${srv.port}/v4",
                evictHttpCache = {},
            )

            val mad3 = net.moreLike.moreRaw("movie", "tt1277953")
            val penguins = net.moreLike.moreRaw("movie", "tt1911658")

            assertTrue(mad3.complete)
            assertTrue(penguins.complete)
            assertEquals("Madagascar Franchise", mad3.collection?.name)
            assertEquals("Madagascar Franchise", penguins.collection?.name)

            val expectedPenguinIds = listOf("tt0351283", "tt0479952", "tt1277953", "tt1911658")
            val expectedMad3Ids = listOf("tt0351283", "tt0479952", "tt1277953", "tt1911658", "tt9999004")
            val expectedPosters = listOf(
                "https://img.test/t/p/w342/tmdb_m1.jpg",
                "https://img.test/t/p/w342/tmdb_m2.jpg",
                "https://img.test/t/p/w342/tmdb_m3.jpg",
                "https://img.test/t/p/w342/tmdb_p.jpg",
            )
            assertEquals(expectedMad3Ids, mad3.collection?.items?.map { it.id })
            assertEquals(true, mad3.collection?.items?.last()?.upcoming)
            assertEquals(expectedPenguinIds, penguins.collection?.items?.map { it.id })
            assertEquals(expectedPosters, mad3.collection?.items?.take(4)?.map { it.poster })
            assertEquals(expectedPosters, penguins.collection?.items?.map { it.poster })
            // Penguins is in Madagascar 3's Collection shelf, so it must stay out of More Like This
            assertEquals(listOf("tt2948356"), mad3.candidates.map { it.id })
            assertEquals(listOf("tt2948356"), penguins.candidates.map { it.id })
        }
    }

    @Test
    fun slowTvdbPreservesTmdbMovieCollectionAndRetriesOnNextVisit() = runBlocking {
        val stallTvdb = java.util.concurrent.atomic.AtomicBoolean(true)
        val releaseTvdb = java.util.concurrent.CountDownLatch(1)
        LocalHttpServer { method, path, _, _, _ ->
            when {
                method == "POST" && path == "/v4/login" -> jsonResp(200, """{"data":{"token":"jwt-slow"}}""")
                path.startsWith("/v4/search/remoteid/tt1277953") -> {
                    if (stallTvdb.get()) releaseTvdb.await(4_000L, java.util.concurrent.TimeUnit.MILLISECONDS)
                    jsonResp(200, """{"data":[{"movie":{"id":503}}]}""")
                }
                path.startsWith("/v4/movies/503/extended") -> jsonResp(
                    200,
                    """{"data":{"id":503,"name":"Madagascar 3","first_release":{"date":"2012-06-06"},"lists":[
                      {"id":42,"name":"Madagascar Franchise","isOfficial":true}
                    ]}}""",
                )
                path.startsWith("/v4/lists/42/extended") -> jsonResp(
                    200,
                    """{"data":{"id":42,"name":"Madagascar Franchise","entities":[
                      {"order":1,"movieId":501},{"order":2,"movieId":503},{"order":3,"movieId":504}
                    ]}}""",
                )
                path.startsWith("/v4/movies/501/extended") -> jsonResp(
                    200,
                    """{"data":{"id":501,"name":"Madagascar","first_release":{"date":"2005-05-25"},"remoteIds":[{"sourceName":"IMDB","id":"tt0351283"}]}}""",
                )
                path.startsWith("/v4/movies/504/extended") -> jsonResp(
                    200,
                    """{"data":{"id":504,"name":"Penguins of Madagascar","first_release":{"date":"2014-11-22"},"remoteIds":[{"sourceName":"IMDB","id":"tt1911658"}]}}""",
                )
                path.startsWith("/3/find/tt1277953") -> jsonResp(200, """{"movie_results":[{"id":80321,"title":"Madagascar 3","poster_path":"/tmdb_m3.jpg"}],"tv_results":[]}""")
                path.startsWith("/3/find/tt0351283") -> jsonResp(200, """{"movie_results":[{"id":953,"title":"Madagascar","poster_path":"/tmdb_m1.jpg"}],"tv_results":[]}""")
                path.startsWith("/3/find/tt1911658") -> jsonResp(200, """{"movie_results":[{"id":270946,"title":"Penguins of Madagascar","poster_path":"/tmdb_p.jpg"}],"tv_results":[]}""")
                path.startsWith("/3/movie/80321") && path.contains("append_to_response=keywords") -> jsonResp(
                    200,
                    """{"id":80321,"title":"Madagascar 3","release_date":"2012-06-06","poster_path":"/tmdb_m3.jpg","genres":[{"id":16}],
                      "belongs_to_collection":{"id":14740,"name":"Madagascar Collection"},
                      "keywords":{"keywords":[]},"credits":{"crew":[]},
                      "recommendations":{"results":[
                        {"id":269149,"title":"Zootopia","release_date":"2016-03-04","poster_path":"/tmdb_z.jpg","genre_ids":[16],"vote_count":15000,"vote_average":7.8}
                      ]},
                      "similar":{"results":[]}}""",
                )
                path.startsWith("/3/collection/14740") -> jsonResp(
                    200,
                    """{"id":14740,"name":"Madagascar Collection","parts":[
                      {"id":953,"title":"Madagascar","release_date":"2005-05-25","poster_path":"/tmdb_m1.jpg"},
                      {"id":80321,"title":"Madagascar 3","release_date":"2012-06-06","poster_path":"/tmdb_m3.jpg"}
                    ]}""",
                )
                path.startsWith("/3/movie/953/external_ids") -> jsonResp(200, """{"imdb_id":"tt0351283"}""")
                path.startsWith("/3/movie/269149/external_ids") -> jsonResp(200, """{"imdb_id":"tt2948356"}""")
                path.startsWith("/3/movie/80321/videos") -> jsonResp(200, """{"results":[]}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = PluginSettings(tmdbKey = "k", tvdbKey = "tvdb-k")
            val disk = VeraDiskCache(tmp.newFolder("madagascar_slow_tvdb_disk"))
            val net = VeraNet.create(
                settings = { settings },
                diskCache = disk,
                clientOverride = freshHttp(),
                catalogBaseUrl = "",
                tmdbBaseUrl = "http://127.0.0.1:${srv.port}/3",
                tmdbImageBase = "https://img.test/t/p",
                tvdbBaseUrl = "http://127.0.0.1:${srv.port}/v4",
                moreDeadlineMs = 6_200L,
                evictHttpCache = {},
            )

            try {
                val slow = net.moreLike.moreRaw("movie", "tt1277953")
                assertFalse("slow TVDB must leave answer uncached for retry", slow.complete)
                assertEquals("Madagascar Collection", slow.collection?.name)
                assertEquals(listOf("tt0351283", "tt1277953"), slow.collection?.items?.map { it.id })
                assertEquals(listOf("tt2948356"), slow.candidates.map { it.id })

                stallTvdb.set(false)
                releaseTvdb.countDown()
                val recovered = net.moreLike.moreRaw("movie", "tt1277953")
                assertTrue(recovered.complete)
                assertEquals("Madagascar Franchise", recovered.collection?.name)
                assertEquals(listOf("tt0351283", "tt1277953", "tt1911658"), recovered.collection?.items?.map { it.id })
            } finally {
                stallTvdb.set(false)
                releaseTvdb.countDown()
            }
        }
    }

    @Test
    fun movieTmdbCollectionIgnoresUnofficialTvdbList() = runBlocking {
        LocalHttpServer { method, path, _, _, _ ->
            when {
                method == "POST" && path == "/v4/login" -> jsonResp(200, """{"data":{"token":"jwt-unoff"}}""")
                path.startsWith("/v4/search/remoteid/tt1277953") -> jsonResp(200, """{"data":[{"movie":{"id":503}}]}""")
                path.startsWith("/v4/movies/503/extended") -> jsonResp(
                    200,
                    """{"data":{"id":503,"name":"Madagascar 3","first_release":{"date":"2012-06-06"},"lists":[
                      {"id":99,"name":"Madagascar Franchise","isOfficial":false}
                    ]}}""",
                )
                path.startsWith("/v4/lists/99/extended") -> jsonResp(
                    200,
                    """{"data":{"id":99,"name":"Madagascar Franchise","entities":[
                      {"order":1,"movieId":501},{"order":2,"movieId":503},{"order":3,"movieId":504}
                    ]}}""",
                )
                path.startsWith("/3/find/tt1277953") -> jsonResp(200, """{"movie_results":[{"id":80321}],"tv_results":[]}""")
                path.startsWith("/3/movie/80321") && path.contains("append_to_response=keywords") -> jsonResp(
                    200,
                    """{"id":80321,"title":"Madagascar 3","release_date":"2012-06-06","poster_path":"/tmdb_m3.jpg","genres":[{"id":16}],
                      "belongs_to_collection":{"id":14740,"name":"Madagascar Collection"},
                      "keywords":{"keywords":[]},"credits":{"crew":[]},
                      "recommendations":{"results":[]},"similar":{"results":[]}}""",
                )
                path.startsWith("/3/collection/14740") -> jsonResp(
                    200,
                    """{"id":14740,"name":"Madagascar Collection","parts":[
                      {"id":953,"title":"Madagascar","release_date":"2005-05-25","poster_path":"/tmdb_m1.jpg"},
                      {"id":80321,"title":"Madagascar 3","release_date":"2012-06-06","poster_path":"/tmdb_m3.jpg"}
                    ]}""",
                )
                path.startsWith("/3/movie/953/external_ids") -> jsonResp(200, """{"imdb_id":"tt0351283"}""")
                path.startsWith("/3/movie/80321/videos") -> jsonResp(200, """{"results":[]}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = PluginSettings(tmdbKey = "k", tvdbKey = "tvdb-k")
            val disk = VeraDiskCache(tmp.newFolder("madagascar_unoff_disk"))
            val net = VeraNet.create(
                settings = { settings },
                diskCache = disk,
                clientOverride = freshHttp(),
                catalogBaseUrl = "",
                tmdbBaseUrl = "http://127.0.0.1:${srv.port}/3",
                tmdbImageBase = "https://img.test/t/p",
                tvdbBaseUrl = "http://127.0.0.1:${srv.port}/v4",
                evictHttpCache = {},
            )
            val res = net.moreLike.moreRaw("movie", "tt1277953")
            assertTrue(res.complete)
            assertEquals("Madagascar Collection", res.collection?.name)
            assertEquals(listOf("tt0351283", "tt1277953"), res.collection?.items?.map { it.id })
        }
    }

    @Test
    fun seriesCollectionsSymmetricAcrossAnchorTvdbAndOriginalSeriesCreator() = runBlocking {
        // Pure rules matching CollectionSpec.lean
        assertEquals(1, VeraCollectionRules.tvdbNamedFranchiseTier("Steven Universe", false, emptyList(), "Steven Universe Future"))
        assertEquals(2, VeraCollectionRules.tvdbNamedFranchiseTier("Breaking Bad Franchise", false, emptyList(), "Breaking Bad Minisodes"))
        assertEquals(0, VeraCollectionRules.tvdbNamedFranchiseTier("Marvel Franchise", false, emptyList(), "Marvel's Daredevil"))
        assertEquals(0, VeraCollectionRules.tvdbNamedFranchiseTier("Action", false, emptyList(), "Action Man"))
        assertEquals(0, VeraCollectionRules.tvdbNamedFranchiseTier("Dark Universe", false, emptyList(), "Dark Matter"))
        assertTrue(VeraCollectionRules.stemMatches("steven universe", "steven universe future"))
        assertTrue(VeraCollectionRules.stemMatches("steven universe future", "steven universe"))
        assertTrue(VeraCollectionRules.seriesCreditEligible("Original Series Creator", 10.0, listOf(16, 35), listOf(16, 10759), false))
        assertFalse(VeraCollectionRules.seriesCreditEligible("Original Series Creator", 15.0, listOf(16, 10759), listOf(10759, 18), false))
        assertFalse(VeraCollectionRules.seriesCreditEligible("Original Series Creator", 10.0, listOf(16, 10759), listOf(16, 10759), true))
        assertFalse(VeraCollectionRules.seriesCreditEligible("Executive Producer", 4.0, listOf(18, 10765), listOf(99), false))

        var slowAtlaExtMs = 0L
        LocalHttpServer { method, path, _, _, _ ->
            when {
                method == "POST" && path == "/v4/login" -> jsonResp(200, """{"data":{"token":"jwt-sym"}}""")
                path.startsWith("/v4/search/remoteid/tt0417299") -> jsonResp(200, """{"data":[{"series":{"id":74852}}]}""")
                path.startsWith("/v4/search/remoteid/tt1695360") -> jsonResp(200, """{"data":[{"series":{"id":251085}}]}""")
                path.startsWith("/v4/search/remoteid/tt35854736") -> jsonResp(200, """{"data":[{"series":{"id":460458}}]}""")
                path.startsWith("/v4/search/remoteid/tt1305826") ||
                    path.startsWith("/v4/search/remoteid/tt11165358") ||
                    path.startsWith("/v4/search/remoteid/tt15248880") ->
                    jsonResp(200, """{"data":[{"series":{"id":152831}}]}""")
                path.startsWith("/v4/series/74852/extended") -> jsonResp(
                    200,
                    """{"data":{"id":74852,"name":"Avatar: The Last Airbender","firstAired":"2005-02-21","image":"/tvdb_atla.jpg","remoteIds":[{"sourceName":"IMDB","id":"tt0417299"}],"lists":[{"id":8116,"name":"Avatar: The Last Airbender Franchise","isOfficial":true}]}}""",
                )
                path.startsWith("/v4/series/251085/extended") -> jsonResp(
                    200,
                    """{"data":{"id":251085,"name":"The Legend of Korra","firstAired":"2012-04-14","image":"/tvdb_korra.jpg","remoteIds":[{"sourceName":"IMDB","id":"tt1695360"}],"lists":[{"id":8116,"name":"Avatar: The Last Airbender Franchise","isOfficial":true}]}}""",
                )
                path.startsWith("/v4/series/460458/extended") -> jsonResp(200, """{"data":{"id":460458,"name":"Avatar: Seven Havens","firstAired":"2026-10-09","lists":[]}}""")
                path.startsWith("/v4/series/152831/extended") -> jsonResp(200, """{"data":{"id":152831,"name":"Adventure Time","firstAired":"2010-04-05","lists":[]}}""")
                path.startsWith("/v4/lists/8116/extended") -> jsonResp(
                    200,
                    """{"data":{"id":8116,"name":"Avatar: The Last Airbender Franchise","entities":[{"order":1,"seriesId":74852},{"order":2,"seriesId":251085}]}}""",
                )
                path.startsWith("/3/find/tt0417299") -> jsonResp(200, """{"tv_results":[{"id":246,"name":"Avatar: The Last Airbender","first_air_date":"2005-02-21","poster_path":"/atla.jpg"}],"movie_results":[]}""")
                path.startsWith("/3/find/tt1695360") -> jsonResp(200, """{"tv_results":[{"id":33880,"name":"The Legend of Korra","first_air_date":"2012-04-14","poster_path":"/korra.jpg"}],"movie_results":[]}""")
                path.startsWith("/3/find/tt35854736") -> jsonResp(200, """{"tv_results":[{"id":284833,"name":"Avatar: Seven Havens","first_air_date":"2026-10-09","poster_path":"/sh.jpg"}],"movie_results":[]}""")
                path.startsWith("/3/find/tt1305826") -> jsonResp(200, """{"tv_results":[{"id":15260,"name":"Adventure Time","first_air_date":"2010-04-05","poster_path":"/at.jpg"}],"movie_results":[]}""")
                path.startsWith("/3/find/tt11165358") -> jsonResp(200, """{"tv_results":[{"id":94810,"name":"Adventure Time: Distant Lands","first_air_date":"2020-06-25","poster_path":"/dl.jpg"}],"movie_results":[]}""")
                path.startsWith("/3/find/tt15248880") -> jsonResp(200, """{"tv_results":[{"id":131378,"name":"Adventure Time: Fionna and Cake","first_air_date":"2023-08-31","poster_path":"/fc.jpg"}],"movie_results":[]}""")
                path.startsWith("/3/tv/246") && !path.contains("external_ids") && !path.contains("/videos") -> jsonResp(
                    200,
                    """{"id":246,"name":"Avatar: The Last Airbender","first_air_date":"2005-02-21","poster_path":"/atla.jpg","genres":[{"id":16}],"created_by":[{"id":11}],"keywords":{"results":[]},"credits":{"crew":[]},"recommendations":{"results":[]},"similar":{"results":[]}}""",
                )
                path.startsWith("/3/tv/33880") && !path.contains("external_ids") && !path.contains("/videos") -> jsonResp(
                    200,
                    """{"id":33880,"name":"The Legend of Korra","first_air_date":"2012-04-14","poster_path":"/korra.jpg","genres":[{"id":16}],"created_by":[{"id":99}],"keywords":{"results":[]},"credits":{"crew":[]},"recommendations":{"results":[]},"similar":{"results":[]}}""",
                )
                path.startsWith("/3/tv/284833") && !path.contains("external_ids") && !path.contains("/videos") -> jsonResp(
                    200,
                    """{"id":284833,"name":"Avatar: Seven Havens","first_air_date":"2026-10-09","poster_path":"/sh.jpg","genres":[{"id":16}],"created_by":[{"id":11}],"keywords":{"results":[]},"credits":{"crew":[]},"recommendations":{"results":[{"id":33880,"name":"The Legend of Korra","first_air_date":"2012-04-14","poster_path":"/korra.jpg","genre_ids":[16],"vote_count":2000,"vote_average":8.0}]},"similar":{"results":[]}}""",
                )
                path.startsWith("/3/tv/15260") && !path.contains("external_ids") && !path.contains("/videos") -> jsonResp(
                    200,
                    """{"id":15260,"name":"Adventure Time","first_air_date":"2010-04-05","poster_path":"/at.jpg","genres":[{"id":16}],"created_by":[{"id":22}],"keywords":{"results":[]},"credits":{"crew":[]},"recommendations":{"results":[]},"similar":{"results":[]}}""",
                )
                path.startsWith("/3/tv/94810") && !path.contains("external_ids") && !path.contains("/videos") -> jsonResp(
                    200,
                    """{"id":94810,"name":"Adventure Time: Distant Lands","first_air_date":"2020-06-25","poster_path":"/dl.jpg","genres":[{"id":16}],"created_by":[{"id":22}],"keywords":{"results":[]},"credits":{"crew":[]},"recommendations":{"results":[]},"similar":{"results":[]}}""",
                )
                path.startsWith("/3/tv/131378") && !path.contains("external_ids") && !path.contains("/videos") -> jsonResp(
                    200,
                    """{"id":131378,"name":"Adventure Time: Fionna and Cake","first_air_date":"2023-08-31","poster_path":"/fc.jpg","genres":[{"id":16}],"created_by":[{"id":33}],"keywords":{"results":[]},"credits":{"crew":[]},"recommendations":{"results":[]},"similar":{"results":[]}}""",
                )
                path.startsWith("/3/person/11/tv_credits") -> jsonResp(
                    200,
                    """{"crew":[
                      {"id":246,"name":"Avatar: The Last Airbender","first_air_date":"2005-02-21","poster_path":"/atla.jpg","genre_ids":[16],"job":"Creator"},
                      {"id":33880,"name":"The Legend of Korra","first_air_date":"2012-04-14","poster_path":"/korra.jpg","genre_ids":[16],"job":"Creator"},
                      {"id":284833,"name":"Avatar: Seven Havens","first_air_date":"2026-10-09","poster_path":"/sh.jpg","genre_ids":[16],"job":"Creator"},
                      {"id":82452,"name":"Avatar: The Last Airbender","first_air_date":"2024-02-22","poster_path":"/live.jpg","genre_ids":[18,10759],"job":"Original Series Creator","episode_count":8}
                    ]}""",
                )
                path.startsWith("/3/person/99/tv_credits") -> jsonResp(
                    200,
                    """{"crew":[
                      {"id":33880,"name":"The Legend of Korra","first_air_date":"2012-04-14","poster_path":"/korra.jpg","genre_ids":[16],"job":"Creator"},
                      {"id":299999,"name":"Avatar: Fire & Ash","first_air_date":"2027-05-01","poster_path":"/fa.jpg","genre_ids":[16],"job":"Creator"}
                    ]}""",
                )
                path.startsWith("/3/person/22/tv_credits") -> jsonResp(
                    200,
                    """{"crew":[
                      {"id":15260,"name":"Adventure Time","first_air_date":"2010-04-05","poster_path":"/at.jpg","genre_ids":[16],"job":"Creator"},
                      {"id":94810,"name":"Adventure Time: Distant Lands","first_air_date":"2020-06-25","poster_path":"/dl.jpg","genre_ids":[16],"job":"Creator"},
                      {"id":131378,"name":"Adventure Time: Fionna and Cake","first_air_date":"2023-08-31","poster_path":"/fc.jpg","genre_ids":[16],"job":"Original Series Creator","episode_count":10},
                      {"id":326337,"name":"Adventure Time: Bubblegum & Marceline","first_air_date":"","poster_path":"/bm.jpg","genre_ids":[16],"job":"Original Series Creator","episode_count":10},
                      {"id":555555,"name":"Adventure Time: Making Of","first_air_date":"2021-01-01","poster_path":"/doc.jpg","genre_ids":[99],"job":"Executive Producer","episode_count":4}
                    ]}""",
                )
                path.startsWith("/3/person/33/tv_credits") -> jsonResp(
                    200,
                    """{"crew":[
                      {"id":15260,"name":"Adventure Time","first_air_date":"2010-04-05","poster_path":"/at.jpg","genre_ids":[16],"job":"Writer","episode_count":13},
                      {"id":94810,"name":"Adventure Time: Distant Lands","first_air_date":"2020-06-25","poster_path":"/dl.jpg","genre_ids":[16],"job":"Executive Producer","episode_count":4},
                      {"id":131378,"name":"Adventure Time: Fionna and Cake","first_air_date":"2023-08-31","poster_path":"/fc.jpg","genre_ids":[16],"job":"Creator"},
                      {"id":326337,"name":"Adventure Time: Bubblegum & Marceline","first_air_date":"","poster_path":"/bm.jpg","genre_ids":[16],"job":"Creator"}
                    ]}""",
                )
                path.startsWith("/3/tv/246/external_ids") -> {
                    if (slowAtlaExtMs > 0L) Thread.sleep(slowAtlaExtMs)
                    jsonResp(200, """{"imdb_id":"tt0417299"}""")
                }
                path.startsWith("/3/tv/284833/external_ids") -> jsonResp(200, """{"imdb_id":"tt35854736"}""")
                path.startsWith("/3/tv/299999/external_ids") -> jsonResp(200, """{"imdb_id":"tt9999999"}""")
                path.startsWith("/3/tv/15260/external_ids") -> jsonResp(200, """{"imdb_id":"tt1305826"}""")
                path.startsWith("/3/tv/94810/external_ids") -> jsonResp(200, """{"imdb_id":"tt11165358"}""")
                path.startsWith("/3/tv/131378/external_ids") -> jsonResp(200, """{"imdb_id":"tt15248880"}""")
                path.startsWith("/3/tv/326337/external_ids") -> jsonResp(200, """{"imdb_id":"tt43616818"}""")
                path.startsWith("/3/tv/555555/external_ids") -> jsonResp(200, """{"imdb_id":"tt5555555"}""")
                path.contains("/videos") -> jsonResp(200, """{"results":[]}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = PluginSettings(tmdbKey = "k", tvdbKey = "tvdb-k")
            val disk = VeraDiskCache(tmp.newFolder("series_sym_disk"))

            // Slow external_ids consumes extraBudget so anchor TVDB lookup is skipped (< 800 ms left): must mark complete = false and recover on retry
            slowAtlaExtMs = 300L
            val tightNet = VeraNet.create(
                settings = { settings },
                diskCache = disk,
                clientOverride = freshHttp(),
                catalogBaseUrl = "",
                tmdbBaseUrl = "http://127.0.0.1:${srv.port}/3",
                tmdbImageBase = "https://img.test/t/p",
                tvdbBaseUrl = "http://127.0.0.1:${srv.port}/v4",
                moreDeadlineMs = 3_200L,
                evictHttpCache = {},
            )
            val slowSh = tightNet.moreLike.moreRaw("series", "tt35854736")
            assertFalse("skipped anchor TVDB must not be marked complete", slowSh.complete)
            assertEquals("Avatar Collection", slowSh.collection?.name)
            assertEquals(listOf("tt0417299", "tt35854736"), slowSh.collection?.items?.map { it.id })
            slowAtlaExtMs = 0L

            val net = VeraNet.create(
                settings = { settings },
                diskCache = disk,
                clientOverride = freshHttp(),
                catalogBaseUrl = "",
                tmdbBaseUrl = "http://127.0.0.1:${srv.port}/3",
                tmdbImageBase = "https://img.test/t/p",
                tvdbBaseUrl = "http://127.0.0.1:${srv.port}/v4",
                evictHttpCache = {},
            )

            // Bounded 1-peer scan checks anchor ATLA's creator 11 here, not non-anchor Korra's creator 99 (full multi-hop symmetry is deferred to /v1/franchise).
            val sh = net.moreLike.moreRaw("series", "tt35854736")
            assertTrue(sh.complete)
            assertEquals("Avatar: The Last Airbender Franchise", sh.collection?.name)
            assertEquals(listOf("tt0417299", "tt1695360", "tt35854736"), sh.collection?.items?.map { it.id })
            assertTrue(sh.collection?.items?.first { it.id == "tt35854736" }?.current == true)
            assertTrue(sh.collection?.items?.first { it.id == "tt0417299" }?.current == false)
            assertFalse(sh.candidates.any { it.id == "tt1695360" })

            val korra = net.moreLike.moreRaw("series", "tt1695360")
            assertTrue(korra.complete)
            assertEquals("Avatar: The Last Airbender Franchise", korra.collection?.name)
            assertEquals(listOf("tt0417299", "tt1695360", "tt35854736", "tt9999999"), korra.collection?.items?.map { it.id })

            val atla = net.moreLike.moreRaw("series", "tt0417299")
            assertTrue(atla.complete)
            assertEquals("Avatar: The Last Airbender Franchise", atla.collection?.name)
            assertEquals(listOf("tt0417299", "tt1695360", "tt35854736", "tt9999999"), atla.collection?.items?.map { it.id })

            for (atId in listOf("tt1305826", "tt11165358", "tt15248880")) {
                val r = net.moreLike.moreRaw("series", atId)
                assertTrue(r.complete)
                assertEquals("Adventure Time Collection", r.collection?.name)
                assertEquals(listOf("tt1305826", "tt11165358", "tt15248880", "tt43616818"), r.collection?.items?.map { it.id })
            }
        }
    }

    @Test
    fun collectionsEdgeCasesPostViewerWindowingSearchMoreRowsAndKeylessFranchise() = runBlocking {
        // 1. Post-viewer windowing: 30-item franchise with kids-safe items at indices 0, 27, 29 and direct sequels pinned at 0, 1
        val rawEntries = (0 until 30).map { i ->
            VeraCollectionRules.CollectionEntryInput(
                id = "tt300${i.toString().padStart(4, '0')}",
                type = "movie",
                name = "Entry $i",
                releaseDate = "${1995 + i}-05-01",
            )
        }
        val unwindowed = VeraCollectionRules.buildCollection(
            name = "Big Franchise",
            currentType = "movie",
            currentId = "tt3000029",
            todayIso = "2026-12-14",
            rawEntries = rawEntries,
            maxItems = VeraCollectionRules.COLLECTION_RAW_MAX_ITEMS,
            isExtraPinned = { it.id == "tt3000000" || it.id == "tt3000001" },
            requireCurrent = true,
        )
        assertNotNull(unwindowed)
        assertEquals(30, unwindowed!!.items.size)
        val kidsFiltered = VeraCollectionRules.filterCollectionForViewer(
            unwindowed,
            setOf("movie:tt3000000", "movie:tt3000027", "movie:tt3000029"),
        )
        assertEquals(listOf("tt3000000", "tt3000027", "tt3000029"), kidsFiltered?.items?.map { it.id })
        val adultWindowed = VeraCollectionRules.filterCollectionForViewer(
            unwindowed,
            unwindowed.items.mapTo(HashSet()) { "${it.type}:${it.id}" },
        )
        assertEquals(24, adultWindowed?.items?.size)
        assertTrue(adultWindowed!!.items.any { it.id == "tt3000000" })
        assertTrue(adultWindowed.items.any { it.id == "tt3000001" })
        assertTrue(adultWindowed.items.any { it.id == "tt3000029" && it.current })

        // 2. requireCurrent rejects lists missing the active title
        assertNull(
            VeraCollectionRules.buildCollection(
                name = "Wrong List",
                currentType = "movie",
                currentId = "tt9999999",
                todayIso = "2026-12-14",
                rawEntries = rawEntries.take(3),
                requireCurrent = true,
            ),
        )

        // 3. searchMoreRows caps leading collection items at 4 chronologically nearest, then `like`, then tail backfill up to 20
        val colJson = JSONArray()
        for (i in 0 until 24) {
            colJson.put(
                JSONObject()
                    .put("id", "tt100${i.toString().padStart(2, '0')}")
                    .put("type", "movie")
                    .put("name", "Bond $i")
                    .put("year", "${1962 + i}")
                    .put("releaseDate", "${1962 + i}-10-05")
                    .put("current", i == 10)
                    .put("upcoming", false),
            )
        }
        val likeJson = JSONArray()
        for (i in 0 until 20) {
            likeJson.put(JSONObject().put("id", "tt200${i.toString().padStart(2, '0')}").put("type", "movie").put("name", "Spy $i"))
        }
        val searchRows = VeraCollectionRules.searchMoreRows(
            JSONObject().put("collection", JSONObject().put("name", "Bond").put("items", colJson)).put("like", likeJson),
            currentId = "tt10010",
            todayIso = "2026-12-14",
        )
        assertEquals(20, searchRows.size)
        assertEquals(listOf("tt10008", "tt10009", "tt10011", "tt10012"), searchRows.take(4).map { it.optString("id") })
        assertEquals("tt20000", searchRows[4].optString("id"))

        // 4. Keyless moreRaw returns canonical /v1/franchise with tmdb = false and pins same-tmdbCol direct sequels
        LocalHttpServer { _, path, _, _, _ ->
            if (path == "/v1/franchise/tt3000029") {
                val arr = JSONArray()
                for (i in 0 until 30) {
                    val obj = JSONObject()
                        .put("imdbId", "tt300${i.toString().padStart(4, '0')}")
                        .put("type", "movie")
                        .put("tmdbId", 3000 + i)
                        .put("title", "Entry $i")
                        .put("year", 1995 + i)
                        .put("releaseDate", "${1995 + i}-05-01")
                        .put("posterPath", "/e$i.jpg")
                    if (i == 0 || i == 29) obj.put("tmdbCol", "tmdb_col:direct")
                    arr.put(obj)
                }
                jsonResp(200, JSONObject().put("collectionId", "tvdb:300").put("name", "Big Franchise").put("items", arr).toString())
            } else {
                jsonResp(404, "{}")
            }
        }.use { srv ->
            val settings = { PluginSettings(tmdbKey = "", tvdbKey = "") }
            val cat = VeraCatalogClient(
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}",
                clientOverride = freshHttp(),
            )
            val tmdb = VeraTmdbClient(
                settings = settings,
                diskCache = null,
                clientOverride = freshHttp(),
            )
            val moreLike = VeraMoreLikeEngine(
                settings = settings,
                tmdb = tmdb,
                franchises = VeraFranchiseResolver(catalog = cat),
                catalog = cat,
            )
            val keyless = moreLike.moreRaw("movie", "tt3000029")
            assertFalse(keyless.tmdb)
            assertTrue(keyless.complete)
            assertEquals("Big Franchise", keyless.collection?.name)
            assertEquals(30, keyless.collection?.items?.size)
            assertTrue("movie:tt3000000" in keyless.collection!!.extraPinnedKeys)
        }
    }

    @Test
    fun aboutClientEarlyEmitRespectsCatalogOnlyAdultMarkAndSkipsWhenCatalogStillPending() = runBlocking {
        // Case A: catalog answers within 150 ms with isAdult=true while TMDB+Cinemeta carry no adult mark.
        // With includeAdult=false, onEarly must NOT fire and final about() must return null.
        // Case B: catalog stalls past the 350 ms guard -> onEarly must NOT fire while catalog is still pending.
        var catDelayMs = 80L
        var catAdult = true
        val tShard = VeraCatalogClient.shardOf("tt9123456", 12)
        val srv = LocalHttpServer { _, path, _, _, _ ->
            when {
                path == "/s/v1/t/$tShard.json" -> {
                    Thread.sleep(catDelayMs)
                    jsonResp(200, """{"tt9123456":{"id":"tt9123456","catalogId":"movie:912345","media":"movie","tmdbId":912345,"imdbId":"tt9123456","isAdult":$catAdult}}""")
                }
                path.contains("/meta/movie/tt9123456.json") -> jsonResp(
                    200,
                    """{"meta":{"id":"tt9123456","type":"movie","name":"Quiet Film","releaseInfo":"2023","poster":"https://img.example/p.jpg","genres":["Drama"]}}""",
                )
                path.startsWith("/tmdb/find/tt9123456") -> jsonResp(200, """{"movie_results":[{"id":912345,"title":"Quiet Film","adult":false}],"tv_results":[]}""")
                path.startsWith("/tmdb/movie/912345") -> jsonResp(
                    200,
                    """{"id":912345,"title":"Quiet Film","adult":false,"original_language":"en","release_date":"2023-01-01","genres":[{"id":18,"name":"Drama"}],"production_companies":[{"id":1,"name":"Studio"}],"credits":{"cast":[],"crew":[]},"images":{"posters":[{"file_path":"/p1.jpg","width":1200,"height":1800,"iso_639_1":null,"vote_average":8.0,"vote_count":50},{"file_path":"/p2.jpg","width":1200,"height":1800,"iso_639_1":null,"vote_average":7.5,"vote_count":40}],"logos":[]}}""",
                )
                path.startsWith("/tvdb/login") -> jsonResp(200, """{"data":{"token":"tok"}}""")
                path.startsWith("/tvdb/") -> {
                    Thread.sleep(450L)
                    jsonResp(404, "{}")
                }
                else -> jsonResp(404, "{}")
            }
        }
        srv.use { s ->
            val settings = { PluginSettings(tmdbKey = "tk", tvdbKey = "vk") }
            val catalog = VeraCatalogClient(null, "http://127.0.0.1:${s.port}", staticBaseUrl = "http://127.0.0.1:${s.port}", clientOverride = freshHttp())
            val tmdb = VeraTmdbClient(settings, null, baseUrl = "http://127.0.0.1:${s.port}/tmdb", clientOverride = freshHttp())
            val tvdb = VeraTvdbClient(settings, null, baseUrl = "http://127.0.0.1:${s.port}/tvdb", clientOverride = freshHttp())
            val about = VeraAboutClient(
                settings = settings,
                tmdb = tmdb,
                tvdb = tvdb,
                diskCache = null,
                cinemetaBase = "http://127.0.0.1:${s.port}",
                tvmazeBase = "http://127.0.0.1:${s.port}/tvmaze",
                anilistUrl = "http://127.0.0.1:${s.port}/anilist",
                clientOverride = freshHttp(),
                catalog = catalog,
            )

            // Case A: catalog-only adult mark with includeAdult=false -> neither early nor final leaks!
            var earlyHits = 0
            val ansA = about.about("movie", "tt9123456", defaultAudience = true, includeAdult = false) { earlyHits++ }
            assertEquals("catalog-only adult title must not flash via onEarly when 18+ is off", 0, earlyHits)
            assertNull("catalog-only adult title must be withheld when 18+ is off", ansA)

            // Case B: catalog stalls well past the 350 ms guard -> early emit is skipped so unverified adult title cannot flash
            about.clearMemory()
            catalog.clearMemory()
            catDelayMs = 1_400L
            catAdult = false
            earlyHits = 0
            val ansB = about.about("movie", "tt9123456", defaultAudience = true, includeAdult = false) { earlyHits++ }
            assertEquals("still-pending catalog past 350 ms guard must skip early emit", 0, earlyHits)
            assertNotNull("final answer still resolves cleanly once catalog settles as non-adult", ansB)

            // Case C: fast non-adult catalog settles inside the guard -> early emit fires once while TVDB is still running
            about.clearMemory()
            catalog.clearMemory()
            catDelayMs = 40L
            catAdult = false
            earlyHits = 0
            val ansC = about.about("movie", "tt9123456", defaultAudience = true, includeAdult = false) { earlyHits++ }
            assertEquals("fast non-adult catalog must allow early emit", 1, earlyHits)
            assertNotNull(ansC)
        }
    }

    @Test
    fun aboutClientEarlyEmitSendsWideOnlyProvisionalPostersAndEmitsLateWhenCatalogSettlesBeforeTvdb() = runBlocking {
        var catDelayMs = 450L // past the 350 ms initial wait, but well before TVDB's 950 ms
        var catAdult = false
        val tShard = VeraCatalogClient.shardOf("tt9223456", 12)
        val srv = LocalHttpServer { _, path, _, _, _ ->
            when {
                path == "/s/v1/t/$tShard.json" -> {
                    Thread.sleep(catDelayMs)
                    jsonResp(200, """{"tt9223456":{"id":"tt9223456","catalogId":"tv:922345","media":"tv","tmdbId":922345,"imdbId":"tt9223456","isAnime":true,"isAdult":$catAdult}}""")
                }
                path.contains("/meta/series/tt9223456.json") -> jsonResp(
                    200,
                    """{"meta":{"id":"tt9223456","type":"series","name":"Late Cat Anime","releaseInfo":"2024","genres":["Animation"],"country":"Japan"}}""",
                )
                path.startsWith("/tmdb/find/tt9223456") -> jsonResp(200, """{"movie_results":[],"tv_results":[{"id":922345,"name":"Late Cat Anime","adult":false}]}""")
                path.startsWith("/tmdb/tv/922345") -> jsonResp(
                    200,
                    """{"id":922345,"name":"Late Cat Anime","adult":false,"original_language":"ja","origin_country":["JP"],"first_air_date":"2024-01-01","genres":[{"id":16}],"production_companies":[{"id":1,"name":"Studio A"}],"networks":[{"id":2,"name":"Net"}],"credits":{"cast":[{"id":10,"name":"VA","character":"Lead","profile_path":"/va.jpg"}],"crew":[]},"seasons":[{"season_number":1,"poster_path":"/s1.jpg"}],"images":{"posters":[{"file_path":"/wide1.jpg","width":1200,"height":1800,"aspect_ratio":0.667,"iso_639_1":null,"vote_average":8.0,"vote_count":50},{"file_path":"/wide2.jpg","width":1100,"height":1650,"aspect_ratio":0.667,"iso_639_1":null,"vote_average":7.5,"vote_count":40},{"file_path":"/narrow.jpg","width":600,"height":900,"aspect_ratio":0.667,"iso_639_1":null,"vote_average":9.0,"vote_count":60}],"logos":[{"file_path":"/logo.png","iso_639_1":"en","vote_average":8.0}]}}""",
                )
                path.startsWith("/tvdb/login") -> jsonResp(200, """{"data":{"token":"tok"}}""")
                path.startsWith("/tvdb/") -> {
                    Thread.sleep(950L)
                    jsonResp(200, """{"data":{"artworks":[{"image":"https://artworks.thetvdb.com/tvdb1.jpg","thumbnail":"https://artworks.thetvdb.com/tvdb1_t.jpg","type":2,"language":null,"width":1000,"height":1500,"score":9000}]}}""")
                }
                else -> jsonResp(404, "{}")
            }
        }
        srv.use { s ->
            val settings = { PluginSettings(tmdbKey = "tk", tvdbKey = "vk") }
            val catalog = VeraCatalogClient(null, "http://127.0.0.1:${s.port}", staticBaseUrl = "http://127.0.0.1:${s.port}", clientOverride = freshHttp())
            val tmdb = VeraTmdbClient(settings, null, baseUrl = "http://127.0.0.1:${s.port}/tmdb", clientOverride = freshHttp())
            val tvdb = VeraTvdbClient(settings, null, baseUrl = "http://127.0.0.1:${s.port}/tvdb", clientOverride = freshHttp())
            val about = VeraAboutClient(
                settings = settings,
                tmdb = tmdb,
                tvdb = tvdb,
                diskCache = null,
                cinemetaBase = "http://127.0.0.1:${s.port}",
                tvmazeBase = "http://127.0.0.1:${s.port}/tvmaze",
                anilistUrl = "http://127.0.0.1:${s.port}/anilist",
                clientOverride = freshHttp(),
                catalog = catalog,
            )

            // Slow non-adult catalog (450 ms) finishes before TVDB (950 ms) -> late early emit fires with wide-only provisional posters!
            var earlySnap: JSONObject? = null
            val finalAns = about.about("series", "tt9223456", defaultAudience = true, includeAdult = false) { earlySnap = it }
            assertNotNull("late early About must emit when slow catalog finishes before TVDB", earlySnap)
            assertTrue("early About while TVDB is pending must be marked heroProvisional", earlySnap!!.optBoolean("heroProvisional", false))
            val earlyUrls = (0 until earlySnap!!.optJSONArray("heroPosters")!!.length()).map {
                earlySnap!!.optJSONArray("heroPosters")!!.optJSONObject(it)!!.optString("url")
            }
            assertEquals("early provisional list must include only wide TMDB posters (no narrow poster)", 2, earlyUrls.size)
            assertTrue("narrow TMDB poster must stay out of provisional list", earlyUrls.none { it.endsWith("/narrow.jpg") })
            assertNotNull(finalAns)
            assertFalse("final About is not provisional", finalAns!!.optBoolean("heroProvisional", false))

            // Slow catalog-only adult title (450 ms) -> late early emit still respects 18+ guard and suppresses both early and final!
            about.clearMemory()
            catalog.clearMemory()
            catAdult = true
            earlySnap = null
            val withheld = about.about("series", "tt9223456", defaultAudience = true, includeAdult = false) { earlySnap = it }
            assertNull("slow catalog-only adult title must never flash via late early emit", earlySnap)
            assertNull(withheld)
        }
    }

    @Test
    fun aboutClientLateEarlyEmitSurvivesWhileAnilistStudiosIsPendingWithoutTvdb() = runBlocking {
        // No TVDB key, anime with 2 companies -> AniList runs (900 ms). Catalog settles at 450 ms (> 350 ms wait),
        // so `lateEarlyJob` must stay alive through `putMainStudioFirst` and emit early About before AniList finishes.
        val tShard = VeraCatalogClient.shardOf("tt9323456", 12)
        val srv = LocalHttpServer { _, path, _, _, _ ->
            when {
                path == "/s/v1/t/$tShard.json" -> {
                    Thread.sleep(450L)
                    jsonResp(200, """{"tt9323456":{"id":"tt9323456","catalogId":"tv:932345","media":"tv","tmdbId":932345,"imdbId":"tt9323456","isAnime":true,"isAdult":false}}""")
                }
                path.contains("/meta/series/tt9323456.json") -> jsonResp(
                    200,
                    """{"meta":{"id":"tt9323456","type":"series","name":"Slow AniList Anime","releaseInfo":"2024","genres":["Animation"],"country":"Japan"}}""",
                )
                path.startsWith("/tmdb/find/tt9323456") -> jsonResp(200, """{"movie_results":[],"tv_results":[{"id":932345,"name":"Slow AniList Anime","adult":false}]}""")
                path.startsWith("/tmdb/tv/932345") -> jsonResp(
                    200,
                    """{"id":932345,"name":"Slow AniList Anime","adult":false,"original_language":"ja","origin_country":["JP"],"first_air_date":"2024-01-01","genres":[{"id":16}],"production_companies":[{"id":1,"name":"Committee Alpha"},{"id":2,"name":"Studio Bones"}],"networks":[{"id":2,"name":"Net"}],"credits":{"cast":[{"id":10,"name":"VA","character":"Lead","profile_path":"/va.jpg"}],"crew":[]},"seasons":[{"season_number":1,"poster_path":"/s1.jpg"}],"images":{"posters":[{"file_path":"/wide1.jpg","width":1200,"height":1800,"aspect_ratio":0.667,"iso_639_1":null,"vote_average":8.0,"vote_count":50}],"logos":[{"file_path":"/logo.png","iso_639_1":"en","vote_average":8.0}]}}""",
                )
                path.startsWith("/anilist") -> {
                    Thread.sleep(900L)
                    jsonResp(200, """{"data":{"Media":{"studios":{"nodes":[{"name":"Studio Bones"}]}}}}""")
                }
                else -> jsonResp(404, "{}")
            }
        }
        srv.use { s ->
            val settings = { PluginSettings(tmdbKey = "tk", tvdbKey = "") }
            val catalog = VeraCatalogClient(null, "http://127.0.0.1:${s.port}", staticBaseUrl = "http://127.0.0.1:${s.port}", clientOverride = freshHttp())
            val tmdb = VeraTmdbClient(settings, null, baseUrl = "http://127.0.0.1:${s.port}/tmdb", clientOverride = freshHttp())
            val tvdb = VeraTvdbClient(settings, null, baseUrl = "http://127.0.0.1:${s.port}/tvdb", clientOverride = freshHttp())
            val about = VeraAboutClient(
                settings = settings,
                tmdb = tmdb,
                tvdb = tvdb,
                diskCache = null,
                cinemetaBase = "http://127.0.0.1:${s.port}",
                tvmazeBase = "http://127.0.0.1:${s.port}/tvmaze",
                anilistUrl = "http://127.0.0.1:${s.port}/anilist",
                clientOverride = freshHttp(),
                catalog = catalog,
            )

            var earlySnap: JSONObject? = null
            val finalAns = about.about("series", "tt9323456", defaultAudience = true, includeAdult = false) { earlySnap = it }
            assertNotNull("late early About must emit when catalog settles while AniList is still pending", earlySnap)
            assertFalse("without TVDB pending, early hero is not provisional", earlySnap!!.optBoolean("heroProvisional", false))
            assertNotNull(finalAns)
            assertEquals("Studio Bones", finalAns!!.optJSONArray("companies")!!.optJSONObject(0)!!.optString("name"))
        }
    }

    @Test
    fun tmdbMoreDetailBundleCoalescesConcurrentCallersAndSurvivesClearMemory() = runBlocking {
        val hits = AtomicInteger(0)
        val sawVideoLang = java.util.concurrent.atomic.AtomicBoolean(false)
        val srv = LocalHttpServer { _, path, _, _, _ ->
            if (path.startsWith("/tmdb/movie/603")) {
                hits.incrementAndGet()
                if (path.contains("include_video_language=en%2Cnull") && path.contains("append_to_response=keywords") && path.contains("videos")) {
                    sawVideoLang.set(true)
                }
                Thread.sleep(250L)
                jsonResp(200, """{"id":603,"title":"The Matrix","videos":{"results":[{"site":"YouTube","key":"vKQi3bBA1y8","type":"Trailer","name":"Trailer","official":true}]}}""")
            } else {
                jsonResp(404, "{}")
            }
        }
        srv.use { s ->
            val settings = { PluginSettings(tmdbKey = "tk") }
            val tmdb = VeraTmdbClient(settings, null, baseUrl = "http://127.0.0.1:${s.port}/tmdb", clientOverride = freshHttp())
            val auth = tmdb.authState()!!
            val d1 = kotlinx.coroutines.CoroutineScope(coroutineContext).async { tmdb.moreDetailBundle(auth, "movie", 603) }
            val d2 = kotlinx.coroutines.CoroutineScope(coroutineContext).async { tmdb.moreDetailBundle(auth, "movie", 603) }
            kotlinx.coroutines.delay(60L)
            // clearMemory() while in flight must NOT cancel active waiters (`cancelInFlight = false`)
            tmdb.clearMemory()
            val r1 = d1.await()
            val r2 = d2.await()
            assertTrue("first waiter must succeed after clearMemory", r1.ok)
            assertTrue("second waiter must succeed after clearMemory", r2.ok)
            assertEquals("concurrent callers must coalesce into 1 HTTP request", 1, hits.get())
            assertTrue("bundle must request keywords,...,videos with include_video_language=en,null", sawVideoLang.get())
        }
    }
}
