package com.notdxbi.dxbi.tv.diagnostics

import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import org.junit.rules.TemporaryFolder

/**
 * The safety rules of the iPhone's requests, one by one (vera/proofs/EngineHttpSpec.lean). Android's own tests of them run here
 * too (VeraCoreNetTest), but over loopback: nothing there has https, so what leads away from it is only here.
 */
class HttpRulesTest {
    private val sites = HashMap<String, WireAnswer>()
    private val asked = CopyOnWriteArrayList<WireAsk>()
    private val web = OkHttpClient(object : VeraWire {
        override fun send(ask: WireAsk, done: (WireAnswer) -> Unit): Call {
            asked.add(ask)
            done(sites[ask.url] ?: WireAnswer(404, "{}"))
            return object : Call { override fun cancel() {} }
        }
    }, keeps = true)
    private val folder = TemporaryFolder().root

    @BeforeTest fun fresh() = VeraHttp.initApiCacheDir(folder)
    @AfterTest fun clean() = VeraHttp.evictApiCache()

    private fun leads(from: String, to: String, code: Int = 302) { sites[from] = WireAnswer(code, "", location = to) }
    private fun urls() = asked.toList().map { it.url }
    private fun get(url: String, headers: Map<String, String> = emptyMap(), keep: Int = 0, maxBytes: Long = 1000) =
        VeraHttp.getCached(url, VeraHttp.VeraCachePolicy(keep), headers, maxBytes = maxBytes, clientOverride = web)

    @Test
    fun aSecureAddressNeverLeadsToOneThatIsnt() {
        for (code in listOf(301, 302, 303, 307, 308)) {
            leads("https://a.example/", "http://a.example/", code)
            assertNull(get("https://a.example/", mapOf("Authorization" to "k")))
            assertNull(VeraHttp.postJson("https://a.example/", "{}", clientOverride = web)?.takeIf { it.code == 200 })
            assertEquals(false, VeraHttp.headOrRangeProbe("https://a.example/", clientOverride = web))
        }
        // (nor on a later stop, or after one that was secure again)
        leads("http://b.example/", "https://b.example/")
        leads("https://b.example/", "http://c.example/")
        assertNull(get("http://b.example/"))
        assertTrue(urls().none { it == "http://a.example/" || it == "http://c.example/" })
    }

    @Test
    fun onlyTheWebIsLedTo() {
        for (to in listOf("file:///etc/hosts", "ftp://a.example/", "javascript:0", "", "  ")) {
            leads("https://a.example/", to)
            assertNull(get("https://a.example/"), to)
        }
        assertNull(get("file:///etc/hosts"))
        assertEquals(setOf("https://a.example/"), urls().toSet())
    }

    @Test
    fun headersStayWithTheirSite() {
        val key = mapOf("Authorization" to "k", "X-Api-Key" to "k")
        leads("https://a.example/1", "/2")
        leads("https://a.example/2", "https://a.example:8443/3")
        leads("https://a.example:8443/3", "https://b.example/4")
        leads("https://b.example/4", "https://sub.a.example/5")
        sites["https://sub.a.example/5"] = WireAnswer(200, "{}")
        assertEquals("https://sub.a.example/5", get("https://a.example/1", key)?.finalUrl)
        assertEquals(listOf(2, 2, 0, 0, 0), asked.toList().map { it.headers.size })
        asked.clear()
        leads("https://a.example/post", "https://b.example/post", 307)
        VeraHttp.postJson("https://a.example/post", "{}", key, clientOverride = web)
        assertEquals(listOf(2, 0), asked.toList().map { it.headers.size })
    }

    @Test
    fun aHeaderCantStartAnother() {
        sites["https://a.example/"] = WireAnswer(200, "{}")
        get("https://a.example/", mapOf("X-A" to "1\r\nX-B: 2", "X-C\n" to "3\n", "X-D" to "4\nX-E: 5", "" to "6", "X-F" to "7"))
        assertEquals(mapOf("X-F" to "7"), asked.single().headers.filterKeys { it != "X-C" })
        assertTrue(asked.single().headers.all { (k, v) -> (k + v).none { it == '\r' || it == '\n' } })
    }

    @Test
    fun aRoundOfRedirectsEnds() {
        leads("https://a.example/", "https://b.example/")
        leads("https://b.example/", "https://a.example/")
        assertNull(get("https://a.example/"))
        assertEquals(6, asked.size)
    }

    @Test
    fun aPostGoesOnOnlyWhereItsAskedAgain() {
        leads("https://a.example/", "https://a.example/b", 302)
        assertEquals(302, VeraHttp.postJson("https://a.example/", "{}", clientOverride = web)?.code)
        assertEquals(1, asked.size)
        leads("https://a.example/", "https://a.example/b", 308)
        sites["https://a.example/b"] = WireAnswer(200, "{}")
        assertEquals(200, VeraHttp.postJson("https://a.example/", """{"a":1}""", clientOverride = web)?.code)
        assertEquals("""{"a":1}""", asked.last().post)
    }

    @Test
    fun anAnswerHasALimit() {
        sites["https://a.example/"] = WireAnswer(0, "", failed = VeraHttp.TOO_LARGE)
        assertFailsWith<IOException> { get("https://a.example/") }
        assertFailsWith<IOException> { VeraHttp.postJson("https://a.example/", "{}", clientOverride = web) }
        assertEquals(1000L, asked.first().maxBytes)
        // (whatever the app's side lets through)
        sites["https://a.example/"] = WireAnswer(200, "a".repeat(1001))
        val e = assertFailsWith<IOException> { get("https://a.example/") }
        assertFalse(e.message.orEmpty().contains("example"))
        sites["https://a.example/"] = WireAnswer(200, "a".repeat(1000))
        assertEquals(1000, get("https://a.example/")?.body?.length)
        // (in bytes, not letters)
        sites["https://a.example/"] = WireAnswer(200, "é".repeat(501))
        assertFailsWith<IOException> { get("https://a.example/") }
    }

