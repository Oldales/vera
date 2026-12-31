package com.notdxbi.dxbi.tv.tvui

import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvBox
import com.notdxbi.dxbi.tv.tvui.focus.TvDir
import com.notdxbi.dxbi.tv.tvui.focus.TvFocus
import com.notdxbi.dxbi.tv.tvui.focus.TvFocusRules
import com.notdxbi.dxbi.tv.tvui.focus.TvGroup
import com.notdxbi.dxbi.tv.tvui.focus.TvItem
import com.notdxbi.dxbi.tv.tvui.focus.TvPage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

/** Where a direction goes, and that the ring is never lost (vera/proofs/TvNavSpec.lean). */
class TvFocusRulesTest {

    private fun row(id: String, top: Int, vararg names: String, left: Int = 0, wide: Int = 100, on: String? = null, make: TvGroup.() -> TvGroup = { this }) =
        TvGroup(id, TvAxis.X, names.mapIndexed { i, n ->
            val x = left + i * (wide + 20f)
            TvItem(n, TvBox(x, top.toFloat(), x + wide, top + 60f), selected = n == on)
        }).make()

    private fun grid(id: String, columns: Int, count: Int, left: Int = 0, top: Int = 0, make: TvGroup.() -> TvGroup = { this }) =
        TvGroup(id, TvAxis.GRID, (0 until count).map { i ->
            val x = left + (i % columns) * 100f
            val y = top + (i / columns) * 100f
            TvItem("$id$i", TvBox(x, y, x + 90, y + 90))
        }).make()

    private val bar = row("bar", 0, "home", "search", "library", on = "search", make = { copy(nav = true) })

    private fun TvPage.at(id: String) = TvFocus().moved(this, id)
    private fun TvPage.from(focus: TvFocus, dir: TvDir, start: String? = null) = TvFocusRules.move(this, focus, start, dir)
    private fun TvPage.from(id: String, dir: TvDir) = from(at(id), dir)

    @Test
    fun `a row goes along and stops at its ends`() {
        val page = TvPage(listOf(row("r", 100, "a", "b", "c")))
        assertEquals("b", page.from("a", TvDir.RIGHT))
        assertEquals("a", page.from("b", TvDir.LEFT))
        assertNull(page.from("c", TvDir.RIGHT))
        assertNull(page.from("a", TvDir.LEFT))
    }

    @Test
    fun `up and down find the nearest control of the next row`() {
        val page = TvPage(listOf(row("r", 100, "a", "b", "c"), row("s", 200, "d", "e", left = 130)))
        assertEquals("d", page.from("b", TvDir.DOWN))
        assertEquals("e", page.from("c", TvDir.DOWN))
        assertEquals("b", page.from("d", TvDir.UP))
    }

    @Test
    fun `a row that remembers is entered where it was left`() {
        val page = TvPage(listOf(row("r", 100, "a", "b", "c", make = { copy(remembers = true) }), row("s", 200, "d")))
        val down = page.at("c").moved(page, "d")
        assertEquals("c", page.from(down, TvDir.UP))
        // (without a memory: the one that is on, else the first)
        val tabs = TvPage(listOf(row("r", 100, "a", "b", "c", on = "b", make = { copy(remembers = true) }), row("s", 200, "d", left = 240)))
        assertEquals("b", tabs.from("d", TvDir.UP))
    }

    @Test
    fun `the top bar is entered on its own tab and left to where you were`() {
        val page = TvPage(listOf(bar, row("r", 100, "a", "b"), row("s", 200, "c", "d")))
        val top = page.at("b")
        assertEquals("search", page.from(top, TvDir.UP))
        assertEquals("b", page.from(top.moved(page, "search"), TvDir.DOWN))
        // (nothing visited yet: the screen's own first control, else its first)
        assertEquals("d", page.from(page.at("home"), TvDir.DOWN, start = "d"))
        assertEquals("a", page.from(page.at("home"), TvDir.DOWN))
        // (what was left is gone)
        val less = TvPage(listOf(bar, row("s", 200, "c", "d")))
        assertEquals("c", less.from(top.moved(page, "search"), TvDir.DOWN))
    }

