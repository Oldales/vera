package com.notdxbi.dxbi.tv.diagnostics

import java.io.File
import java.io.IOException
import kotlin.concurrent.Volatile
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okio.utf8Size

/**
 * What the shared files ask of the web, with the rules of Android's VeraHttp.kt: headers go to the exact site they're for,
 * nothing goes from https to http, an answer has a size limit, and one that could hold a key is never written down.
 */
object VeraHttp {
    data class VeraCachePolicy(val maxAgeSeconds: Int, val staleOnErrorSeconds: Int = 0)
    data class VeraHttpResponse(
        val code: Int, val body: String, val fromCache: Boolean, val finalUrl: String,
        /** The phone's older copy, because the request failed */
        val stale: Boolean = false,
    )

    @Volatile private var wire: VeraWire? = null
    @Volatile private var cache: VeraHttpCache? = null

    /** The app's own way out. Until then every request fails */
    fun init(wire: VeraWire) { this.wire = wire }

    fun initApiCacheDir(dir: File, maxBytes: Long = 32L * 1024 * 1024) { cache = VeraHttpCache(dir, maxBytes) }

    fun evictApiCache() { cache?.clear() }

    fun getCached(
        url: String, policy: VeraCachePolicy = VeraCachePolicy(0, 0), headers: Map<String, String> = emptyMap(),
        forceNetwork: Boolean = false, timeoutMs: Int = 12_000, maxBytes: Long = 4L * 1024 * 1024,
        clientOverride: OkHttpClient? = null, maxRedirects: Int = 5, staleOnForcedError: Boolean = false,
        onCall: ((Call) -> Unit)? = null, isCallerCancelled: (() -> Boolean)? = null,
        onFailureCause: ((String?) -> Unit)? = null,
    ): VeraHttpResponse? {
        fun none(why: String?): VeraHttpResponse? { onFailureCause?.invoke(why); return null }
        val origin = web(url) ?: return none(null)
        val kept = if (clientOverride?.keeps != false) cache else null
        // An addon address with settings in it is never kept, so it has no older copy to fall back on
        val staleSeconds = if (isPrivateAddonUrl(origin)) 0 else policy.staleOnErrorSeconds
        val staleOk = (!forceNetwork || staleOnForcedError) && staleSeconds > 0
        val walk = Walk(origin, headers, maxRedirects, REDIRECTS)
        // (what an address with settings or a key in it leads to is as private as itself)
        var open = true
        fun older() = if (staleOk && open) kept?.stale(listOf(walk.at, origin).filter { mayKeep(it, emptyMap()) }, staleSeconds, maxBytes) else null
        while (true) {
            val at = walk.at
            open = open && mayKeep(at, headers)
            if (!forceNetwork && open) kept?.fresh(at, maxBytes)?.let { return it }
            val ask = WireAsk(at.toString(), walk.headers(), null, timeoutMs.coerceIn(500, 60_000), maxBytes, false, policy)
            val answer = send(clientOverride, ask, onCall, isCallerCancelled) ?: return none(null)
            if (answer.failed != null) {
                if (answer.failed == TOO_LARGE) throw IOException(OVER_LIMIT)
                if (isCallerCancelled?.invoke() == true) return none(null)
                return older() ?: none(answer.failed)
            }
            if (answer.code in REDIRECTS) {
                if (walk.follow(answer.location)) continue
                return none(if (walk.spent) null else "bad redirect")
            }
            if (answer.code in 500..599 && staleOk) return older() ?: VeraHttpResponse(answer.code, "", false, at.toString())
            limit(answer.body, maxBytes)
            if (answer.code == 200 && policy.maxAgeSeconds > 0 && open && !forbidsKeeping(answer.cacheControl)) kept?.put(at, answer.body, policy)
            return VeraHttpResponse(answer.code, answer.body, false, at.toString())
        }
    }

    fun postJson(
        url: String, jsonBody: String, headers: Map<String, String> = emptyMap(), timeoutMs: Int = 6_000,
        maxBytes: Long = 2L * 1024 * 1024, clientOverride: OkHttpClient? = null, maxRedirects: Int = 3,
    ): VeraHttpResponse? {
        // (only these two redirects ask for the same again, body and all)
        val walk = Walk(web(url) ?: return null, headers, maxRedirects, setOf(307, 308))
        while (true) {
            val answer = send(clientOverride, WireAsk(walk.at.toString(), walk.headers(), jsonBody, timeoutMs.coerceIn(500, 60_000), maxBytes, false)) ?: return null
            if (answer.failed == TOO_LARGE) throw IOException(OVER_LIMIT)
            if (answer.failed != null) return null
            if (answer.code in walk.redirects) { if (walk.follow(answer.location)) continue else return null }
            limit(answer.body, maxBytes)
            return VeraHttpResponse(answer.code, answer.body, false, walk.at.toString())
        }
    }

