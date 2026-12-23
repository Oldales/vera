package com.notdxbi.dxbi.tv.phone.ui.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The cases of vera/proofs/OneLumiSpec.lean on the Kotlin that mirrors it */
class LumiLineupTest {
    private val app = LumiPage("activity", "app")
    private val home = LumiPage("screen", "home")
    private val library = LumiPage("screen", "library")

    private val header = LumiSpot(LumiDepth.Frame, listOf(app, home))
    private val failed = LumiSpot(LumiDepth.Page, listOf(app, home))
    private val party = LumiSpot(LumiDepth.Over, listOf(app))
    private val update = LumiSpot(LumiDepth.Over, listOf(app))
    private val films = LumiSpot(LumiDepth.Page, listOf(app, library, LumiPage("tabs", "films")))
    private val series = LumiSpot(LumiDepth.Page, listOf(app, library, LumiPage("tabs", "series")))
    private val curtain = LumiSpot(LumiDepth.Curtain, listOf(app))
    private val stage = LumiSpot(LumiDepth.Curtain, listOf(LumiPage("activity", "player")))
    private val all = listOf(header, failed, party, update, films, series, curtain, stage)

    private fun line(vararg spots: LumiSpot) = LumiLineup().also { l -> spots.forEach(l::arrive) }

    private fun LumiLineup.shown() = all.filter { shows(it) }

    @Test
    fun theLatestStaysAndTheOneBeforeComesBack() {
        val l = line(header)
        assertEquals(listOf(header), l.shown())
        l.arrive(failed)
        assertEquals(listOf(failed), l.shown())
        l.arrive(party)
        assertEquals(listOf(party), l.shown())
        l.leave(party)
        assertEquals(listOf(failed), l.shown())
        l.leave(failed)
        assertEquals(listOf(header), l.shown())
    }

    @Test
    fun theHeaderNeverHidesAGuestThatWasLaidOutFirst() {
        assertEquals(listOf(failed), line(failed, header).shown())
        assertEquals(listOf(party), line(failed, party, header).shown())
    }

    @Test
    fun aSheetKeepsItsLumiWhenThePageBehindGetsOne() {
        val l = line(header, party, failed)
        assertEquals(listOf(party), l.shown())
        l.leave(party)
        assertEquals(listOf(failed), l.shown())
        // of two sheets the last one opened
        assertEquals(listOf(update), line(party, update, failed).shown())
    }

    @Test
    fun theLoadingCurtainKeepsItsLumiWhenThePageBehindGetsOne() {
        val l = line(header, curtain, failed)
        assertEquals(listOf(curtain), l.shown())
        l.leave(curtain)
        assertEquals(listOf(failed), l.shown())
        assertEquals(listOf(update), line(update, curtain).shown())
    }

    @Test
    fun thePlayerAndHomeLeaveEachOthersAlone() {
        assertEquals(listOf(header, stage), line(header, stage).shown())
        assertEquals(listOf(failed, stage), line(stage, header, failed).shown())
    }

    @Test
    fun twoPagesMidSwipeKeepTheirsAndASheetHidesBoth() {
        val l = line(films, series)
        assertEquals(listOf(films, series), l.shown())
        l.arrive(update)
        assertEquals(listOf(update), l.shown())
        l.leave(update)
        assertEquals(listOf(films, series), l.shown())
        // Home dissolving into Library
        assertEquals(listOf(header, films), line(header, films).shown())
    }

    @Test
    fun scrollingMovesNothingAndOneThatLeftInTheMiddleIsForgotten() {
        val l = line(header, failed, party)
        l.arrive(failed)
        assertEquals(listOf(party), l.shown())
        l.leave(failed)
        l.leave(failed)
        assertEquals(listOf(party), l.shown())
        l.leave(party)
        assertEquals(listOf(header), l.shown())
        assertFalse(l.has(failed))
    }

    @Test
    fun offScreenLumiNeverShowsAndLeavingBehindSheetStaysHidden() {
        val empty = LumiLineup()
        assertFalse(empty.shows(failed))
        val l = line(header, party)
        assertFalse(l.shows(failed))
        assertFalse(l.shows(header))
        assertEquals(listOf(party), l.shown())
        // Scrolling an occluded Lumi off-screen keeps shows() false so it never wakes or fades in behind a sheet.
        l.leave(header)
        assertFalse(l.shows(header))
        assertEquals(listOf(party), l.shown())
    }

    @Test
    fun fadeActionSnapsOffScreenAndAnimatesOnlyWhileOnScreen() {
        assertEquals(LumiFadeAction.SnapOff, lumiFadeAction(wasOnScreen = true, onScreen = false))
        assertEquals(LumiFadeAction.SnapOff, lumiFadeAction(wasOnScreen = false, onScreen = false))
        assertEquals(LumiFadeAction.Snap, lumiFadeAction(wasOnScreen = false, onScreen = true))
        assertEquals(LumiFadeAction.Animate, lumiFadeAction(wasOnScreen = true, onScreen = true))
    }

    @Test
    fun everyLineShowsTheLastOfTheFrontmostAndNeverTwoThatDoNotSwap() {
        fun orders(left: List<LumiSpot>): List<List<LumiSpot>> =
            listOf(emptyList<LumiSpot>()) + left.flatMap { s -> orders(left - s).map { listOf(s) + it } }
        for (order in orders(all)) {
            val shown = line(*order.toTypedArray()).shown()
            assertEquals(order.isEmpty(), shown.isEmpty())
            order.maxOfOrNull { it.depth }?.let { front -> assertTrue(order.last { it.depth == front } in shown) }
            for (a in shown) for (b in shown) if (a !== b) assertTrue(a.swaps(b))
        }
    }
}
