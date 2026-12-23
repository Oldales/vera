package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.search.SheetReach
import com.notdxbi.dxbi.tv.phone.ui.search.TypedFilters
import com.notdxbi.dxbi.tv.phone.ui.search.searchTyped
import com.notdxbi.dxbi.tv.phone.ui.search.typedSortLabel
import com.notdxbi.dxbi.tv.phone.ui.search.typedSortsFor
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Filter/Sort sheets' heights and gestures (main quest phase 2, Round 2 §2), and typed results' Highest rated */
class SheetReachTest {
    private val step = 8f

    @Test
    fun `stops are half and 70 percent of the window in whole steps`() {
        // (the mockup's 412 x 915 phone, in dp at density 1)
        assertEquals(456f to 640f, SheetReach.stops(915f, step, 385f))
        // (in px at 2.625: whole 8 px steps)
        val (rest, max) = SheetReach.stops(2402f, step, 1010f)
        assertEquals(0f, rest % step)
        assertEquals(0f, max % step)
        assertEquals(1200f, rest)
        assertEquals(1680f, max)
    }

    @Test
    fun `rest never sits under the Sort list nor over max`() {
        assertEquals(500f, SheetReach.stops(915f, step, 500f).first)
        // (a short window, landscape: Sort taller than max, so rest is max and the list scrolls)
        val (rest, max) = SheetReach.stops(400f, step, 385f)
        assertEquals(280f, max)
        assertEquals(max, rest)
    }

    @Test
    fun `scrolling up grows the sheet first, then the list scrolls`() {
        // (100 px up at rest: all of it grows the sheet)
        assertEquals(556f to -100f, SheetReach.preScroll(456f, -100f, 640f, listAtTop = true))
        // (near max: only what is left grows it, the rest goes to the list)
        assertEquals(640f to -20f, SheetReach.preScroll(620f, -100f, 640f, listAtTop = true))
        // (at max: the list takes it all)
        assertEquals(640f to 0f, SheetReach.preScroll(640f, -50f, 640f, listAtTop = false))
    }

    @Test
    fun `scrolling down takes the list to its top before the sheet shrinks`() {
        assertEquals(640f to 0f, SheetReach.preScroll(640f, 40f, 640f, listAtTop = false))
        assertEquals(600f to 40f, SheetReach.preScroll(640f, 40f, 640f, listAtTop = true))
        // (and past rest, toward closing, never under nothing)
        assertEquals(0f to 30f, SheetReach.preScroll(30f, 80f, 640f, listAtTop = true))
    }

    @Test
    fun `the handle follows the finger one to one, never past max`() {
        assertEquals(436f, SheetReach.drag(456f, 20f, 640f))
        assertEquals(640f, SheetReach.drag(620f, -60f, 640f))
    }

    @Test
    fun `let go, it settles on the next stop`() {
        val rest = 456f
        val max = 640f
        val drop = 96f
        val fling = 600f
        fun at(h: Float, v: Float = 0f) = SheetReach.settle(h, v, rest, max, drop, fling)
        assertEquals(SheetReach.Stop.Rest, at(500f))
        assertEquals(SheetReach.Stop.Max, at(600f))
        assertEquals(SheetReach.Stop.Rest, at(rest - drop + 1f))
        assertEquals(SheetReach.Stop.Close, at(rest - drop - 1f))
        // (a flick goes on to the next stop)
        assertEquals(SheetReach.Stop.Max, at(470f, -900f))
        assertEquals(SheetReach.Stop.Rest, at(630f, 900f))
        assertEquals(SheetReach.Stop.Close, at(440f, 900f))
        // (a slow move is no flick)
        assertEquals(SheetReach.Stop.Rest, at(470f, -300f))
    }

    @Test
    fun `resizing keeps the active stop inside the new window bounds`() {
        // Portrait -> landscape: both Rest and Max drop into the shorter landscape window.
        val (landRest, landMax) = SheetReach.stops(1080f, step, 385f)
        assertEquals(landRest, SheetReach.resize(SheetReach.Stop.Rest, landRest, landMax))
        assertEquals(landMax, SheetReach.resize(SheetReach.Stop.Max, landRest, landMax))
        // Landscape -> portrait: sheet expands to the taller portrait stop instead of staying stuck short.
        val (portRest, portMax) = SheetReach.stops(2402f, step, 1010f)
        assertEquals(portRest, SheetReach.resize(SheetReach.Stop.Rest, portRest, portMax))
        assertEquals(portMax, SheetReach.resize(SheetReach.Stop.Max, portRest, portMax))
    }

    private fun details(vararg rated: Pair<String, Double?>) = rated.associate { (id, r) ->
        id to JSONObject().apply { if (r == null) put("rating", JSONObject.NULL) else put("rating", r) }
    }

    @Test
    fun `Highest rated puts TMDB's highest first and unrated last`() {
        val list = listOf(
            Title("tt1", "movie", "Low", year = "2001"),
            Title("tt2", "movie", "None", year = "2002"),
            Title("tt3", "movie", "High", year = "2003"),
            Title("tt4", "series", "Unknown", year = "2004"),
            Title("tt5", "movie", "Mid", year = "2005"),
        )
        val d = details("tt1" to 5.1, "tt2" to null, "tt3" to 8.4, "tt5" to 7.0)
        val sorted = searchTyped(list, TypedFilters(sort = "rated"), d, emptyMap())
        assertEquals(listOf("High", "Mid", "Low", "None", "Unknown"), sorted.map { it.name })
    }

    @Test
    fun `Highest rated turned around puts the lowest first and keeps unrated last`() {
        val list = listOf(
            Title("tt1", "movie", "Low", year = "2001"),
            Title("tt2", "movie", "None", year = "2002"),
            Title("tt3", "movie", "High", year = "2003"),
            Title("tt4", "series", "Unknown", year = "2004"),
            Title("tt5", "movie", "Mid", year = "2005"),
            Title("tt6", "movie", "AlsoMid", year = "2006"),
        )
        val d = details("tt1" to 5.1, "tt2" to null, "tt3" to 8.4, "tt5" to 7.0, "tt6" to 7.0)
        val low = searchTyped(list, TypedFilters(sort = "rated", reverse = true), d, emptyMap())
        // (ties keep the order they came in, both ways; unrated stay last, in the order they came)
        assertEquals(listOf("Low", "Mid", "AlsoMid", "High", "None", "Unknown"), low.map { it.name })
        val high = searchTyped(list, TypedFilters(sort = "rated"), d, emptyMap())
        assertEquals(listOf("High", "Mid", "AlsoMid", "Low", "None", "Unknown"), high.map { it.name })
        assertEquals("Lowest rated", typedSortLabel(TypedFilters(sort = "rated", reverse = true)))
        assertEquals("Highest rated", typedSortLabel(TypedFilters(sort = "rated")))
        // (Reset and another order take the way round back)
        assertEquals(false, TypedFilters(sort = "rated", reverse = true).cleared().reverse)
    }

    @Test
    fun `Highest rated is the second order, and only with a TMDB key`() {
        assertEquals(listOf("best", "rated", "newest", "oldest", "az"), typedSortsFor(true).keys.toList())
        assertEquals(listOf("best", "newest", "oldest", "az"), typedSortsFor(false).keys.toList())
        assertTrue(typedSortsFor(true)["rated"] == "Highest rated")
    }
}
