package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.Details
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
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
import java.net.URLDecoder
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class VeraAddonAndRestrictTest {

    @Rule
    @JvmField
    val tmp = TemporaryFolder()

    @Test
    fun timedOutRefreshCanStillUseTheCachedAnswer() {
        VeraHttp.initApiCacheDir(tmp.newFolder())
        val response = "last known metadata".toByteArray()
        LocalHttpServer { _, _, _, count ->
            if (count > 1) Thread.sleep(1000)
            Triple(200, mapOf("Cache-Control" to "max-age=1"), response)
        }.use { server ->
            val url = "http://127.0.0.1:${server.port}/meta/movie/tt123.json"
            val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 1, staleOnErrorSeconds = 60)
            assertEquals("last known metadata", VeraHttp.getCached(url, policy)?.body)
            val cached = VeraHttp.getCached(url, policy, forceNetwork = true, timeoutMs = 100, staleOnForcedError = true)
            assertEquals(2, server.recorded.size)
            assertTrue(cached?.stale == true)
            assertEquals("last known metadata", cached?.body)
        }
    }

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
        private val workers = CopyOnWriteArrayList<Thread>()
        private val thread = Thread({
            while (!socket.isClosed) {
                val client = try { socket.accept() } catch (_: Throwable) { break }
                val worker = Thread({
                    try {
                        client.soTimeout = 3000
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
                        recorded.add(RecordedHttp(method, path, headers))
                        val (code, respHeaders, respBytes) = handler(method, path, headers, counter.incrementAndGet())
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
                }, "vera-addon-restrict-conn").apply { isDaemon = true }
                workers.add(worker)
                worker.start()
            }
        }, "vera-addon-restrict-test").apply { isDaemon = true }

        init { thread.start() }

        override fun close() {
            runCatching { socket.close() }
            thread.join(1000)
            for (w in workers) runCatching { w.join(200) }
        }
    }

    private fun jsonResp(code: Int, body: String): Triple<Int, Map<String, String>, ByteArray> =
        Triple(code, mapOf("Content-Type" to "application/json", "Cache-Control" to "no-cache"), body.toByteArray(Charsets.UTF_8))

    private fun makeClientRoutingMetahub(port: Int): OkHttpClient =
        clientRouting { url, _ ->
            if (url.host == "episodes.metahub.space") "http://127.0.0.1:$port/metahub${url.encodedPath}".toHttpUrl() else url
        }

    // -------------------------------------------------------------------------
    // VeraAgeLookup tests
    // -------------------------------------------------------------------------

    @Test
    fun ageLookupResolvesWikidataUsOverUkKitsuTmdbCinemetaGenresAndPersists() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("age_cache_http"))
        val disk = VeraDiskCache(tmp.newFolder("age_disk"), maxEntries = 200)
        val tmdbCalls = CopyOnWriteArrayList<Pair<String, String>>()

        LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/sparql") -> {
                    val decoded = URLDecoder.decode(path, "UTF-8")
                    assertTrue(decoded.contains("tt100"))
                    assertTrue(decoded.contains("tt200"))
                    jsonResp(
                        200,
                        """
                        {
                          "results": {
                            "bindings": [
                              {
                                "imdb": { "type": "literal", "value": "tt100" },
                                "mpa": { "type": "literal", "value": "PG-13" },
                                "bbfc": { "type": "literal", "value": "15" }
                              },
                              {
                                "imdb": { "type": "literal", "value": "tt200" },
                                "bbfc": { "type": "literal", "value": "12A" },
                                "fsk": { "type": "literal", "value": "FSK 16" }
                              }
                            ]
                          }
                        }
                        """.trimIndent(),
                    )
                }
                path.startsWith("/kitsu/anime") -> {
                    assertTrue(path.contains("filter[id]=11,22"))
                    jsonResp(
                        200,
                        """
                        {
                          "data": [
                            { "id": "11", "attributes": { "ageRating": "PG" } },
                            { "id": "22", "attributes": { "ageRating": null } }
                          ]
                        }
                        """.trimIndent(),
                    )
                }
                path == "/cinemeta/meta/movie/tt400.json" -> jsonResp(
                    200,
                    """{"meta":{"id":"tt400","type":"movie","links":[{"category":"Genres","name":"Family"},{"category":"Genres","name":"Animation"}]}}""",
                )
                path == "/cinemeta/meta/movie/tt401.json" -> jsonResp(
                    200,
                    """{"meta":{"id":"tt401","type":"movie","name":"No Genres"}}""",
                )
                else -> jsonResp(404, """{"err":"not found"}""")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val lookup = VeraAgeLookup(
                diskCache = disk,
                tmdbAgeLookup = { type, id ->
                    tmdbCalls.add(type to id)
                    when (id) {
                        "tt300" -> 7
                        "tmdb:555" -> 12
                        else -> null
                    }
                },
                wikidataUrl = "$base/sparql",
                kitsuBase = "$base/kitsu",
                cinemetaBase = "$base/cinemeta",
            )

            // cacheGenres ignores empty list so Cinemeta is still queried later.
            lookup.cacheGenres("movie", "tt400", emptyList())
            assertNull(lookup.knownGenres("movie", "tt400"))

            lookup.resolveBatch(
                listOf(
                    Triple("movie", "tt100", null),
                    Triple("series", "tt200:1:2", null), // base ID tt200
                    Triple("movie", "tt300", null), // missed by Wikidata -> TMDB
                    Triple("movie", "tt400", null), // missed by both -> Unrated -> Cinemeta genres
                    Triple("movie", "tt401", null), // HTTP 200 without genres -> emptyList()
                    Triple("anime", "kitsu:11", null), // Kitsu PG = 10
                    Triple("anime", "kitsu:22", null), // Kitsu null -> Unrated + empty genres
                    Triple("series", "tmdb:555", null), // direct TMDB
                    Triple("movie", "abc:1", listOf("Family")), // unknown prefix -> Unrated + passed genres
                ),
            )

            // US P1657 (PG-13 = 13) preferred over UK BBFC (15).
            assertEquals(AgeState.Rated(13), lookup.known("movie", "tt100"))
            // Without US P1657, max(BBFC=12, FSK=16) = 16, keyed by full item id.
            assertEquals(AgeState.Rated(16), lookup.known("series", "tt200:1:2"))
            // TMDB resolved tt300 & tmdb:555, and wasn't called for tt100/tt200/kitsu/abc.
            assertEquals(AgeState.Rated(7), lookup.known("movie", "tt300"))
            assertEquals(AgeState.Rated(12), lookup.known("series", "tmdb:555"))
            assertTrue(("movie" to "tt300") in tmdbCalls)
            assertTrue(("series" to "tmdb:555") in tmdbCalls)
            assertFalse(tmdbCalls.any { it.second == "tt100" || it.second == "tt200" })

            // Kitsu & non-IMDb/Kitsu/TMDB
            assertEquals(AgeState.Rated(10), lookup.known("anime", "kitsu:11"))
            assertEquals(AgeState.Unrated, lookup.known("anime", "kitsu:22"))
            assertEquals(AgeState.Unrated, lookup.known("movie", "abc:1"))
            assertEquals(listOf("Family"), lookup.knownGenres("movie", "abc:1"))

            // Cinemeta genres fallback
            assertEquals(AgeState.Unrated, lookup.known("movie", "tt400"))
            assertEquals(listOf("Family", "Animation"), lookup.knownGenres("movie", "tt400"))
            assertEquals(AgeState.Unrated, lookup.known("movie", "tt401"))
            assertEquals(emptyList<String>(), lookup.knownGenres("movie", "tt401"))

            // Clearing memory reads back cleanly from diskCache without hitting network.
            val beforeCount = srv.recorded.size
            lookup.clearMemory()
            assertEquals(AgeState.Rated(13), lookup.known("movie", "tt100"))
            assertEquals(AgeState.Unrated, lookup.known("movie", "tt400"))
            assertEquals(listOf("Family", "Animation"), lookup.knownGenres("movie", "tt400"))
            assertEquals(emptyList<String>(), lookup.knownGenres("movie", "tt401"))
            assertEquals(beforeCount, srv.recorded.size)
        }
    }

    @Test
    fun ageLookupTransientErrorsLeaveUnknownAndUnCachedAndCoalesceConcurrentLookups() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("age_err_http"))
        val disk = VeraDiskCache(tmp.newFolder("age_err_disk"), maxEntries = 100)
        val failWikidata = AtomicReference(true)
        val failCinemeta = AtomicReference(true)
        val sparqlHits = AtomicInteger(0)

        LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/sparql") -> {
                    sparqlHits.incrementAndGet()
                    if (failWikidata.get()) {
                        jsonResp(500, "upstream failure")
                    } else {
                        jsonResp(
                            200,
                            """{"results":{"bindings":[{"imdb":{"type":"literal","value":"tt900"},"mpa":{"type":"literal","value":"G"}}]}}""",
                        )
                    }
                }
                path.startsWith("/kitsu/anime") -> jsonResp(503, "kitsu down")
                path == "/cinemeta/meta/movie/tt901.json" -> {
                    if (failCinemeta.get()) jsonResp(500, "cinemeta down")
                    else jsonResp(200, """{"meta":{"id":"tt901","type":"movie","genres":["Kids"]}}""")
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val lookup = VeraAgeLookup(
                diskCache = disk,
                tmdbAgeLookup = { _, id ->
                    if (id == "tmdb:777") throw IOException("tmdb timeout")
                    null
                },
                wikidataUrl = "$base/sparql",
                kitsuBase = "$base/kitsu",
                cinemetaBase = "$base/cinemeta",
            )

            // 500 on Wikidata, 503 on Kitsu, IOException on TMDB: ALL must stay AgeState.Unknown (fail-closed!).
            lookup.resolveBatch(
                listOf(
                    Triple("movie", "tt900", null),
                    Triple("anime", "kitsu:88", null),
                    Triple("movie", "tmdb:777", null),
                ),
            )
            assertEquals(AgeState.Unknown, lookup.known("movie", "tt900"))
            assertEquals(AgeState.Unknown, lookup.known("anime", "kitsu:88"))
            assertEquals(AgeState.Unknown, lookup.known("movie", "tmdb:777"))
            lookup.clearMemory()
            assertEquals(AgeState.Unknown, lookup.known("movie", "tt900"))
            assertEquals(AgeState.Unknown, lookup.known("anime", "kitsu:88"))
            assertEquals(AgeState.Unknown, lookup.known("movie", "tmdb:777"))

            // Recover Wikidata; concurrent calls for tt900 should coalesce into a single SPARQL request.
            failWikidata.set(false)
            val beforeHits = sparqlHits.get()
            (1..4).map {
                async { lookup.resolveBatch(listOf(Triple("movie", "tt900", null))) }
            }.awaitAll()
            assertEquals(1, sparqlHits.get() - beforeHits)
            assertEquals(AgeState.Rated(0), lookup.known("movie", "tt900"))

            // Unrated item whose Cinemeta lookup returns 500 must NOT cache empty genres.
            lookup.resolveBatch(listOf(Triple("movie", "tt901", null)))
            assertEquals(AgeState.Unrated, lookup.known("movie", "tt901"))
            assertNull(lookup.knownGenres("movie", "tt901"))

            // Next resolveBatch still attempts Cinemeta because genres remained un-cached, and now succeeds.
            failCinemeta.set(false)
            lookup.resolveBatch(listOf(Triple("movie", "tt901", null)))
            assertEquals(listOf("Kids"), lookup.knownGenres("movie", "tt901"))
        }
    }

    @Test
    fun ageLookupImportsThePagesRealAgesOnlyAndNamesItselfToWikidata() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("age_import_http"))
        val disk = VeraDiskCache(tmp.newFolder("age_import_disk"), maxEntries = 100)
        LocalHttpServer { _, path, _, _ ->
            if (path.startsWith("/sparql")) {
                jsonResp(200, """{"results":{"bindings":[{"imdb":{"type":"literal","value":"tt50"},"mpa":{"type":"literal","value":"R"}}]}}""")
            } else {
                jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val lookup = VeraAgeLookup(
                diskCache = disk,
                tmdbAgeLookup = { _, _ -> null },
                wikidataUrl = "$base/sparql",
                kitsuBase = "$base/kitsu",
                cinemetaBase = "$base/cinemeta",
                userAgent = VeraAgeLookup.wikidataUserAgent("2.38.507"),
            )
            lookup.resolveBatch(listOf(Triple("movie", "tt50", listOf("Drama"))))
            assertEquals(AgeState.Rated(17), lookup.known("movie", "tt50"))
            val sparql = srv.recorded.first { it.path.startsWith("/sparql") }
            assertEquals("Vera/2.38.507 ($VERA_DEVICE; https://github.com/Oldales/vera)", sparql.headers["user-agent"])

            // The page's ratings: taken for titles not known here, in memory only; this lookup's own answer wins.
            val taken = lookup.importKnown(
                listOf("movie:tt50" to 0, "series:tt51" to 7, "movie:tt52" to 99, "bad" to 3, "movie:" to 3),
            )
            assertEquals(1, taken)
            assertEquals(AgeState.Rated(17), lookup.known("movie", "tt50"))
            assertEquals(AgeState.Rated(7), lookup.known("series", "tt51"))
            assertEquals(AgeState.Unknown, lookup.known("movie", "tt52"))
            assertNull(disk.getJsonObject("age:v1:series:tt51"))
            lookup.clearMemory()
            assertEquals(AgeState.Unknown, lookup.known("series", "tt51"))
        }
    }

    /** Without a TMDB key "no rating" only means the other sites had none: it's asked again once there's a key. */
    @Test
    fun ageLookupAsksAgainWhenATmdbKeyIsAddedAfterAKeylessAnswer() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("age_key_http"))
        val disk = VeraDiskCache(tmp.newFolder("age_key_disk"), maxEntries = 100)
        val hasKey = java.util.concurrent.atomic.AtomicBoolean(false)
        val addKeyDuringLookup = java.util.concurrent.atomic.AtomicBoolean(false)
        LocalHttpServer { _, path, _, _ ->
            if (addKeyDuringLookup.get()) hasKey.set(true)
            if (path.startsWith("/sparql")) jsonResp(200, """{"results":{"bindings":[]}}""") else jsonResp(404, "{}")
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            fun make() = VeraAgeLookup(
                diskCache = disk,
                tmdbAgeLookup = { _, id -> if (!hasKey.get() || id == "tt62") null else 17 },
                wikidataUrl = "$base/sparql",
                kitsuBase = "$base/kitsu",
                cinemetaBase = "$base/cinemeta",
                hasTmdbKey = { hasKey.get() },
            )
            val lookup = make()
            suspend fun ask(id: String, on: VeraAgeLookup = lookup) = on.resolveBatch(listOf(Triple("movie", id, listOf("Drama"))))

            ask("tt60")
            assertEquals(AgeState.Unrated, lookup.known("movie", "tt60"))
            assertEquals("kept for as long as there's no key", AgeState.Unrated, make().known("movie", "tt60"))

            hasKey.set(true)
            lookup.onKeysChanged()
            assertEquals(AgeState.Unknown, lookup.known("movie", "tt60"))
            assertEquals(AgeState.Unknown, make().known("movie", "tt60"))
            ask("tt60")
            assertEquals(AgeState.Rated(17), lookup.known("movie", "tt60"))

            // Asked with a key: a real "no rating", which another key change leaves alone
            ask("tt62")
            lookup.onKeysChanged()
            assertEquals(AgeState.Unrated, lookup.known("movie", "tt62"))
            assertEquals(AgeState.Unrated, make().known("movie", "tt62"))

            // Saved by a version that didn't say whether there was a key: asked for again once there is one
            disk.put("age:v1:movie:tt64", JSONObject().put("a", JSONObject.NULL), 3_600_000L)
            assertEquals(AgeState.Unknown, make().known("movie", "tt64"))
            hasKey.set(false)
            assertEquals(AgeState.Unrated, make().known("movie", "tt64"))

            // The key arrives while a keyless lookup runs: not an answer
            addKeyDuringLookup.set(true)
            val racing = VeraAgeLookup(
                diskCache = disk,
                tmdbAgeLookup = { _, _ -> null },
                wikidataUrl = "$base/sparql",
                kitsuBase = "$base/kitsu",
                cinemetaBase = "$base/cinemeta",
                hasTmdbKey = { hasKey.get() },
            )
            ask("tt63", racing)
            assertEquals(AgeState.Unknown, racing.known("movie", "tt63"))
            assertNull(disk.getJsonObject("age:v1:movie:tt63"))
        }
    }

    // -------------------------------------------------------------------------
    // VeraAddonClient: loadBoard & applyRowFilter
    // -------------------------------------------------------------------------

    /** Section 13 of AdultSafetySpec.lean, from an addon's answer to Home's row and the row's own page */
    @Test
    fun titlesMarkedAdultStayOutOfHomeAndDiscoverWithAdultOff() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("marks_http"))
        LocalHttpServer { _, path, _, _ ->
            if (path.startsWith("/a/catalog/movie/popular")) jsonResp(
                200,
                """{"metas":[
                    {"id":"tt9999990001","type":"movie","name":"Plain"},
                    {"id":"tt9999990002","type":"movie","name":"Flag","adult":true},
                    {"id":"tt9999990003","type":"movie","name":"Hint","behaviorHints":{"adult":true}},
                    {"id":"tt9999990004","type":"movie","name":"Cert","certification":"XXX"},
                    {"id":"tt9999990005","type":"movie","name":"Genre","genres":["Adult"]}
                ]}""",
            ) else jsonResp(404, "{}")
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val ages = VeraAgeLookup(
                diskCache = VeraDiskCache(tmp.newFolder("marks_disk"), maxEntries = 100), tmdbAgeLookup = { _, _ -> null },
                wikidataUrl = "$base/sparql", kitsuBase = "$base/kitsu", cinemetaBase = "$base/cinemeta",
            )
            val client = VeraAddonClient(ages)
            val addon = AddonDescriptor(
                transportUrl = "$base/a/manifest.json", id = "a", name = "A", types = listOf("movie"), idPrefixes = null,
                resources = listOf(AddonResource("catalog", null, null)),
                catalogs = listOf(AddonCatalog("popular", "movie", "Popular", emptyList())),
            )
            val off = RulesSnapshot("v", "V", "", 0, unlocked = false, canAllow = true, hidden = emptySet(), allowed = emptySet())
            var rows = emptyList<VeraAddonClient.RawCatalogRow>()
            client.loadBoard(listOf(addon)) { rows = it }
            fun home(rules: RulesSnapshot) = Row.from(client.applyRowFilter(rows[0], rules, "v")).items.map { it.name }
            assertEquals(listOf("Plain"), home(off))
            assertEquals(listOf("Plain", "Flag", "Hint", "Cert", "Genre"), home(off.copy(adultContent = true)))

            suspend fun page(rules: RulesSnapshot) = client.loadDiscover(
                transportUrl = addon.transportUrl, type = "movie", catalogId = "popular", extra = emptyList(), skip = 0,
                rules = rules, expectedViewer = "v", supportsSkip = false,
            ).items.map { it.optString("name") }
            assertEquals(listOf("Plain"), page(off))
            assertEquals(5, page(off.copy(adultContent = true)).size)
        }
    }

    @Test
    fun loadBoardFetchesInParallelPreservesTokenAndAppliesFailClosedKidsFilter() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("board_http"))
        val disk = VeraDiskCache(tmp.newFolder("board_disk"), maxEntries = 100)

        LocalHttpServer { _, path, _, _ ->
            when {
                path == "/sparql" || path.startsWith("/sparql?") -> jsonResp(
                    200,
                    """
                    {
                      "results": {
                        "bindings": [
                          { "imdb": { "type": "literal", "value": "tt1000001" }, "mpa": { "type": "literal", "value": "G" } },
                          { "imdb": { "type": "literal", "value": "tt1000002" }, "mpa": { "type": "literal", "value": "R" } }
                        ]
                      }
                    }
                    """.trimIndent(),
                )
                path.startsWith("/addon1/catalog/movie/popular.json") -> {
                    assertTrue(path.contains("token=SECRET"))
                    jsonResp(
                        200,
                        """
                        {
                          "metas": [
                            { "id": "tt1000001", "type": "movie", "name": "Toy Movie" },
                            { "id": "tt1000002", "type": "movie", "name": "Scary Movie" },
                            { "id": "tt1000003", "type": "movie", "name": "Allowed Movie" },
                            { "id": "tt1000004", "type": "movie", "name": "Unknown Movie", "genres": ["Family"] },
                            { "id": "abc:1", "type": "movie", "name": "Unrated No Genres" }
                          ]
                        }
                        """.trimIndent(),
                    )
                }
                path.startsWith("/addon2/catalog/series/top.json") -> jsonResp(500, "boom")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val ageLookup = VeraAgeLookup(
                diskCache = disk,
                tmdbAgeLookup = { _, _ -> null },
                wikidataUrl = "$base/sparql",
                kitsuBase = "$base/kitsu",
                cinemetaBase = "$base/cinemeta",
            )
            val client = VeraAddonClient(ageLookup)

            val addons = listOf(
                AddonDescriptor(
                    transportUrl = "$base/addon1/manifest.json?token=SECRET",
                    id = "addon.one",
                    name = "Addon One",
                    types = listOf("movie"),
                    idPrefixes = null,
                    resources = listOf(AddonResource("catalog", null, null)),
                    catalogs = listOf(AddonCatalog("popular", "movie", "Popular", emptyList())),
                ),
                AddonDescriptor(
                    transportUrl = "$base/addon2/manifest.json?token=OTHER",
                    id = "addon.two",
                    name = "Addon Two",
                    types = listOf("series"),
                    idPrefixes = null,
                    resources = listOf(AddonResource("catalog", null, null)),
                    catalogs = listOf(AddonCatalog("top", "series", "Top", emptyList())),
                ),
            )

            val snapshots = CopyOnWriteArrayList<List<VeraAddonClient.RawCatalogRow>>()
            client.loadBoard(addons) { snapshots.add(it) }

            assertTrue(snapshots.size >= 3)
            assertTrue(snapshots.first().all { it.state == Load.Loading })
            val finalRows = snapshots.last()
            assertEquals(2, finalRows.size)
            assertEquals(Load.Ready, finalRows[0].state)
            assertEquals(5, finalRows[0].rawItems.size)
            assertEquals(Load.Err, finalRows[1].state)
            assertEquals(500, finalRows[1].errorCode)
            assertTrue(finalRows.all { it.answered })

            // A reload keeps the rows shown until each new answer comes, and keeps the last items after a failure
            // (REV 105 review F2): no placeholders, no empty row on a bad connection, forced or not.
            val shownSeries = finalRows[1].copy(state = Load.Ready, rawItems = listOf(JSONObject().put("id", "tt2000001").put("type", "series").put("name", "Old")))
            val again = CopyOnWriteArrayList<List<VeraAddonClient.RawCatalogRow>>()
            client.loadBoard(addons, forceNetwork = true, previous = listOf(finalRows[0], shownSeries)) { again.add(it) }
            assertTrue(again.first().all { it.state == Load.Ready && !it.answered })
            assertEquals(5, again.first()[0].rawItems.size)
            val reloaded = again.last()
            assertTrue(reloaded.all { it.answered })
            assertEquals(Load.Ready, reloaded[0].state)
            assertFalse(reloaded[0].keptAfterError)
            assertEquals(Load.Ready, reloaded[1].state)
            assertTrue(reloaded[1].keptAfterError)
            assertEquals(listOf("tt2000001"), reloaded[1].rawItems.map { it.optString("id") })

            val kidRules = RulesSnapshot(
                viewerId = "kid1",
                viewerName = "Mia",
                stremioId = "p1",
                kidsAge = 12,
                unlocked = false,
                canAllow = false,
                hidden = emptySet(),
                allowed = setOf("movie:tt1000003"),
            )

            // Before resolving ages: fail-closed keeps ONLY pre-allowed tt1000003, collects rest in pendingOut.
            val pending = ArrayList<Triple<String, String, List<String>?>>()
            val filteredBefore = client.applyRowFilter(finalRows[0], kidRules, "kid1", pending)
            val rowBefore = Row.from(filteredBefore)
            assertEquals(Load.Ready, rowBefore.state)
            assertEquals(listOf("tt1000003"), rowBefore.items.map { it.id })
            assertEquals(4, pending.size)

            // Null rules or mismatched viewer fails closed completely.
            assertTrue(Row.from(client.applyRowFilter(finalRows[0], null, "kid1")).items.isEmpty())
            assertTrue(Row.from(client.applyRowFilter(finalRows[0], kidRules, "other")).items.isEmpty())

            // Resolve pending items -> tt1000001 becomes Rated(0) (kept), tt1000002 Rated(17) (hidden),
            // tt1000004 Unrated+Family (kept), abc:1 Unrated+emptyList (hidden).
            ageLookup.resolveBatch(pending)
            val pendingAfter = ArrayList<Triple<String, String, List<String>?>>()
            val rowAfter = Row.from(client.applyRowFilter(finalRows[0], kidRules, "kid1", pendingAfter))
            assertTrue(pendingAfter.isEmpty())
            assertEquals(listOf("tt1000001", "tt1000003", "tt1000004"), rowAfter.items.map { it.id })
        }
    }

    // -------------------------------------------------------------------------
    // VeraAddonClient: searchCatalogs
    // -------------------------------------------------------------------------

    @Test
    fun searchCatalogsTreatsEmpty200AsReadyAndSanitizesErrorsWithoutLeakingSecrets() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("search_http"))
        val ageLookup = VeraAgeLookup(VeraDiskCache(tmp.newFolder("search_disk")), { _, _ -> null })

        LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/ok-hits/catalog/movie/s/search=matrix%201.json") -> {
                    assertTrue(path.contains("token=SECRET"))
                    jsonResp(200, """{"metas":[{"id":"tt0133093","type":"movie","name":"The Matrix"}]}""")
                }
                path.startsWith("/ok-empty/catalog/movie/s/search=matrix%201.json") ->
                    jsonResp(200, """{"metas":[]}""")
                path.startsWith("/ok-omitted/catalog/series/s/search=matrix%201.json") ->
                    jsonResp(200, """{}""")
                path.startsWith("/err-500/catalog/movie/s/search=matrix%201.json") ->
                    jsonResp(500, "server error")
                path.startsWith("/err-html/catalog/movie/s/search=matrix%201.json") ->
                    Triple(200, mapOf("Content-Type" to "text/html"), "<html>bad</html>".toByteArray(Charsets.UTF_8))
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val searchExtra = listOf(CatalogExtra("search", isRequired = true))
            val addons = listOf(
                AddonDescriptor(
                    "$base/ok-hits/manifest.json?token=SECRET",
                    "a1",
                    "Cinemeta",
                    listOf("movie"),
                    null,
                    listOf(AddonResource("catalog", null, null)),
                    listOf(AddonCatalog("s", "movie", "Search", searchExtra)),
                ),
                AddonDescriptor(
                    "$base/ok-empty/manifest.json?token=SECRET",
                    "a2",
                    "Empty Addon",
                    listOf("movie"),
                    null,
                    listOf(AddonResource("catalog", null, null)),
                    listOf(AddonCatalog("s", "movie", "Empty", searchExtra)),
                ),
                AddonDescriptor(
                    "$base/ok-omitted/manifest.json?token=SECRET",
                    "a3",
                    "Omitted Addon",
                    listOf("series"),
                    null,
                    listOf(AddonResource("catalog", null, null)),
                    listOf(AddonCatalog("s", "series", "Omitted", searchExtra)),
                ),
                AddonDescriptor(
                    "$base/err-500/manifest.json?token=SECRET",
                    "a4",
                    "Broken/Addon?token=SECRET",
                    listOf("movie"),
                    null,
                    listOf(AddonResource("catalog", null, null)),
                    listOf(AddonCatalog("s", "movie", "Broken", searchExtra)),
                ),
                AddonDescriptor(
                    "$base/err-html/manifest.json?token=SECRET",
                    "a5",
                    "HTML Addon",
                    listOf("movie"),
                    null,
                    listOf(AddonResource("catalog", null, null)),
                    listOf(AddonCatalog("s", "movie", "Html", searchExtra)),
                ),
            )

            val client = VeraAddonClient(ageLookup)
            var finalRows: List<VeraAddonClient.RawCatalogRow> = emptyList()
            var finalErrors: List<VeraAddonClient.AddonErrorInfo> = emptyList()
            client.searchCatalogs(addons, "matrix 1") { rows, errs ->
                finalRows = rows
                finalErrors = errs
            }

            assertEquals(5, finalRows.size)
            assertEquals(Load.Ready, finalRows[0].state)
            assertEquals(1, finalRows[0].rawItems.size)
            assertEquals(Load.Ready, finalRows[1].state)
            assertTrue(finalRows[1].rawItems.isEmpty())
            assertEquals(Load.Ready, finalRows[2].state)
            assertTrue(finalRows[2].rawItems.isEmpty())
            assertEquals(Load.Err, finalRows[3].state)
            assertEquals(Load.Err, finalRows[4].state)

            // Only the 500 and malformed HTML produce AddonErrorInfo; unsafe addon name sanitized and no SECRET leaked.
            assertEquals(2, finalErrors.size)
            assertEquals(3, finalErrors[0].index)
            assertEquals("an addon", finalErrors[0].addonName)
            assertEquals(500, finalErrors[0].errorCode)
            assertFalse(finalErrors[0].unexpectedResponse)

            assertEquals(4, finalErrors[1].index)
            assertEquals("HTML Addon", finalErrors[1].addonName)
            assertNull(finalErrors[1].errorCode)
            assertTrue(finalErrors[1].unexpectedResponse)

            for (err in finalErrors) {
                assertFalse(err.toString().contains("SECRET"))
                assertFalse(err.addonName.contains("SECRET"))
            }
        }
    }

    // -------------------------------------------------------------------------
    // VeraAddonClient: loadDiscover
    // -------------------------------------------------------------------------

    @Test
    fun loadDiscoverPagesWithSkipAndFiltersForKids() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("discover_http"))
        val disk = VeraDiskCache(tmp.newFolder("discover_disk"), maxEntries = 100)

        LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/sparql") -> jsonResp(
                    200,
                    """
                    {
                      "results": {
                        "bindings": [
                          { "imdb": { "type": "literal", "value": "tt1" }, "mpa": { "type": "literal", "value": "R" } },
                          { "imdb": { "type": "literal", "value": "tt2" }, "mpa": { "type": "literal", "value": "G" } }
                        ]
                      }
                    }
                    """.trimIndent(),
                )
                path == "/cat/catalog/movie/top/genre=Action.json?token=SECRET" ->
                    jsonResp(200, """{"metas":[{"id":"tt1","type":"movie","name":"R Movie"}]}""")
                path == "/cat/catalog/movie/top/genre=Action&skip=20.json?token=SECRET" ->
                    jsonResp(200, """{"metas":[{"id":"tt2","type":"movie","name":"G Movie"}]}""")
                path == "/cat/catalog/movie/top/genre=Action&skip=40.json?token=SECRET" ->
                    jsonResp(200, """{"metas":[]}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val ageLookup = VeraAgeLookup(
                diskCache = disk,
                tmdbAgeLookup = { _, _ -> null },
                wikidataUrl = "$base/sparql",
            )
            ageLookup.resolveBatch(listOf(Triple("movie", "tt1", null), Triple("movie", "tt2", null)))
            val client = VeraAddonClient(ageLookup)
            val kidRules = RulesSnapshot("kid", "Mia", "s1", kidsAge = 12, unlocked = false, canAllow = false, hidden = emptySet(), allowed = emptySet())

            val transport = "$base/cat/manifest.json?token=SECRET"
            val p1 = client.loadDiscover(transport, "movie", "top", listOf("genre" to "Action"), skip = 0, rules = kidRules, expectedViewer = "kid", supportsSkip = true)
            assertEquals(Load.Ready, p1.state)
            assertTrue(p1.items.isEmpty())
            assertTrue(p1.nextPage) // Raw page was non-empty even though kid filter hid tt1.

            val p2 = client.loadDiscover(transport, "movie", "top", listOf("genre" to "Action"), skip = 20, rules = kidRules, expectedViewer = "kid", supportsSkip = true)
            assertEquals(Load.Ready, p2.state)
            assertEquals(listOf("tt2"), p2.items.map { it.getString("id") })
            assertTrue(p2.nextPage)

            val p3 = client.loadDiscover(transport, "movie", "top", listOf("genre" to "Action"), skip = 40, rules = kidRules, expectedViewer = "kid", supportsSkip = true)
            assertEquals(Load.Ready, p3.state)
            assertTrue(p3.items.isEmpty())
            assertFalse(p3.nextPage)
        }
    }

    @Test
    fun loadDiscoverSendsSkipOnlyWhenDeclaredAndRepeatedPagesAreMergedOnce() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("discover_skip_http"))
        val disk = VeraDiskCache(tmp.newFolder("discover_skip_disk"), maxEntries = 100)
        val paths = CopyOnWriteArrayList<String>()
        // (an addon that ignores skip: every page is page one)
        val pageOne = """{"metas":[{"id":"tt1","type":"movie","name":"One"},{"id":"tt2","type":"movie","name":"Two"}]}"""
        LocalHttpServer { _, path, _, _ ->
            paths.add(path)
            if (path.startsWith("/cat/catalog/movie/")) jsonResp(200, pageOne) else jsonResp(404, "{}")
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val client = VeraAddonClient(VeraAgeLookup(diskCache = disk, tmdbAgeLookup = { _, _ -> null }, wikidataUrl = "$base/sparql"))
            val rules = RulesSnapshot("me", "Me", "s1", kidsAge = 0, unlocked = false, canAllow = false, hidden = emptySet(), allowed = emptySet())
            val transport = "$base/cat/manifest.json"

            val explicit = listOf("genre" to "Adult")
            val on = rules.copy(adultContent = true)
            for (audience in listOf(rules, on.copy(kidsAge = 12), on.copy(viewerId = "other"))) {
                val blocked = client.loadDiscover(transport, "movie", "plain", explicit, 0, audience, "me", false)
                assertTrue(blocked.rawItems.isEmpty())
            }
            assertTrue(paths.isEmpty())

            // A catalog without `skip`: one page, no skip in the URL, never another.
            val plain = AddonCatalog("plain", "movie", "Plain", listOf(CatalogExtra("genre", isRequired = false, options = listOf("Action"))))
            assertFalse(catalogSupportsSkip(plain))
            val only = client.loadDiscover(transport, "movie", "plain", listOf("skip" to "40"), skip = 0, rules = rules, expectedViewer = "me", supportsSkip = false)
            assertEquals(Load.Ready, only.state)
            assertEquals(listOf("tt1", "tt2"), only.rawItems.map { it.getString("id") })
            assertFalse(only.nextPage)
            val asked = client.loadDiscover(transport, "movie", "plain", emptyList(), skip = 2, rules = rules, expectedViewer = "me", supportsSkip = false)
            assertTrue(asked.rawItems.isEmpty())
            assertFalse(asked.nextPage)
            assertEquals(listOf("/cat/catalog/movie/plain.json"), paths.toList())

            // A catalog that declares `skip` but sends page one again: merged once, and that page is the end.
            val paged = AddonCatalog("paged", "movie", "Paged", listOf(CatalogExtra("skip", isRequired = false)))
            assertTrue(catalogSupportsSkip(paged))
            val p1 = client.loadDiscover(transport, "movie", "paged", emptyList(), skip = 0, rules = rules, expectedViewer = "me", supportsSkip = true)
            assertTrue(p1.nextPage)
            val pages = mapOf(0 to p1.rawItems)
            assertTrue(discoverPageAddsNew(emptyMap(), p1.rawItems))
            val p2 = client.loadDiscover(transport, "movie", "paged", emptyList(), skip = 2, rules = rules, expectedViewer = "me", supportsSkip = true)
            assertTrue(paths.last().endsWith("/cat/catalog/movie/paged/skip=2.json"))
            assertTrue(p2.nextPage)
            assertFalse(discoverPageAddsNew(pages, p2.rawItems))
            val merged = mergeDiscoverPages(pages + (2 to p2.rawItems))
            assertEquals(listOf("movie:tt1", "movie:tt2"), merged.map(::discoverItemKey))
            assertEquals(merged.size, merged.map(::discoverItemKey).toSet().size)

            val marked = client.loadDiscover(transport, "movie", "plain", explicit, 0, on, "me", false)
            assertEquals(2, marked.rawItems.size)
            assertTrue(marked.rawItems.all(::titleMarkedAdult))
        }
    }

    @Test
    fun discoverStartsARequiredGenreOnItsFirstOption() {
        val required = AddonCatalog("req", "movie", "Req", listOf(CatalogExtra("genre", isRequired = true, options = listOf("Drama", "Action"))))
        val optional = AddonCatalog("opt", "movie", "Opt", listOf(CatalogExtra("genre", isRequired = false, options = listOf("Drama"))))
        assertEquals(listOf("genre" to "Drama"), discoverStartExtra(required, emptyList()))
        assertEquals(listOf("genre" to "Action"), discoverStartExtra(required, listOf("genre" to "Action")))
        assertEquals(listOf("genre" to "Drama"), discoverStartExtra(required, listOf("genre" to "")))
        assertTrue(discoverStartExtra(optional, emptyList()).isEmpty())
        assertTrue(discoverStartExtra(null, emptyList()).isEmpty())
        val mixed = required.copy(extra = listOf(CatalogExtra("genre", true, listOf("Adult", "Family"))))
        val marked = required.copy(extra = listOf(CatalogExtra("genre", true, listOf("Pornography"))))
        val addon = AddonDescriptor("https://fixture.invalid/manifest.json", "a", "A", listOf("movie"),
            null, emptyList(), listOf(mixed, marked))
        assertEquals(listOf("genre" to "Family"), discoverStartExtra(mixed, emptyList()))
        assertEquals(listOf("genre" to "Adult"), discoverStartExtra(mixed, emptyList(), allowAdult = true))
        assertEquals(listOf("Family"), discoverCatalogs(listOf(addon)).single().catalog.extra.single().options)
        assertEquals(2, discoverCatalogs(listOf(addon), allowAdult = true).size)
        val flagged = parseAddons(JSONArray("""[{"transportUrl":"https://fixture.invalid/manifest.json","manifest":
            {"id":"flagged","behaviorHints":{"adult":true},"resources":["catalog","stream","meta"],"types":["movie"],
            "catalogs":[{"id":"all","type":"movie","extra":[{"name":"search"}]}]}}]"""))
        assertTrue(flagged.single().adult)
        assertTrue(boardCatalogs(flagged).isEmpty())
        assertTrue(searchCatalogs(flagged).isEmpty())
        assertTrue(discoverCatalogs(flagged).isEmpty())
        assertFalse(addonServes(flagged.single(), "stream", "movie", "tt99999901"))
        assertEquals(1, searchCatalogs(flagged, allowAdult = true).size)
        assertEquals(1, boardCatalogs(flagged, allowAdult = true).size)
    }

    // -------------------------------------------------------------------------
    // VeraAddonClient: fetchMeta + veraPictures
    // -------------------------------------------------------------------------

    @Test
    fun fetchMetaRepairsOnlyBrokenSeasonsWithExactEpisodeCountAndPreservesToken() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("meta_http"))
        val ageLookup = VeraAgeLookup(VeraDiskCache(tmp.newFolder("meta_disk")), { _, _ -> null })

        LocalHttpServer { _, path, headers, _ ->
            when {
                // Primary meta: Season 1 (2 eps, end ep 404), Season 2 (2 eps, start ep 404), Season 3 (1 ep, 206 OK).
                path == "/primary/meta/series/tt12345.json" -> jsonResp(
                    200,
                    """
                    {
                      "meta": {
                        "id": "tt12345",
                        "type": "series",
                        "name": "Heroes &amp; Villains",
                        "description": "Kings &amp; Queens",
                        "videos": [
                          { "id": "tt12345:1:1", "title": "Pilot &amp; Begin", "season": 1, "episode": 1, "thumbnail": "https://episodes.metahub.space/tt12345/1/1" },
                          { "id": "tt12345:1:2", "title": "Second", "season": 1, "episode": 2, "thumbnail": "https://episodes.metahub.space/tt12345/1/2" },
                          { "id": "tt12345:2:1", "title": "S2E1", "season": 2, "episode": 1, "thumbnail": "https://episodes.metahub.space/tt12345/2/1" },
                          { "id": "tt12345:2:2", "title": "S2E2", "season": 2, "episode": 2, "thumbnail": "https://episodes.metahub.space/tt12345/2/2" },
                          { "id": "tt12345:3:1", "title": "S3E1", "season": 3, "episode": 1, "thumbnail": "https://episodes.metahub.space/tt12345/3/1" }
                        ]
                      }
                    }
                    """.trimIndent(),
                )
                // Metahub probes (Range: bytes=0-0).
                path == "/metahub/tt12345/1/1" -> {
                    assertEquals("bytes=0-0", headers["range"])
                    Triple(206, mapOf("Content-Range" to "bytes 0-0/10"), ByteArray(1))
                }
                path == "/metahub/tt12345/1/2" -> Triple(404, emptyMap(), ByteArray(0))
                path == "/metahub/tt12345/2/1" -> Triple(404, emptyMap(), ByteArray(0))
                path == "/metahub/tt12345/2/2" -> Triple(206, mapOf("Content-Range" to "bytes 0-0/10"), ByteArray(1))
                path == "/metahub/tt12345/3/1" -> Triple(206, mapOf("Content-Range" to "bytes 0-0/10"), ByteArray(1))
                // Cinemeta must be skipped for fallback pictures even if installed (and even with matching count=2).
                path == "/cinemeta/meta/series/tt12345.json" -> {
                    Thread.sleep(80)
                    jsonResp(
                        200,
                        """{"meta":{"videos":[{"id":"tt12345:1:1","season":1,"thumbnail":"https://wrong.cinemeta/1.jpg"},{"id":"tt12345:1:2","season":1,"thumbnail":"https://wrong.cinemeta/2.jpg"}]}}""",
                    )
                }
                // Fallback addon preserves ?token=SECRET; Season 1 matches count=2, Season 2 mismatches count=1!
                path == "/fallback/meta/series/tt12345.json?token=SECRET" -> {
                    Thread.sleep(80)
                    jsonResp(
                        200,
                        """
                        {
                          "meta": {
                            "videos": [
                              { "id": "tt12345:1:1", "season": 1, "thumbnail": "https://cdn.fallback.example/s1e1.jpg" },
                              { "id": "tt12345:1:2", "season": 1, "thumbnail": "https://cdn.fallback.example/s1e2.jpg" },
                              { "id": "tt12345:2:1", "season": 2, "thumbnail": "https://cdn.fallback.example/s2e1-mismatch.jpg" }
                            ]
                          }
                        }
                        """.trimIndent(),
                    )
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val client = VeraAddonClient(ageLookup, clientOverride = makeClientRoutingMetahub(srv.port))

            val addons = listOf(
                AddonDescriptor(
                    "$base/primary/manifest.json",
                    "primary.addon",
                    "Primary",
                    listOf("series"),
                    listOf("tt"),
                    listOf(AddonResource("meta", null, null)),
                    emptyList(),
                ),
                AddonDescriptor(
                    "$base/cinemeta/manifest.json",
                    "com.linvo.cinemeta",
                    "Cinemeta",
                    listOf("series"),
                    listOf("tt"),
                    listOf(AddonResource("meta", null, null)),
                    emptyList(),
                ),
                AddonDescriptor(
                    "$base/fallback/manifest.json?token=SECRET",
                    "aio.meta",
                    "AIOMetadata",
                    listOf("series"),
                    listOf("tt"),
                    listOf(AddonResource("meta", null, null)),
                    emptyList(),
                ),
            )

            val res = client.fetchMeta(addons, "series", "tt12345", forceNetwork = true)
            assertEquals(Load.Ready, res.state)
            assertEquals("primary.addon", res.sourceAddonId)
            assertTrue(res.repairedThumbnails)
            assertNotNull(res.metaJson)

            // Fallback addon was queried once (reused from parallel fetchMeta without duplicate HTTP call).
            assertEquals(1, srv.recorded.count { it.path == "/fallback/meta/series/tt12345.json?token=SECRET" })

            val details = Details.from(metaJsonToDetailsJson(res.metaJson!!))!!
            assertEquals("Heroes & Villains", details.title!!.name)
            assertEquals("Kings & Queens", details.title!!.description)
            assertEquals(5, details.videos.size)
            assertEquals("Pilot & Begin", details.videos[0].title)
            // Season 1 exact count (2 == 2) -> repaired!
            assertEquals("https://cdn.fallback.example/s1e1.jpg", details.videos[0].thumbnail)
            assertEquals("https://cdn.fallback.example/s1e2.jpg", details.videos[1].thumbnail)
            // Season 2 mismatched count (1 != 2) -> untouched!
            assertEquals("https://episodes.metahub.space/tt12345/2/1", details.videos[2].thumbnail)
            assertEquals("https://episodes.metahub.space/tt12345/2/2", details.videos[3].thumbnail)
            // Season 3 healthy probe -> untouched!
            assertEquals("https://episodes.metahub.space/tt12345/3/1", details.videos[4].thumbnail)

            // Second fetch uses cached season probe status without re-probing metahub.
            val probesBefore = srv.recorded.count { it.path.startsWith("/metahub/") }
            val cachedRes = client.fetchMeta(addons, "series", "tt12345", forceNetwork = false)
            assertTrue(cachedRes.repairedThumbnails)
            assertEquals(probesBefore, srv.recorded.count { it.path.startsWith("/metahub/") })

            // After clearMemory(), probes run again when forced.
            client.clearMemory()
            client.fetchMeta(addons, "series", "tt12345", forceNetwork = true)
            assertTrue(srv.recorded.count { it.path.startsWith("/metahub/") } > probesBefore)
        }
    }

    /** Addons that gave no pictures the first time (slow, offline) are asked again, not remembered as having none. */
    @Test
    fun fetchMetaAsksForFallbackPicturesAgainAfterAnEmptyAnswer() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("meta_empty_http"))
        val ageLookup = VeraAgeLookup(VeraDiskCache(tmp.newFolder("meta_empty_disk")), { _, _ -> null })
        val fallbackUp = java.util.concurrent.atomic.AtomicBoolean(false)
        LocalHttpServer { _, path, _, _ ->
            when {
                path == "/primary/meta/series/tt777.json" -> jsonResp(
                    200,
                    """{"meta":{"id":"tt777","type":"series","name":"Show","videos":[
                      {"id":"tt777:1:1","title":"One","season":1,"episode":1,"thumbnail":"https://episodes.metahub.space/tt777/1/1"},
                      {"id":"tt777:1:2","title":"Two","season":1,"episode":2,"thumbnail":"https://episodes.metahub.space/tt777/1/2"}]}}""",
                )
                path.startsWith("/fallback/") -> {
                    Thread.sleep(80)
                    if (!fallbackUp.get()) jsonResp(503, "{}")
                    else jsonResp(200, """{"meta":{"videos":[{"id":"tt777:1:1","season":1,"thumbnail":"https://cdn.example/1.jpg"},{"id":"tt777:1:2","season":1,"thumbnail":"https://cdn.example/2.jpg"}]}}""")
                }
                else -> Triple(404, emptyMap(), ByteArray(0))
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val client = VeraAddonClient(ageLookup, clientOverride = makeClientRoutingMetahub(srv.port))
            fun addon(path: String, id: String) = AddonDescriptor(
                "$base/$path/manifest.json", id, id, listOf("series"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList(),
            )
            val addons = listOf(addon("primary", "primary.addon"), addon("fallback", "aio.meta"))

            assertFalse(client.fetchMeta(addons, "series", "tt777", forceNetwork = true).repairedThumbnails)
            fallbackUp.set(true)
            val again = client.fetchMeta(addons, "series", "tt777", forceNetwork = false)
            assertTrue(again.repairedThumbnails)
            assertEquals("https://cdn.example/1.jpg", Details.from(metaJsonToDetailsJson(again.metaJson!!))!!.videos[0].thumbnail)
        }
    }

    @Test
    fun restrictedMetaRequiresOptInAndItsOwnMarkAndCannotRaceOrdinarySources() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("restricted_http"))
        val client = VeraAddonClient(VeraAgeLookup(VeraDiskCache(tmp.newFolder("restricted_disk")), { _, _ -> null }))
        LocalHttpServer { _, path, _, _ ->
            if (path.startsWith("/ordinary/") && !path.endsWith("x3.json")) return@LocalHttpServer jsonResp(404, "{}")
            val marked = path.startsWith("/restricted/") && !path.endsWith("x2.json")
            jsonResp(200, """{"meta":{"type":"movie","name":"Fixture","adult":$marked}}""")
        }.use { srv ->
            val base = "http://127.0.0.1:" + srv.port
            val source = AddonDescriptor("$base/restricted/manifest.json", "fixture", "Fixture", listOf("movie"),
                listOf("x"), listOf(AddonResource("meta", null, null)), emptyList(), adult = true)
            val only = listOf(source)
            assertFalse(client.fetchMeta(only, "movie", "x1").asked)
            assertTrue(srv.recorded.isEmpty())
            val accepted = client.fetchMeta(only, "movie", "x1", allowAdult = { true })
            assertTrue(titleMarkedAdult(VeraMetaKeep.slim(requireNotNull(accepted.metaJson))))
            assertFalse(client.fetchMeta(only, "movie", "x1").asked)
            assertEquals(Load.Err, client.fetchMeta(only, "movie", "x2", allowAdult = { true }).state)
            val ordinary = source.copy(transportUrl = "$base/ordinary/manifest.json", id = "ordinary", idPrefixes = null, adult = false)
            val normal = client.fetchMeta(only + ordinary, "movie", "x3", allowAdult = { true })
            assertEquals("ordinary", normal.sourceAddonId)
            assertFalse(srv.recorded.any { it.path == "/restricted/meta/movie/x3.json" })
            val fallback = client.fetchMeta(only + ordinary, "movie", "x4", allowAdult = { true })
            assertEquals(source.id, fallback.sourceAddonId)
            var reads = 0
            assertNull(client.fetchMeta(only + ordinary, "movie", "x5", allowAdult = { ++reads == 1 }).metaJson)
            assertNull(client.fetchMeta(only + ordinary, "movie", "x6").metaJson)
            assertFalse(srv.recorded.any { it.path == "/restricted/meta/movie/x6.json" })
        }
    }

    @Test
    fun fetchMetaFansOutInParallelReturnsFastestValidAndHandlesAllFailures() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("meta_parallel_http"))
        val ageLookup = VeraAgeLookup(VeraDiskCache(tmp.newFolder("meta_parallel_disk")), { _, _ -> null })
        val releaseSlow = CountDownLatch(1)
        val slowStarted = CountDownLatch(1)

        LocalHttpServer { _, path, _, _ ->
            when (path) {
                "/slow/meta/movie/tt42.json" -> {
                    slowStarted.countDown()
                    releaseSlow.await(5, TimeUnit.SECONDS)
                    jsonResp(200, """{"meta":{"id":"tt42","type":"movie","name":"Slow Movie"}}""")
                }
                "/err500/meta/movie/tt42.json" -> jsonResp(500, "boom")
                "/null/meta/movie/tt42.json" -> jsonResp(200, """{"meta":null}""")
                "/fast/meta/movie/tt42.json" -> jsonResp(200, """{"meta":{"id":"tt42","type":"movie","name":"Fast &amp; Ready"}}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val client = VeraAddonClient(ageLookup)
            val addons = listOf(
                AddonDescriptor("$base/slow/manifest.json", "slow.addon", "Slow", listOf("movie"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
                AddonDescriptor("$base/err500/manifest.json", "err500.addon", "Err500", listOf("movie"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
                AddonDescriptor("$base/null/manifest.json", "null.addon", "NullMeta", listOf("movie"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
                AddonDescriptor("$base/fast/manifest.json", "fast.addon", "Fast", listOf("movie"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
            )

            try {
                val res = client.fetchMeta(addons, "movie", "tt42", forceNetwork = true)
                // Returned while slow primary addon is still blocked on releaseSlow!
                assertEquals(1L, releaseSlow.count)
                assertEquals(Load.Ready, res.state)
                assertEquals("fast.addon", res.sourceAddonId)
                assertEquals("Fast & Ready", res.metaJson?.getString("name"))
                assertTrue(slowStarted.await(2, TimeUnit.SECONDS))
            } finally {
                releaseSlow.countDown()
            }

            // When all matching addons fail (500, null meta, or legacy /stremio/v1), returns Load.Err with asked = true.
            val legacyAddon = AddonDescriptor("$base/legacy/stremio/v1", "legacy.addon", "Legacy", listOf("movie"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList())
            val allFail = client.fetchMeta(listOf(addons[1], addons[2], legacyAddon), "movie", "tt42", forceNetwork = true)
            assertEquals(Load.Err, allFail.state)
            assertNull(allFail.metaJson)
            assertNull(allFail.sourceAddonId)
            assertTrue(allFail.asked)

            // Legacy /stremio/v1-only addon produces no HTTP requests and returns Load.Err.
            val legacyOnly = client.fetchMeta(listOf(legacyAddon), "movie", "tt42", forceNetwork = true)
            assertEquals(Load.Err, legacyOnly.state)
            assertNull(legacyOnly.metaJson)
            assertTrue(legacyOnly.asked)
            assertFalse(srv.recorded.any { it.path.startsWith("/legacy/") })
        }
    }

    @Test
    fun fetchMetaDoesNotCancelSecondaryWhenCinemetaWinsSoFallbacksHitHttpCache() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("meta_cache_http"))
        val ageLookup = VeraAgeLookup(VeraDiskCache(tmp.newFolder("meta_cache_disk")), { _, _ -> null })
        val secondaryHits = AtomicInteger(0)

        LocalHttpServer { _, path, _, _ ->
            when (path) {
                "/meta/series/tt77777.json" -> jsonResp(
                    200,
                    """
                    {
                      "meta": {
                        "id": "tt77777",
                        "type": "series",
                        "name": "Cinemeta Show",
                        "videos": [
                          { "id": "tt77777:1:1", "title": "E1", "season": 1, "episode": 1, "thumbnail": "https://episodes.metahub.space/tt77777/1/1" },
                          { "id": "tt77777:1:2", "title": "E2", "season": 1, "episode": 2, "thumbnail": "https://episodes.metahub.space/tt77777/1/2" }
                        ]
                      }
                    }
                    """.trimIndent(),
                )
                "/metahub/tt77777/1/1" -> Triple(404, emptyMap(), ByteArray(0))
                "/metahub/tt77777/1/2" -> Triple(404, emptyMap(), ByteArray(0))
                else -> jsonResp(404, "{}")
            }
        }.use { cinemetaSrv ->
            LocalHttpServer { _, path, _, _ ->
                if (path == "/meta/series/tt77777.json") {
                    secondaryHits.incrementAndGet()
                    Thread.sleep(60)
                    jsonResp(
                        200,
                        """
                        {
                          "meta": {
                            "id": "tt77777",
                            "type": "series",
                            "name": "Secondary Show",
                            "videos": [
                              { "id": "tt77777:1:1", "season": 1, "thumbnail": "https://cdn.secondary.example/s1e1.jpg" },
                              { "id": "tt77777:1:2", "season": 1, "thumbnail": "https://cdn.secondary.example/s1e2.jpg" }
                            ]
                          }
                        }
                        """.trimIndent(),
                    )
                } else {
                    jsonResp(404, "{}")
                }
            }.use { secondarySrv ->
                val client = VeraAddonClient(ageLookup, clientOverride = makeClientRoutingMetahub(cinemetaSrv.port))
                val addons = listOf(
                    AddonDescriptor(
                        "http://127.0.0.1:${cinemetaSrv.port}/manifest.json",
                        "com.linvo.cinemeta",
                        "Cinemeta",
                        listOf("series"),
                        listOf("tt"),
                        listOf(AddonResource("meta", null, null)),
                        emptyList(),
                    ),
                    AddonDescriptor(
                        "http://127.0.0.1:${secondarySrv.port}/manifest.json",
                        "secondary.meta",
                        "Secondary",
                        listOf("series"),
                        listOf("tt"),
                        listOf(AddonResource("meta", null, null)),
                        emptyList(),
                    ),
                )

                val res = client.fetchMeta(addons, "series", "tt77777", forceNetwork = false)
                assertEquals(Load.Ready, res.state)
                assertEquals("com.linvo.cinemeta", res.sourceAddonId)
                assertTrue(res.repairedThumbnails)
                val details = Details.from(metaJsonToDetailsJson(res.metaJson!!))!!
                assertEquals("https://cdn.secondary.example/s1e1.jpg", details.videos[0].thumbnail)
                assertEquals("https://cdn.secondary.example/s1e2.jpg", details.videos[1].thumbnail)
                // Secondary fetch was NOT cancelled and NOT duplicated by loadSeriesFallbacks.
                assertEquals(1, secondaryHits.get())

                // And the uncancelled secondary fetch populated OkHttp's HTTP disk cache.
                val cached = VeraHttp.getCached(
                    url = "http://127.0.0.1:${secondarySrv.port}/meta/series/tt77777.json",
                    policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 900, staleOnErrorSeconds = 604800),
                    forceNetwork = false,
                )
                assertNotNull(cached)
                assertEquals(200, cached!!.code)
                assertTrue(cached.fromCache)
                assertEquals(1, secondaryHits.get())
            }
        }
    }

    @Test
    fun fetchMetaCancelsAllCandidateFetchesWhenCallerAbandonsBeforeWinner() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("meta_cancel_http"))
        val ageLookup = VeraAgeLookup(VeraDiskCache(tmp.newFolder("meta_cancel_disk")), { _, _ -> null })

        LocalHttpServer { _, path, _, _ ->
            if (path.contains("/meta/series/tt_cancel.json")) {
                Thread.sleep(2_000)
                jsonResp(200, """{"meta":{"id":"tt_cancel","type":"series","name":"Late"}}""")
            } else {
                jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val client = VeraAddonClient(ageLookup)
            val addons = listOf(
                AddonDescriptor("$base/a1/manifest.json", "a1", "A1", listOf("series"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
                AddonDescriptor("$base/a2/manifest.json", "a2", "A2", listOf("series"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
            )
            val job = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch {
                client.fetchMeta(addons, "series", "tt_cancel", forceNetwork = true)
            }
            kotlinx.coroutines.delay(100)
            val cancelStart = System.currentTimeMillis()
            job.cancel()
            job.join()
            // Wait briefly for cancelled OkHttp calls to unwind; must complete far before the 2 s server sleep
            assertTrue(job.isCancelled)
            assertTrue(System.currentTimeMillis() - cancelStart < 1_000)
            // Verify VeraHttp.getCached cooperatively cancels an in-flight call immediately via onCall + invokeOnCancellation
            val t0 = System.currentTimeMillis()
            val singleJob = launch(kotlinx.coroutines.Dispatchers.IO) {
                kotlinx.coroutines.suspendCancellableCoroutine<VeraHttp.VeraHttpResponse?> { cont ->
                    val active = java.util.concurrent.atomic.AtomicReference<okhttp3.Call?>(null)
                    cont.invokeOnCancellation { active.get()?.cancel() }
                    kotlinx.coroutines.Dispatchers.IO.dispatch(cont.context) {
                        val res = VeraHttp.getCached(
                            url = "$base/a1/meta/series/tt_cancel.json",
                            forceNetwork = true,
                            timeoutMs = 5_000,
                            onCall = { call ->
                                active.set(call)
                                if (!cont.isActive) call.cancel()
                            },
                        )
                        if (cont.isActive) cont.resumeWith(Result.success(res))
                    }
                }
            }
            kotlinx.coroutines.delay(100)
            singleJob.cancel()
            singleJob.join()
            assertTrue("OkHttp call should cancel promptly instead of waiting 2s", System.currentTimeMillis() - t0 < 1_000)
        }
    }

    // -------------------------------------------------------------------------
    // VeraAddonClient: findPosterFromAddons
    // -------------------------------------------------------------------------

    @Test
    fun findPosterFromAddonsSkipsCinemetaMetahubPlaceholdersAndFailedUrls() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("poster_http"))
        val ageLookup = VeraAgeLookup(VeraDiskCache(tmp.newFolder("poster_disk")), { _, _ -> null })

        LocalHttpServer { _, path, _, _ ->
            when (path) {
                "/cinemeta/meta/movie/tt999.json" ->
                    jsonResp(200, """{"meta":{"poster":"https://cinemeta.example/should-skip.jpg"}}""")
                "/a1/meta/movie/tt999.json" ->
                    jsonResp(200, """{"meta":{"poster":"https://images.metahub.space/poster/small/tt999/img"}}""")
                "/a2/meta/movie/tt999.json" ->
                    jsonResp(200, """{"meta":{"poster":"https://cdn.example/missing_poster.png"}}""")
                "/a3/meta/movie/tt999.json" ->
                    jsonResp(200, """{"meta":{"poster":"https://cdn.example/already-failed.jpg"}}""")
                "/a4/meta/movie/tt999.json?token=SECRET" ->
                    jsonResp(200, """{"meta":{"poster":"https://cdn.example/valid-poster.jpg"}}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val client = VeraAddonClient(ageLookup)
            val addons = listOf(
                AddonDescriptor("$base/cinemeta/manifest.json", "com.linvo.cinemeta", "Cinemeta", listOf("movie"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
                AddonDescriptor("$base/a1/manifest.json", "a1", "A1", listOf("movie"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
                AddonDescriptor("$base/a2/manifest.json", "a2", "A2", listOf("movie"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
                AddonDescriptor("$base/a3/manifest.json", "a3", "A3", listOf("movie"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
                AddonDescriptor("$base/a4/manifest.json?token=SECRET", "a4", "A4", listOf("movie"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
            )

            val poster = client.findPosterFromAddons(
                addons = addons,
                type = "movie",
                id = "tt999",
                failedUrls = setOf("https://cdn.example/already-failed.jpg"),
            )
            assertEquals("https://cdn.example/valid-poster.jpg", poster)
            assertFalse(srv.recorded.any { it.path.startsWith("/cinemeta/") })
        }
    }

    @Test
    fun fetchMetaAsyncRepairReturnsImmediatelyAndRespectsScopeCancellation() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("meta_async_repair_http"))
        val ageLookup = VeraAgeLookup(VeraDiskCache(tmp.newFolder("meta_async_repair_disk")), { _, _ -> null })
        val probeStarted = CountDownLatch(1)
        val releaseProbe = CountDownLatch(1)
        val cancelProbeStarted = CountDownLatch(1)
        val releaseCancelProbe = CountDownLatch(1)

        LocalHttpServer { _, path, _, _ ->
            when (path) {
                "/primary/meta/series/tt55555.json" -> jsonResp(
                    200,
                    """
                    {
                      "meta": {
                        "id": "tt55555",
                        "type": "series",
                        "name": "Async Show",
                        "videos": [
                          { "id": "tt55555:1:1", "title": "E1", "season": 1, "episode": 1, "thumbnail": "https://episodes.metahub.space/tt55555/1/1" }
                        ]
                      }
                    }
                    """.trimIndent(),
                )
                "/fallback/meta/series/tt55555.json" -> {
                    Thread.sleep(50)
                    jsonResp(
                        200,
                        """
                        {
                          "meta": {
                            "id": "tt55555",
                            "type": "series",
                            "name": "Async Show",
                            "videos": [
                              { "id": "tt55555:1:1", "season": 1, "thumbnail": "https://cdn.fallback.example/async-s1e1.jpg" }
                            ]
                          }
                        }
                        """.trimIndent(),
                    )
                }
                "/metahub/tt55555/1/1" -> {
                    probeStarted.countDown()
                    releaseProbe.await(5, TimeUnit.SECONDS)
                    Triple(404, emptyMap(), ByteArray(0))
                }
                "/primary/meta/series/tt66666.json" -> jsonResp(
                    200,
                    """
                    {
                      "meta": {
                        "id": "tt66666",
                        "type": "series",
                        "name": "Cancelled Show",
                        "videos": [
                          { "id": "tt66666:1:1", "title": "E1", "season": 1, "episode": 1, "thumbnail": "https://episodes.metahub.space/tt66666/1/1" }
                        ]
                      }
                    }
                    """.trimIndent(),
                )
                "/fallback/meta/series/tt66666.json" -> {
                    Thread.sleep(50)
                    jsonResp(
                        200,
                        """
                        {
                          "meta": {
                            "id": "tt66666",
                            "type": "series",
                            "name": "Cancelled Show",
                            "videos": [
                              { "id": "tt66666:1:1", "season": 1, "thumbnail": "https://cdn.fallback.example/cancel-s1e1.jpg" }
                            ]
                          }
                        }
                        """.trimIndent(),
                    )
                }
                "/metahub/tt66666/1/1" -> {
                    cancelProbeStarted.countDown()
                    releaseCancelProbe.await(5, TimeUnit.SECONDS)
                    Triple(404, emptyMap(), ByteArray(0))
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val client = VeraAddonClient(ageLookup, clientOverride = makeClientRoutingMetahub(srv.port))
            val addons = listOf(
                AddonDescriptor("$base/primary/manifest.json", "primary.addon", "Primary", listOf("series"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
                AddonDescriptor("$base/fallback/manifest.json", "fallback.addon", "Fallback", listOf("series"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
            )

            // 1. Returns immediately before probe completes, then invokes onRepaired with updated thumbnails.
            val repairedLatch = CountDownLatch(1)
            val repairedMeta = java.util.concurrent.atomic.AtomicReference<org.json.JSONObject?>(null)
            val repairScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)
            try {
                val res = client.fetchMeta(
                    addons = addons,
                    type = "series",
                    id = "tt55555",
                    forceNetwork = true,
                    repairAsyncScope = repairScope,
                    onRepaired = { repaired ->
                        repairedMeta.set(repaired.metaJson)
                        repairedLatch.countDown()
                    },
                )
                assertEquals(Load.Ready, res.state)
                assertFalse("Immediate return must not block on thumbnail repair", res.repairedThumbnails)
                assertEquals(1L, releaseProbe.count)
                assertTrue(probeStarted.await(2, TimeUnit.SECONDS))
                releaseProbe.countDown()
                assertTrue("onRepaired should fire after async repair finishes", repairedLatch.await(3, TimeUnit.SECONDS))
                val details = Details.from(metaJsonToDetailsJson(repairedMeta.get()!!))!!
                assertEquals("https://cdn.fallback.example/async-s1e1.jpg", details.videos[0].thumbnail)
            } finally {
                releaseProbe.countDown()
                repairScope.coroutineContext[kotlinx.coroutines.Job]?.cancel()
            }

            // 2. Cancelling repairAsyncScope (e.g. viewer switch) suppresses onRepaired completely.
            val cancelledCallbackFired = AtomicInteger(0)
            val cancelledScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)
            try {
                val res = client.fetchMeta(
                    addons = addons,
                    type = "series",
                    id = "tt66666",
                    forceNetwork = true,
                    repairAsyncScope = cancelledScope,
                    onRepaired = { cancelledCallbackFired.incrementAndGet() },
                )
                assertEquals(Load.Ready, res.state)
                assertTrue(cancelProbeStarted.await(2, TimeUnit.SECONDS))
                cancelledScope.coroutineContext[kotlinx.coroutines.Job]?.cancel()
                releaseCancelProbe.countDown()
                kotlinx.coroutines.delay(250)
                assertEquals(0, cancelledCallbackFired.get())
            } finally {
                releaseCancelProbe.countDown()
                cancelledScope.coroutineContext[kotlinx.coroutines.Job]?.cancel()
            }
        }
    }

    @Test
    fun fetchMetaRamCacheHitForceBypassAndClearMemory() = runBlocking {
        val hits = AtomicInteger(0)
        LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/meta/movie/tt99999.json") -> {
                    val n = hits.incrementAndGet()
                    jsonResp(
                        200,
                        JSONObject().put(
                            "meta",
                            JSONObject().put("id", "tt99999").put("type", "movie").put("name", "Run $n"),
                        ).toString(),
                    )
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val addons = listOf(
                AddonDescriptor(
                    transportUrl = "$base/manifest.json",
                    id = "meta.primary",
                    name = "Primary",
                    types = listOf("movie"),
                    idPrefixes = listOf("tt"),
                    resources = listOf(AddonResource("meta", listOf("movie"), listOf("tt"))),
                    catalogs = emptyList(),
                ),
            )
            val client = VeraAddonClient(
                ageLookup = VeraAgeLookup(diskCache = null, tmdbAgeLookup = { _, _ -> null }),
                clientOverride = okhttp3.OkHttpClient(),
            )
            val r1 = client.fetchMeta(addons, "movie", "tt99999", forceNetwork = false)
            assertEquals(Load.Ready, r1.state)
            assertFalse(r1.fromRamCache)
            assertEquals("Run 1", r1.metaJson?.optString("name"))
            assertEquals(1, hits.get())

            // Repeat non-forced read hits RAM metaCache with zero HTTP requests.
            val r2 = client.fetchMeta(addons, "movie", "tt99999", forceNetwork = false)
            assertTrue(r2.fromRamCache)
            assertEquals("Run 1", r2.metaJson?.optString("name"))
            assertEquals(1, hits.get())

            // forceNetwork = true bypasses RAM cache and refreshes it.
            val r3 = client.fetchMeta(addons, "movie", "tt99999", forceNetwork = true)
            assertFalse(r3.fromRamCache)
            assertEquals("Run 2", r3.metaJson?.optString("name"))
            assertEquals(2, hits.get())

            val r4 = client.fetchMeta(addons, "movie", "tt99999", forceNetwork = false)
            assertTrue(r4.fromRamCache)
            assertEquals("Run 2", r4.metaJson?.optString("name"))
            assertEquals(2, hits.get())

            // clearMemory() evicts RAM cache so next non-forced read hits the server again.
            client.clearMemory()
            val r5 = client.fetchMeta(addons, "movie", "tt99999", forceNetwork = false)
            assertFalse(r5.fromRamCache)
            assertEquals("Run 3", r5.metaJson?.optString("name"))
            assertEquals(3, hits.get())
        }
    }

    @Test
    fun searchCatalogsMergesImdbSuggestionsAndReportsImdbFailureOnItsRowOnly() = runBlocking {
        val imdbStatus = AtomicInteger(200)
        LocalHttpServer { _, path, _, _ ->
            when {
                path.startsWith("/catalog/movie/top/search=") -> jsonResp(200, """{"metas":[]}""")
                path.startsWith("/suggestion/j/") -> jsonResp(
                    imdbStatus.get(),
                    """{
                    "d": [
                      {"id":"tt0107290","l":"Jurassic Park","qid":"movie","y":1993,"i":{"imageUrl":"https://m.media-amazon.com/images/M/abc._V1_.jpg"}},
                      {"id":"nm0000229","l":"Steven Spielberg","qid":"name"},
                      {"id":"tt9999999","l":"Behind the Scenes","qid":"short"},
                      {"id":"tt1305826","l":"Adventure Time","qid":"tvSeries","y":2010}
                    ]
                }""",
                )
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val addons = listOf(
                AddonDescriptor(
                    transportUrl = "$base/manifest.json",
                    id = "addon.empty",
                    name = "Empty",
                    types = listOf("movie"),
                    idPrefixes = listOf("tt"),
                    resources = listOf(AddonResource("catalog", listOf("movie"), emptyList())),
                    catalogs = listOf(AddonCatalog("top", "movie", "Movies", extra = listOf(CatalogExtra("search", false)))),
                ),
            )
            val client = VeraAddonClient(
                ageLookup = VeraAgeLookup(diskCache = null, tmdbAgeLookup = { _, _ -> null }),
                clientOverride = okhttp3.OkHttpClient(),
                imdbSuggestBase = base,
            )
            var finalRows: List<VeraAddonClient.RawCatalogRow> = emptyList()
            var finalErrs: List<VeraAddonClient.AddonErrorInfo> = emptyList()
            client.searchCatalogs(addons, "jurasic prk") { rows, errs ->
                finalRows = rows
                finalErrs = errs
            }
            assertTrue(finalErrs.isEmpty())
            val imdbRow = finalRows.first { it.addonId == "vera.imdb.suggest" }
            assertEquals(Load.Ready, imdbRow.state)
            assertEquals(listOf("tt0107290" to "movie", "tt1305826" to "series"), imdbRow.rawItems.map { it.optString("id") to it.optString("type") })
            assertEquals("https://m.media-amazon.com/images/M/abc._V1_QL75_UX380_.jpg", imdbRow.rawItems[0].optString("poster"))

            // When IMDb fails with 500, search still completes with zero addon errors; only the IMDb row says it
            // failed (Load.Err, main quest phase 2 #23), so Search can name it and the all-failed screen counts it
            imdbStatus.set(500)
            client.searchCatalogs(addons, "jurasic prk", forceNetwork = true) { rows, errs ->
                finalRows = rows
                finalErrs = errs
            }
            assertTrue(finalErrs.isEmpty())
            val failedImdbRow = finalRows.first { it.addonId == "vera.imdb.suggest" }
            assertEquals(Load.Err, failedImdbRow.state)
            assertNull(failedImdbRow.errorCode)
            assertTrue(failedImdbRow.rawItems.isEmpty())
        }
    }

    @Test
    fun fetchMetaSeriesEmitsFastAddonImmediatelyAndMergesSlowAddonViaOnRepaired() = runBlocking {
        val slowRelease = CountDownLatch(1)
        val slowStarted = CountDownLatch(1)
        LocalHttpServer { _, path, _, _ ->
            when (path) {
                "/fast/meta/series/tt77777.json" -> jsonResp(
                    200,
                    """{"meta":{"id":"tt77777","type":"series","name":"Fast Anime","videos":[{"id":"tt77777:1:1","season":1,"episode":1,"title":"Episode 1","thumbnail":"https://cdn.example/e1.jpg"}]}}""",
                )
                "/slow/meta/series/tt77777.json" -> {
                    slowStarted.countDown()
                    slowRelease.await(5, TimeUnit.SECONDS)
                    jsonResp(
                        200,
                        """{"meta":{"id":"tt77777","type":"series","name":"Fast Anime","videos":[{"id":"tt77777:1:1","season":1,"episode":1,"title":"Pilot","thumbnail":"https://cdn.example/e1.jpg"},{"id":"tt77777:1:2","season":1,"episode":2,"title":"Second","thumbnail":"https://cdn.example/e2.jpg"}]}}""",
                    )
                }
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val ageLookup = VeraAgeLookup(diskCache = null, tmdbAgeLookup = { _, _ -> null })
            val client = VeraAddonClient(ageLookup, clientOverride = okhttp3.OkHttpClient())
            val addons = listOf(
                AddonDescriptor("$base/fast/manifest.json", "fast.addon", "Fast", listOf("series"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
                AddonDescriptor("$base/slow/manifest.json", "slow.addon", "Slow", listOf("series"), listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList()),
            )
            val mergedLatch = CountDownLatch(1)
            val mergedRes = java.util.concurrent.atomic.AtomicReference<VeraAddonClient.NativeMetaResult?>(null)
            val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)
            try {
                val t0 = System.currentTimeMillis()
                val initial = client.fetchMeta(
                    addons = addons,
                    type = "series",
                    id = "tt77777",
                    forceNetwork = true,
                    repairAsyncScope = scope,
                    onRepaired = { r ->
                        mergedRes.set(r)
                        mergedLatch.countDown()
                    },
                )
                val elapsed = System.currentTimeMillis() - t0
                assertEquals(Load.Ready, initial.state)
                assertEquals("fast.addon", initial.sourceAddonId)
                assertTrue("fast series addon must return immediately without blocking on slow addon (took ${elapsed}ms)", elapsed < 800L)
                assertEquals(1, initial.metaJson!!.getJSONArray("videos").length())

                assertTrue(slowStarted.await(2, TimeUnit.SECONDS))
                slowRelease.countDown()
                assertTrue("onRepaired must fire once slower addon finishes and merges", mergedLatch.await(3, TimeUnit.SECONDS))
                val merged = mergedRes.get()!!
                assertEquals("slow.addon", merged.sourceAddonId)
                assertEquals(2, merged.metaJson!!.getJSONArray("videos").length())
            } finally {
                slowRelease.countDown()
                scope.coroutineContext[kotlinx.coroutines.Job]?.cancel()
            }
        }
    }

    private fun metaAddon(base: String, name: String) = AddonDescriptor(
        transportUrl = "$base/$name/manifest.json", id = name, name = name, types = listOf("series", "movie"), idPrefixes = null,
        resources = listOf(AddonResource("meta", null, null)), catalogs = emptyList(),
    )

    private fun episodes(prefix: String, count: Int) = (1..count).joinToString(",") { """{"id":"$prefix:$it","season":1,"episode":$it,"title":"$it"}""" }

    /** mal:57557 as recorded on 2027-01-01: one addon right and slow, the other fast with Beyblade and more episodes */
    @Test
    fun fetchMetaNeverTakesAnotherTitlesAnswer() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("other_title_http"))
        val ageLookup = VeraAgeLookup(VeraDiskCache(tmp.newFolder("other_title_disk")), { _, _ -> null })
        LocalHttpServer { _, path, _, _ ->
            when (path.replace("%3A", ":")) {
                "/fast/meta/series/mal:57557.json" -> jsonResp(
                    200, """{"meta":{"id":"kitsu:13510","type":"series","name":"Beyblade Burst God","imdb_id":"tt6348126","logo":"https://x/b.png","videos":[${episodes("kitsu:13510", 51)}]}}""",
                )
                "/slow/meta/series/mal:57557.json" -> {
                    Thread.sleep(400)
                    jsonResp(200, """{"meta":{"id":"mal:57557","type":"series","name":"The One Piece","_kitsuId":48322,"videos":[${episodes("kitsu:48322", 7)}]}}""")
                }
                // (a film asked for, a series answered: no answer)
                "/fast/meta/movie/mal:65302.json" -> jsonResp(200, """{"meta":{"id":"kitsu:47985","type":"series","name":"Magical Explorer"}}""")
                // (only under another id: it's what there is, once the others are done)
                "/fast/meta/series/mal:60253.json" -> jsonResp(200, """{"meta":{"id":"kitsu:49923","type":"series","name":"Munchkin","videos":[${episodes("kitsu:49923", 3)}]}}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            val client = VeraAddonClient(ageLookup, armBase = "$base/arm")
            val addons = listOf(metaAddon(base, "fast"), metaAddon(base, "slow"))
            val plain = client.fetchMeta(addons, "series", "mal:57557")
            assertEquals("The One Piece", plain.metaJson?.optString("name"))
            assertEquals(7, plain.metaJson?.optJSONArray("videos")?.length())
            assertEquals("", plain.metaJson?.optString("logo"))
            assertEquals("slow", plain.sourceAddonId)

            // (the title page's way: the first answer at once, the rest after)
            val shown = java.util.Collections.synchronizedList(ArrayList<String>())
            kotlinx.coroutines.coroutineScope {
                val first = client.fetchMeta(addons, "series", "mal:57557", forceNetwork = true, repairAsyncScope = this, onRepaired = { shown.add(it.metaJson!!.optString("name")) })
                shown.add(0, first.metaJson!!.optString("name"))
            }
            assertEquals(listOf("The One Piece"), shown.distinct())

            assertEquals(Load.Err, client.fetchMeta(addons, "movie", "mal:65302").state)
            val began = System.nanoTime()
            val only = client.fetchMeta(addons, "series", "mal:60253")
            assertEquals("Munchkin", only.metaJson?.optString("name"))
            assertTrue("not held up when nobody else answers", System.nanoTime() - began < 3_000_000_000L)
        }
    }

    /** No addon knows the id itself, and one never answers: ARM says whose answer is this title's, so nobody waits for it */
    @Test
    fun anAddonThatHangsDoesntHoldUpATitleArmKnows() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("hang_http"))
        val ageLookup = VeraAgeLookup(VeraDiskCache(tmp.newFolder("hang_disk")), { _, _ -> null })
        val asked = java.util.Collections.synchronizedList(ArrayList<String>())
        val release = CountDownLatch(1)
        var armUp = true
        var armFault = false
        LocalHttpServer { _, path, _, _ ->
            val p = path.replace("%3A", ":")
            when {
                p.startsWith("/arm/") -> {
                    asked.add(p)
                    Thread.sleep(150)
                    if (armFault) jsonResp(200, "{}") else if (armUp) jsonResp(200, """{"anidb":18325,"anilist":171630,"kitsu":48322,"myanimelist":57557}""") else jsonResp(503, "{}")
                }
                p.startsWith("/hangs/") -> {
                    release.await(12, TimeUnit.SECONDS)
                    jsonResp(404, "{}")
                }
                p.startsWith("/wrong/") -> jsonResp(200, """{"meta":{"id":"kitsu:13510","type":"series","name":"Beyblade Burst God","videos":[${episodes("kitsu:13510", 51)}]}}""")
                p.startsWith("/right/") -> jsonResp(200, """{"meta":{"id":"kitsu:48322","type":"series","name":"The One Piece","videos":[${episodes("kitsu:48322", 7)}]}}""")
                p.startsWith("/rightImdb/") -> jsonResp(200, """{"meta":{"id":"kitsu:48322","imdb_id":"tt5","type":"series","name":"The One Piece","videos":[${episodes("kitsu:48322", 7)}]}}""")
                p.startsWith("/wrongImdb/") -> jsonResp(200, """{"meta":{"id":"anilist:999","imdb_id":"tt5","type":"series","name":"Another","videos":[${episodes("anilist:999", 51)}]}}""")
                else -> jsonResp(404, "{}")
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            suspend fun ask(vararg names: String, page: Boolean): Pair<String?, Long> {
                // (a client of its own each time: nothing remembered)
                val client = VeraAddonClient(ageLookup, armBase = "$base/arm")
                val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO)
                val began = System.nanoTime()
                val got = client.fetchMeta(
                    names.map { metaAddon(base, it) }, "series", "mal:57557", forceNetwork = true,
                    repairAsyncScope = scope.takeIf { page }, onRepaired = if (page) ({ }) else null,
                )
                return got.metaJson?.optString("name") to (System.nanoTime() - began) / 1_000_000
            }
            val (name, ms) = ask("wrong", "right", "hangs", page = true)
            assertEquals("The One Piece", name)
            assertTrue("$ms ms", ms < 2_500)
            assertEquals(listOf("/arm/ids"), asked.map { it.substringBefore('?') }.distinct())

            // (everyone has answered and they don't agree: ARM's word is waited for, and the wrong one doesn't win by being first)
            assertEquals("The One Piece", ask("wrong", "right", page = false).first)

            // (also when they share an IMDb id, and the wrong one has more episodes)
            VeraHttp.initApiCacheDir(tmp.newFolder("hang_http_imdb"))
            assertEquals("The One Piece", ask("rightImdb", "wrongImdb", page = false).first)

            // (a fault isn't believed for the week its answers are kept)
            VeraHttp.initApiCacheDir(tmp.newFolder("hang_http_fault"))
            armFault = true
            ask("wrong", "right", page = false)
            armFault = false
            assertEquals("The One Piece", ask("wrong", "right", page = false).first)
            // (and a good answer is: nobody is asked again)
            val times = asked.size
            assertEquals("The One Piece", ask("wrong", "right", page = false).first)
            assertEquals(times, asked.size)

            // (ARM is down: as before, once the last one has answered)
            armUp = false
            VeraHttp.initApiCacheDir(tmp.newFolder("hang_http_2"))
            val late = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch { kotlinx.coroutines.delay(700); release.countDown() }
            val (second, took) = ask("right", "hangs", page = true)
            late.join()
            assertEquals("The One Piece", second)
            assertTrue("$took ms", took in 600..4_000)
        }
    }

    @Test
    fun airingNowRowsLeaveOutWhatIsntOutAndStillPage() = runBlocking {
        VeraHttp.initApiCacheDir(tmp.newFolder("airing_http"))
        val ageLookup = VeraAgeLookup(VeraDiskCache(tmp.newFolder("airing_disk")), { _, _ -> null })
        LocalHttpServer { _, path, _, _ ->
            if (!path.startsWith("/m/catalog/")) return@LocalHttpServer jsonResp(404, "{}")
            jsonResp(
                200,
                """{"metas":[{"id":"mal:63136","type":"movie","name":"Kaiju","status":"Not yet aired","released":"2027-01-01T00:00:00.000Z"},
                    {"id":"tt17069148","type":"series","name":"Sakamoto","status":"Continuing","released":"2025-01-10T15:00:00.000Z"},
                    {"id":"tt17069148","type":"series","name":"Sakamoto, twice","status":"Continuing"},
                    {"id":"tt9","type":"series","name":"Far","released":"2999-01-01T00:00:00.000Z"}]}""",
            )
        }.use { srv ->
            val addon = AddonDescriptor(
                transportUrl = "http://127.0.0.1:${srv.port}/m/manifest.json", id = "m", name = "M", types = listOf("anime"), idPrefixes = null,
                resources = listOf(AddonResource("catalog", null, null)),
                catalogs = listOf(AddonCatalog("mal.airing", "anime", "MAL Airing Now", emptyList()), AddonCatalog("mal.upcoming", "anime", "MAL Upcoming", emptyList())),
            )
            val client = VeraAddonClient(ageLookup)
            var rows = emptyList<VeraAddonClient.RawCatalogRow>()
            client.loadBoard(listOf(addon)) { rows = it }
            assertEquals(listOf(listOf("Sakamoto"), listOf("Kaiju", "Sakamoto", "Far")), rows.map { r -> r.rawItems.map { it.optString("name") } })

            val open = RulesSnapshot("v", "V", "", 0, unlocked = false, canAllow = true, hidden = emptySet(), allowed = emptySet())
            val page = client.loadDiscover(addon.transportUrl, "anime", "mal.airing", emptyList(), skip = 0, rules = open, expectedViewer = "v", supportsSkip = true)
            assertEquals(listOf("Sakamoto"), page.items.map { it.optString("name") })
            assertEquals("the addon's own page size", 4, page.rawCount)
            assertTrue(page.nextPage)
            // (known by its name alone)
            val named = client.loadDiscover(addon.transportUrl, "anime", "list.7", emptyList(), skip = 0, rules = open, expectedViewer = "v", supportsSkip = true, name = "Airing Now")
            assertEquals(listOf("Sakamoto"), named.items.map { it.optString("name") })
        }
    }
}
