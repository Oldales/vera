package com.notdxbi.dxbi.tv.phone.net

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.json.JSONArray
import org.json.JSONObject
import org.junit.rules.TemporaryFolder

/** Android's VeraDiskCache on the iPhone build's own files (java/io/File.kt) */
class DiskCacheTest {
    private val folder = TemporaryFolder().root
    private var now = 1_800_000_000_000L
    private fun cache(max: Int = 600) = VeraDiskCache(folder, max) { now }

    @Test
    fun keepsWhatItIsGivenUntilItsTime() {
        cache().put("a", JSONObject().put("x", "é"), 1_000)
        cache().put("b", JSONArray().put(1), 5_000)
        cache().put("c", "text", 5_000)
        // (another one, as after a restart)
        val again = cache()
        assertEquals("é", again.getJsonObject("a")?.getString("x"))
        assertEquals(1, again.getJsonArray("b")?.getInt(0))
        assertEquals("text", again.getString("c"))
        assertNull(again.getJsonObject("b"))
        now += 1_000
        assertNull(again.getJsonObject("a"))
        assertNotNull(cache().getString("c"))
        assertEquals(2, files().size)
    }

    @Test
    fun oneFileForAKey() {
        val c = cache()
        repeat(3) { i -> now += 10; c.put("a", "$i", 1_000L + i) }
        assertEquals("2", c.getString("a"))
        assertEquals(1, files().size)
        c.remove("a")
        assertNull(c.getString("a"))
        assertEquals(0, files().size)
    }

    @Test
    fun theOldestGoFirst() {
        val c = cache(10)
        for (i in 0 until 11) { now += 5_000; c.put("k$i", "$i", 10_000_000) }
        assertTrue(files().size <= 10)
        assertNull(c.getString("k0"))
        assertEquals("10", c.getString("k10"))
        assertEquals("10", cache(10).getString("k10"))
    }

    @Test
    fun aBrokenFileIsNoAnswer() {
        cache().put("a", "x", 1_000)
        files().single().writeText("{", standin.JCharsets.UTF_8)
        val c = cache()
        assertNull(c.getString("a"))
        assertEquals(0, files().size)
        c.put("a", "y", 1_000)
        assertEquals("y", c.getString("a"))
        c.clear()
        assertNull(c.getString("a"))
    }

    private fun files(): List<File> = folder.listFiles().orEmpty().filter { it.isFile }
}
