package com.notdxbi.dxbi.tv.diagnostics

import okhttp3.HttpUrl
import okhttp3.OkHttpClient

/** What the shared files ask of the web, as Android's VeraHttp.kt. Nothing goes out yet: every request fails */
object VeraHttp {
    data class VeraCachePolicy(val maxAgeSeconds: Int, val staleOnErrorSeconds: Int = 0)
    data class VeraHttpResponse(val code: Int, val body: String, val fromCache: Boolean, val finalUrl: String, val stale: Boolean = false)

    fun getCached(
        url: String, policy: VeraCachePolicy = VeraCachePolicy(0, 0), headers: Map<String, String> = emptyMap(),
        forceNetwork: Boolean = false, timeoutMs: Int = 12_000, maxBytes: Long = 4L * 1024 * 1024,
        clientOverride: OkHttpClient? = null, maxRedirects: Int = 5, staleOnForcedError: Boolean = false,
        onCall: ((okhttp3.Call) -> Unit)? = null, isCallerCancelled: (() -> Boolean)? = null,
        onFailureCause: ((String?) -> Unit)? = null,
    ): VeraHttpResponse? = null

    fun postJson(
        url: String, jsonBody: String, headers: Map<String, String> = emptyMap(), timeoutMs: Int = 6_000,
        maxBytes: Long = 2L * 1024 * 1024, clientOverride: OkHttpClient? = null, maxRedirects: Int = 3,
    ): VeraHttpResponse? = null

    fun headOrRangeProbe(url: String, timeoutMs: Int = 10_000, clientOverride: OkHttpClient? = null, maxRedirects: Int = 5): Boolean? = null
    fun evictApiCache() {}
    fun isSameOrigin(a: HttpUrl, b: HttpUrl) = a.scheme == b.scheme && a.host == b.host && a.port == b.port
    fun isSchemeDowngrade(from: HttpUrl, to: HttpUrl) = from.isHttps && !to.isHttps
}
