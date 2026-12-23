package com.notdxbi.dxbi.tv.phone.net

import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.SocketTimeoutException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class VeraStreamKeepTest {
    private var now = 1_000L
    private val asked = AtomicInteger()
    private val film = "https://addon.example/key/stream/movie/tt1.json"
    private val listed = """{"streams":[{"url":"https://x.example/a"}]}"""

    private fun keep(maxBytes: Long = VeraStreamKeep.MAX_BYTES, answer: (String) -> Triple<Int, String, Map<String, String>>): VeraStreamKeep {
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            asked.incrementAndGet()
            val (code, body, headers) = answer(chain.request().url.toString())
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(code).message("m")
                .body(body.toResponseBody()).apply { headers.forEach { (k, v) -> header(k, v) } }.build()
        }.build()
        return VeraStreamKeep(client, clock = { now }, maxBytes = maxBytes)
    }

    private fun ok(body: String = listed, vararg headers: Pair<String, String>) = Triple(200, body, mapOf(*headers))

    @Test
    fun keepsAnAnswerForTenMinutesThenAsksAgain() {
        val k = keep { ok() }
        assertEquals(listed, String(k.answer(film, emptyMap())!!.body))
        now += VeraStreamKeep.KEEP_MS - 1
        assertTrue(k.has(film))
        k.answer(film, emptyMap())
        assertEquals(1, asked.get())
        now += 1
        assertFalse(k.has(film))
        k.answer(film, emptyMap())
        assertEquals(2, asked.get())
    }

    @Test
    fun anAddonsOwnLongerTimeCountsUpToAnHour() {
        val k = keep { ok(listed, "Cache-Control" to "public, max-age=99999") }
        k.answer(film, emptyMap())
        now += 3_600_000L - 1
        assertTrue(k.has(film))
        now += 1
        assertFalse(k.has(film))
    }

    @Test
    fun aShorterTimeOrTheSharedCachesTimeDoesNotShortenOrStretchIt() {
        val k = keep { ok(listed, "Cache-Control" to "max-age=5, s-maxage=3000") }
        k.answer(film, emptyMap())
        now += VeraStreamKeep.KEEP_MS - 1
        assertTrue(k.has(film))
        now += 1
        assertFalse(k.has(film))
    }

    @Test
    fun anEmptyListAndABrokenAnswerAreNotKept() {
        for (body in listOf("""{"streams":[]}""", "{}", "<html>")) {
            val k = keep { ok(body) }
            assertEquals(body, String(k.answer(film, emptyMap())!!.body))
            assertFalse(body, k.has(film))
        }
    }

    @Test
    fun aRequestForAFreshAnswerGoesOutAndReplacesTheKeptOne() {
        var body = listed
        val k = keep { ok(body) }
        k.answer(film, emptyMap())
        body = """{"streams":[{"url":"https://x.example/b"}]}"""
        assertEquals(body, String(k.answer(film, mapOf("Cache-Control" to "no-cache"))!!.body))
        assertEquals(body, String(k.answer(film, emptyMap())!!.body))
        assertEquals(2, asked.get())
    }

    @Test
    fun anAddonThatTurnsTheClientAwayIsLeftToThePage() {
        val k = keep { Triple(403, "no", emptyMap()) }
        assertNull(k.answer(film, emptyMap()))
        assertNull(k.answer("https://addon.example/key/stream/movie/tt2.json", emptyMap()))
        assertEquals(1, asked.get())
        k.clear()
        k.answer(film, emptyMap())
        assertEquals(2, asked.get())
    }

    @Test
    fun tooManyRequestsAndAServerErrorArePassedOnButNotKept() {
        val busy = keep { Triple(429, "slow", mapOf("Retry-After" to "3")) }
        val a = busy.answer(film, emptyMap())!!
        assertEquals(429, a.code)
        assertEquals("3", a.headers["Retry-After"])
        assertFalse(busy.has(film))
        for (code in listOf(500, 502, 504, 520)) {
            val broken = keep { Triple(code, "", emptyMap()) }
            assertEquals(code, broken.answer(film, emptyMap())!!.code)
            assertFalse(broken.has(film))
        }
        // (503 may be a bot check, which only the page can pass)
        assertNull(keep { Triple(503, "", emptyMap()) }.answer(film, emptyMap()))
    }

    @Test
    fun aServerThatHearsTheRequestAndSaysNothingIsAnAnswerThePageCanRead() {
        // (a real server: it takes the connection and stays silent. Not under 127.0.0.1, which is the phone's own)
        java.net.ServerSocket(0, 5, java.net.InetAddress.getLoopbackAddress()).use { silent ->
            val client = OkHttpClient.Builder().dns(object : okhttp3.Dns {
                override fun lookup(hostname: String) = listOf(java.net.InetAddress.getLoopbackAddress())
            }).build()
            val k = VeraStreamKeep(client, clock = { now }, readMs = 300)
            val url = "http://addon.example:${silent.localPort}/stream/movie/tt1.json"
            val a = k.answer(url, emptyMap())!!
            assertEquals(504, a.code)
            assertEquals("*", a.headers["Access-Control-Allow-Origin"])
            assertFalse(k.has(url))
        }
    }

    @Test
    fun aServerThatWasNeverReachedIsThePages() {
        assertNull(keep { throw SocketTimeoutException("connect timed out") }.answer(film, emptyMap()))
    }

    @Test
    fun aRequestThePageRepeatsCountsTwice() {
        // each one here is asked by the phone, then by the page: two of them are the four a minute
        val k = keep { throw java.io.IOException("reset") }
        fun url(n: Int) = "https://addon.example/stream/movie/tt$n.json"
        k.answer(url(1), emptyMap())
        assertTrue(k.mayAhead(url(8)))
        val j = keep { throw java.io.IOException("reset") }
        j.answer(url(1), emptyMap()); j.answer(url(2), emptyMap())
        assertFalse(j.mayAhead(url(9)))
    }

    @Test
    fun aWaitWrittenAsADateIsRead() {
        val wall = 1_700_000_000_000L
        fun said(v: String) = VeraStreamKeep.retryAfterS(okhttp3.Headers.headersOf("Retry-After", v), wall)
        assertEquals(120L, said("120"))
        assertEquals(100L, said("Tue, 14 Nov 2023 22:15:00 GMT"))
        assertEquals(0L, said("Tue, 14 Nov 2023 22:00:00 GMT"))
        assertNull(said("soon"))
    }

    @Test
    fun twoAtOnceShareOneRequest() {
        val started = CountDownLatch(1)
        val go = CountDownLatch(1)
        val k = keep { started.countDown(); go.await(5, TimeUnit.SECONDS); ok() }
        val got = arrayOfNulls<VeraStreamKeep.Answer>(2)
        val a = thread { got[0] = k.answer(film, emptyMap()) }
        assertTrue(started.await(5, TimeUnit.SECONDS))
        assertTrue(k.has(film))
        val b = thread { got[1] = k.answer(film, emptyMap()) }
        waitUntilBlocked(b)
        go.countDown()
        a.join(5_000); b.join(5_000)
        assertNotNull(got[0]); assertNotNull(got[1])
        assertEquals(1, asked.get())
    }

    @Test
    fun anAnswerAskedForBeforeAClearIsNotKeptAfterIt() {
        val started = CountDownLatch(1)
        val go = CountDownLatch(1)
        val k = keep { started.countDown(); go.await(5, TimeUnit.SECONDS); ok() }
        val a = thread { k.answer(film, emptyMap()) }
        assertTrue(started.await(5, TimeUnit.SECONDS))
        k.clear()
        go.countDown()
        a.join(5_000)
        assertFalse(k.has(film))
    }

    @Test
    fun forgettingAShowDropsItsEpisodesAndNoOtherTitle() {
        val k = keep { ok() }
        val episode = "https://addon.example/key/stream/series/tt1%3A1%3A2.json"
        val other = "https://addon.example/key/stream/series/tt10%3A1%3A2.json"
        k.answer(film, emptyMap()); k.answer(episode, emptyMap()); k.answer(other, emptyMap())
        k.forget("tt1")
        assertFalse(k.has(film)); assertFalse(k.has(episode)); assertTrue(k.has(other))
    }

    @Test
    fun anAnswerOnItsWayWhenItsTitleIsForgottenIsNotKept() {
        val started = CountDownLatch(2)
        val go = CountDownLatch(1)
        val other = "https://addon.example/key/stream/movie/tt2.json"
        val k = keep { started.countDown(); go.await(5, TimeUnit.SECONDS); ok() }
        val a = thread { k.answer(film, emptyMap()) }
        val b = thread { k.answer(other, emptyMap()) }
        assertTrue(started.await(5, TimeUnit.SECONDS))
        k.forget("tt1")
        assertFalse(k.has(film))
        go.countDown()
        a.join(5_000); b.join(5_000)
        assertFalse(k.has(film))
        assertTrue(k.has(other))
    }

    @Test
    fun aSlowOldAnswerDoesNotReplaceTheOneAskedForAnew() {
        val started = CountDownLatch(1)
        val go = CountDownLatch(1)
        val old = """{"streams":[{"url":"https://x.example/old"}]}"""
        val k = keep {
            if (asked.get() == 1) { started.countDown(); go.await(5, TimeUnit.SECONDS); ok(old) } else ok()
        }
        val a = thread { k.answer(film, emptyMap()) }
        assertTrue(started.await(5, TimeUnit.SECONDS))
        k.answer(film, mapOf("Cache-Control" to "no-cache"))
        go.countDown()
        a.join(5_000)
        assertEquals(listed, String(k.answer(film, emptyMap())!!.body))
        assertEquals(2, asked.get())
    }

    @Test
    fun theLeastRecentlyUsedGoesWhenItIsFull() {
        val k = keep(maxBytes = listed.length * 2L) { ok() }
        fun url(n: Int) = "https://addon.example/stream/movie/tt$n.json"
        k.answer(url(1), emptyMap()); k.answer(url(2), emptyMap())
        k.answer(url(1), emptyMap())
        k.answer(url(3), emptyMap())
        assertTrue(k.has(url(1))); assertFalse(k.has(url(2))); assertTrue(k.has(url(3)))
    }

    @Test
    fun aBodyPastTheCapIsThePages() {
        assertNull(keep { ok("x".repeat(VeraStreamKeep.MAX_BODY.toInt() + 1)) }.answer(film, emptyMap()))
    }

    @Test
    fun oneAddressHoweverItsColonsAreWritten() {
        val k = keep { ok() }
        k.answer("https://addon.example/stream/series/tt1:1:2.json", emptyMap())
        assertTrue(k.has("https://addon.example/stream/series/tt1%3A1%3A2.json"))
    }

    @Test
    fun onlyAnAddonsStreamListIsTaken() {
        for (u in listOf(
            "https://addon.example/meta/movie/tt1.json", "http://127.0.0.1:11470/stream/movie/tt1.json",
            "https://addon.example/stream/movie/tt1", "https://addon.example/a/stream/b/movie/tt1.json", "nonsense/stream/",
        )) assertNull(u, VeraStreamKeep.streamAddress(u))
        assertNotNull(VeraStreamKeep.streamAddress(film))
    }

    @Test
    fun whatDescribedThePackedBodyAndCookiesAreDropped() {
        val a = keep { ok(listed, "Set-Cookie" to "a=b", "Content-Length" to "9", "Access-Control-Allow-Origin" to "*") }.answer(film, emptyMap())!!
        assertEquals(setOf("access-control-allow-origin"), a.headers.keys.map { it.lowercase() }.toSet())
    }

    @Test
    fun preloadingFollowsTheNetworkAndBatterySaver() {
        assertEquals(VeraPreload.Full, VeraPreload.of(metered = false, saver = false))
        assertEquals(VeraPreload.Light, VeraPreload.of(metered = true, saver = false))
        assertEquals(VeraPreload.Off, VeraPreload.of(metered = false, saver = true))
        assertEquals(VeraPreload.Off, VeraPreload.of(metered = true, saver = true))
    }

    @Test
    fun aSearchAheadAsksOnlyTheAddonsThatHaveStreamsForTheTitle() {
        fun addon(host: String, resource: String, prefix: String) = AddonDescriptor(
            transportUrl = "https://$host/manifest.json", id = host, name = host, types = listOf("movie", "series"),
            idPrefixes = listOf(prefix), resources = listOf(AddonResource(resource, null, null)), catalogs = emptyList(),
        )
        val list = listOf(addon("a.example", "stream", "tt"), addon("b.example", "meta", "tt"), addon("c.example", "stream", "kitsu"), addon("a.example", "stream", "tt"))
        val urls = streamUrls(list, "series", "tt1:1:2")
        assertEquals(1, urls.size)
        assertEquals("https://a.example/stream/series/tt1:1:2.json", VeraStreamKeep.keyOf(VeraStreamKeep.streamAddress(urls[0])!!))
        assertTrue(streamUrls(list, "channel", "tt1").isEmpty())
    }

    private fun waitUntilBlocked(t: Thread) {
        val end = System.nanoTime() + 5_000_000_000L
        while (t.state != Thread.State.TIMED_WAITING && System.nanoTime() < end) Thread.sleep(5)
        assertEquals(Thread.State.TIMED_WAITING, t.state)
    }

    @Test
    fun anEarlySearchIsAskedOnceAndItsAnswerIsUsedByThePage() {
        val k = keep { ok() }
        assertTrue(k.mayAhead(film))
        k.answer(film, emptyMap(), ahead = true)
        assertFalse(k.mayAhead(film))
        k.answer(film, emptyMap())
        assertEquals(1, asked.get())
    }

    @Test
    fun anEmptyEarlySearchIsNotRepeatedButThePageMayAsk() {
        val k = keep { ok("""{"streams":[]}""") }
        assertTrue(k.mayAhead(film))
        k.answer(film, emptyMap(), ahead = true)
        assertFalse(k.mayAhead(film))
        assertNotNull(k.answer(film, emptyMap()))
        assertEquals(2, asked.get())
    }

    @Test
    fun tooManyRequestsStopsEarlySearchesToThatServerOnly() {
        val k = keep { Triple(429, "", mapOf("Retry-After" to "1200")) }
        assertEquals(429, k.answer(film, emptyMap())!!.code)
        val next = "https://addon.example/key/stream/movie/tt2.json"
        now += 1_199_000L
        assertFalse(k.mayAhead(next))
        assertTrue(k.mayAhead("https://other.example/stream/movie/tt2.json"))
        // (clearing the answers doesn't make the server forget)
        k.clear()
        assertFalse(k.mayAhead(next))
        now += 1_000L
        assertTrue(k.mayAhead(next))
    }
}
