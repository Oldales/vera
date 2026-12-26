package com.notdxbi.dxbi.tv.diagnostics

import com.notdxbi.dxbi.tv.phone.net.VeraDiskCache
import java.io.File
import okhttp3.HttpUrl
import okio.utf8Size
import org.json.JSONObject
import standin.JSystem
import standin.locked

/**
 * The web's answers kept on the phone, by address: for a while in place of asking again, and longer for when asking fails.
 * What may be in it is [VeraHttp]'s to decide. The files don't say which address they're for ([VeraDiskCache]).
 */
internal class VeraHttpCache(private val dir: File, private val maxBytes: Long, clock: () -> Long = JSystem::currentTimeMillis) {
    private val kept = VeraDiskCache(dir, ENTRIES, clock)
    private val lock = Any()
    /** About how much is in the folder; -1: not counted yet */
    private var held = -1L

    fun put(url: HttpUrl, body: String, policy: VeraHttp.VeraCachePolicy) {
        // (in the file it's one JSON string: a stroke before some characters, and six for one like \u0001)
        val more = body.sumOf { c -> if (c == '"' || c == '\\' || c == '/' || c in "\n\r\t\b\u000C") 1L else if (c < ' ') 5L else 0L }
        val size = body.utf8Size() + more + OVERHEAD
        if (size > maxBytes / 4) return
        val full = locked(lock) {
            if (held < 0) held = dir.listFiles()?.sumOf { it.length() } ?: 0L
            held += size
            (held > maxBytes).also { if (it) held = size }
        }
        // (full: it starts over. An address written again is counted again, so that comes a little early)
        if (full) kept.clear()
        val value = JSONObject().put("at", kept.nowMs()).put("fresh", policy.maxAgeSeconds).put("body", body)
        kept.put(url.toString(), value, (policy.maxAgeSeconds.toLong() + policy.staleOnErrorSeconds) * 1000)
    }

    fun fresh(url: HttpUrl, maxBytes: Long) = read(url, 0, maxBytes, stale = false)

    /** The first of these there's a copy of, at most [seconds] past its time */
    fun stale(urls: List<HttpUrl>, seconds: Int, maxBytes: Long) = urls.distinct().firstNotNullOfOrNull { read(it, seconds, maxBytes, stale = true) }

    private fun read(url: HttpUrl, past: Int, maxBytes: Long, stale: Boolean): VeraHttp.VeraHttpResponse? {
        val o = kept.getJsonObject(url.toString()) ?: return null
        val age = kept.nowMs() - o.optLong("at")
        // (younger than new: the clock was set back)
        if (age < 0 || age >= (o.optLong("fresh") + past) * 1000) return null
        val body = o.optString("body")
        if (body.utf8Size() > maxBytes) return null
        return VeraHttp.VeraHttpResponse(200, body, fromCache = true, finalUrl = url.toString(), stale = stale)
    }

    fun clear() {
        locked(lock) { held = 0 }
        kept.clear()
    }

    private companion object {
        /** (a folder of this many files is read in one go when the app starts using it) */
        const val ENTRIES = 600
        /** What's around a body in its file, about */
        const val OVERHEAD = 200L
    }
}
