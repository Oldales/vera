package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.phone.CatalogAgePipeline
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.strings
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedInputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList

/**
 * More Like This for real titles, on Android and on the iPhone, from what TMDB, Vera's catalog and the others answered on one
 * day (vera/test/fixtures/more-like.json). `like` and `collection` there are what Android made of it: both have to.
 */
class VeraMoreLikeRealTest {
    /** Gives the saved answers over HTTP, so all of it runs: the requests, the clients, the engine and the viewer's rules */
    private class Saved(private val answers: JSONObject) : AutoCloseable {
        private val socket = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
        val base get() = "http://127.0.0.1:${socket.localPort}"
        val missing = CopyOnWriteArrayList<String>()
        private val thread = Thread({
            while (!socket.isClosed) {
                val client = try { socket.accept() } catch (_: Throwable) { break }
                try {
                    client.soTimeout = 3000
                    val inp = BufferedInputStream(client.getInputStream())
                    val head = StringBuilder()
                    while (!head.endsWith("\r\n\r\n")) { val b = inp.read(); if (b < 0) break; head.append(b.toChar()) }
                    val path = head.toString().substringBefore("\r\n").split(" ").getOrElse(1) { "/" }
                    val key = plain(path)
                    val body = resolve(answers, key)?.toString()
                    if (body == null) missing.add(key)
                    val bytes = (body ?: "{}").toByteArray(Charsets.UTF_8)
                    val out = client.getOutputStream()
                    out.write("HTTP/1.1 ${if (body == null) 404 else 200} OK\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray(Charsets.UTF_8))
                    out.write(bytes)
                    out.flush()
                } catch (_: Throwable) {
                } finally {
                    runCatching { client.close() }
                }
            }
        }, "saved-answers").apply { isDaemon = true }

        init { thread.start() }

        override fun close() {
            runCatching { socket.close() }
            thread.join(1000)
        }
    }

    private fun answer(base: String, type: String, id: String): JSONObject? = runBlocking {
        val net = VeraNet.create(
            settings = { PluginSettings(tmdbKey = "test") },
            catalogBaseUrl = "$base/catalog", tmdbBaseUrl = "$base/tmdb", tvdbBaseUrl = "$base/tvdb", cinemetaBaseUrl = "$base/cinemeta",
            tvmazeBaseUrl = "$base/tvmaze", anilistUrl = "$base/anilist",
        )
        val rules = RulesSnapshot("ann", "Ann", "", 0, unlocked = false, canAllow = false, hidden = emptySet(), allowed = emptySet())
        val pipeline = CatalogAgePipeline(
            applyRowFilter = net.addons::applyRowFilter, resolveBatch = net.ageLookup::resolveBatch,
            currentRules = { rules }, currentViewerId = { "ann" },
            knownAge = net.ageLookup::known, knownGenres = net.ageLookup::knownGenres, ageVersion = { net.ageLookup.version.get() },
        )
        VeraMoreAnswer({ PluginSettings(tmdbKey = "test") }, net.moreLike, pipeline, { rules }, { "ann" }, { false }, { false }, { _, _, _ -> null }).more("ann", type, id)
    }

    @Test
    fun `the same titles in the same order on Android and on the iPhone`() {
        val file = java.io.File(System.getProperty("vera.fixturesDir") ?: java.io.File("../../vera/test/fixtures").canonicalPath, "more-like.json")
        val titles = JSONObject(file.readText()).optJSONArray("titles").objects()
        assertTrue(titles.size >= 2)
        for (t in titles) {
            Saved(t.getJSONObject("answers")).use { site ->
                val got = answer(site.base, t.optString("type"), t.optString("id"))
                val name = t.optString("name")
                assertEquals("$name: not saved", emptyList<String>(), site.missing.toList())
                assertEquals(name, t.optJSONArray("like").strings(), got?.optJSONArray("like").objects().map { it.optString("id") + " " + it.optString("name") })
                assertEquals(name, t.optJSONArray("collection").strings(), got?.optJSONObject("collection")?.optJSONArray("items").objects().map { it.optString("id") + " " + it.optString("name") })
                assertEquals(name, t.optInt("videos"), got?.optJSONArray("videos")?.length())
            }
        }
    }

    companion object {
        /** An address as it's saved: without the key, and without the day it was asked on */
        internal fun plain(path: String) = path.replace(Regex("[?&]api_key=[^&]*"), "").replace(Regex("20\\d\\d-\\d\\d-\\d\\d"), "DAY")

        /** Serves an exact saved answer, or composes TMDB's `append_to_response=...,videos` bundle from the recorded detail + `/videos` entries. */
        internal fun resolve(answers: JSONObject, key: String): JSONObject? {
            answers.optJSONObject(key)?.let { return it }
            val bundledSuffix = "%2Cvideos&include_video_language=en%2Cnull"
            if (key.endsWith(bundledSuffix)) {
                val baseDetail = answers.optJSONObject(key.removeSuffix(bundledSuffix)) ?: return null
                val basePath = key.substringBefore('?')
                val videosObj = answers.optJSONObject("$basePath/videos?include_video_language=en%2Cnull") ?: return null
                return JSONObject(baseDetail.toString()).put("videos", JSONObject(videosObj.toString()))
            }
            return null
        }
    }
}
