package com.notdxbi.dxbi.tv

import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.text.Normalizer
import java.util.IdentityHashMap
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What the shared files count on from Java, OkHttp and org.json. It runs twice: here on the real ones, and on the iPhone's
 * build (tv/engine-ios) on the ones written for it. So a difference between the two fails one of them.
 */
class EngineStandInsTest {
    private fun url(s: String) = s.toHttpUrlOrNull()?.toString()

    @Test
    fun `web addresses read and written`() {
        assertEquals("https://example.com/", url("https://example.com"))
        assertEquals("https://example.com/a/b?c=d&e", url(" https://EXAMPLE.com:443/a/b?c=d&e\n"))
        assertEquals("http://example.com:8080/", url("HTTP://example.com:8080"))
        assertEquals("https://example.com/a%20b/%C3%A9?q=x%20y#f g", url("https://example.com/a b/é?q=x y#f g"))
        assertEquals("https://example.com/100%/%7Bx%7D", url("https://example.com/100%/{x}"))
        assertEquals("https://example.com/a+b?c+d=%27", url("https://example.com/a+b?c+d='"))
        assertEquals("https://example.com/b/", url("https://example.com/a/../b/./"))
        assertEquals("https://example.com/", url("https://example.com/../.."))
        assertEquals("https://example.com/a/", url("https://example.com/a/b/.."))
        assertEquals("https://example.com/a/", url("https://example.com/a/b/%2e%2E"))
        assertEquals("https://example.com/a//b", url("https://example.com/a//b"))
        assertEquals("https://example.com/a/b", url("https:\\\\example.com\\a\\b"))
        assertEquals("https://example.com/", url("https:example.com"))
        assertEquals("https://example.com/?", url("https://example.com?"))
    }

    @Test
    fun `which site an address goes to`() {
        fun host(s: String) = s.toHttpUrlOrNull()?.host
        assertEquals("bad.example", host("https://good.example@bad.example/"))
        assertEquals("bad.example", host("https://good.example:443@bad.example/"))
        assertEquals("bad.example", host("https://a@good.example:x@bad.example/"))
        assertEquals("good.example", host("https://good.example\\@bad.example/"))
        assertEquals("good.example", host("https://good.example/@bad.example"))
        assertEquals("good.example", host("https://good.example?@bad.example"))
        assertEquals("good.example", host("https://good.example#@bad.example"))
        assertEquals("good.example", host("https://g%6Fod.example/"))
        assertEquals("xn--mnchen-3ya.example", host("https://München.example/"))
        assertEquals("xn--fsqu00a.xn--0zwm56d", host("https://例子.测试/"))
        assertEquals("example.com", host("https://ｅｘａｍｐｌｅ.com/"))
        assertEquals("::1", host("http://[0:0:0:0:0:0:0:1]/"))
        assertEquals("2001:db8::1:0:0:1", host("http://[2001:0db8:0:0:1:0:0:1]/"))
        assertEquals("192.168.0.1", host("http://[::ffff:192.168.0.1]/"))
        assertEquals("192.168.0.1", host("http://[::ffff:c0a8:1]/"))
        assertEquals("http://[::1]:81/", url("http://[::1]:81"))
    }

    @Test
    fun `a name and password in an address`() {
        val u = "https://us%40er:p:w@example.com/x".toHttpUrlOrNull()!!
        assertEquals("us@er", u.username)
        assertEquals("p:w", u.password)
        assertEquals("https://us%40er:p%3Aw@example.com/x", u.toString())
        assertEquals("", "https://example.com/x".toHttpUrlOrNull()!!.username)
    }

    @Test
    fun `not a web address`() {
        for (s in listOf(
            "", "example.com", "ftp://example.com", "javascript:alert(1)", "https://", "https:///?x", "https://exa mple.com/", "https://example.com:0/", "https://example.com:65536/",
            "https://example.com:x/", "https://a%2Fb.example/", "http://[::1/", "http://[1:2]/", "http://[::1::]/", "http://[::12345]/", "https://<x>%23.example/",
        )) assertNull(s, url(s))
    }

