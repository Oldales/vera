package com.notdxbi.dxbi.tv.playback

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.Response
import java.util.Locale

/**
 * Network interceptor for ExoPlayer's and Downloads' stream [okhttp3.OkHttpClient] that scopes addon
 * `proxyHeaders` by request destination:
 *  - External subtitle URLs (initial or late-attached, even if hosted on the same origin or redirected)
 *    never receive any stream headers (all stripped, default `User-Agent` restored).
 *  - HTTPS -> HTTP scheme downgrades drop all stream headers and restore the default `User-Agent`.
 *  - Same-origin non-subtitle media requests attach all sanitized stream headers.
 *  - Cross-origin non-subtitle media requests (same scheme or HTTP -> HTTPS upgrade) forward only
 *    harmless CDN-compatibility headers (`Referer`, `Origin`, `User-Agent`, `Accept`, `Accept-Language`)
 *    and strip sensitive/custom headers (`Cookie`, `Authorization`, `Proxy-Authorization`, etc.).
 */
internal class VeraStreamHeaderInterceptor(
    private val streamOrigin: HttpUrl?,
    rawHeaders: Map<String, String>,
    private val defaultUserAgent: String = "",
    private val subtitleUrls: Set<String> = emptySet(),
) : Interceptor {

    internal enum class HeaderScope { NONE, HARMLESS, ALL }

    private val headers: Map<String, String> = sanitizeHeaders(rawHeaders)
    private val harmlessHeaders: Map<String, String> = headers.filterKeys { it.lowercase(Locale.US) in CROSS_ORIGIN_SAFE_HEADERS }
    private val hasCustomUserAgent: Boolean = headers.keys.any { it.equals("User-Agent", ignoreCase = true) }

    internal fun headerScope(requestUrl: HttpUrl, initialCallUrl: HttpUrl = requestUrl): HeaderScope {
        if (headers.isEmpty() || streamOrigin == null) return HeaderScope.NONE
        if (isSubtitleRequest(requestUrl, initialCallUrl)) return HeaderScope.NONE
        if (VeraHttp.isSchemeDowngrade(streamOrigin, requestUrl) || VeraHttp.isSchemeDowngrade(initialCallUrl, requestUrl)) {
            return HeaderScope.NONE
        }
        return if (VeraHttp.isSameOrigin(streamOrigin, requestUrl)) HeaderScope.ALL else HeaderScope.HARMLESS
    }

    internal fun shouldAttach(requestUrl: HttpUrl, initialCallUrl: HttpUrl = requestUrl): Boolean =
        headerScope(requestUrl, initialCallUrl) == HeaderScope.ALL

    private fun isSubtitleRequest(requestUrl: HttpUrl, initialCallUrl: HttpUrl): Boolean =
        requestUrl.toString() in subtitleUrls || initialCallUrl.toString() in subtitleUrls

    override fun intercept(chain: Interceptor.Chain): Response {
        val req = chain.request()
        if (headers.isEmpty()) return chain.proceed(req)
        val initialUrl = chain.call().request().url
        val rb = req.newBuilder()
        when (headerScope(req.url, initialUrl)) {
            HeaderScope.ALL -> {
                for ((k, v) in headers) {
                    rb.header(k, v)
                }
            }
            HeaderScope.HARMLESS -> {
                // OkHttp's RetryAndFollowUpInterceptor copies headers from the prior hop onto redirects;
                // strip all sensitive/custom stream headers and keep only harmless CDN headers.
                for (k in headers.keys) {
                    if (k.lowercase(Locale.US) !in CROSS_ORIGIN_SAFE_HEADERS) {
                        rb.removeHeader(k)
                    }
                }
                for ((k, v) in harmlessHeaders) {
                    rb.header(k, v)
                }
            }
            HeaderScope.NONE -> {
                // Strip every stream header on subtitle requests and HTTPS -> HTTP downgrades.
                for (k in headers.keys) {
                    rb.removeHeader(k)
                }
                if (hasCustomUserAgent && defaultUserAgent.isNotEmpty()) {
                    rb.header("User-Agent", defaultUserAgent)
                }
            }
        }
        return chain.proceed(rb.build())
    }

    companion object {
        private val FORBIDDEN_HEADERS = setOf("host", "content-length", "range")
        internal val CROSS_ORIGIN_SAFE_HEADERS = setOf("referer", "origin", "user-agent", "accept", "accept-language")

        internal fun sanitizeHeaders(raw: Map<String, String>): Map<String, String> {
            if (raw.isEmpty()) return emptyMap()
            val out = LinkedHashMap<String, String>(raw.size)
            for ((k, v) in raw) {
                val key = k.trim()
                if (key.isEmpty() || key.lowercase(Locale.US) in FORBIDDEN_HEADERS) continue
                if ('\r' in key || '\n' in key || '\r' in v || '\n' in v) continue
                out[key] = v
            }
            return out
        }

        internal fun recordSubtitleUrl(target: MutableSet<String>, rawUrl: String) {
            val trimmed = rawUrl.trim()
            if (trimmed.isEmpty()) return
            target.add(trimmed)
            trimmed.toHttpUrlOrNull()?.toString()?.let { target.add(it) }
        }
    }
}
