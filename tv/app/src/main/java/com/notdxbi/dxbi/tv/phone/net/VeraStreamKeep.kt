package com.notdxbi.dxbi.tv.phone.net

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.Date
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/**
 * The addons' stream answers, kept in memory for ten minutes (up to an hour when the addon says so), so a title
 * opened again (or searched ahead) lists its streams at once. Only a full answer is kept: 200 with at least one stream. An addon's address holds its owner's
 * keys, so nothing here goes to disk or to a log.
 *
 * [answer] runs on the page's own request thread and may wait for the network. Null leaves the request to the page
 * itself: whatever this can't fetch the page asks for as it always did.
 */
internal class VeraStreamKeep(
    client: OkHttpClient,
    private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
    private val keepMs: Long = KEEP_MS,
    private val maxBytes: Long = MAX_BYTES,
    readMs: Long = READ_MS,
) {
    class Answer(val code: Int, val reason: String, val headers: Map<String, String>, val body: ByteArray)

    private class Kept(val answer: Answer, val until: Long)

    /** Set once a request went out to its server */
    private class Reached { @Volatile var yes = false }

    private val http = client.newBuilder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(readMs, TimeUnit.MILLISECONDS)
        .cache(null)
        .addNetworkInterceptor { chain ->
            chain.request().tag(Reached::class.java)?.yes = true
            chain.proceed(chain.request())
        }
        .build()

    private val lock = Any()
    private val kept = LinkedHashMap<String, Kept>(32, 0.75f, true)
    private var bytes = 0L
    private val asking = HashMap<String, CompletableFuture<Answer?>>()
    /** Goes up at every [clear]: an answer asked for before it isn't kept after it */
    private var turn = 0
    /** Addons that turn away this client but may answer the page's own (a bot check): left to the page */
    private val refused = HashSet<String>()
    /** How often each addon's server was asked: early searches stay well below its limits (kept over [clear]: the server counts on) */
    private val budget = VeraAheadBudget()

    /**
     * True when [url] may be searched before anyone opens it: it isn't here yet and its server has been asked rarely
     * ([VeraAheadBudget]). It counts as asked from here on, so [answer] follows with ahead = true.
     */
    fun mayAhead(url: String): Boolean {
        val address = streamAddress(url) ?: return false
        val key = keyOf(address)
        return synchronized(lock) {
            address.host !in refused && live(key) == null && !asking.containsKey(key) && budget.take(address.host, key, clock())
        }
    }

    /** The answer for [url], kept or asked for now; null when the page should ask itself */
    fun answer(url: String, headers: Map<String, String>, ahead: Boolean = false): Answer? {
        val address = streamAddress(url) ?: return null
        val key = keyOf(address)
        val fresh = wantsFresh(headers)
        val mine = CompletableFuture<Answer?>()
        var turnAtStart = 0
        val other = synchronized(lock) {
            if (address.host in refused) return null
            if (!fresh) live(key)?.let { return it }
            // (two requests at once for the same answer: the second one waits for the first)
            val running = asking[key]
            if (running == null || fresh) {
                asking[key] = mine
                turnAtStart = turn
                if (!ahead) budget.asked(address.host, clock())
                null
            } else running
        }
        if (other != null) return runCatching { other.get(WAIT_S, TimeUnit.SECONDS) }.getOrNull().also { if (it == null && !ahead) pageAsks(address) }
        var got: Answer? = null
        try {
            got = ask(address, headers)
            if (got != null && keepable(got)) synchronized(lock) { if (turn == turnAtStart) keep(key, got) }
            if (got == null && !ahead) pageAsks(address)
            return got
        } finally {
            synchronized(lock) { if (asking[key] === mine) asking.remove(key) }
            mine.complete(got)
        }
    }

    /** The page asks [address] itself now, after this did: its server hears it twice */
    private fun pageAsks(address: HttpUrl) = synchronized(lock) { budget.asked(address.host, clock()) }

    /** True when [url]'s answer is here already or on its way */
    fun has(url: String): Boolean {
        val key = keyOf(streamAddress(url) ?: return false)
        return synchronized(lock) { live(key) != null || asking.containsKey(key) }
    }

    /** Drops what is kept of one title: [id] is a film's id or a show's (its episodes go too) */
    fun forget(id: String) = synchronized(lock) {
        turn++
        val it = kept.entries.iterator()
        while (it.hasNext()) {
            val e = it.next()
            val video = e.key.substringAfterLast('/').removeSuffix(".json")
            if (video == id || video.startsWith("$id:")) {
                bytes -= e.value.answer.body.size
                it.remove()
            }
        }
    }

    fun clear() = synchronized(lock) {
        turn++
        kept.clear()
        bytes = 0
        refused.clear()
    }

    private fun live(key: String): Answer? {
        val k = kept[key] ?: return null
        if (clock() < k.until) return k.answer
        kept.remove(key)
        bytes -= k.answer.body.size
        return null
    }

    private fun keep(key: String, answer: Answer) {
        kept.remove(key)?.let { bytes -= it.answer.body.size }
        kept[key] = Kept(answer, clock() + maxOf(keepMs, saidMs(answer.headers)))
        bytes += answer.body.size
        // (the least recently used go first)
        val it = kept.entries.iterator()
        while (bytes > maxBytes && it.hasNext()) {
            bytes -= it.next().value.answer.body.size
            it.remove()
        }
    }

    private fun ask(address: HttpUrl, headers: Map<String, String>): Answer? {
        val reached = Reached()
        val req = try {
            Request.Builder().url(address).tag(Reached::class.java, reached).apply {
                // (OkHttp asks for gzip and opens it itself, unless told what to accept)
                for ((k, v) in headers) if (!k.equals("Accept-Encoding", true) && !k.equals("Range", true)) header(k, v)
            }.build()
        } catch (_: IllegalArgumentException) {
            return null
        }
        return try {
            http.newCall(req).execute().use { r ->
                if (r.code == 429) synchronized(lock) { budget.busy(address.host, retryAfterS(r.headers, System.currentTimeMillis()), clock()) }
                when {
                    r.code == 403 -> {
                        synchronized(lock) { refused.add(address.host) }
                        null
                    }
                    // (a server in trouble isn't asked twice; 503 may also be a bot check only the page can pass)
                    r.code != 200 && r.code != 429 && (r.code < 500 || r.code == 503) -> null
                    else -> {
                        val source = r.body!!.source()
                        // (a body past the cap isn't read whole here: the page asks for it itself)
                        if (source.request(MAX_BODY + 1)) null
                        else Answer(r.code, REASONS[r.code] ?: "Server Error", headersOf(r.headers), source.readByteArray())
                    }
                }
            }
        } catch (_: SocketTimeoutException) {
            // (it had a whole minute: asking a second time would only double the wait. A server that was never reached
            // is the page's to try)
            if (reached.yes) Answer(504, REASONS.getValue(504), mapOf("Access-Control-Allow-Origin" to "*"), ByteArray(0)) else null
        } catch (_: IOException) {
            null
        }
    }

    private fun headersOf(h: okhttp3.Headers): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for (name in h.names()) {
            if (DROPPED.any { it.equals(name, true) }) continue
            out[name] = h.values(name).joinToString(", ")
        }
        return out
    }

    companion object {
        const val KEEP_MS = 10 * 60_000L
        const val MAX_BYTES = 24L * 1024 * 1024
        const val MAX_BODY = 8L * 1024 * 1024
        private const val READ_MS = 60_000L
        private val REASONS = mapOf(200 to "OK", 429 to "Too Many Requests", 500 to "Internal Server Error", 502 to "Bad Gateway", 504 to "Gateway Timeout")
        private const val WAIT_S = 75L

        /** What described the packed body, or was for the client that asked */
        private val DROPPED = listOf("Content-Encoding", "Content-Length", "Transfer-Encoding", "Connection", "Keep-Alive", "Set-Cookie")

        /** [url] as an addon's `…/stream/<type>/<id>.json`; null for anything else and for the phone's own server */
        fun streamAddress(url: String): HttpUrl? {
            if ("/stream/" !in url) return null
            val u = url.toHttpUrlOrNull() ?: return null
            if (u.host == "127.0.0.1" || u.host == "localhost" || u.host == "::1") return null
            val p = u.pathSegments
            if (p.size < 3 || p[p.size - 3] != "stream" || !p.last().endsWith(".json")) return null
            return u
        }

        /** The core writes an episode's colons as `%3A` and others don't: one address, one answer */
        fun keyOf(u: HttpUrl): String = u.toString().replace("%3a", ":", ignoreCase = true)

        /** How long "too many requests" asks to wait, written as seconds or as a date */
        internal fun retryAfterS(headers: okhttp3.Headers, wallMs: Long): Long? =
            headers["Retry-After"]?.trim()?.toLongOrNull()
                ?: headers.getDate("Retry-After")?.let { d: Date -> ((d.time - wallMs + 999) / 1_000).coerceAtLeast(0L) }

        /** How long the addon itself says its answer holds, up to an hour (the page's own cache went by it too) */
        private fun saidMs(headers: Map<String, String>): Long {
            val said = headers.entries.firstOrNull { it.key.equals("Cache-Control", true) }?.value ?: return 0L
            return (MAX_AGE.find(said)?.groupValues?.get(1)?.toLongOrNull() ?: 0L).coerceAtMost(3_600L) * 1_000L
        }

        private val MAX_AGE = Regex("(?:^|[ ,])max-age=([0-9]{1,9})", RegexOption.IGNORE_CASE)

        private fun wantsFresh(headers: Map<String, String>): Boolean = headers.any { (k, v) ->
            (k.equals("Cache-Control", true) && (v.contains("no-cache", true) || v.contains("no-store", true))) ||
                (k.equals("Pragma", true) && v.contains("no-cache", true))
        }

        fun keepable(a: Answer): Boolean = a.code == 200 && try {
            (JSONObject(String(a.body, Charsets.UTF_8)).optJSONArray("streams")?.length() ?: 0) > 0
        } catch (_: org.json.JSONException) {
            false
        }
    }
}
