package com.notdxbi.dxbi.tv.tvui

import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvBox
import com.notdxbi.dxbi.tv.tvui.focus.TvDir
import com.notdxbi.dxbi.tv.tvui.focus.TvFocus
import com.notdxbi.dxbi.tv.tvui.focus.TvFocusRules
import com.notdxbi.dxbi.tv.tvui.focus.TvGroup
import com.notdxbi.dxbi.tv.tvui.focus.TvItem
import com.notdxbi.dxbi.tv.tvui.focus.TvPage
import com.notdxbi.dxbi.tv.tvui.focus.TvRowOf
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

/** Long lists: only what's near the screen is drawn, and the ring goes by the rest of them all the same (vera/proofs/TvNavSpec.lean). */
class TvListedTest {

    /** A row of a column; [drawn]: which of its controls are on the screen */
    private fun row(id: String, line: Int, names: List<String>, drawn: IntRange = IntRange.EMPTY, remembers: Boolean = true, scrolled: Int = 0) = TvGroup(
        id, TvAxis.X, names.mapIndexed { i, name -> TvItem(name, if (i in drawn) box((i - scrolled) * 256f, 136f + line * 460f) else null) },
        remembers = remembers, column = "home", line = line,
    )

    private fun row(id: String, line: Int, count: Int, drawn: IntRange = IntRange.EMPTY, remembers: Boolean = true) =
        row(id, line, List(count) { "$id-$it" }, drawn, remembers)

    private fun box(left: Float, top: Float) = TvBox(left, top, left + 232, top + 348)

    private fun grid(count: Int, columns: Int = 5, drawn: IntRange = IntRange.EMPTY, line: Int = 0) = TvGroup(
        "g", TvAxis.GRID, List(count) { TvItem("g-$it", if (it in drawn) box((it % columns) * 256f, (it / columns) * 376f) else null) },
        column = "page", line = line, columns = columns,
    )

    private fun TvPage.at(id: String) = TvFocus().moved(this, id)
    private fun TvPage.from(focus: TvFocus, dir: TvDir, start: String? = null) = TvFocusRules.move(this, focus, start, dir)
    private fun TvPage.from(id: String, dir: TvDir) = from(at(id), dir)

    private fun TvPage.held(id: String, dir: TvDir): List<String> = generateSequence(at(id)) { at -> from(at, dir)?.let { at.moved(this, it) } }.map { it.shown!! }.toList()

    @Test
    fun `an arrow held goes through a whole row, drawn or not, and back`() {
        val page = TvPage(listOf(row("r", 0, 40, drawn = 0..7)))
        val there = page.held("r-0", TvDir.RIGHT)
        assertEquals(List(40) { "r-$it" }, there)
        assertEquals(there.reversed(), page.held("r-39", TvDir.LEFT))
    }

    @Test
    fun `down goes through every row, also the ones not drawn yet`() {
        val page = TvPage(List(40) { row("r$it", it, 40) })
        assertEquals(List(40) { "r$it-0" }, page.held("r0-0", TvDir.DOWN))
        assertEquals(List(40) { "r${39 - it}-0" }, page.held("r39-0", TvDir.UP))
    }

    @Test
    fun `a row is entered where it was left, else at its nearest, else at its start`() {
        val page = TvPage(listOf(row("a", 0, 10, 0..7), row("b", 1, 10, 0..7), row("c", 2, 10, remembers = false), row("d", 3, 10, 0..7, remembers = false)))
        val left = page.at("a-4").moved(page, "b-2")
        assertEquals("a-4", page.from(left, TvDir.UP))
        // (it remembers nothing yet: its first, as the design's rows do)
        assertEquals("b-0", page.from("a-4", TvDir.DOWN))
        assertEquals("c-0", page.from("b-4", TvDir.DOWN))
        assertEquals("d-5", TvPage(listOf(page.groups[1], page.groups[3])).from("b-5", TvDir.DOWN))
    }

    @Test
    fun `an empty row isn't stopped at`() {
        val page = TvPage(listOf(row("a", 0, 3), row("b", 1, 0), row("c", 2, 3)))
        assertEquals("c-0", page.from("a-1", TvDir.DOWN))
        assertEquals("a-0", page.from("c-1", TvDir.UP))
        assertNull(page.from("c-1", TvDir.DOWN))
    }

    @Test
    fun `a grid is gone through line by line, drawn or not`() {
        val page = TvPage(listOf(grid(43)))
        assertEquals(List(9) { "g-${it * 5 + 2}" }, page.held("g-2", TvDir.DOWN))
        // (the last line is short: its last one)
        assertEquals("g-42", page.held("g-4", TvDir.DOWN).last())
        assertNull(page.from("g-41", TvDir.DOWN))
        assertEquals("g-5", page.from("g-4", TvDir.RIGHT))
        assertEquals("g-4", page.from("g-5", TvDir.LEFT))
        assertNull(page.from("g-3", TvDir.UP))
        for (count in 1..23) for (columns in 1..6) for (at in 0 until count) {
            val down = TvFocusRules.gridDown(count, columns, at)
            if (down != null) assertTrue("$count $columns $at", down in at + 1 until count && down / columns == at / columns + 1)
            else assertEquals("$count $columns $at", (count - 1) / columns, at / columns)
            TvFocusRules.gridUp(columns, at)?.let { assertEquals(at / columns - 1, it / columns) }
        }
    }

