package com.notdxbi.dxbi.tv.playback

import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.Stremio

/**
 * Vera: Stremio's own skip intro and credits for any series (its Premium "skip gaps", which Stremio builds
 * from what its viewers skip), on Vera's player. Stremio's core asks for them once its player has the
 * video's OpenSubtitles hash, which Stremio's apps get from their streaming server: the phone works it out
 * here from two small reads of the video (its first and last 64 KB and its size), and the plugin hands it to
 * the core (vera/profiles.js, skipGaps). What comes back fills in only the parts the episode has no times for
 * yet (TheIntroDB's and, for anime, AniSkip's come first): [tell] gets it as the player's "skips" command.
 */
class VeraSkipGaps(
    private val stream: JSONObject,
    private val tell: (String) -> Unit,
    private val stremioNow: () -> Stremio?,
    private val onOsHash: ((String, Long) -> Unit)? = null,
) {
    private val scope: CoroutineScope = MainScope()
    private var job: Job? = null

    /** Once the video plays (the reads then don't hold up its start) */
    fun start() {
        if (job != null) return
        val url = stream.optString("url")
        val route = stream.optString("hash")
        val videoId = stream.optString("videoId")
        // (a download played without the page has no Stremio player to ask)
        if (!url.startsWith("http") || route.isEmpty() || videoId.isEmpty() || stream.optString("offline").isNotEmpty()) return
        val stremio = stremioNow() ?: return
        val headers = mutableMapOf<String, String>()
        stream.optJSONObject("headers")?.let { h -> h.keys().forEach { k -> headers[k] = h.optString(k) } }
        job = scope.launch {
            delay(3000)
            val filename = stream.optJSONObject("behaviorHints")?.optString("filename")?.takeIf { it.isNotEmpty() }
                ?: runCatching { java.net.URLDecoder.decode(URL(url).path.substringAfterLast('/'), "UTF-8") }.getOrNull()
            // (first without the hash: Stremio's core had the times within 5 s of Play without one. Still nothing:
            // the hash, worked out here, in case the core needs it, handed over once (REV 48: each ask after it sent the
            // core the same video params again). "pending" is asked again, for up to a minute)
            var toSend: Pair<String, Long>? = null
            for (i in 0 until 7) {
                val hashed = if (i == 1) withContext(Dispatchers.IO) { runCatching { osHash(url, headers) }.getOrNull() } else null
                if (hashed != null) {
                    toSend = hashed
                    onOsHash?.invoke(hashed.first, hashed.second)
                }
                val r = runCatching { stremio.veraCall("phone.veraSkipGaps", toSend?.first, toSend?.second, filename, route, videoId) as? JSONObject }.getOrNull()
                // (no answer this time, REV 122: asked again)
                if (r == null) { delay(2000); continue }
                // (REV 121: the core didn't answer in time to take the hash: given again)
                if (!r.optBoolean("unsent")) toSend = null
                if (r.optBoolean("pending")) { delay(2000); continue }
                val list = JSONArray()
                r.optJSONObject("intro")?.let { list.put(JSONObject().put("type", "intro").put("start", it.optDouble("start")).put("end", it.optDouble("end"))) }
                if (r.has("outro")) list.put(JSONObject().put("type", "credits").put("start", r.optDouble("outro")).put("end", JSONObject.NULL))
                if (list.length() > 0) {
                    tell(JSONObject().put("cmd", "skips").put("playbackId", stream.optString("playbackId")).put("source", "stremio").put("list", list).toString())
                }
                return@launch
            }
        }
    }

    fun stop() {
        scope.cancel()
        job = null
    }

    companion object {
        private const val CHUNK = 65536

        /**
         * The OpenSubtitles hash: the file's size plus every 64-bit little-endian word of its first and last
         * 64 KB, as 16 hex digits; with the size. Null for a video the server won't read in parts, or that
         * isn't a single file (a playlist).
         */
        fun osHash(url: String, headers: Map<String, String>): Pair<String, Long>? {
            val first = read(url, headers, 0, null) ?: return null
            val size = first.second
            if (size < 2L * CHUNK) return null
            val last = read(url, headers, size - CHUNK, size) ?: return null
            return hashOf(size, first.first, last.first) to size
        }

        fun hashOf(size: Long, head: ByteArray, tail: ByteArray): String {
            var h = size
            for (bytes in listOf(head, tail)) {
                val b = ByteBuffer.wrap(bytes, 0, CHUNK).order(ByteOrder.LITTLE_ENDIAN)
                while (b.remaining() >= 8) h += b.long
            }
            return String.format("%016x", h)
        }

        /** 64 KB from [from], and the file's size (from Content-Range); follows up to five redirects */
        private fun read(start: String, headers: Map<String, String>, from: Long, size: Long?): Pair<ByteArray, Long>? {
            val end = from + CHUNK - 1
            val response = VeraHttp.sameOriginGet(
                startUrl = start,
                headers = headers,
                range = "bytes=$from-$end",
                connectTimeoutMs = 10_000L,
                readTimeoutMs = 15_000L,
                maxRedirects = 5,
            ) ?: return null
            return response.use { c ->
                if (c.code != 206) return@use null
                val type = c.header("Content-Type").orEmpty().lowercase()
                if ("mpegurl" in type || "dash" in type || "text/" in type) return@use null
                val range = c.header("Content-Range") ?: return@use null
                if (!range.substringBefore('/').equals("bytes $from-$end", ignoreCase = true)) return@use null
                val total = range.substringAfter('/').toLongOrNull() ?: return@use null
                if (total <= end || (size != null && total != size)) return@use null
                val stream = c.body?.byteStream() ?: return@use null
                val out = ByteArray(CHUNK)
                var n = 0
                stream.use { s ->
                    while (n < CHUNK) {
                        val got = s.read(out, n, CHUNK - n)
                        if (got < 0) break
                        n += got
                    }
                }
                if (n == CHUNK) out to total else null
            }
        }
    }
}