    @Test
    fun whatCouldHoldAKeyIsNeverKept() {
        fun keeps(url: String, headers: Map<String, String> = emptyMap(), cacheControl: String? = null, code: Int = 200): Boolean {
            asked.clear()
            sites[url] = WireAnswer(code, "{}", cacheControl = cacheControl)
            repeat(2) { get(url, headers, keep = 3600) }
            return asked.size == 1
        }
        assertTrue(keeps("https://addon.example/catalog/movie/top.json"))
        assertTrue(keeps("https://site.example/films?page=1"))
        assertFalse(keeps("https://addon.example/settings-with-a-key/catalog/movie/top.json"))
        assertFalse(keeps("https://addon.example/a/b/meta/movie/tt1.json"))
        assertFalse(keeps("https://addon.example/manifest.json?token=1"))
        assertFalse(keeps("https://addon.example/k/manifest.json"))
        assertFalse(keeps("https://site.example/films?API_KEY=1"))
        assertFalse(keeps("https://site.example/a", mapOf("authorization" to "k")))
        assertFalse(keeps("https://site.example/b", cacheControl = "private, max-age=60"))
        assertFalse(keeps("https://site.example/c", cacheControl = "No-Store"))
        assertFalse(keeps("https://site.example/d", code = 404))
        // (nor under the public address that led to one with settings in it)
        leads("https://addon.example/meta/movie/tt2.json", "https://addon.example/k/meta/movie/tt2.json")
        assertFalse(keeps("https://addon.example/k/meta/movie/tt2.json"))
        repeat(2) { get("https://addon.example/meta/movie/tt2.json", keep = 3600) }
        assertEquals(6, asked.size)
        // (nor under the plain address one with settings led to; and a copy that's there isn't its answer)
        val made = "https://made.example/lists/1.json"
        leads("https://addon.example/k/catalog/movie/mine.json", made)
        asked.clear()
        VeraHttp.evictApiCache()
        sites[made] = WireAnswer(200, "{}")
        repeat(2) { get("https://addon.example/k/catalog/movie/mine.json", keep = 3600) }
        assertEquals(4, asked.size)
        get(made, keep = 3600)
        assertEquals(5, asked.size)
        get("https://addon.example/k/catalog/movie/mine.json", keep = 3600)
        assertEquals(7, asked.size)
        // (not when it fails either, and not with the private one in the middle)
        leads("https://site.example/start", "https://addon.example/k/catalog/movie/mine.json")
        val old = VeraHttp.VeraCachePolicy(0, 3600)
        VeraHttp.evictApiCache()
        sites[made] = WireAnswer(200, "{}")
        VeraHttp.getCached(made, VeraHttp.VeraCachePolicy(1, 3600), clientOverride = web)
        sites[made] = WireAnswer(503, "")
        assertEquals(true, VeraHttp.getCached(made, old, clientOverride = web, forceNetwork = true, staleOnForcedError = true)?.stale)
        assertEquals(503, VeraHttp.getCached("https://site.example/start", old, clientOverride = web, forceNetwork = true, staleOnForcedError = true)?.code)
        assertTrue(folder.listFiles().orEmpty().filter { it.isFile }.none { f -> f.readText().let { "settings-with-a-key" in it || "example" in it } })
    }

    @Test
    fun aCopyIsOldWhenTheClockWasSetBack() {
        val began = standin.JSystem.currentTimeMillis()
        var now = began
        val cache = VeraHttpCache(folder, 1_000_000) { now }
        val url = "https://site.example/a".toHttpUrl()
        cache.put(url, "{}", VeraHttp.VeraCachePolicy(60, 60))
        assertEquals("{}", cache.fresh(url, 100)?.body)
        assertNull(cache.fresh(url, 1))
        val letters = "https://site.example/e".toHttpUrl()
        cache.put(letters, "é".repeat(60), VeraHttp.VeraCachePolicy(60))
        assertNull(cache.fresh(letters, 100))
        assertEquals(60, cache.fresh(letters, 120)?.body?.length)
        now += 61_000
        assertNull(cache.fresh(url, 100))
        assertEquals(true, cache.stale(listOf(url), 60, 100)?.stale)
        now = began - 1000
        assertNull(cache.fresh(url, 100))
        assertNull(cache.stale(listOf(url), 60, 100))
    }

    @Test
    fun theCopiesHaveALimitToo() {
        val cache = VeraHttpCache(folder, 10_000)
        for (n in 0 until 40) cache.put("https://site.example/$n".toHttpUrl(), "a".repeat(1000), VeraHttp.VeraCachePolicy(60))
        assertTrue(folder.listFiles().orEmpty().filter { it.isFile }.sumOf { it.length() } <= 10_000 + 1_300)
        assertEquals(1000, cache.fresh("https://site.example/39".toHttpUrl(), 2000)?.body?.length)
        cache.put("https://site.example/big".toHttpUrl(), "a".repeat(5000), VeraHttp.VeraCachePolicy(60))
        assertNull(cache.fresh("https://site.example/big".toHttpUrl(), 9000))
    }
}