    @Test
    fun `down from the top bar reaches the page also when it starts on its tab`() {
        val page = TvPage(listOf(bar, row("r", 100, "a", "b")))
        assertEquals("a", page.from(page.at("home"), TvDir.DOWN, start = "search"))
        // (nothing there: the ring stays, also not along the bar to the tab)
        val bare = TvPage(listOf(bar))
        assertNull(bare.from(bare.at("home"), TvDir.DOWN, start = "search"))
    }

    @Test
    fun `up from the top bar stays, also with the page scrolled up behind it`() {
        val page = TvPage(listOf(bar, row("r", -200, "a", "b"), row("s", 200, "c")))
        assertNull(page.from("home", TvDir.UP))
        assertEquals("c", page.from(page.at("c").moved(page, "home"), TvDir.DOWN))
    }

    @Test
    fun `no direction leaves a layer`() {
        val layer = TvPage(listOf(row("r", 100, "a", "b")), layer = true)
        for (id in layer.ids) for (dir in TvDir.entries) layer.from(id, dir)?.let { assertTrue(it in layer.ids) }
        assertNull(layer.from("a", TvDir.UP))
    }

    @Test
    fun `a grid reads on to the next line`() {
        val page = TvPage(listOf(grid("g", columns = 3, count = 7)))
        assertEquals("g1", page.from("g0", TvDir.RIGHT))
        assertEquals("g3", page.from("g2", TvDir.RIGHT))
        assertEquals("g2", page.from("g3", TvDir.LEFT))
        assertEquals("g4", page.from("g1", TvDir.DOWN))
        assertEquals("g6", page.from("g5", TvDir.DOWN))
        assertNull(page.from("g6", TvDir.RIGHT))
    }

    @Test
    fun `a keyboard goes out sideways to what is beside it`() {
        val page = TvPage(listOf(
            grid("k", columns = 3, count = 9) { copy(pane = "k", right = "f") },
            TvGroup("f", TvAxis.Y, listOf(TvItem("f0", TvBox(500f, 0f, 700f, 60f)), TvItem("f1", TvBox(500f, 80f, 700f, 140f))), remembers = true, pane = "f", left = "k"),
        ))
        assertEquals("f0", page.from("k2", TvDir.RIGHT))
        assertEquals("f1", page.from(page.at("f1").moved(page, "k5"), TvDir.RIGHT))
        // (Up and Down stay in their pane)
        assertNull(page.from("k7", TvDir.DOWN))
        assertNull(page.from("f1", TvDir.DOWN))
        assertEquals("k0", page.from("f0", TvDir.LEFT))
    }

    @Test
    fun `a control that goes away leaves the ring on what stands there now`() {
        val before = TvPage(listOf(row("r", 100, "a", "b", "c")))
        val after = TvPage(listOf(row("r", 100, "a", "c")))
        val settled = before.at("b").settle(before, after, start = "a")
        assertEquals("c", settled.shown)
        // (and if it comes back it has the ring again)
        assertEquals("b", settled.settle(after, before, start = "a").shown)
        // (the last one gone: the one before it)
        assertEquals("b", before.at("c").settle(before, TvPage(listOf(row("r", 100, "a", "b"))), null).shown)
    }

    @Test
    fun `a list that empties and fills again gets the ring back where it was`() {
        val page = TvPage(listOf(bar, row("r", 100, "a", "b", "c")))
        val bare = TvPage(listOf(bar))
        val waiting = page.at("c").settle(page, bare, "a")
        assertEquals("search", waiting.shown)
        val half = TvPage(listOf(bar, row("r", 100, "a", "b")))
        // (it doesn't jump about while the page comes in)
        assertEquals("search", waiting.settle(bare, half, "a").shown)
        assertEquals("c", waiting.settle(bare, half, "a").settle(half, page, "a").shown)
    }

