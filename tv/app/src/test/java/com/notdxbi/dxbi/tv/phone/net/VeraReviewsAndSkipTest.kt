package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.phone.Review
import com.notdxbi.dxbi.tv.phone.Score
import kotlinx.coroutines.DelicateCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class VeraReviewsAndSkipTest {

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
        private val pool = Executors.newCachedThreadPool { r ->
            Thread(r, "vera-reviews-skip-req").apply { isDaemon = true }
        }
        private val acceptThread = Thread({
            while (!socket.isClosed) {
                val client = try { socket.accept() } catch (_: Throwable) { break }
                pool.execute {
                    try {
                        client.soTimeout = 10_000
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
                        val reqLine = readLine() ?: return@execute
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
                }
            }
        }, "vera-reviews-skip-test").apply { isDaemon = true }

        init { acceptThread.start() }

        override fun close() {
            runCatching { socket.close() }
            pool.shutdownNow()
            acceptThread.join(1000)
        }
    }

    private fun jsonResp(body: String, code: Int = 200): Triple<Int, Map<String, String>, ByteArray> =
        Triple(code, mapOf("Content-Type" to "application/json; charset=utf-8"), body.toByteArray(Charsets.UTF_8))

    // =========================================================================
    // VeraReviewsClient tests
    // =========================================================================

    @Test
    fun reviewsDisabledReturnsNullWithoutCallingNetwork() = runBlocking {
        LocalHttpServer { _, _, _, _, _ ->
            error("Network should not be called when reviews=false")
        }.use { srv ->
            var tmdbCalled = false
            var kitsuCalled = false
            val client = VeraReviewsClient(
                settings = { PluginSettings(reviews = false, mdblistKey = "m", tmdbKey = "t") },
                diskCache = VeraDiskCache(tmp.newFolder("rev_disabled")),
                kitsuToMal = { kitsuCalled = true; 1 },
                tmdbReviews = { _, _, _ -> tmdbCalled = true; Triple(null, null, null) },
                wikidataUrl = "http://127.0.0.1:${srv.port}/sparql",
                mdblistBase = "http://127.0.0.1:${srv.port}/mdb",
                wikipediaApiUrl = "http://127.0.0.1:${srv.port}/wiki",
            )
            assertNull(client.reviews("movie", "tt0133093"))
            assertTrue(srv.recorded.isEmpty())
            assertFalse(tmdbCalled)
            assertFalse(kitsuCalled)
        }
    }

    @Test
    fun reviewsExtractsWikidataScoresLatestByDateAndWikipediaArticle() = runBlocking {
        val wdJson = """
            {
              "results": {
                "bindings": [
                  {
                    "by": { "value": "http://www.wikidata.org/entity/Q105584" },
                    "method": { "value": "http://www.wikidata.org/entity/Q108403393" },
                    "when": { "value": "2020-01-01T00:00:00Z" },
                    "score": { "value": "82%" },
                    "article": { "value": "https://en.wikipedia.org/wiki/The_Matrix" },
                    "imdb": { "value": "tt0133093" },
                    "mal": { "value": "420" }
                  },
                  {
                    "by": { "value": "http://www.wikidata.org/entity/Q105584" },
                    "when": { "value": "2024-05-01T00:00:00Z" },
                    "score": { "value": "88%" },
                    "mal": { "value": "120" }
                  },
                  {
                    "by": { "value": "http://www.wikidata.org/entity/Q150248" },
                    "method": { "value": "http://www.wikidata.org/entity/Q106515043" },
                    "when": { "value": "2023-02-01T00:00:00Z" },
                    "score": { "value": "73/100" }
                  }
                ]
              }
            }
        """.trimIndent()

        LocalHttpServer { _, path, headers, _, _ ->
            when {
                path.startsWith("/sparql") -> {
                    assertEquals("application/sparql-results+json", headers["accept"])
                    assertEquals(VeraNet.USER_AGENT, headers["user-agent"])
                    jsonResp(wdJson)
                }
                path.contains("prop=sections") -> {
                    assertEquals(VeraNet.USER_AGENT, headers["user-agent"])
                    assertEquals(VeraNet.USER_AGENT, headers["api-user-agent"])
                    jsonResp("""{"parse":{"sections":[{"index":"1","line":"Plot","anchor":"Plot"},{"index":"4","line":"Critical response","anchor":"Critical response"}]}}""")
                }
                path.contains("prop=text") -> {
                    val p1 = "The film received widespread critical acclaim for its visual effects and groundbreaking action choreography."
                    jsonResp(JSONObject().put("parse", JSONObject().put("text", "<p>$p1</p>")).toString())
                }
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val client = VeraReviewsClient(
                settings = { PluginSettings(reviews = true) },
                diskCache = VeraDiskCache(tmp.newFolder("rev_wd")),
                kitsuToMal = { null },
                tmdbReviews = { _, _, _ -> Triple(null, null, null) },
                wikidataUrl = "http://127.0.0.1:${srv.port}/sparql",
                wikipediaApiUrl = "http://127.0.0.1:${srv.port}/wiki",
            )
            val res = client.reviews("movie", "tmdb:603")
            assertNotNull(res)
            assertEquals("Wikidata", res!!.scoresFrom)
            assertEquals(
                listOf(
                    Score("tomatoes", "Rotten Tomatoes", "Critics", "88%", 0, null),
                    Score("metacritic", "Metacritic", "Critics", "73", 0, null),
                ),
                res.scores,
            )
            assertEquals(listOf("The film received widespread critical acclaim for its visual effects and groundbreaking action choreography."), res.critics)
            assertEquals("https://en.wikipedia.org/wiki/The_Matrix#Critical_response", res.criticsUrl)
            assertEquals(listOf("tmdb", "mdblist"), res.missing)
            assertNull(res.problem)
        }
    }

    @Test
    @OptIn(DelicateCoroutinesApi::class)
    fun mdblistScoresComeBeforeASlowWikidataAndTmdbIsAskedAlongsideIt() = runBlocking {
        // (REV 118: the ratings row waited for Wikidata, 2 s on a first visit, though MDBList answered in a quarter second)
        val release = CountDownLatch(1)
        val tmdbAskedAt = AtomicInteger(0)
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/sparql") -> {
                    release.await(5, TimeUnit.SECONDS)
                    jsonResp("""{"results":{"bindings":[]}}""")
                }
                path.startsWith("/mdb/") -> jsonResp("""{"imdb_id":"tt0133093","ratings":[{"source":"tomatoes","value":88,"votes":210,"url":"https://www.rottentomatoes.com/m/matrix"}]}""")
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val early = CopyOnWriteArrayList<List<Score>>()
            val client = VeraReviewsClient(
                settings = { PluginSettings(reviews = true, mdblistKey = "k", tmdbKey = "t") },
                diskCache = VeraDiskCache(tmp.newFolder("rev_early")),
                kitsuToMal = { null },
                tmdbReviews = { _, _, _ ->
                    // (asked while Wikidata still hasn't answered)
                    if (release.count == 1L) tmdbAskedAt.set(1)
                    Triple(null, null, null)
                },
                wikidataUrl = "http://127.0.0.1:${srv.port}/sparql",
                mdblistBase = "http://127.0.0.1:${srv.port}/mdb",
                wikipediaApiUrl = "http://127.0.0.1:${srv.port}/wiki",
            )
            val job = kotlinx.coroutines.GlobalScope.async { client.reviews("movie", "tt0133093") { early += it } }
            val deadline = System.currentTimeMillis() + 5_000
            while (early.isEmpty() && System.currentTimeMillis() < deadline) Thread.sleep(10)
            assertEquals("scores handed over while Wikidata is still out", listOf("tomatoes"), early.firstOrNull()?.map { it.source })
            assertFalse(job.isCompleted)
            release.countDown()
            val done = job.await()!!
            assertEquals(listOf("tomatoes"), done.scores.map { it.source })
            assertEquals(1, tmdbAskedAt.get())
        }
    }

    @Test
    fun reviewsMdblistOrderingFormattingAndNeverLeakingKeyInErrors() = runBlocking {
        val secretKey = "mdb_super_secret_999"
        val mode = AtomicInteger(200)

        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/sparql") -> {
                    jsonResp("""{"results":{"bindings":[{"by":{"value":"http://www.wikidata.org/entity/Q105584"},"score":{"value":"79%"}}]}}""")
                }
                path.startsWith("/mdb/") -> {
                    assertTrue(path.contains("apikey=$secretKey"))
                    when (mode.get()) {
                        200 -> jsonResp(
                            """
                            {
                              "imdb_id": "tt0133093",
                              "ratings": [
                                {"source": "mal", "value": 8.50, "votes": 100, "url": "https://myanimelist.net/anime/1"},
                                {"source": "rogerebert", "value": 3.5, "votes": 1, "url": "http://insecure.example/eb"},
                                {"source": "tmdb", "score": 82.4, "value": 8.2, "votes": 500, "url": "https://www.themoviedb.org/movie/603"},
                                {"source": "trakt", "score": 84.6, "value": 8.4, "votes": 200, "url": "https://trakt.tv/movies/the-matrix"},
                                {"source": "letterboxd", "value": 4.2, "votes": 900, "url": "https://letterboxd.com/film/the-matrix/"},
                                {"source": "metacriticuser", "value": 8.9, "votes": 450, "url": "https://www.metacritic.com/movie/the-matrix/user-reviews"},
                                {"source": "metacritic", "value": 73, "votes": 35, "url": "https://www.metacritic.com/movie/the-matrix"},
                                {"source": "popcorn", "value": 85, "votes": 12000, "url": "https://www.rottentomatoes.com/m/matrix"},
                                {"source": "tomatoes", "value": 88, "votes": 210, "url": "https://www.rottentomatoes.com/m/matrix"}
                              ]
                            }
                            """.trimIndent(),
                        )
                        401 -> jsonResp("""{"error":"bad key $secretKey"}""", 401)
                        429 -> jsonResp("""{"error":"rate limit"}""", 429)
                        else -> jsonResp("err", 500)
                    }
                }
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val cacheDir = tmp.newFolder("rev_mdb")
            val client = VeraReviewsClient(
                settings = { PluginSettings(reviews = true, mdblistKey = secretKey) },
                diskCache = VeraDiskCache(cacheDir),
                kitsuToMal = { null },
                tmdbReviews = { _, _, _ -> Triple(null, null, null) },
                wikidataUrl = "http://127.0.0.1:${srv.port}/sparql",
                mdblistBase = "http://127.0.0.1:${srv.port}/mdb",
                wikipediaApiUrl = "http://127.0.0.1:${srv.port}/wiki",
            )

            // 200: exact MDBLIST_SOURCES order, Locale.US formatting, https-only URLs
            val ok = client.reviews("movie", "tt0133093")!!
            assertEquals("MDBList", ok.scoresFrom)
            assertNull(ok.problem)
            assertEquals(listOf("tmdb"), ok.missing)
            assertEquals(
                listOf("tomatoes", "popcorn", "metacritic", "metacriticuser", "letterboxd", "trakt", "tmdb", "rogerebert", "myanimelist"),
                ok.scores.map { it.source },
            )
            assertEquals("88%", ok.scores[0].value)
            assertEquals("85%", ok.scores[1].value)
            assertEquals("73", ok.scores[2].value)
            assertEquals("8.9", ok.scores[3].value)
            assertEquals("4.2/5", ok.scores[4].value)
            assertEquals("85%", ok.scores[5].value) // trakt uses score ?? value
            assertEquals("82%", ok.scores[6].value) // tmdb uses score ?? value
            assertEquals("3.5/4", ok.scores[7].value)
            assertNull(ok.scores[7].url) // http:// stripped
            assertEquals("8.50", ok.scores[8].value) // mal matched as myanimelist, .0+ regex keeps .50

            // 401 -> exact message, no key leaked, falls back to Wikidata scores
            mode.set(401)
            val cacheDir401 = tmp.newFolder("rev_mdb_401")
            val client401 = VeraReviewsClient(
                settings = { PluginSettings(reviews = true, mdblistKey = secretKey) },
                diskCache = VeraDiskCache(cacheDir401),
                kitsuToMal = { null },
                tmdbReviews = { _, _, _ -> Triple(null, null, null) },
                wikidataUrl = "http://127.0.0.1:${srv.port}/sparql",
                mdblistBase = "http://127.0.0.1:${srv.port}/mdb",
                wikipediaApiUrl = "http://127.0.0.1:${srv.port}/wiki",
            )
            val err401 = client401.reviews("movie", "tt0133093")!!
            assertEquals("MDBList didn't accept your key", err401.problem)
            assertFalse(err401.problem!!.contains(secretKey))
            assertEquals("Wikidata", err401.scoresFrom)
            assertEquals("79%", err401.scores.single().value)

            // 429 -> exact message, no key leaked
            mode.set(429)
            val err429 = client401.reviews("movie", "tt0133094")!!
            assertEquals("MDBList's daily limit is used up", err429.problem)
            assertFalse(err429.problem!!.contains(secretKey))
        }
    }

    @Test
    fun reviewsWikipediaSectionPriorityAndPureKotlinHtmlSanitizer() = runBlocking {
        val sampleHtml = """
            <div class="mw-parser-output">
              <style>.mw-parser-output .quotebox{display:none}</style>
              <!-- hidden comment -->
              <table class="infobox"><tr><td><p>Infobox table paragraph exceeding sixty characters should never be extracted as critic text.</p></td></tr></table>
              <figure><img src="/img.png" /><figcaption><p>Figure caption paragraph exceeding sixty characters should never be extracted as critic text.</p></figcaption></figure>
              <blockquote><p>Blockquote review pull-quote exceeding sixty characters should never be extracted either.</p></blockquote>
              <p>Too short.</p>
              <p>First real paragraph has plenty of detail<sup class="reference"><a href="#c1"><span>[</span>1<span>]</span></a></sup> and <span class="outer">nested <span class="mw-ref"><span>[ref]</span></span> plus <span class="noprint">(print note)</span> clarity</span> &amp; &quot;polish&quot;&nbsp;throughout.</p>
              <p>${"A".repeat(450)} second paragraph passing minimum length cleanly.</p>
              <p>${"B".repeat(450)} third paragraph pushes total length well past nine hundred characters.</p>
              <p>${"C".repeat(120)} fourth paragraph must be cut off because total exceeded 900 and 3 paragraphs.</p>
            </div>
        """.trimIndent()

        // Direct sanitizer test
        val extracted = VeraReviewsClient.extractWikipediaParagraphs(sampleHtml)
        assertEquals(3, extracted.size)
        assertEquals(
            """First real paragraph has plenty of detail and nested plus clarity & "polish" throughout.""",
            extracted[0],
        )
        assertTrue(extracted[1].startsWith("AAA"))
        assertTrue(extracted[2].startsWith("BBB"))

        // 2-paragraph >900 char cutoff check
        val twoLongHtml = "<p>${"X".repeat(500)}</p><p>${"Y".repeat(450)}</p><p>${"Z".repeat(120)}</p>"
        assertEquals(2, VeraReviewsClient.extractWikipediaParagraphs(twoLongHtml).size)

        // Section selection priority: "Reception" picked when "Critical response/reception" and "Critical*" absent,
        // and "Critics' reviews" preferred over "Reception"
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/sparql") -> {
                    val art = if (path.contains("tt1111111")) "https://en.wikipedia.org/wiki/Film_One" else "https://en.wikipedia.org/wiki/C%2B%2B_Film"
                    jsonResp("""{"results":{"bindings":[{"article":{"value":"$art"}}]}}""")
                }
                path.contains("prop=sections") && path.contains("Film_One") -> {
                    jsonResp("""{"parse":{"sections":[{"index":"1","line":"Reception","anchor":"Reception"},{"index":"2","line":"Critics' reviews","anchor":"Critics'_reviews"}]}}""")
                }
                path.contains("prop=sections") -> {
                    jsonResp("""{"parse":{"sections":[{"index":"3","line":"Reception and legacy","anchor":"Reception and legacy"}]}}""")
                }
                path.contains("prop=text") && path.contains("section=2") -> {
                    jsonResp(JSONObject().put("parse", JSONObject().put("text", sampleHtml)).toString())
                }
                path.contains("prop=text") && path.contains("section=3") -> {
                    jsonResp(JSONObject().put("parse", JSONObject().put("text", "<p>${"R".repeat(70)}</p>")).toString())
                }
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val client = VeraReviewsClient(
                settings = { PluginSettings(reviews = true) },
                diskCache = VeraDiskCache(tmp.newFolder("rev_wp")),
                kitsuToMal = { null },
                tmdbReviews = { _, _, _ -> Triple(null, null, null) },
                wikidataUrl = "http://127.0.0.1:${srv.port}/sparql",
                wikipediaApiUrl = "http://127.0.0.1:${srv.port}/wiki",
            )
            val r1 = client.reviews("movie", "tt1111111")!!
            assertEquals(3, r1.critics.size)
            assertEquals("https://en.wikipedia.org/wiki/Film_One#Critics'_reviews", r1.criticsUrl)

            // '+' in title preserved as C++_Film and spaces in anchor encoded as '_'
            val r2 = client.reviews("movie", "tt2222222")!!
            assertEquals(listOf("R".repeat(70)), r2.critics)
            assertEquals("https://en.wikipedia.org/wiki/C%2B%2B_Film#Reception_and_legacy", r2.criticsUrl)
        }
    }

    @Test
    fun reviewsTmdbMappingMarkdownStripMissingFlagsAndDiskCacheHit() = runBlocking {
        val tmdbCalls = AtomicInteger(0)
        val tmdbJson = JSONObject().apply {
            put("total_results", 15)
            val arr = JSONArray()
            arr.put(
                JSONObject()
                    .put("author", "fallback_author")
                    .put("author_details", JSONObject().put("name", "Alice").put("rating", 9.0))
                    .put("created_at", "2025-01-01T12:00:00Z")
                    .put("content", "A **bold** and _italic_ review!\r\nSecond line.")
                    .put("url", "https://www.themoviedb.org/review/1"),
            )
            arr.put(
                JSONObject()
                    .put("author", "Bob")
                    .put("author_details", JSONObject().put("name", "").put("username", "bobby").put("rating", JSONObject.NULL))
                    .put("created_at", "2025-01-02T00:00:00Z")
                    .put("content", "Plain review")
                    .put("url", "http://bad.example/2"),
            )
            arr.put(JSONObject().put("author", "Empty").put("content", "   \r  "))
            for (k in 4..10) {
                arr.put(JSONObject().put("author", "User$k").put("content", "Review $k").put("url", "https://www.themoviedb.org/review/$k"))
            }
            put("results", arr)
        }

        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/sparql") -> jsonResp("""{"results":{"bindings":[{"imdb":{"value":"tt0468569"},"by":{"value":"http://www.wikidata.org/entity/Q105584"},"score":{"value":"94%"}}]}}""")
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            var clockMs = 1_000_000L
            val diskCache = VeraDiskCache(tmp.newFolder("rev_cache"), clock = { clockMs })
            val client = VeraReviewsClient(
                settings = { PluginSettings(reviews = true, tmdbKey = "tmdb_secret_key") },
                diskCache = diskCache,
                kitsuToMal = { id -> if (id == "99") 5114 else null },
                tmdbReviews = { media, imdbId, knownTmdb ->
                    tmdbCalls.incrementAndGet()
                    assertEquals("tv", media)
                    assertEquals("tt0468569", imdbId)
                    assertNull(knownTmdb)
                    Triple(tmdbJson, 155, null)
                },
                wikidataUrl = "http://127.0.0.1:${srv.port}/sparql",
                wikipediaApiUrl = "http://127.0.0.1:${srv.port}/wiki",
            )

            // First call: kitsu:99 -> mal:5114 -> Wikidata backfills tt0468569 -> TMDB runs
            val first = client.reviews("series", "kitsu:99")!!
            assertEquals(1, tmdbCalls.get())
            assertEquals(listOf("mdblist"), first.missing)
            assertEquals(15, first.audienceTotal)
            assertEquals("https://www.themoviedb.org/tv/155/reviews", first.audienceUrl)
            assertNull(first.audienceProblem)
            // 8 sliced before filtering out the empty 3rd review -> 7 remaining
            assertEquals(7, first.audience.size)
            assertEquals(
                Review("Alice", 9.0, "2025-01-01T12:00:00Z", "A bold and italic review!\nSecond line.", "https://www.themoviedb.org/review/1"),
                first.audience[0],
            )
            assertEquals(
                Review("bobby", null, "2025-01-02T00:00:00Z", "Plain review", null),
                first.audience[1],
            )

            // Second call within 3-day TTL hits disk cache: 0 extra Wikidata or TMDB calls
            val hitsBefore = srv.recorded.size
            val second = client.reviews("series", "kitsu:99")!!
            assertEquals(hitsBefore, srv.recorded.size)
            assertEquals(1, tmdbCalls.get())
            assertEquals(first, second)

            // After 3 days + 1 ms, disk cache expires and re-fetches
            clockMs += 3L * 86400_000L + 1L
            client.reviews("series", "kitsu:99")
            assertEquals(2, tmdbCalls.get())
        }
    }

    /** TMDB numbers films and series apart, and MyAnimeList has its own numbers: one saved answer per title. */
    @Test
    fun reviewsWithTheSameNumberOnAnotherSiteOrKindAreKeptApart() = runBlocking {
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/mdb/") -> {
                    val score = when {
                        path.startsWith("/mdb/tmdb/movie/550") -> 81
                        path.startsWith("/mdb/tmdb/show/550") -> 42
                        path.startsWith("/mdb/mal/any/550") -> 63
                        else -> 1
                    }
                    jsonResp("""{"ratings":[{"source":"tomatoes","value":$score,"votes":10}]}""")
                }
                path.startsWith("/sparql") -> jsonResp("""{"results":{"bindings":[]}}""")
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val client = VeraReviewsClient(
                settings = { PluginSettings(reviews = true, mdblistKey = "k") },
                diskCache = VeraDiskCache(tmp.newFolder("rev_same_number")),
                kitsuToMal = { null },
                tmdbReviews = { _, _, _ -> Triple(null, null, null) },
                wikidataUrl = "http://127.0.0.1:${srv.port}/sparql",
                mdblistBase = "http://127.0.0.1:${srv.port}/mdb",
                wikipediaApiUrl = "http://127.0.0.1:${srv.port}/wiki",
            )
            suspend fun score(type: String, id: String) = client.reviews(type, id)!!.scores.first { it.source == "tomatoes" }.value
            repeat(2) {
                assertEquals("81%", score("movie", "tmdb:550"))
                assertEquals("42%", score("series", "tmdb:550"))
                assertEquals("63%", score("series", "mal:550"))
                client.clearMemory()
            }
            assertEquals("the second round comes from disk", 3, srv.recorded.count { it.path.startsWith("/mdb/") })
        }
    }

    @Test
    fun reviewsRamCacheHitDedupsAndClearMemory() = runBlocking {
        val wdCalls = AtomicInteger(0)
        val mdbCalls = AtomicInteger(0)
        val gate = CountDownLatch(1)
        val entered = CountDownLatch(1)
        val wdMode = AtomicInteger(200)
        val mdbMode = AtomicInteger(200)

        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/sparql") -> {
                    val n = wdCalls.incrementAndGet()
                    if (n == 1) {
                        entered.countDown()
                        gate.await(5, TimeUnit.SECONDS)
                    }
                    when (wdMode.get()) {
                        200 -> jsonResp("""{"results":{"bindings":[{"by":{"value":"http://www.wikidata.org/entity/Q105584"},"score":{"value":"91%"}}]}}""")
                        else -> jsonResp("err", 500)
                    }
                }
                path.startsWith("/mdb/") -> {
                    mdbCalls.incrementAndGet()
                    when (mdbMode.get()) {
                        200 -> jsonResp("""{"imdb_id":"tt0133093","ratings":[{"source":"tomatoes","value":88,"votes":210}]}""")
                        else -> jsonResp("""{"error":"rate limit"}""", 429)
                    }
                }
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val client = VeraReviewsClient(
                settings = { PluginSettings(reviews = true, mdblistKey = "k_ram") },
                diskCache = null,
                kitsuToMal = { null },
                tmdbReviews = { _, _, _ -> Triple(null, null, null) },
                wikidataUrl = "http://127.0.0.1:${srv.port}/sparql",
                mdblistBase = "http://127.0.0.1:${srv.port}/mdb",
                wikipediaApiUrl = "http://127.0.0.1:${srv.port}/wiki",
            )

            // Concurrent callers for the same title deduplicate into 1 network fetch and both receive onScores
            val scoresA = CopyOnWriteArrayList<List<Score>>()
            val scoresB = CopyOnWriteArrayList<List<Score>>()
            val callA = async(kotlinx.coroutines.Dispatchers.IO) {
                client.reviews("movie", "tt0133093") { scoresA += it }
            }
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            val callB = async(kotlinx.coroutines.Dispatchers.IO) {
                client.reviews("movie", "tt0133093") { scoresB += it }
            }
            // Give callB a moment to join inflight before releasing gate
            Thread.sleep(60)
            gate.countDown()
            val resA = callA.await()!!
            val resB = callB.await()!!
            assertEquals(resA, resB)
            assertEquals(1, wdCalls.get())
            assertEquals(1, mdbCalls.get())
            assertTrue(scoresA.isNotEmpty())
            assertTrue(scoresB.isNotEmpty())

            // Revisit hits RAM cache with 0 network calls (even with diskCache = null) and still invokes onScores
            val scoresHit = CopyOnWriteArrayList<List<Score>>()
            val resHit = client.reviews("movie", "tt0133093") { scoresHit += it }!!
            assertEquals(resA, resHit)
            assertEquals(1, wdCalls.get())
            assertEquals(1, mdbCalls.get())
            assertEquals(listOf("tomatoes"), scoresHit.single().map { it.source })

            // clearMemory() evicts RAM cache so next call re-fetches
            client.clearMemory()
            val resAfterClear = client.reviews("movie", "tt0133093")!!
            assertEquals(resA, resAfterClear)
            assertEquals(2, wdCalls.get())
            assertEquals(2, mdbCalls.get())

            // Error responses (429 -> problem != null) are not cached in RAM
            mdbMode.set(429)
            val err1 = client.reviews("movie", "tt0999999")!!
            assertNotNull(err1.problem)
            val callsAfterErr1 = mdbCalls.get()
            val err2 = client.reviews("movie", "tt0999999")!!
            assertNotNull(err2.problem)
            assertEquals(callsAfterErr1 + 1, mdbCalls.get())

            // Silent partial failures (Wikidata 500 with MDBList 200 -> problem == null) are not cached in RAM
            mdbMode.set(200)
            wdMode.set(500)
            val wdBeforePartial = wdCalls.get()
            val partial1 = client.reviews("movie", "tt0888888")!!
            assertNull(partial1.problem)
            assertEquals(wdBeforePartial + 1, wdCalls.get())
            val partial2 = client.reviews("movie", "tt0888888")!!
            assertNull(partial2.problem)
            assertEquals(wdBeforePartial + 2, wdCalls.get())
        }
    }

    // =========================================================================
    // VeraSkipClient tests
    // =========================================================================

    @Test
    fun skipImmediateIntroDbEmissionBeforeSlowAniSkipAndMemoryCacheHit() = runBlocking {
        val aniSkipGate = CountDownLatch(1)
        val firstEmissionSeen = CountDownLatch(1)
        val introHits = AtomicInteger(0)
        val aniHits = AtomicInteger(0)

        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/introdb/media") -> {
                    introHits.incrementAndGet()
                    jsonResp(
                        """
                        {
                          "intro": [{"start_ms": 10000, "end_ms": 95000}, {"start_ms": 5000, "end_ms": 5500}],
                          "recap": [{"start_ms": 0, "end_ms": 15000}]
                        }
                        """.trimIndent(),
                    )
                }
                path.startsWith("/arm/imdb") -> {
                    jsonResp("""[{"myanimelist": 1535, "thetvdb-season": 1}]""")
                }
                path.startsWith("/aniskip/skip-times/1535/2") -> {
                    aniHits.incrementAndGet()
                    aniSkipGate.await(5, TimeUnit.SECONDS)
                    jsonResp(
                        """
                        {
                          "results": [
                            {"skipType": "op", "interval": {"startTime": 12.0, "endTime": 100.0}},
                            {"skipType": "ed", "interval": {"startTime": 1300.0, "endTime": 1390.0}},
                            {"skipType": "recap", "interval": {"startTime": 1.0, "endTime": 20.0}}
                          ]
                        }
                        """.trimIndent(),
                    )
                }
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val client = VeraSkipClient(
                settings = { PluginSettings(skipButtons = true) },
                diskCache = VeraDiskCache(tmp.newFolder("skip_imm")),
                theIntroDbBase = "http://127.0.0.1:${srv.port}/introdb",
                armBase = "http://127.0.0.1:${srv.port}/arm",
                jikanBase = "http://127.0.0.1:${srv.port}/jikan",
                aniSkipBase = "http://127.0.0.1:${srv.port}/aniskip",
                kitsuBase = "http://127.0.0.1:${srv.port}/kitsu",
            )

            val batches = CopyOnWriteArrayList<List<JSONObject>>()
            val jobThread = Thread {
                runBlocking {
                    client.fetchSegments("series", "tt0877057", "tt0877057:1:2") { list ->
                        batches.add(list)
                        if (batches.size == 1) firstEmissionSeen.countDown()
                    }
                }
            }
            jobThread.start()

            // TheIntroDB segments must arrive immediately while AniSkip is still blocked on aniSkipGate!
            assertTrue("Expected immediate TheIntroDB emission", firstEmissionSeen.await(2, TimeUnit.SECONDS))
            assertEquals(1, batches.size)
            assertEquals(listOf("intro", "recap"), batches[0].map { it.getString("type") })
            assertEquals(10.0, batches[0][0].getDouble("start"), 0.001)
            assertEquals(95.0, batches[0][0].getDouble("end"), 0.001)
            // (TheIntroDB's half isn't kept in memory as if it were the whole answer while AniSkip is out)
            assertNull(client.cached("tt0877057:1:2"))

            // Release AniSkip and wait for completion
            aniSkipGate.countDown()
            jobThread.join(3000)
            assertFalse(jobThread.isAlive)

            // Second emission only contains "credits" (AniSkip "op" and "recap" filtered since TheIntroDB already had them)
            assertEquals(2, batches.size)
            assertEquals("credits", batches[1].single().getString("type"))
            assertEquals(1300.0, batches[1].single().getDouble("start"), 0.001)
            assertEquals(1390.0, batches[1].single().getDouble("end"), 0.001)

            // 2nd call hits memory cache: 0 extra HTTP requests, single callback with all 3 combined segments
            val secondBatches = ArrayList<List<JSONObject>>()
            client.fetchSegments("series", "tt0877057", "tt0877057:1:2") { secondBatches.add(it) }
            assertEquals(1, secondBatches.size)
            assertEquals(listOf("intro", "recap", "credits"), secondBatches[0].map { it.getString("type") })
            assertEquals(1, introHits.get())
            assertEquals(1, aniHits.get())
        }
    }

    @Test
    fun skipMultiCourArmAndJikanEpisodeMath() = runBlocking {
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/introdb/") -> jsonResp("{}", 404)
                path.startsWith("/arm/imdb") -> jsonResp(
                    """
                    [
                      {"myanimelist": 200, "thetvdb-season": 1},
                      {"myanimelist": 100, "thetvdb-season": 1},
                      {"myanimelist": 300, "thetvdb-season": 2}
                    ]
                    """.trimIndent(),
                )
                path == "/jikan/anime/100" -> jsonResp("""{"data":{"episodes":12}}""")
                path == "/jikan/anime/200" -> jsonResp("""{"data":{"episodes":null}}""") // last cour still airing -> keep remaining left
                path.startsWith("/aniskip/skip-times/200/3") -> jsonResp(
                    """{"results":[{"skipType":"mixed-op","interval":{"startTime":5.0,"endTime":95.0}}]}""",
                )
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val client = VeraSkipClient(
                settings = { PluginSettings(skipButtons = true) },
                diskCache = VeraDiskCache(tmp.newFolder("skip_cour")),
                theIntroDbBase = "http://127.0.0.1:${srv.port}/introdb",
                armBase = "http://127.0.0.1:${srv.port}/arm",
                jikanBase = "http://127.0.0.1:${srv.port}/jikan",
                aniSkipBase = "http://127.0.0.1:${srv.port}/aniskip",
            )
            // Season 1 Ep 15: cour 100 has 12 eps, so 15 - 12 = Ep 3 of cour 200 (even though cour 200 has null episodes as last cour)
            val emitted = ArrayList<List<JSONObject>>()
            client.fetchSegments("series", "tt1234567", "tt1234567:1:15") { emitted.add(it) }
            assertEquals(1, emitted.size)
            assertEquals("intro", emitted[0].single().getString("type"))
            assertEquals(5.0, emitted[0].single().getDouble("start"), 0.001)
            assertTrue(srv.recorded.any { it.path.startsWith("/aniskip/skip-times/200/3") })
        }
    }

    @Test
    fun skipArm404CachedVs5xxNotCached() = runBlocking {
        val arm404Calls = AtomicInteger(0)
        val arm5xxCalls = AtomicInteger(0)
        val mode5xx = AtomicInteger(500)

        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/introdb/") -> jsonResp("{}", 404)
                path == "/arm/imdb?id=tt0000404" -> {
                    arm404Calls.incrementAndGet()
                    jsonResp("{}", 404)
                }
                path == "/arm/imdb?id=tt0000500" -> {
                    arm5xxCalls.incrementAndGet()
                    if (mode5xx.get() == 500) {
                        jsonResp("err", 500)
                    } else {
                        jsonResp("""[{"myanimelist": 777, "thetvdb-season": 1}]""")
                    }
                }
                path.startsWith("/aniskip/skip-times/777/1") -> jsonResp(
                    """{"results":[{"skipType":"op","interval":{"startTime":10.0,"endTime":90.0}}]}""",
                )
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val client = VeraSkipClient(
                settings = { PluginSettings(skipButtons = true) },
                diskCache = VeraDiskCache(tmp.newFolder("skip_arm_cache")),
                theIntroDbBase = "http://127.0.0.1:${srv.port}/introdb",
                armBase = "http://127.0.0.1:${srv.port}/arm",
                jikanBase = "http://127.0.0.1:${srv.port}/jikan",
                aniSkipBase = "http://127.0.0.1:${srv.port}/aniskip",
            )

            // 404 from ARM IS cached in diskCache under veramal:tt0000404
            client.fetchSegments("series", "tt0000404", "tt0000404:1:1") {}
            client.clearMemory()
            client.fetchSegments("series", "tt0000404", "tt0000404:1:2") {}
            assertEquals(1, arm404Calls.get())

            // 500 from ARM is NOT cached, so after recovery 2nd call retries ARM and finds AniSkip
            val segs5xx = ArrayList<List<JSONObject>>()
            client.fetchSegments("series", "tt0000500", "tt0000500:1:1") { segs5xx.add(it) }
            assertTrue(segs5xx.isEmpty())
            assertEquals(1, arm5xxCalls.get())

            mode5xx.set(200)
            client.clearMemory()
            client.fetchSegments("series", "tt0000500", "tt0000500:1:1") { segs5xx.add(it) }
            assertEquals(2, arm5xxCalls.get())
            assertEquals(1, segs5xx.size)
            assertEquals("intro", segs5xx[0].single().getString("type"))
        }
    }

    @Test
    fun skipKitsuToMalAniSkipAndSentinelCaching() = runBlocking {
        val kitsuCalls = AtomicInteger(0)
        val kitsu5xxCalls = AtomicInteger(0)

        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/kitsu/anime/12/mappings") -> {
                    kitsuCalls.incrementAndGet()
                    jsonResp("""{"data":[{"attributes":{"externalId":"456"}}]}""")
                }
                path.startsWith("/kitsu/anime/99/mappings") -> {
                    kitsuCalls.incrementAndGet()
                    jsonResp("""{"data":[]}""")
                }
                path.startsWith("/kitsu/anime/500/mappings") -> {
                    kitsu5xxCalls.incrementAndGet()
                    jsonResp("down", 502)
                }
                path.startsWith("/aniskip/skip-times/456/7") -> jsonResp(
                    """{"results":[{"skipType":"mixed-ed","interval":{"startTime":1200.0,"endTime":1290.0}}]}""",
                )
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val client = VeraSkipClient(
                settings = { PluginSettings(skipButtons = true) },
                diskCache = VeraDiskCache(tmp.newFolder("skip_kitsu")),
                aniSkipBase = "http://127.0.0.1:${srv.port}/aniskip",
                kitsuBase = "http://127.0.0.1:${srv.port}/kitsu",
            )

            val segs = ArrayList<List<JSONObject>>()
            client.fetchSegments("series", "kitsu:12", "kitsu:12:7") { segs.add(it) }
            assertEquals(1, segs.size)
            assertEquals("credits", segs[0].single().getString("type"))

            // Missing mapping sentinel cached -> second kitsuToMal("99") does not hit server
            assertNull(client.kitsuToMal("99"))
            assertNull(client.kitsuToMal("99"))
            assertEquals(2, kitsuCalls.get()) // 1 for 12, 1 for 99

            // 5xx error is NOT cached -> retries on next call
            assertNull(client.kitsuToMal("500"))
            assertNull(client.kitsuToMal("500"))
            assertEquals(2, kitsu5xxCalls.get())
        }
    }

    @Test
    fun skipRouteParserAndDisabledSettingNoOp() = runBlocking {
        LocalHttpServer { _, _, _, _, _ ->
            error("Network should not be called when skipButtons=false")
        }.use { srv ->
            val client = VeraSkipClient(
                settings = { PluginSettings(skipButtons = false) },
                diskCache = VeraDiskCache(tmp.newFolder("skip_off")),
                theIntroDbBase = "http://127.0.0.1:${srv.port}/introdb",
                armBase = "http://127.0.0.1:${srv.port}/arm",
                jikanBase = "http://127.0.0.1:${srv.port}/jikan",
                aniSkipBase = "http://127.0.0.1:${srv.port}/aniskip",
                kitsuBase = "http://127.0.0.1:${srv.port}/kitsu",
            )

            var called = false
            client.fetchSegments("series", "tt0903747", "tt0903747:1:1") { called = true }
            assertFalse(called)
            assertNull(client.cached("tt0903747:1:1"))
            assertTrue(srv.recorded.isEmpty())

            assertEquals("series", client.parseTypeFromRoute("#/player/s/sa/ma/series/tt1/tt1%3A1%3A1"))
            assertEquals("movie", client.parseTypeFromRoute("#/player/s/sa/ma/movie/tt1/tt1"))
            assertEquals("sci-fi+series", client.parseTypeFromRoute("#/player/s/sa/ma/sci-fi%2Bseries/tt1/tt1"))
            assertNull(client.parseTypeFromRoute("#/detail/movie/tt1"))
            assertNull(client.parseTypeFromRoute("#/player/s/sa/ma"))
        }
    }

    @Test
    fun skipAniSkip429AndTransientArmErrorAreRetryableWithoutNegativeCaching() = runBlocking {
        val aniMode = AtomicInteger(429)
        val armMode = AtomicInteger(503)

        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/introdb/") -> jsonResp("{}", 404)
                path == "/arm/imdb?id=tt0000429" -> jsonResp("""[{"myanimelist": 4290, "thetvdb-season": 1}]""")
                path.startsWith("/aniskip/skip-times/4290/1") -> {
                    if (aniMode.get() == 429) {
                        jsonResp("""{"error":"rate limited"}""", 429)
                    } else {
                        jsonResp("""{"results":[{"skipType":"op","interval":{"startTime":10.0,"endTime":95.0}}]}""")
                    }
                }
                path == "/arm/imdb?id=tt0000503" -> {
                    if (armMode.get() == 503) {
                        jsonResp("unavailable", 503)
                    } else {
                        jsonResp("""[{"myanimelist": 5030, "thetvdb-season": 1}]""")
                    }
                }
                path.startsWith("/aniskip/skip-times/5030/1") -> {
                    jsonResp("""{"results":[{"skipType":"ed","interval":{"startTime":1250.0,"endTime":1340.0}}]}""")
                }
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val client = VeraSkipClient(
                settings = { PluginSettings(skipButtons = true) },
                diskCache = VeraDiskCache(tmp.newFolder("skip_retry")),
                theIntroDbBase = "http://127.0.0.1:${srv.port}/introdb",
                armBase = "http://127.0.0.1:${srv.port}/arm",
                jikanBase = "http://127.0.0.1:${srv.port}/jikan",
                aniSkipBase = "http://127.0.0.1:${srv.port}/aniskip",
            )

            // AniSkip 429 must NOT cache empty list in memory: next call succeeds without clearMemory()
            val first429 = ArrayList<List<JSONObject>>()
            client.fetchSegments("series", "tt0000429", "tt0000429:1:1") { first429.add(it) }
            assertTrue(first429.isEmpty())
            assertNull(client.cached("tt0000429:1:1"))

            aniMode.set(200)
            client.fetchSegments("series", "tt0000429", "tt0000429:1:1") { first429.add(it) }
            assertEquals(1, first429.size)
            assertEquals("intro", first429[0].single().getString("type"))

            // Transient ARM 503 must NOT cache empty TheIntroDB-404 result in memory: next call succeeds without clearMemory()
            val first503 = ArrayList<List<JSONObject>>()
            client.fetchSegments("series", "tt0000503", "tt0000503:1:1") { first503.add(it) }
            assertTrue(first503.isEmpty())
            assertNull(client.cached("tt0000503:1:1"))

            armMode.set(200)
            client.fetchSegments("series", "tt0000503", "tt0000503:1:1") { first503.add(it) }
            assertEquals(1, first503.size)
            assertEquals("credits", first503[0].single().getString("type"))
        }
    }

    @Test
    fun skipArmSingleEntrySeasonlessFallbackMatchesSeasonOneOnly() = runBlocking {
        val armCalls = AtomicInteger(0)
        LocalHttpServer { _, path, _, _, _ ->
            when {
                path.startsWith("/introdb/") -> jsonResp("{}", 404)
                path == "/arm/imdb?id=tt0009999" -> {
                    armCalls.incrementAndGet()
                    jsonResp("""[{"myanimelist": 9999, "anilist": 1111}]""")
                }
                path.startsWith("/aniskip/skip-times/9999/1") -> {
                    jsonResp("""{"results":[{"skipType":"op","interval":{"startTime":15.0,"endTime":100.0}}]}""")
                }
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("skip_arm_fallback"))
            val client = VeraSkipClient(
                settings = { PluginSettings(skipButtons = true) },
                diskCache = disk,
                theIntroDbBase = "http://127.0.0.1:${srv.port}/introdb",
                armBase = "http://127.0.0.1:${srv.port}/arm",
                jikanBase = "http://127.0.0.1:${srv.port}/jikan",
                aniSkipBase = "http://127.0.0.1:${srv.port}/aniskip",
            )

            val s1 = ArrayList<List<JSONObject>>()
            client.fetchSegments("series", "tt0009999", "tt0009999:1:1") { s1.add(it) }
            assertEquals(1, s1.size)
            assertEquals("intro", s1[0].single().getString("type"))
            assertNotNull(disk.getJsonArray("veramal3:tt0009999"))

            // Season 2 must NOT reuse the seasonless fallback, and ARM response is served from veramal3 disk cache
            val s2 = ArrayList<List<JSONObject>>()
            client.fetchSegments("series", "tt0009999", "tt0009999:2:1") { s2.add(it) }
            assertTrue(s2.isEmpty())
            assertEquals(1, armCalls.get())
        }
    }

    /** Naruto: ARM has its one entry without a season, next to specials that have one (recorded 2027-01-01) */
    @Test
    fun skipFindsASeasonInsideAnEntryThatRunsOn() = runBlocking {
        val countsUp = AtomicInteger(200)
        val asked = CopyOnWriteArrayList<String>()
        LocalHttpServer { _, path, _, _, _ ->
            asked.add(path)
            when {
                path.startsWith("/introdb/") -> jsonResp("{}", 404)
                path == "/arm/imdb?id=tt0409591" -> jsonResp(
                    """[{"myanimelist":20,"media":"TV","thetvdb-season":null},{"myanimelist":7367,"media":"SPECIAL","thetvdb-season":0},
                        {"myanimelist":1074,"media":"OVA","thetvdb-season":0}]""",
                )
                path == "/cinemeta/meta/series/tt0409591.json" -> {
                    val videos = JSONArray()
                    for ((i, size) in listOf(35, 48, 48, 48, 41).withIndex()) for (e in 1..size) {
                        videos.put(JSONObject().put("id", "tt0409591:${i + 1}:$e").put("season", i + 1).put("episode", e).put("released", "2005-01-01T00:00:00.000Z"))
                    }
                    jsonResp(JSONObject().put("meta", JSONObject().put("videos", videos)).toString())
                }
                path == "/anilist" -> jsonResp("""{"data":{"Page":{"media":[{"idMal":20,"episodes":220,"nextAiringEpisode":null}]}}}""", countsUp.get())
                path.startsWith("/aniskip/skip-times/20/36") -> jsonResp("""{"results":[{"skipType":"op","interval":{"startTime":20.0,"endTime":110.0}}]}""")
                else -> jsonResp("{}", 404)
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val client = VeraSkipClient(
                settings = { PluginSettings(skipButtons = true) },
                diskCache = VeraDiskCache(tmp.newFolder("skip_run_on")),
                theIntroDbBase = "$base/introdb", armBase = "$base/arm", jikanBase = "$base/jikan", aniSkipBase = "$base/aniskip",
                cinemetaBase = "$base/cinemeta", anilistUrl = "$base/anilist",
            )
            val got = ArrayList<List<JSONObject>>()
            suspend fun ask(s: Int, e: Int) = client.fetchSegments("series", "tt0409591", "tt0409591:$s:$e") { got.add(it) }

            // (AniList down: nothing, and asked again next time)
            countsUp.set(500)
            ask(2, 1)
            assertTrue(got.isEmpty())
            assertNull(client.cached("tt0409591:2:1"))

            countsUp.set(200)
            ask(2, 1)
            assertEquals("intro", got.single().single().getString("type"))
            assertEquals(20.0, got.single().single().getDouble("start"), 0.0)

            // (the next episode: its entry's count is known already)
            val before = asked.count { it == "/anilist" }
            ask(2, 2)
            assertEquals(before, asked.count { it == "/anilist" })
            assertTrue(asked.any { it.startsWith("/aniskip/skip-times/20/37") })
        }
    }
}
