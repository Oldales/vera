package com.notdxbi.dxbi.tv.tvui

import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvFocus
import com.notdxbi.dxbi.tv.tvui.focus.TvGroup
import com.notdxbi.dxbi.tv.tvui.focus.TvHere
import com.notdxbi.dxbi.tv.tvui.focus.TvItem
import com.notdxbi.dxbi.tv.tvui.focus.TvNav
import com.notdxbi.dxbi.tv.tvui.focus.TvPage
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.focus.TvStep
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.assertFalse
import org.junit.Test

/** Pages, layers and Back (vera/proofs/TvNavSpec.lean, `back`). */
class TvNavTest {

    private val search = TvRoute(TvScreen.SEARCH)
    private val settings = TvRoute(TvScreen.SETTINGS)
    private val who = TvRoute(TvScreen.WHO)
    private val page = TvPage(listOf(TvGroup("g", TvAxis.X, listOf(TvItem("a"), TvItem("b")))))
    private fun TvNav<String>.at(id: String) = focused(current.moved(this@TvNavTest.page, id))

    @Test
    fun `back takes the first thing that applies`() {
        val all = TvHere(lifted = true, typing = true, playing = true, results = true, panel = true, deep = true, fromDay = true, below = true, offButtons = true, offPlay = true, told = true)
        val nav = TvNav<String>().go(search).open("menu")
        assertEquals(TvStep.DROP_LIFTED, nav.step(all))
        assertEquals(TvStep.CLOSE_LAYER, nav.step(all.copy(lifted = false)))
        var here = all.copy(lifted = false)
        val screen = nav.close()
        assertEquals(TvStep.TO_CODE, screen.step(here)); here = here.copy(typing = false)
        assertEquals(TvStep.STOP_PLAYING, screen.step(here)); here = here.copy(playing = false)
        assertEquals(TvStep.TO_KEYBOARD, screen.step(here)); here = here.copy(results = false)
        assertEquals(TvStep.TO_LIST, screen.step(here)); here = here.copy(panel = false)
        assertEquals(TvStep.TO_FIRST_ROW, screen.step(here)); here = here.copy(deep = false)
        assertEquals(TvStep.TO_BAR, screen.step(here)); here = here.copy(fromDay = false)
        assertEquals(TvStep.TO_TOP, screen.step(here)); here = here.copy(below = false)
        assertEquals(TvStep.TO_BUTTONS, screen.step(here)); here = here.copy(offButtons = false)
        assertEquals(TvStep.PREVIOUS, screen.step(here))
        assertEquals(TvStep.HOME, screen.copy(back = emptyList()).step(here))
        assertEquals(TvStep.TO_PLAY, TvNav<String>().step(here)); here = here.copy(offPlay = false)
        assertEquals(TvStep.LEAVE, TvNav<String>().step(here))
        assertEquals(TvStep.TELL, TvNav<String>().step(here.copy(told = false)))
    }

    @Test
    fun `opening a layer and pressing back is where you were`() {
        val before = TvNav<String>().at("b")
        val open = before.open("menu")
        assertNull(open.current.shown)
        assertEquals("a", open.at("a").current.shown)
        assertEquals(before.current, open.at("a").close().current)
        assertEquals(before.focus, open.at("a").close().focus)
        // (two layers never share their controls, not even one opened again)
        assertNotEquals(open.top!!.key, open.close().open("menu").top!!.key)
    }

    @Test
    fun `an opened page starts fresh and the one under it is where it was`() {
        val nav = TvNav<String>().at("b").go(search).at("b").go(settings)
        assertNull(nav.current.shown)
        assertEquals("b", nav.previous().current.shown)
        assertEquals(search, nav.previous().route)
        assertEquals(TvNav.HOME, nav.previous().previous().route)
        assertEquals("b", nav.previous().previous().current.shown)
        assertNull(nav.previous().go(settings).current.shown)
    }

    @Test
    fun `a tab has nothing under it and keeps the remote on the tab`() {
        val nav = TvNav<String>().go(settings).at("a").tab(search)
        assertEquals(emptyList<TvRoute>(), nav.back)
        assertEquals("a", nav.current.shown)
        assertEquals(TvStep.HOME, nav.step(TvHere()))
        assertEquals(TvFocus(), nav.home().current)
    }

    @Test
    fun `another viewer finds nothing of the one before`() {
        val nav = TvNav<String>().at("b").go(search).open("menu").enterViewer()
        assertEquals(TvNav.HOME, nav.route)
        assertTrue(nav.back.isEmpty() && nav.layers.isEmpty() && nav.focus.isEmpty())
    }

    @Test
    fun `back never opens the app past a viewer who must be picked`() {
        val nav = TvNav<String>().gated(who)
        assertEquals(who, nav.page)
        assertEquals(TvStep.LEAVE, nav.step(TvHere(offPlay = true)))
        assertEquals(TvStep.CLOSE_LAYER, nav.open("pin").step(TvHere()))
        assertEquals(who, nav.open("pin").close().page)
        assertEquals(TvNav.HOME, nav.gated(null).page)
    }

    /** Whatever is open, Back pressed often enough leaves. */
    @Test
    fun `back always gets out`() {
        for (depth in 0..5) for (layers in 0..3) for (off in listOf(false, true)) {
            var nav = TvNav<String>()
            repeat(depth) { nav = nav.go(TvRoute(TvScreen.SETTINGS, "$it")) }
            repeat(layers) { nav = nav.open("$it") }
            var here = TvHere(offPlay = off, panel = off)
            var presses = 0
            while (true) {
                val step = nav.step(here)
                if (step == TvStep.LEAVE) break
                when (step) {
                    TvStep.CLOSE_LAYER -> nav = nav.close()
                    TvStep.TO_LIST -> here = here.copy(panel = false)
                    TvStep.PREVIOUS -> { nav = nav.previous(); here = here.copy(panel = off) }
                    TvStep.HOME -> nav = nav.home()
                    TvStep.TO_PLAY -> here = here.copy(offPlay = false)
                    TvStep.TELL -> here = here.copy(told = true)
                    else -> error("$step")
                }
                if (step == TvStep.PREVIOUS && nav.route == TvNav.HOME) here = here.copy(panel = false)
                check(++presses < 40)
            }
            assertEquals(TvNav.HOME, nav.route)
        }
    }

    @Test
    fun `a page keeps its place while Back can come to it, and starts anew when it's opened again`() {
        val title = TvRoute(TvScreen.TITLE, "movie/a")
        val home = TvNav<String>()
        val was = home.visit
        val open = home.go(title)
        assertTrue(was in open.kept)
        assertEquals(was, open.previous().visit)
        val again = open.previous().go(title)
        assertNotEquals(open.visit, again.visit)
        assertFalse(open.visit in again.kept)
        // (another viewer: nothing of the pages before)
        assertNotEquals(was, open.enterViewer().visit)
    }
}
