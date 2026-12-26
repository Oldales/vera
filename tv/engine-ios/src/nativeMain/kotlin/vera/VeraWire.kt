package com.notdxbi.dxbi.tv.diagnostics

import okhttp3.Call

/**
 * One request to one address, sent by the app (on an iPhone: ios/Dxbi/Shared/SharedWire.swift). It never follows a redirect
 * and keeps nothing: where a request may go, what goes with it and what's kept is decided by [VeraHttp].
 */
interface VeraWire {
    /** [done] is called once, from any thread, also when it's called off */
    fun send(ask: WireAsk, done: (WireAnswer) -> Unit): Call
}

/** [post]: a JSON body, else it's a GET. [maxBytes]: more than this fails it. [statusOnly]: the body isn't wanted */
class WireAsk(
    val url: String, val headers: Map<String, String>, val post: String?, val timeoutMs: Int, val maxBytes: Long, val statusOnly: Boolean,
    /** How long it will be kept (the tests look at it) */
    internal val policy: VeraHttp.VeraCachePolicy? = null,
)

/** [failed]: there was no answer, and why, in the problem log's words ([VeraHttp.TOO_LARGE] when it was over the limit) */
class WireAnswer(val code: Int, val body: String, val location: String? = null, val cacheControl: String? = null, val failed: String? = null)
