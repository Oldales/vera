package com.notdxbi.dxbi.tv

import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp

/** REV 118: what the page may ask through the app (Bridge.veraFetch): OpenRouter's two endpoints and TheTVDB's API only */
class VeraPageFetchTest {
    @Test
    fun onlyOpenRoutersEndpointsAndTheTvdbsApi() {
        assertTrue(VeraHttp.pageFetchAllowed("https://openrouter.ai/api/alpha/decisions"))
        assertTrue(VeraHttp.pageFetchAllowed("https://openrouter.ai/api/v1/chat/completions"))
        assertTrue(VeraHttp.pageFetchAllowed("https://api4.thetvdb.com/v4/login"))
        assertTrue(VeraHttp.pageFetchAllowed("https://api4.thetvdb.com/v4/series/7/extended?short=true"))
        // Anything else at OpenRouter, another host, plain http, another port, a user in the address
        assertFalse(VeraHttp.pageFetchAllowed("https://openrouter.ai/api/v1/keys"))
        assertFalse(VeraHttp.pageFetchAllowed("https://openrouter.ai/api/alpha/decisions?x=1"))
        assertFalse(VeraHttp.pageFetchAllowed("https://openrouter.ai.evil.example/api/alpha/decisions"))
        assertFalse(VeraHttp.pageFetchAllowed("http://api4.thetvdb.com/v4/login"))
        assertFalse(VeraHttp.pageFetchAllowed("https://api4.thetvdb.com:8443/v4/login"))
        assertFalse(VeraHttp.pageFetchAllowed("https://user@api4.thetvdb.com/v4/login"))
        assertFalse(VeraHttp.pageFetchAllowed("https://api4.thetvdb.com/v3/login"))
        assertFalse(VeraHttp.pageFetchAllowed("https://192.168.1.1/v4/"))
        assertFalse(VeraHttp.pageFetchAllowed("not a url"))
    }

    @Test
    fun pageFetchAllowsLongTvdbJwtAuthorizationHeaderAndBlocksUnsafeHeaders() {
        val tvdbJwtHeader = "Bearer " + "a".repeat(1200)
        assertTrue(VeraHttp.pageFetchHeaderAllowed("Authorization", tvdbJwtHeader))
        assertTrue(VeraHttp.pageFetchHeaderAllowed("Accept", "application/json"))
        assertFalse(VeraHttp.pageFetchHeaderAllowed("Authorization", "Bearer " + "a".repeat(4100)))
        assertFalse(VeraHttp.pageFetchHeaderAllowed("Authorization", "Bearer bad\r\nX-Injected: 1"))
        assertFalse(VeraHttp.pageFetchHeaderAllowed("Cookie", "session=1"))
    }

    @Test
    fun cancelCallsOffTheRequestStillOnItsWayOnlyOnce() {
        // (M2: Bridge.veraFetchCancel; a Call made but never run, so nothing goes out)
        val client = OkHttpClient()
        val call = client.newCall(Request.Builder().url("https://openrouter.ai/api/alpha/decisions").build())
        VeraHttp.trackPageCall("f1", call)
        assertTrue(VeraHttp.cancel("f1"))
        assertTrue("the OkHttp call itself is cancelled", call.isCanceled())
        assertFalse("already called off", VeraHttp.cancel("f1"))
        assertFalse("never sent", VeraHttp.cancel("f404"))
        // An ended request leaves nothing to cancel, and doesn't forget a newer one that reused its id (a reloaded page)
        val old = client.newCall(Request.Builder().url("https://openrouter.ai/api/alpha/decisions").build())
        val newer = client.newCall(Request.Builder().url("https://openrouter.ai/api/alpha/decisions").build())
        VeraHttp.trackPageCall("f2", old)
        VeraHttp.untrackPageCall("f2", old)
        assertFalse(VeraHttp.cancel("f2"))
        VeraHttp.trackPageCall("f3", old)
        VeraHttp.trackPageCall("f3", newer)
        VeraHttp.untrackPageCall("f3", old)
        assertTrue(VeraHttp.cancel("f3"))
        assertTrue(newer.isCanceled())
        assertFalse(old.isCanceled())
    }
}