    @Test
    fun `an address built from another`() {
        val u = "https://example.com/key=a%7Cb/manifest.json?x=1#f".toHttpUrlOrNull()!!
        assertEquals("/key=a%7Cb/manifest.json", u.encodedPath)
        assertEquals(listOf("key=a|b", "manifest.json"), u.pathSegments)
        assertEquals("x=1", u.query)
        assertEquals("1", u.queryParameter("x"))
        assertNull(u.queryParameter("y"))
        assertEquals(
            "https://example.com/a/b%20c%2Fd%3F?x=1&n%26=v%20%2B%3D%27é".replace("é", "%C3%A9"),
            u.newBuilder().encodedPath("/a/").addPathSegment("b c/d?").addQueryParameter("n&", "v +='é").fragment(null).build().toString(),
        )
        assertEquals("https://example.com/a?b", "https://example.com/a".toHttpUrlOrNull()!!.newBuilder().addQueryParameter("b", null).build().toString())
        assertEquals("a b", "https://example.com/?q=a+b".toHttpUrlOrNull()!!.queryParameter("q"))
        assertEquals(listOf("a", "B c", "d"), "https://example.com/?a=1&B+c=2&d&a=3".toHttpUrlOrNull()!!.queryParameterNames.toList())
        assertEquals(listOf(4, 1, 0), listOf("?a=1&B+c=2&d&a=3", "?", "").map { ("https://example.com/$it").toHttpUrlOrNull()!!.querySize })
        assertEquals("a b", "https://example.com/?q=a%20b".toHttpUrlOrNull()!!.queryParameter("q"))
        assertTrue("https://example.com/".toHttpUrlOrNull() == "https://EXAMPLE.com".toHttpUrlOrNull())
        assertEquals(443, u.port)
        assertTrue(u.isHttps)
    }

    @Test
    fun aRedirectLeadsWhereOkHttpSaysItDoes() {
        val from = "https://u:p@one.example:8443/a/b;c/d?q=1#f".toHttpUrlOrNull()!!
        fun to(link: String) = from.resolve(link)?.toString()
        val site = "https://u:p@one.example:8443"
        assertEquals("https://two.example/x?y", to("https://two.example/x?y"))
        assertEquals("http://two.example/", to("HTTP://two.example"))
        assertEquals("https://two.example/x", to("//two.example/x"))
        assertEquals("https://two.example/x", to("\\\\two.example/x"))
        assertEquals("$site/x/y", to("/x/y"))
        assertEquals("$site/a/b;c/x", to("x"))
        assertEquals("$site/a/x/", to("../x/"))
        assertEquals("$site/x", to("../../../../x"))
        assertEquals("$site/a/b;c/d?z=2", to("?z=2"))
        assertEquals("$site/a/b;c/d?q=1#g", to("#g"))
        assertEquals("$site/a/b;c/d?q=1", to(""))
        assertEquals("$site/a/b;c/x", to("https:x"))
        assertEquals("$site/x%20y?a%20b", to(" /x y?a b "))
        assertEquals("http://x/", to("http:x"))
        assertEquals(null, to("ftp://two.example/x"))
        assertEquals(null, to("javascript:alert(1)"))
        assertEquals(null, to("file:///etc/passwd"))
        assertEquals("$site/a/b;c/1x:y", to("1x:y"))
        assertEquals(null, to("https://"))
    }

