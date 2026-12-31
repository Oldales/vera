package com.notdxbi.dxbi.tv.diagnostics

import android.webkit.WebResourceResponse
import okhttp3.Interceptor

/**
 * Where the lab build (src/lab) puts its made-up account in place of Stremio's page and the internet, for the pictures of
 * every screen. Empty in every other build: only src/lab's own ContentProvider fills it, before anything of the app starts.
 */
object VeraLab {
    /** Takes what the screens ask the page, in place of the page; it answers through Phone.pageMessage */
    @Volatile var page: ((script: String) -> Unit)? = null

    /** Answers every request of the app's own */
    @Volatile var web: Interceptor? = null

    /** The time Your stats goes by */
    @Volatile var now: () -> Long = System::currentTimeMillis

    /** What the hidden page loads: nothing */
    fun blank(): WebResourceResponse? =
        if (page == null) null else WebResourceResponse("text/html", "utf-8", java.io.ByteArrayInputStream(ByteArray(0)))
}
