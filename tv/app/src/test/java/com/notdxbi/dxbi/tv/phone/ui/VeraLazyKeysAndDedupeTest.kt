package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Addon
import com.notdxbi.dxbi.tv.phone.AddonFiles
import com.notdxbi.dxbi.tv.phone.Continue
import com.notdxbi.dxbi.tv.phone.Details
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Video
import com.notdxbi.dxbi.tv.phone.net.AddonCatalog
import com.notdxbi.dxbi.tv.phone.net.AddonDescriptor
import com.notdxbi.dxbi.tv.phone.net.AddonResource
import com.notdxbi.dxbi.tv.phone.net.VeraAddonClient
import com.notdxbi.dxbi.tv.phone.net.VeraAgeLookup
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket

/** Deduplication at ingestion and collision-free Lazy keys for Area 7 screens. */
class VeraLazyKeysAndDedupeTest {

    @Test
    fun rowFromDeduplicatesByTypeAndIdKeepingOrderAndBlankItems() {
        val row = Row.from(
            JSONObject()
                .put("index", 0)
                .put("key", "k1")
                .put("name", "Popular")
                .put("type", "movie")
                .put("addon", "Test")
                .put("state", "Ready")
                .put(
                    "items",
                    JSONArray()
                        .put(JSONObject().put("type", "movie").put("id", "tt1").put("name", "First"))
                        .put(JSONObject().put("name", "Header A"))
                        .put(JSONObject().put("type", "movie").put("id", "tt1").put("name", "Duplicate"))
                        .put(JSONObject().put("type", "series").put("id", "tt1").put("name", "Series Same Id"))
                        .put(JSONObject().put("name", "Header B"))
                        .put(JSONObject().put("type", "movie").put("id", "tt2").put("name", "Second")),
                ),
        )
        assertEquals(
            listOf("First", "Header A", "Series Same Id", "Header B", "Second"),
            row.items.map { it.name },
        )
    }

    @Test
    fun detailsFromAndAddonFilesDeduplicateVideosByIdKeepingFirstAndBlankIds() {
        val details = Details.from(
            JSONObject()
                .put("state", "Ready")
                .put(
                    "meta",
                    JSONObject()
                        .put("id", "tt10")
                        .put("type", "series")
                        .put("name", "Show")
                        .put(
                            "videos",
                            JSONArray()
                                .put(JSONObject().put("id", "tt10:1:1").put("title", "Pilot").put("season", 1).put("episode", 1))
                                .put(JSONObject().put("id", "tt10:1:1").put("title", "Pilot Dup").put("season", 1).put("episode", 1))
                                .put(JSONObject().put("id", "").put("title", "Blank A").put("season", 1).put("episode", 2))
                                .put(JSONObject().put("id", "").put("title", "Blank B").put("season", 1).put("episode", 3))
                                .put(JSONObject().put("id", "tt10:1:4").put("title", "Fourth").put("season", 1).put("episode", 4)),
                        ),
                ),
        )
        assertNotNull(details)
        assertEquals(listOf("Pilot", "Blank A", "Blank B", "Fourth"), details!!.videos.map { it.title })

        val pack = AddonFiles.asEpisodes(
            listOf(
                Video("pack:1", "S01E01 First.mkv", null, null, null, null, null, false, null, false),
                Video("pack:1", "S01E01 Duplicate.mkv", null, null, null, null, null, false, null, false),
                Video("pack:2", "S01E02 Second.mkv", null, null, null, null, null, false, null, false),
            ),
        )
        assertEquals(listOf("pack:1", "pack:2"), pack.map { it.id })
        assertEquals("S01E01 First.mkv", pack[0].title)
    }

    @Test
    fun addonDedupeAndContinueListKeepFirstInOrder() {
        fun addon(url: String, name: String) = Addon(
            transportUrl = url,
            id = name,
            name = name,
            version = "1.0",
            description = "",
            logo = null,
            types = listOf("movie"),
            official = false,
            protected = false,
            configurable = false,
            configurationRequired = false,
            installed = false,
        )
        val deduped = Addon.dedupe(
            listOf(
                addon("https://a.test/manifest.json", "First"),
                addon("", "Blank 1"),
                addon("https://a.test/manifest.json", "Dup"),
                addon("", "Blank 2"),
                addon("https://b.test/manifest.json", "Second"),
            ),
        )
        assertEquals(listOf("First", "Blank 1", "Blank 2", "Second"), deduped.map { it.name })

        val cont = Continue.list(
            JSONObject().put(
                "items",
                JSONArray()
                    .put(JSONObject().put("type", "movie").put("id", "tt1").put("name", "First"))
                    .put(JSONObject().put("type", "movie").put("id", "tt1").put("name", "Dup"))
                    .put(JSONObject().put("type", "series").put("id", "tt1").put("name", "Show")),
            ),
        )
        assertEquals(listOf("First", "Show"), cont.map { it.title.name })
    }

