package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.veraMoodRowsSoFar
import com.notdxbi.dxbi.tv.phone.ui.home.veraAiringPlace
import com.notdxbi.dxbi.tv.phone.ui.home.veraReorderHome
import com.notdxbi.dxbi.tv.phone.ui.home.veraSettleHome
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** New rows while Home shows: the same cases as vera/proofs/HomeQuietSpec.lean, and its rules over many lists */
class VeraHomeQuietTest {
    private data class R(val key: Int, val content: Int, val filled: Boolean = true)

    private val a = R(1, 10)
    private val b = R(2, 20)
    private val c = R(3, 30)
    private val d = R(4, 40)

    private fun settle(shown: List<R>, wanted: List<R>, visible: Collection<Int>, pinned: Boolean) =
        veraSettleHome(shown, wanted, visible.toSet<Any>(), pinned, { it.key }, { it.filled })

    @Test fun rowsOffScreenChangeTheOnesOnScreenDoNot() {
        assertEquals(listOf(a, b, R(3, 31)), settle(listOf(a, b, c), listOf(R(1, 11), R(2, 21), R(3, 31)), listOf(1, 2), true))
    }

    @Test fun aNewFirstRowWaitsUnderTheOnesOnScreen() {
        assertEquals(listOf(a, d, b), settle(listOf(a, b), listOf(d, a, b), listOf(1), true))
        assertEquals(listOf(d, a, b), settle(listOf(a, d, b), listOf(d, a, b), listOf(2), false))
    }

    @Test fun theSameRowsChangeNothing() {
        val all = listOf(a, b, c, d)
        assertEquals(all, settle(all, all, listOf(2, 3), false))
    }

    @Test fun aRowGoneLeavesOnceItIsOffScreen() {
        assertEquals(listOf(b, a, c), settle(listOf(a, b, c), listOf(a, c), listOf(2), false))
        assertEquals(listOf(a, c), settle(listOf(b, a, c), listOf(a, c), listOf(1), false))
    }

    @Test fun aLoadingRowOnScreenTakesItsAnswer() {
        assertEquals(listOf(a, b), settle(listOf(a, R(2, 0, false), R(3, 0, false)), listOf(a, b), listOf(1, 2, 3), true))
    }

    @Test fun nothingOnScreenTakesTheNewRowsWhole() {
        assertEquals(listOf(d, a), settle(emptyList(), listOf(d, a), listOf(1), true))
        assertEquals(listOf(d, a), settle(listOf(a, b), listOf(d, a), emptyList(), false))
        assertEquals(listOf(d, a), settle(listOf(R(1, 0, false)), listOf(d, a), listOf(1), true))
    }

    @Test fun rowsMadeUnderOtherLimitsLeaveEvenWhenLookedAt() {
        // (Home passes nothing as looked at once the limits changed: Stremio.veraHomeTurn)
        assertEquals(emptyList<R>(), settle(listOf(a, b), emptyList(), emptyList(), true))
        assertEquals(listOf(d, c), settle(listOf(a, b), listOf(d, c), emptyList(), true))
    }

    @Test fun theRulesHoldForManyLists() {
        val random = java.util.Random(7)
        fun rows(round: Int) = (1..8).filter { random.nextInt(4) != 0 }.shuffled(random).map { R(it, it * 10 + round, random.nextInt(5) != 0) }
        repeat(5_000) {
            val shown = rows(0)
            val wanted = rows(1)
            val from = random.nextInt(shown.size + 1)
            val visible = shown.drop(from).take(1 + random.nextInt(3)).map { it.key }
            val pinned = random.nextBoolean()
            val out = settle(shown, wanted, visible, pinned)
            val keys = out.map { it.key }
            assertEquals("no row twice", keys.distinct(), keys)
            assertTrue("no new row lost", keys.containsAll(wanted.map { it.key }))
            assertTrue("nothing old off screen", keys.all { it in visible || it in wanted.map { w -> w.key } })
            val held = shown.filter { it.key in visible }
            if (held.none { it.filled }) { assertEquals(wanted, out); return@repeat }
            val stay = held.mapNotNull { if (it.filled) it else wanted.firstOrNull { w -> w.key == it.key } }
            val at = out.indexOf(stay.first())
            assertEquals("the rows on screen stay, together", stay, out.subList(at, at + stay.size))
            if (pinned) assertEquals(0, at)
        }
    }

    @Test fun airingComesAndGoesOnlyWhereNothingMoves() {
        val new = listOf("a")
        // not put in above a row looked at; anywhere else at once
        assertEquals(emptyList<String>(), veraAiringPlace(emptyList(), new, onScreen = false, between = true))
        assertEquals(new, veraAiringPlace(emptyList(), new, onScreen = false, between = false))
        // not taken away on screen; off it, it is
        assertEquals(new, veraAiringPlace(new, emptyList(), onScreen = true, between = true))
        assertEquals(emptyList<String>(), veraAiringPlace(new, emptyList(), onScreen = false, between = true))
        // its titles stay while it's on screen, and are the newest once it isn't
        assertEquals(new, veraAiringPlace(new, listOf("b"), onScreen = true, between = true))
        assertEquals(listOf("b"), veraAiringPlace(new, listOf("b"), onScreen = false, between = true))
    }

    @Test fun aRowMovedByTheViewerMovesAtOnceWithItsTitles() {
        val out = veraReorderHome(listOf(a, b, c), listOf(R(2, 21), R(1, 11), R(3, 31)), setOf<Any>(1, 2), { it.key }, { it.filled })
        assertEquals(listOf(b, a, R(3, 31)), out)
    }

    @Test fun moodRowsStayWhileTheNewOnesAreBuilt() {
        fun mood(id: String, title: String) = Stremio.VeraMoodRow(id, id, "", "", JSONObject(), listOf(Title(title, "movie", title)))
        val out = veraMoodRowsSoFar(listOf(mood("one", "old1"), mood("two", "old2")), listOf(mood("two", "new2"), mood("three", "new3")))
        assertEquals(listOf("one", "two", "three"), out.map { it.id })
        assertEquals(listOf("old1", "new2", "new3"), out.map { it.items.single().id })
    }
}
