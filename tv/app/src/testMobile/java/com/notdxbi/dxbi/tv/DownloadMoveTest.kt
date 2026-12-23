package com.notdxbi.dxbi.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

/** Moving the downloads never costs the viewer any: not the ones moved, nor any that were there before */
class DownloadMoveTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private lateinit var from: File
    private lateinit var to: File
    private val plenty = 10_000_000_000L

    private fun put(folder: File, path: String, text: String) = File(folder, path).run { parentFile!!.mkdirs(); writeText(text) }

    /** Every file under [folder], by path */
    private fun held(folder: File) = folder.walkTopDown().filter { it.isFile }.associate { it.relativeTo(folder).path to it.readText() }

    private fun move(free: Long = plenty, progress: (Float) -> Unit = {}, switch: () -> Boolean = { true }) =
        DownloadMove.copy(from, to, free, progress, switch)

    @Before
    fun setUp() {
        from = File(tmp.newFolder("phone"), "downloads")
        to = File(tmp.newFolder("card"), "downloads")
        put(from, "a1.uid", "")
        put(from, "0/film.exo", "film")
        put(from, "1/episode.exo", "episode")
    }

    private fun alone() = assertEquals(emptyList<String>(), to.parentFile!!.list()!!.filter { it != "downloads" })

    @Test
    fun `everything is there before the place is switched, and the originals go after`() {
        val before = held(from)
        var last = 0f
        move(progress = { last = it }) {
            assertEquals(before, held(to))
            assertEquals(before, held(from))
            true
        }
        assertEquals(1f, last, 0f)
        DownloadMove.discard(from)
        assertEquals(before, held(to))
        assertEquals(emptyList<String>(), from.parentFile!!.list()!!.toList())
        alone()
    }

    @Test
    fun `other downloads there are neither merged nor replaced`() {
        put(to, "b2.uid", "")
        put(to, "0/other.exo", "other")
        val there = held(to)
        val here = held(from)
        assertTrue(DownloadMove.holdsOthers(from, to))
        assertThrows(DownloadMove.Problem::class.java) { move { error("switched") } }
        assertEquals(there, held(to))
        assertEquals(here, held(from))
        alone()
    }

    @Test
    fun `too little room is said before anything there is touched`() {
        put(to, "b2.uid", "")
        val problem = assertThrows(DownloadMove.Problem::class.java) { move(free = 1_000) { error("switched") } }
        assertTrue(problem.message!!.startsWith("Not enough space there"))
        assertEquals(setOf("b2.uid"), held(to).keys)
        alone()
    }

    @Test
    fun `unknown free space is no reason to refuse`() {
        assertEquals(DownloadMove.Plan.Copy, DownloadMove.plan(from, to, free = -1))
    }

    @Test
    fun `a copy that fails half way leaves both sides as they were`() {
        put(to, "b2.uid", "")
        val here = held(from)
        assertThrows(IOException::class.java) { move(progress = { if (it > 0.3f) throw IOException("card pulled out") }) { error("switched") } }
        assertEquals(here, held(from))
        assertEquals(setOf("b2.uid"), held(to).keys)
        alone()
    }

    @Test
    fun `a choice that can't be saved puts back what was there`() {
        put(to, "b2.uid", "")
        assertThrows(IOException::class.java) { move { false } }
        assertEquals(setOf("b2.uid"), held(to).keys)
        assertEquals(3, held(from).size)
        alone()
    }

    @Test
    fun `an unfinished copy of the same downloads isn't taken for others`() {
        put(to, "a1.uid", "")
        put(to, "0/film.exo", "fi")
        assertFalse(DownloadMove.holdsOthers(from, to))
        move()
        assertEquals(held(from), held(to))
        alone()
    }

    @Test
    fun `a copy cut short when Vera was closed is cleared at the next start and is no store`() {
        val copying = File(to.parentFile, "downloads.moving")
        put(copying, "a1.uid", "")
        put(copying, "0/film.exo", "fi")
        assertFalse(DownloadMove.holdsOthers(from, to))
        DownloadMove.clean(to)
        assertEquals(emptyList<String>(), to.parentFile!!.list()!!.toList())
        assertEquals(3, held(from).size)
    }

    @Test
    fun `closed between the two renames, what was there is back at the next start`() {
        put(File(to.parentFile, "downloads.moved"), "b2.uid", "")
        put(File(to.parentFile, "downloads.moving"), "a1.uid", "")
        DownloadMove.clean(to)
        assertEquals(setOf("b2.uid"), held(to).keys)
        alone()
    }

    @Test
    fun `originals half deleted when Vera was closed are cleared, the store itself never`() {
        put(File(from.parentFile, "downloads.moved"), "a1.uid", "")
        DownloadMove.clean(from)
        assertEquals(listOf("downloads"), from.parentFile!!.list()!!.toList())
        assertEquals(3, held(from).size)
    }
}
