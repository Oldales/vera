package com.notdxbi.dxbi.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes

class VeraOpTimesTest {
    @Test
    fun addsUpByNameAndDrainsOnce() {
        VeraOpTimes.reset()
        VeraOpTimes.add("Home rows", 100)
        VeraOpTimes.add("Home rows", 300, failed = true)
        VeraOpTimes.add("Home rows", -1)
        VeraOpTimes.note("failed", "title details", 5)
        VeraOpTimes.note("failed", "title details", 6)
        val batch = VeraOpTimes.next()!!
        assertEquals(1, batch.list.length())
        val row = batch.list.getJSONObject(0)
        assertEquals("Home rows", row.getString("operation"))
        assertEquals(2, row.getInt("samples"))
        assertEquals(400L, row.getLong("totalMs"))
        assertEquals(300L, row.getLong("longestMs"))
        assertEquals(1, row.getInt("failures"))
        assertEquals(1, batch.notes.length())
        // (not taken yet: the same one again, what comes meanwhile waits for the next)
        VeraOpTimes.add("Home rows", 7)
        assertEquals(batch.id, VeraOpTimes.next()!!.id)
        VeraOpTimes.taken(batch)
        assertEquals(7L, VeraOpTimes.next()!!.list.getJSONObject(0).getLong("totalMs"))
        VeraOpTimes.taken(VeraOpTimes.next()!!)
        assertNull(VeraOpTimes.next())
    }

    @Test
    fun theFirstAccountClaimsTheStartAndAnotherStartsAfresh() {
        VeraOpTimes.reset()
        var now = 10_000L
        VeraOpTimes.clock = { now }
        VeraOpTimes.add("engine start", 900)
        VeraOpTimes.belongsTo("a")
        VeraOpTimes.belongsTo("a")
        val forA = VeraOpTimes.next()!!
        assertEquals("a", forA.owner)
        assertEquals(1, forA.list.length())
        now = 20_000
        VeraOpTimes.belongsTo("b")
        // (begun under "a")
        now = 20_500
        VeraOpTimes.add("Home rows", 1_000)
        VeraOpTimes.note("failed", "Home rows", 1_000)
        assertNull(VeraOpTimes.next())
        VeraOpTimes.add("Home rows", 400)
        val forB = VeraOpTimes.next()!!
        assertEquals("b", forB.owner)
        VeraOpTimes.taken(forB)
        // (ended before it's told: begun under "a" all the same)
        VeraOpTimes.add("bridge timeout", 400, failed = true, ago = 2_000)
        VeraOpTimes.note("waiting", "phone.stats", 400, ago = 2_000)
        assertNull(VeraOpTimes.next())
        // (signed out, or the log off)
        VeraOpTimes.belongsTo("")
        now = 30_000
        VeraOpTimes.add("Home rows", 10)
        assertNull(VeraOpTimes.next())
        VeraOpTimes.clock = { System.nanoTime() / 1_000_000 }
        VeraOpTimes.reset()
    }

    @Test
    fun saysWhoseRequestsFailedAndWhy() {
        VeraOpTimes.reset()
        VeraOpTimes.add("native web request", 5, failed = true, site = "metahub", cause = "404")
        VeraOpTimes.add("native web request", 5, failed = true, site = "metahub", cause = "404")
        VeraOpTimes.add("native web request", 5, failed = false, site = "TMDB", cause = "404")
        val row = VeraOpTimes.next()!!.list.getJSONObject(0)
        assertEquals(2, row.getInt("failures"))
        val why = row.getJSONArray("why")
        assertEquals(1, why.length())
        assertEquals("metahub 404 2", why.getJSONObject(0).run { getString("site") + " " + getString("cause") + " " + getInt("count") })
        VeraOpTimes.reset()
        assertEquals("metahub", VeraOpTimes.siteOf("images.metahub.space", "native web request"))
        assertEquals("another site", VeraOpTimes.siteOf("metahub.space.evil.example", "native web request"))
        assertEquals("an addon", VeraOpTimes.siteOf("my.addon.example", "native catalog request"))
        assertEquals("timed out", VeraOpTimes.causeOf(java.net.SocketTimeoutException()))
        assertEquals("no address", VeraOpTimes.causeOf(java.net.UnknownHostException("secret.example")))
        assertEquals("no connection", VeraOpTimes.causeOf(java.net.ConnectException()))
        assertEquals("no answer", VeraOpTimes.causeOf(java.io.IOException("https://secret")))
        assertEquals("503", VeraOpTimes.causeOf(503))
    }

    @Test
    fun aTitleTheCatalogDoesntHaveIsNoFailure() {
        val catalog = "vera-catalog.vera-sync.workers.dev"
        fun miss(host: String, path: String, status: Int = 404) = VeraOpTimes.catalogMiss(host, path.split("/"), status)
        assertTrue(miss(catalog, "v1/title/tt1"))
        assertTrue(miss(catalog, "v1/neighbors/movie:550"))
        assertTrue(miss("vera-catalog-beta.vera-sync.workers.dev", "v1/franchise/tt1"))
        // (anything else it refuses, an address it doesn't have, and another site's 404 still count)
        assertFalse(miss(catalog, "v1/title/tt1", 500))
        assertFalse(miss(catalog, "v1/title/tt1", 429))
        assertFalse(miss(catalog, "v1/moods/x"))
        assertFalse(miss(catalog, "v1/title"))
        assertFalse(miss("api.tvmaze.com", "v1/title/tt1"))
    }

    @Test
    fun namesARequestByItsKindOnly() {
        fun kind(url: String) = url.substringAfter("://").split("/").let { VeraOpTimes.kindOf(it[0], it.drop(1)) }
        assertEquals("native catalog request", kind("https://a.example/key/catalog/movie/top.json"))
        assertEquals("native catalog request", kind("https://a.example/catalog/movie/top/search=x.json"))
        assertEquals("native metadata request", kind("https://a.example/meta/series/tt1.json"))
        assertEquals("native stream request", kind("https://a.example/key/stream/movie/tt1.json"))
        assertEquals("native manifest request", kind("https://a.example/key/manifest.json"))
        assertEquals("native TMDB request", kind("https://api.themoviedb.org/3/movie/5"))
        assertEquals("native web request", kind("https://a.example/other.json"))
        assertEquals("native web request", kind("https://a.example/page"))
    }
}