    @Test
    fun `json read`() {
        val o = JSONObject("""{"a":1,"b":2.5,"c":"3","d":null,"e":true,"f":[1,"x",null,{"g":[]}],"h":"\u00e9\n\"\\\/","i":12345678901,"j":-0.5e2,"k":"false","l":{}}""")
        assertEquals(1, o.optInt("a"))
        assertEquals(2, o.optInt("b"))
        assertEquals(3, o.optInt("c"))
        assertEquals(7, o.optInt("missing", 7))
        assertEquals(2.5, o.optDouble("b"), 0.0)
        assertTrue(o.optDouble("missing").isNaN())
        assertEquals("1", o.optString("a"))
        assertEquals("2.5", o.optString("b"))
        assertEquals("", o.optString("missing"))
        assertTrue(o.isNull("d") && o.has("d") && o.isNull("missing") && !o.has("missing"))
        assertTrue(o.optBoolean("e"))
        assertFalse(o.optBoolean("k", true))
        assertTrue(o.optBoolean("missing", true))
        assertEquals("é\n\"\\/", o.getString("h"))
        assertEquals(12345678901L, o.optLong("i"))
        assertEquals(-50.0, o.getDouble("j"), 0.0)
        val f = o.getJSONArray("f")
        assertEquals(4, f.length())
        assertTrue(f.isNull(2) && f.isNull(9))
        assertNull(f.optJSONObject(0))
        assertEquals(0, f.getJSONObject(3).getJSONArray("g").length())
        assertNull(o.optJSONObject("f"))
        assertNull(o.opt("missing"))
        assertTrue(o.opt("a") is Int && o.opt("i") is Long && o.opt("d") === JSONObject.NULL)
    }

    @Test
    fun `json written reads back the same`() {
        val o = JSONObject().put("a", "x\"\\\n\u0001é\uD83D\uDE00").put("b", JSONArray(listOf(1, 2.5, true, null, listOf("y"), mapOf("z" to 1)))).put("c", JSONObject.NULL).put("n", 5L)
        o.put("gone", 1).put("gone", null as Any?)
        val back = JSONObject(o.toString())
        assertEquals("x\"\\\n\u0001é\uD83D\uDE00", back.getString("a"))
        assertEquals(setOf("a", "b", "c", "n"), back.keys().asSequence().toSet())
        assertEquals(2.5, back.getJSONArray("b").getDouble(1), 0.0)
        assertTrue(back.getJSONArray("b").isNull(3))
        assertEquals("y", back.getJSONArray("b").getJSONArray(4).getString(0))
        assertEquals(1, back.getJSONArray("b").getJSONObject(5).getInt("z"))
        assertTrue(back.isNull("c"))
        assertEquals("[5,\"a\"]", JSONArray().put(5.0).put("a").toString().replace("5.0", "5"))
    }

    @Test
    fun `not json`() {
        for (s in listOf("", "<html>", "[1]", "{\"a\":1", "{\"a\"", "null")) assertTrue(s, runCatching { JSONObject(s) }.exceptionOrNull() is JSONException)
        assertTrue(runCatching { JSONObject().put("a", Double.NaN) }.exceptionOrNull() is JSONException)
        assertTrue(runCatching { JSONObject("{\"a\":{}}").getInt("a") }.exceptionOrNull() is JSONException)
        assertTrue(runCatching { JSONObject().get("a") }.exceptionOrNull() is JSONException)
    }

    @Test
    fun `letters taken apart and put together`() {
        fun nfd(s: String) = Normalizer.normalize(s, Normalizer.Form.NFD)
        assertEquals("e\u0301", nfd("é"))
        assertEquals("s\u0323\u0307", nfd("ṩ"))
        assertEquals("s\u0323\u0307", nfd("s\u0307\u0323"))
        assertEquals("か\u3099", nfd("が"))
        assertEquals("\u1112\u1161\u11AB", nfd("한"))
        assertEquals("ﬁ①", nfd("ﬁ①"))
        assertEquals("fi1 2", Normalizer.normalize("ﬁ①\u00a0²", Normalizer.Form.NFKD))
        assertEquals("アニメ", Normalizer.normalize("ｱﾆﾒ", Normalizer.Form.NFKD))
        assertEquals("éa", Normalizer.normalize("e\u0301ａ", Normalizer.Form.NFKC))
        assertEquals("Đorđe Łódź", Normalizer.normalize("Đorđe Łódź", Normalizer.Form.NFKC))
        assertEquals("Amelie", nfd("Amélie").replace(Regex("\\p{M}+"), ""))
    }

