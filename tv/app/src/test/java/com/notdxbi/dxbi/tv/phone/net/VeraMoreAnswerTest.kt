package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.phone.CatalogAgePipeline
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.search.searchGridName
import com.notdxbi.dxbi.tv.phone.ui.search.searchGridTabs
import com.notdxbi.dxbi.tv.phone.ui.search.typedHero
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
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

/** Rules that were inside Android's screens and are now shared with the iPhone */
class VeraMoreAnswerTest {
    @Rule
    @JvmField
    val tmp = TemporaryFolder()
    private fun title(id: String, vararg genres: String) = VeraMoreLikeEngine.MoreLikeCandidate(id, "movie", id, null, "", genres.toList())
    private fun ids(list: List<VeraMoreLikeEngine.MoreLikeCandidate>) = list.map { it.id }

    @Test
    fun `four of a genre at most come first then the rest then the watched ones`() {
        val list = listOf(title("w", "28")) + (1..6).map { title("a$it", "28") } + title("b1", "35") + title("both", "28", "35") + title("none")
        assertEquals(
            listOf("a1", "a2", "a3", "a4", "b1", "none", "a5", "a6", "both", "w"),
            ids(VeraMoreAnswer.inOrder(list) { it == "w" }),
        )
    }

    @Test
    fun `twenty at most`() {
        val list = (1..30).map { title("t$it") }
        assertEquals((2..21).map { "t$it" }, ids(VeraMoreAnswer.inOrder(list) { it == "t1" }))
    }

    @Test
    fun `until the best match is known the top result is the exact one that is still in`() {
        fun t(id: String, type: String = "movie") = Title(id = id, type = type, name = id, poster = null)
        val exact = listOf(t("one"), t("two", "series"), t("two"))
        assertEquals("movie", typedHero(listOf(t("three"), t("two")), exact, false, "two", emptyMap())?.type)
        assertNull(typedHero(listOf(t("three")), exact, false, "two", emptyMap()))
    }

    @Test
    fun `a grid goes by its person its catalog or its only genre`() {
        val config = JSONObject("""{"catalogs":[{"key":"k","name":"Popular"}],"genres":[{"id":"28","name":"Action"},{"id":"35","name":"Comedy"}]}""")
        fun name(f: String) = searchGridName(JSONObject(f), config)
        assertEquals("Ann", name("""{"type":"movie","person":{"name":"Ann"},"catalog":"k"}"""))
        assertEquals("Popular", name("""{"type":"movie","catalog":"k","genres":{"28":1}}"""))
        assertEquals("Action", name("""{"type":"movie","catalog":null,"genres":{"28":1,"35":-1}}"""))
        assertNull(name("""{"type":"movie","genres":{"28":1,"35":1}}"""))
    }

    @Test
    fun `a grid has the tabs of what can be in it`() {
        fun tabs(f: String?, row: List<String>? = null) = searchGridTabs(f?.let(::JSONObject), row).map { it.first }
        assertEquals(listOf("all", "movie", "series"), tabs(null))
        assertEquals(emptyList<String>(), tabs("""{"base":{"network":1}}"""))
        assertEquals(3, tabs("""{"base":{"network":1,"company":2}}""").size)
        assertEquals(emptyList<String>(), tabs(null, listOf("movie")))
        assertEquals(listOf("all", "movie"), tabs(null, listOf("movie", "all")))
    }