    /** Whether something is there: null when it couldn't be asked */
    fun headOrRangeProbe(url: String, timeoutMs: Int = 10_000, clientOverride: OkHttpClient? = null, maxRedirects: Int = 5): Boolean? {
        val walk = Walk(web(url) ?: return false, emptyMap(), maxRedirects, REDIRECTS)
        while (true) {
            val ask = WireAsk(walk.at.toString(), mapOf("Range" to "bytes=0-0"), null, timeoutMs.coerceIn(500, 60_000), 0, true)
            val answer = send(clientOverride, ask) ?: return null
            if (answer.failed != null) return null
            if (answer.code in REDIRECTS) { if (walk.follow(answer.location)) continue else return false }
            return answer.code in 200..299
        }
    }

    /** Where a request is on its way, and what goes with it there */
    private class Walk(private val origin: HttpUrl, private val given: Map<String, String>, private var left: Int, val redirects: Set<Int>) {
        var at = origin
            private set
        /** It was led on more often than it may be */
        var spent = false
            private set

        /** Only for the exact site they were given for, and none that could start another header */
        fun headers(): Map<String, String> {
            if (!isSameOrigin(origin, at)) return emptyMap()
            val out = LinkedHashMap<String, String>()
            for ((name, value) in given) {
                val key = name.trim()
                if (key.isEmpty() || (key + value).any { it == '\r' || it == '\n' }) continue
                // (as OkHttp refuses it, and the callers count on that: an API key pasted with a stray letter in it)
                require(key.all { it in '!'..'~' } && value.all { it in ' '..'~' || it == '\t' }) { "Unexpected character in a header" }
                // (as OkHttp: of two that differ only in case, the last one counts)
                out.keys.firstOrNull { it.equals(key, ignoreCase = true) }?.let { out.remove(it) }
                out[key] = value
            }
            return out
        }

        fun follow(location: String?): Boolean {
            val next = location?.trim()?.takeIf { it.isNotEmpty() }?.let { at.resolve(it) } ?: return false
            if (next.scheme != "http" && next.scheme != "https") return false
            if (isSchemeDowngrade(at, next)) return false
            if (left <= 0) { spent = true; return false }
            left--
            at = next
            return true
        }
    }

    private fun web(url: String): HttpUrl? = url.trim().toHttpUrlOrNull()?.takeIf { it.scheme == "http" || it.scheme == "https" }

    /** (the wire stops an answer that's too long as it comes in; this holds whatever the wire does) */
    private fun limit(body: String, maxBytes: Long) {
        if (body.utf8Size() > maxBytes) throw IOException(OVER_LIMIT)
    }

    /** Waits for the answer on this thread, as Android's does. Null: called off before it was waited for */
    private fun send(client: OkHttpClient?, ask: WireAsk, onCall: ((Call) -> Unit)? = null, isCallerCancelled: (() -> Boolean)? = null): WireAnswer? {
        val out = client?.wire ?: wire ?: return WireAnswer(0, "", failed = NO_ANSWER)
        val answer = CompletableDeferred<WireAnswer>()
        val sent = out.send(ask) { answer.complete(it) }
        onCall?.invoke(object : Call {
            override fun cancel() {
                sent.cancel()
                // (whoever waits needn't wait for the wire to notice)
                answer.complete(WireAnswer(0, "", failed = NO_ANSWER))
            }
        })
        if (isCallerCancelled?.invoke() == true) { sent.cancel(); return null }
        return runBlocking { answer.await() }
    }

    private fun mayKeep(url: HttpUrl, headers: Map<String, String>) =
        !isPrivateAddonUrl(url) && !hasSecretQueryParam(url) && headers.keys.none { it.trim().equals("Authorization", ignoreCase = true) }

    private fun forbidsKeeping(cacheControl: String?): Boolean =
        cacheControl.orEmpty().lowercase().let { "no-store" in it || "private" in it }

    /**
     * An addon's address with settings in its path before the resource (`/<settings>/catalog/movie/top.json`), or any query:
     * addons carry keys there
     */
    fun isPrivateAddonUrl(url: HttpUrl): Boolean {
        val segs = url.pathSegments
        val last = segs.lastOrNull() ?: return false
        if (!last.endsWith(".json", ignoreCase = true)) return false
        val start = if (last.equals("manifest.json", ignoreCase = true)) {
            segs.size - 1
        } else {
            intArrayOf(segs.size - 3, segs.size - 4).firstOrNull { it >= 0 && segs[it] in ADDON_RESOURCES } ?: return false
        }
        return start > 0 || url.querySize > 0
    }

    internal fun hasSecretQueryParam(url: HttpUrl): Boolean = url.queryParameterNames.any { it.lowercase() in SECRET_QUERY }

    fun isSameOrigin(a: HttpUrl, b: HttpUrl) = a.scheme == b.scheme && a.host.equals(b.host, ignoreCase = true) && a.port == b.port
    fun isSchemeDowngrade(from: HttpUrl, to: HttpUrl) = from.isHttps && !to.isHttps

    const val TOO_LARGE = "too large"
    const val NO_ANSWER = "no answer"
    private const val OVER_LIMIT = "Response exceeded byte limit"
    private val REDIRECTS = setOf(301, 302, 303, 307, 308)
    private val ADDON_RESOURCES = setOf("catalog", "meta", "stream", "subtitles", "addon_catalog")
    private val SECRET_QUERY = setOf("api_key", "apikey", "token", "key", "auth", "access_token", "secret", "password", "sig", "signature")
}