    @Test
    fun `numbers written`() {
        fun f(form: String, vararg a: Any) = String.format(Locale.US, form, *a)
        assertEquals("7.5", f("%.1f", 7.45001))
        assertEquals("7.5", f("%.1f", 7.45))
        assertEquals("0.1", f("%.1f", 0.05))
        assertEquals("10.0", f("%.1f", 9.96))
        assertEquals("0", f("%.0f", 0.4))
        assertEquals("-1.50", f("%.2f", -1.5))
        assertEquals("123456789.00", f("%.2f", 1.23456789e8))
        assertEquals("0.0000", f("%.4f", 1.0e-7))
        assertEquals("2026-01-05", f("%04d-%02d-%02d", 2026, 1, 5))
        assertEquals("72% of a", f("%d%% of %s", 72L, "a"))
        assertEquals(3L, Math.round(2.5))
        assertEquals(-2L, Math.round(-2.5))
    }

    @Test
    fun `sha-256`() {
        fun sha(s: String) = MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8)).joinToString("") { ((it.toInt() and 0xFF) + 0x100).toString(16).drop(1) }
        assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", sha(""))
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sha("abc"))
        assertEquals("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", sha("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))
        // (one short of a block, a block, and one more)
        assertEquals("9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318", sha("a".repeat(55)))
        assertEquals("b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a", sha("a".repeat(56)))
        assertEquals("ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb", sha("a".repeat(64)))
    }

    @Test
    fun `the oldest is dropped`() {
        class Kept(byUse: Boolean) : LinkedHashMap<String, Int>(4, 0.75f, byUse) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Int>?) = size > 2
        }
        val byUse = Kept(true)
        byUse["a"] = 1; byUse["b"] = 2
        assertEquals(1, byUse["a"])
        byUse["c"] = 3
        assertEquals(listOf("a", "c"), byUse.keys.toList())
        byUse["a"] = 4
        assertEquals(listOf("c", "a"), byUse.keys.toList())
        val byAge = Kept(false)
        byAge["a"] = 1; byAge["b"] = 2; byAge["a"] = 3
        assertEquals(listOf("a", "b"), byAge.keys.toList())
        byAge["c"] = 4
        assertEquals(listOf("b", "c"), byAge.keys.toList())
    }

    @Test
    fun `maps shared by threads`() {
        val m = ConcurrentHashMap<String, Int>()
        assertNull(m.putIfAbsent("a", 1))
        assertEquals(1, m.putIfAbsent("a", 2))
        assertEquals(1, m.computeIfAbsent("a") { 3 })
        m["b"] = 2
        for (k in m.keys) m.remove(k)
        assertTrue(m.isEmpty())
        m["a"] = 1; m["b"] = 2
        m.keys.removeAll { it == "a" }
        assertEquals(setOf("b"), m.keys.toSet())
        assertFalse(m.remove("b", 9))
        assertTrue(m.remove("b", 2))
        val set = ConcurrentHashMap.newKeySet<String>()
        assertTrue(set.add("x") && !set.add("x"))
        for (x in set) set.add(x + "y")
        assertTrue("xy" in set)
    }

    @Test
    fun `the same object rather than an equal one`() {
        val a = listOf(1)
        val b = List(1) { 1 }
        val m = IdentityHashMap<List<Int>, String>()
        m[a] = "a"
        assertNull(m[b])
        assertEquals("a", m[a])
    }

    @Test
    fun `percents written and read`() {
        assertEquals("a+b%2F%C3%A9%7E*-._%F0%9F%98%80", URLEncoder.encode("a b/é~*-._\uD83D\uDE00", "UTF-8"))
        assertEquals("a b/é", URLDecoder.decode("a+b%2F%C3%A9", "UTF-8"))
        assertTrue(runCatching { URLDecoder.decode("100%", "UTF-8") }.isFailure)
        assertTrue(runCatching { URLDecoder.decode("%zz", "UTF-8") }.isFailure)
    }
}