    @Test
    fun veraUniqueKeysGuaranteesNoCollisionsForDuplicatesBlanksAndAdversarialInputs() {
        val inputs = listOf(
            "movie:tt1",
            "movie:tt1",
            "",
            "",
            "movie:tt1\u0000#1",
            "movie:tt2",
            "movie:tt1",
        )
        val keys = veraUniqueKeys(inputs) { it }
        assertEquals(inputs.size, keys.size)
        assertEquals("all keys must be distinct", keys.size, keys.toSet().size)
        // First non-empty occurrence keeps its key verbatim for scroll stability.
        assertEquals("movie:tt1", keys[0])
        assertEquals("movie:tt2", keys[5])
    }

    @Test
    fun addonClientLoadBoardAndFetchMetaDeduplicateIdsKeepingBlankItems() = runBlocking {
        val catalogBody = """{"metas":[
            {"type":"movie","id":"tt1","name":"First"},
            {"name":"Blank Header 1"},
            {"type":"movie","id":"tt1","name":"Dup"},
            {"name":"Blank Header 2"},
            {"type":"movie","id":"tt2","name":"Second"}
        ]}"""
        val metaBody = """{"meta":{"type":"series","id":"tt10","name":"Show","videos":[
            {"id":"tt10:1:1","title":"Ep 1","season":1,"episode":1},
            {"id":"tt10:1:1","title":"Ep 1 Dup","season":1,"episode":1},
            {"id":"","title":"Blank Ep 1","season":1,"episode":2},
            {"id":"","title":"Blank Ep 2","season":1,"episode":3},
            {"id":"tt10:1:4","title":"Ep 4","season":1,"episode":4}
        ]}}"""

        ServerSocket(0, 8, InetAddress.getByName("127.0.0.1")).use { server ->
            val worker = Thread {
                while (!server.isClosed) {
                    val sock = try { server.accept() } catch (_: Throwable) { break }
                    sock.use {
                        val reader = BufferedReader(InputStreamReader(it.getInputStream()))
                        val reqLine = reader.readLine() ?: return@use
                        while (true) {
                            val line = reader.readLine()
                            if (line.isNullOrEmpty()) break
                        }
                        val body = if (reqLine.contains("/catalog/")) catalogBody else metaBody
                        val bytes = body.toByteArray(Charsets.UTF_8)
                        val out = it.getOutputStream()
                        out.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
                        out.write(bytes)
                        out.flush()
                    }
                }
            }.apply { isDaemon = true; start() }

            val base = "http://127.0.0.1:${server.localPort}"
            val addon = AddonDescriptor(
                transportUrl = "$base/manifest.json",
                id = "addon.test",
                name = "Test",
                types = listOf("movie", "series"),
                idPrefixes = listOf("tt"),
                resources = listOf(
                    AddonResource("catalog", listOf("movie"), emptyList()),
                    AddonResource("meta", listOf("series"), listOf("tt")),
                ),
                catalogs = listOf(AddonCatalog("top", "movie", "Popular", emptyList())),
            )
            val client = VeraAddonClient(
                ageLookup = VeraAgeLookup(diskCache = null, tmdbAgeLookup = { _, _ -> null }),
                clientOverride = OkHttpClient(),
            )

            var boardRows: List<VeraAddonClient.RawCatalogRow> = emptyList()
            client.loadBoard(listOf(addon), forceNetwork = true) { boardRows = it }
            assertEquals(1, boardRows.size)
            assertEquals(Load.Ready, boardRows[0].state)
            assertEquals(
                listOf("First", "Blank Header 1", "Blank Header 2", "Second"),
                boardRows[0].rawItems.map { it.optString("name") },
            )

            val meta = client.fetchMeta(listOf(addon), "series", "tt10", forceNetwork = true)
            assertEquals(Load.Ready, meta.state)
            val videos = meta.metaJson?.optJSONArray("videos")
            assertNotNull(videos)
            val titles = (0 until videos!!.length()).map { videos.getJSONObject(it).optString("title") }
            assertEquals(listOf("Ep 1", "Blank Ep 1", "Blank Ep 2", "Ep 4"), titles)
            assertTrue(worker.isAlive || server.isClosed)
        }
    }
}