    private class MiniHttpServer(
        private val handler: (path: String) -> Pair<Int, String>,
    ) : AutoCloseable {
        private val socket = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
        val port: Int get() = socket.localPort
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
                        val path = reqLine.split(" ").getOrNull(1) ?: "/"
                        var contentLength = 0
                        while (true) {
                            val line = readLine() ?: break
                            if (line.isEmpty()) break
                            val idx = line.indexOf(':')
                            if (idx > 0 && line.substring(0, idx).trim().lowercase(Locale.US) == "content-length") {
                                contentLength = line.substring(idx + 1).trim().toIntOrNull()?.coerceAtLeast(0) ?: 0
                            }
                        }
                        var skipped = 0
                        while (skipped < contentLength) {
                            if (inp.read() == -1) break
                            skipped++
                        }
                        val (code, body) = handler(path)
                        val bytes = body.toByteArray(Charsets.UTF_8)
                        val header = "HTTP/1.1 $code OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n"
                        val out = client.getOutputStream()
                        out.write(header.toByteArray(Charsets.UTF_8))
                        out.write(bytes)
                        out.flush()
                    } catch (_: Throwable) {
                    } finally {
                        try { client.close() } catch (_: Throwable) {}
                    }
                }).apply { isDaemon = true; start() }
            }
        }).apply { isDaemon = true; start() }

        override fun close() {
            try { socket.close() } catch (_: Throwable) {}
            try { thread.join(1000) } catch (_: Throwable) {}
        }
    }

    private fun openNativeHarness(
        settingsProvider: () -> PluginSettings,
        rules: RulesSnapshot = RulesSnapshot(
            viewerId = "v1",
            viewerName = "Alice",
            stremioId = "p1",
            kidsAge = 0,
            unlocked = false,
            canAllow = true,
            hidden = emptySet(),
            allowed = emptySet(),
            adultContent = false,
        ),
        pageReady: () -> Boolean = { true },
        diskCache: VeraDiskCache? = null,
        pageHandler: suspend (String, String, Array<out Any?>) -> Any?,
        block: suspend CoroutineScope.(VeraMoreAnswer, MutableList<String>) -> Unit,
    ): Unit = runBlocking {
        val nb = (0 until 14).joinToString(",") { i ->
            val id = "tt00900${i.toString().padStart(2, '0')}"
            """{"id":"tv:${9000 + i}","media":"tv","tmdbId":${9000 + i},"imdbId":"$id","title":"Show $i","releaseDate":"2022-01-01","posterPath":"/s$i.jpg","genreIds":[16],"score":${900 - i * 10},"sim":800,"why":["Action"],"isAdult":false,"scores":{"tmdb":{"r":8.1,"v":1200}}}"""
        }
        val nbShard = VeraCatalogClient.shardOf("tv:127532", 12)
        val staticSrv = MiniHttpServer { path ->
            when {
                path == "/s/v1/ids.json" -> 200 to """{"v":1,"m":[],"t":[]}"""
                path == "/s/v1/nb/$nbShard.json" -> 200 to """{"tv:127532":{"id":"tt21209876","catalogId":"tv:127532","neighbors":[$nb],"semantic":[]}}"""
                path.startsWith("/s/v1/frt/") -> 200 to "{}"
                else -> 404 to "{}"
            }
        }
        val otherSrv = MiniHttpServer { path ->
            when {
                path.startsWith("/tmdb/find/") -> 200 to """{"movie_results":[],"tv_results":[{"id":127532}]}"""
                path.startsWith("/tmdb/tv/127532/videos") -> 200 to """{"results":[]}"""
                path.startsWith("/tmdb/tv/127532") ->
                    200 to """{"id":127532,"name":"Solo Leveling","original_language":"ja","first_air_date":"2024-01-07","genres":[{"id":16}],"poster_path":"/self.jpg","keywords":{"results":[]},"production_companies":[],"networks":[],"credits":{"crew":[]},"created_by":[],"recommendations":{"results":[]},"similar":{"results":[]}}"""
                path == "/anilist" -> 404 to """{"errors":[{"status":404}]}"""
                else -> 404 to "{}"
            }
        }
        val calls = ArrayList<String>()
        staticSrv.use { s ->
            otherSrv.use { w ->
                val catalog = VeraCatalogClient(null, "http://127.0.0.1:${w.port}", staticBaseUrl = "http://127.0.0.1:${s.port}", clientOverride = OkHttpClient())
                val tmdb = VeraTmdbClient(settingsProvider, null, baseUrl = "http://127.0.0.1:${w.port}/tmdb", clientOverride = OkHttpClient())
                val moreLike = VeraMoreLikeEngine(
                    settings = settingsProvider,
                    tmdb = tmdb,
                    franchises = VeraFranchiseResolver(catalog = catalog, anilistUrl = "http://127.0.0.1:${w.port}/anilist", clientOverride = OkHttpClient()),
                    catalog = catalog,
                )
                val pipeline = CatalogAgePipeline(
                    applyRowFilter = { _, _, _, _ -> JSONObject() },
                    resolveBatch = { _ -> },
                    currentRules = { rules },
                    currentViewerId = { rules.viewerId },
                    knownAge = { _, _ -> AgeState.Unknown },
                    knownGenres = { _, _ -> null },
                    ageVersion = { 0L },
                )
                val answer = VeraMoreAnswer(
                    settings = settingsProvider,
                    moreLike = moreLike,
                    pipeline = pipeline,
                    rules = { rules },
                    viewerId = { rules.viewerId },
                    viewerKids = { rules.kidsAge > 0 },
                    pageReady = pageReady,
                    page = { who, method, args ->
                        calls.add(method)
                        pageHandler(who, method, args)
                    },
                    diskCache = diskCache,
                )
                block(answer, calls)
            }
        }
    }

    @Test
    fun `vector more like with AI off runs natively and applies overlay dismissed taste order and watched marks`() {
        val settings = PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = true, veraOpenRouterKey = "", veraAiRerank = false)
        openNativeHarness(
            settingsProvider = { settings },
            pageHandler = { who, method, args ->
                if (method == "phone.veraMoreOverlay") {
                    assertEquals("v1", who)
                    assertEquals("series", args[0])
                    val items = args[1] as JSONArray
                    assertTrue("overlay receives candidate metadata", items.length() == 14)
                    val first = items.getJSONObject(0)
                    assertTrue("candidate includes scoreRank", first.has("s"))
                    JSONObject()
                        .put("viewer", "v1")
                        .put("dismissed", JSONArray().put("tt0090001"))
                        .put("order", JSONArray().put("tt0090005").put("tt0090000"))
                        .put("marks", JSONObject().put("tt0090000", JSONObject().put("watched", true)))
                } else null
            },
        ) { answer, calls ->
            val res = answer.more("v1", "series", "tt21209876")
            assertNotNull(res)
            assertEquals("must never detour through phone.veraMore when AI is off", listOf("phone.veraMoreOverlay"), calls)
            val like = res!!.getJSONArray("like")
            val gotIds = (0 until like.length()).map { like.getJSONObject(it).getString("id") }
            assertTrue("dismissed title must be removed", "tt0090001" !in gotIds)
            assertEquals("taste-ordered unseen title leads", "tt0090005", gotIds.first())
            assertEquals("watched title sinks to the end", "tt0090000", gotIds.last())
        }
    }

    @Test
    fun `AI rerank on still delegates to phone veraMore`() {
        val settings = PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = true, veraOpenRouterKey = "or-key", veraAiRerank = true)
        openNativeHarness(
            settingsProvider = { settings },
            pageHandler = { _, method, _ ->
                if (method == "phone.veraMore") JSONObject().put("tmdb", true).put("like", JSONArray()).put("videos", JSONArray())
                else null
            },
        ) { answer, calls ->
            val res = answer.more("v1", "series", "tt21209876")
            assertNotNull(res)
            assertEquals(listOf("phone.veraMore"), calls)
        }
    }

    @Test
    fun `overlay timeout and marksLoading preserve last known dismissed and watched per viewer without calling veraSearchMarks`() {
        val settings = PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = true, veraAiRerank = false)
        var mode = "full"
        openNativeHarness(
            settingsProvider = { settings },
            pageHandler = { _, method, _ ->
                if (method != "phone.veraMoreOverlay") return@openNativeHarness null
                when (mode) {
                    "full" -> JSONObject()
                        .put("viewer", "v1")
                        .put("dismissed", JSONArray().put("tt0090002"))
                        .put("marks", JSONObject().put("tt0090003", JSONObject().put("watched", true)))
                    "loading" -> JSONObject()
                        .put("viewer", "v1")
                        .put("dismissed", JSONArray().put("tt0090002"))
                        .put("marks", JSONObject())
                        .put("marksLoading", true)
                    "timeout" -> {
                        delay(1_800)
                        JSONObject()
                    }
                    else -> null
                }
            },
        ) { answer, calls ->
            val r1 = answer.more("v1", "series", "tt21209876")!!
            val ids1 = (0 until r1.getJSONArray("like").length()).map { r1.getJSONArray("like").getJSONObject(it).getString("id") }
            assertTrue("tt0090002" !in ids1)
            assertEquals("tt0090003", ids1.last())

            // When library is loading, previously known watched mark stays sunk instead of popping back up.
            mode = "loading"
            val r2 = answer.more("v1", "series", "tt21209876")!!
            val ids2 = (0 until r2.getJSONArray("like").length()).map { r2.getJSONArray("like").getJSONObject(it).getString("id") }
            assertTrue("tt0090002" !in ids2)
            assertEquals("tt0090003", ids2.last())

            // On overlay timeout, fallback memory prevents dismissed titles from reappearing AND avoids calling phone.veraSearchMarks.
            mode = "timeout"
            calls.clear()
            val r3 = answer.more("v1", "series", "tt21209876")!!
            val ids3 = (0 until r3.getJSONArray("like").length()).map { r3.getJSONArray("like").getJSONObject(it).getString("id") }
            assertEquals("must not burn a second timeout calling phone.veraSearchMarks", listOf("phone.veraMoreOverlay"), calls)
            assertTrue("dismissed title stays hidden on overlay timeout", "tt0090002" !in ids3)
            assertEquals("watched title stays sunk on overlay timeout", "tt0090003", ids3.last())

            // clearMemory resets viewer fallback state (e.g., on sign-out / account switch).
            answer.clearMemory()
            val r4 = answer.more("v1", "series", "tt21209876")!!
            val ids4 = (0 until r4.getJSONArray("like").length()).map { r4.getJSONArray("like").getJSONObject(it).getString("id") }
            assertTrue("after clearMemory, old viewer's dismissed ID is forgotten", "tt0090002" in ids4)
        }
    }

    @Test
    fun `legacy page returning null for veraMoreOverlay falls back to phone veraSearchMarks`() {
        val settings = PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = false)
        openNativeHarness(
            settingsProvider = { settings },
            pageHandler = { _, method, _ ->
                when (method) {
                    "phone.veraMoreOverlay" -> null
                    "phone.veraSearchMarks" -> JSONObject().put("marks", JSONObject().put("tt0090004", JSONObject().put("watched", true)))
                    else -> null
                }
            },
        ) { answer, calls ->
            val res = answer.more("v1", "series", "tt21209876")!!
            assertEquals(listOf("phone.veraMoreOverlay", "phone.veraSearchMarks"), calls)
            val ids = (0 until res.getJSONArray("like").length()).map { res.getJSONArray("like").getJSONObject(it).getString("id") }
            assertEquals("tt0090004", ids.last())
        }
    }

    @Test
    fun `dismissed IDs persist to disk across cold restarts before page is ready and clear on account cleanup`() {
        val settings = PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = true, veraAiRerank = false)
        val disk = VeraDiskCache(tmp.newFolder("more-dismissed-disk"))

        // Session 1: page returns dismissed ID tt0090006, which persists to diskCache.
        openNativeHarness(
            settingsProvider = { settings },
            pageReady = { true },
            diskCache = disk,
            pageHandler = { _, method, _ ->
                if (method == "phone.veraMoreOverlay") {
                    JSONObject().put("viewer", "v1").put("dismissed", JSONArray().put("tt0090006")).put("marks", JSONObject())
                } else null
            },
        ) { answer, _ ->
            val r1 = answer.more("v1", "series", "tt21209876")!!
            val ids1 = (0 until r1.getJSONArray("like").length()).map { r1.getJSONArray("like").getJSONObject(it).getString("id") }
            assertTrue("tt0090006" !in ids1)
        }

        // Session 2 (cold restart, fresh VeraMoreAnswer, WebView not ready yet): tt0090006 must still be hidden!
        openNativeHarness(
            settingsProvider = { settings },
            pageReady = { false },
            diskCache = disk,
            pageHandler = { _, _, _ -> null },
        ) { restarted, calls ->
            val r2 = restarted.more("v1", "series", "tt21209876")!!
            val ids2 = (0 until r2.getJSONArray("like").length()).map { r2.getJSONArray("like").getJSONObject(it).getString("id") }
            assertTrue("no page calls while WebView is not ready", calls.isEmpty())
            assertTrue("dismissed title must remain hidden on cold start before WebView is ready", "tt0090006" !in ids2)

            // Account cleanup clears both RAM and disk.
            restarted.clearMemory()
            disk.clear()
            val r3 = restarted.more("v1", "series", "tt21209876")!!
            val ids3 = (0 until r3.getJSONArray("like").length()).map { r3.getJSONArray("like").getJSONObject(it).getString("id") }
            assertTrue("after account cleanup, old account's dismissed ID is gone", "tt0090006" in ids3)
        }
    }

    @Test
    fun `late overlay response after clearMemory never poisons next account with same main viewer id`() {
        val settings = PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = true, veraAiRerank = false)
        val disk = VeraDiskCache(tmp.newFolder("more-gen-disk"))
        val mainRules = RulesSnapshot(
            viewerId = "main",
            viewerName = "Main",
            stremioId = "p-main",
            kidsAge = 0,
            unlocked = false,
            canAllow = true,
            hidden = emptySet(),
            allowed = emptySet(),
            adultContent = false,
        )
        val overlayStarted = CompletableDeferred<Unit>()
        val releaseOldOverlay = CompletableDeferred<Unit>()
        var failNewOverlay = false
        openNativeHarness(
            settingsProvider = { settings },
            rules = mainRules,
            diskCache = disk,
            pageHandler = { _, method, _ ->
                if (method != "phone.veraMoreOverlay") return@openNativeHarness null
                if (!failNewOverlay) {
                    overlayStarted.complete(Unit)
                    releaseOldOverlay.await()
                    JSONObject()
                        .put("viewer", "main")
                        .put("dismissed", JSONArray().put("tt0090007"))
                        .put("marks", JSONObject().put("tt0090008", JSONObject().put("watched", true)))
                } else {
                    delay(1_800)
                    JSONObject()
                }
            },
        ) { answer, _ ->
            val oldCall = async { answer.more("main", "series", "tt21209876") }
            overlayStarted.await()
            // Account switch clears memory + disk while old overlay is in flight.
            answer.clearMemory()
            disk.clear()
            releaseOldOverlay.complete(Unit)
            oldCall.await()

            // Account B's "main" opens with a slow/timed-out overlay: must NOT inherit Account A's dismissed/watched!
            failNewOverlay = true
            val resB = answer.more("main", "series", "tt21209876")!!
            val idsB = (0 until resB.getJSONArray("like").length()).map { resB.getJSONArray("like").getJSONObject(it).getString("id") }
            assertTrue("Account A's late dismissed ID must not poison Account B's main", "tt0090007" in idsB)
            assertTrue("Account A's late watched ID must not poison Account B's main", idsB.last() != "tt0090008")
        }
    }

    @Test
    fun `unwritable diskCache never drops ready More Like This row`() {
        val settings = PluginSettings(tmdbKey = "test-key", veraVectorMoreLike = true, veraAiRerank = false)
        val badFile = java.io.File(tmp.newFolder("unwritable-overlay-parent"), "not-a-dir").apply { writeText("x") }
        val badDisk = VeraDiskCache(badFile)
        openNativeHarness(
            settingsProvider = { settings },
            diskCache = badDisk,
            pageHandler = { _, method, _ ->
                if (method == "phone.veraMoreOverlay") {
                    JSONObject().put("viewer", "v1").put("dismissed", JSONArray().put("tt0090001")).put("marks", JSONObject())
                } else null
            },
        ) { answer, _ ->
            val res = answer.more("v1", "series", "tt21209876")
            assertNotNull("unwritable diskCache must never fail veraMore", res)
            val ids = (0 until res!!.getJSONArray("like").length()).map { res.getJSONArray("like").getJSONObject(it).getString("id") }
            assertEquals(13, ids.size)
            assertTrue("tt0090001" !in ids)
        }
    }
}