    @Test
    fun `a new page starts on its first choice, never on the top bar`() {
        val page = TvPage(listOf(bar, row("r", 100, "a", "b")))
        assertEquals("b", TvFocus().settle(TvPage(), page, "b").shown)
        assertEquals("a", TvFocus().settle(TvPage(), page, null).shown)
        assertEquals("a", TvFocus().settle(TvPage(), page, "gone").shown)
        assertNull(TvFocus().settle(TvPage(), TvPage(), "a").shown)
        // (nothing on it but words: its own tab, not the first one)
        assertEquals("search", TvFocus().settle(TvPage(), TvPage(listOf(bar)), "a").shown)
    }

    @Test
    fun `OK on a stand-in makes it the viewer's choice`() {
        val code = TvPage(listOf(row("code", 100, "new", "remote")))
        val form = TvPage(listOf(row("form", 100, "email", "pass"), row("keys", 200, "k")))
        // (the form was left from the password: its code page shows a stand-in)
        val standIn = form.at("pass").settle(form, code, "remote")
        assertEquals("remote", standIn.shown)
        assertEquals("pass", standIn.settle(code, form, "k").shown)
        assertEquals("k", standIn.chosen(code).settle(code, form, "k").shown)
        assertEquals(TvFocus(), TvFocus().chosen(code))
    }

    @Test
    fun `a group can be told where coming back goes`() {
        val fields = TvGroup("form", TvAxis.Y, listOf(TvItem("email", TvBox(0f, 0f, 300f, 60f)), TvItem("pass", TvBox(0f, 80f, 300f, 140f))), pane = "f", down = "go")
        val page = TvPage(listOf(fields, row("go", 200, "in", "see", left = -250, wide = 300), grid("k", columns = 3, count = 9, left = 500) { copy(left = "form") }))
        val typing = page.at("email").moved(page, "k0")
        assertEquals("email", page.from(typing, TvDir.LEFT))
        val kept = typing.kept(page, "pass")
        assertEquals("k0", kept.shown)
        assertEquals("k0", kept.wanted)
        assertEquals("pass", page.from(kept, TvDir.LEFT))
        // (one that isn't there changes nothing)
        assertEquals(typing, typing.kept(page, "gone"))
        // (a named way comes before the nearest: "see" stands right under the field)
        assertEquals("in", page.from("pass", TvDir.DOWN))
        assertEquals("pass", page.from("email", TvDir.DOWN))
    }

    /** The page changes under a remote pressed at random: the ring is on the page after every step. */
    @Test
    fun `rows that show other things start at their first again, and the group that goes on doesn't`() {
        val page = TvPage(listOf(row("tabs", 0, "t1", "t2", make = { copy(remembers = true) }), row("r", 100, "a", "b", "c", make = { copy(remembers = true) })))
        val was = page.at("c").moved(page, "t2")
        assertEquals("c", page.from(was, TvDir.DOWN))
        val now = was.forgot(but = "tabs")
        assertEquals("t2", now.shown)
        assertEquals("a", page.from(now, TvDir.DOWN))
        assertEquals("t2", page.from(now.moved(page, "a"), TvDir.UP))
    }

    @Test
    fun `focus is never lost`() {
        val random = Random(7)
        fun page(): TvPage {
            val groups = (0..4).filter { random.nextInt(4) > 0 }.map { g ->
                val names = (0..5).filter { random.nextInt(3) > 0 }.map { "$g-$it" }.toTypedArray()
                row("g$g", g * 100, *names, left = random.nextInt(200)) { copy(nav = g == 0, remembers = random.nextBoolean()) }
            }
            return TvPage(groups)
        }
        var now = page()
        var focus = TvFocus().settle(TvPage(), now, null)
        repeat(20_000) {
            if (random.nextInt(3) == 0) {
                val next = page()
                focus = focus.settle(now, next, "2-0")
                now = next
            } else {
                now.from(focus, TvDir.entries.random(random))?.let { focus = focus.moved(now, it) }
            }
            if (now.ids.isEmpty()) assertNull(focus.shown)
            else {
                assertNotNull(focus.shown)
                assertTrue(focus.shown in now.ids)
                assertEquals(focus, focus.settle(now, now, "2-0"))
            }
        }
    }
}