    @Test
    fun `what was taken out of a row gives the ring to the one that comes in its place`() {
        val names = List(10) { "r-$it" }
        val before = TvPage(listOf(row("r", 0, names)))
        fun without(vararg gone: String) = TvPage(listOf(row("r", 0, names - gone.toSet())))
        assertEquals("r-4", before.at("r-3").settle(before, without("r-3"), "x").shown)
        assertEquals("r-8", before.at("r-9").settle(before, without("r-9"), "x").shown)
        // (Undo: back on the one that came back)
        val gone = before.at("r-3").settle(before, without("r-3"), "x")
        assertEquals("r-3", gone.settle(without("r-3"), before, "x").shown)
    }

    @Test
    fun `a row left from the one that came in its place is come back to there`() {
        val names = List(10) { "r-$it" }
        val under = row("s", 1, 3)
        val before = TvPage(listOf(row("r", 0, names), under))
        val after = TvPage(listOf(row("r", 0, names - "r-3"), under))
        val down = before.at("r-3").settle(before, after, "x").moved(after, "s-0")
        assertEquals("r-4", after.from(down, TvDir.UP))
        // (and what was remembered and is there stays so)
        assertEquals("r-7", before.from(before.at("r-7").moved(before, "s-1"), TvDir.UP))
    }

    @Test
    fun `a row that went with its last one gives the ring to the row after it, or before`() {
        val first = row("a", 0, 3)
        val last = row("c", 2, 3)
        val before = TvPage(listOf(first, row("b", 1, 1), last))
        assertEquals("c-0", before.at("b-0").settle(before, TvPage(listOf(first, last)), "a-0").shown)
        val two = TvPage(listOf(first, row("b", 1, 1)))
        assertEquals("a-0", two.at("b-0").settle(two, TvPage(listOf(first)), "x").shown)
        // (where that row was left)
        val been = before.at("c-2").moved(before, "b-0")
        assertEquals("c-2", been.settle(before, TvPage(listOf(first, last)), "a-0").shown)
    }

    @Test
    fun `rows that arrive late leave the ring where it is`() {
        val before = TvPage(listOf(row("a", 0, 3), row("c", 1, 3)))
        val after = TvPage(listOf(row("a", 0, 3), row("b", 1, 40), row("c", 2, 5)))
        val at = before.at("c-1")
        assertEquals(at, at.settle(before, after, "a-0"))
    }

    @Test
    fun `a row's names are its own, and each there once`() {
        val of = TvRowOf("r", listOf("x", "y", "x", "z")) { it }
        assertEquals(listOf("x", "y", "z"), of.items)
        assertEquals(listOf("r-x", "r-y", "r-z"), of.names.map { it.id })
        assertEquals(of.names, of.group.items)
    }

    /** A page of rows and a grid that changes, and is drawn in part, under a remote pressed at random. */
    @Test
    fun `the ring is never lost in a long list`() {
        val random = Random(11)
        fun part(count: Int) = random.nextInt(count + 1).let { from -> from until (from + random.nextInt(8)).coerceAtMost(count) }
        fun page(): TvPage {
            val rows = (0..7).filter { random.nextInt(4) > 0 }.mapIndexed { line, r ->
                val names = (0..30).filter { random.nextInt(5) > 0 }.map { "r$r-$it" }
                row("r$r", line, names, part(names.size), remembers = random.nextBoolean())
            }
            return TvPage(rows + grid(random.nextInt(60), drawn = part(60), line = rows.size).copy(column = "home"))
        }
        var now = page()
        var focus = TvFocus().settle(TvPage(), now, null)
        repeat(20_000) {
            if (random.nextInt(4) == 0) {
                val next = page()
                focus = focus.settle(now, next, "r2-0")
                now = next
            } else {
                val dir = TvDir.entries.random(random)
                val group = now.groupOf(focus.shown)
                val to = now.from(focus, dir)
                if (to == null && group != null && dir == TvDir.DOWN && group.axis == TvAxis.X)
                    assertTrue("a row under ${group.id} that Down didn't find", now.groups.none { it.line > group.line && it.items.isNotEmpty() })
                to?.let { focus = focus.moved(now, it) }
            }
            if (now.empty) assertNull(focus.shown)
            else {
                assertNotNull(focus.shown)
                assertTrue(focus.shown!! in now)
            }
        }
    }
}
