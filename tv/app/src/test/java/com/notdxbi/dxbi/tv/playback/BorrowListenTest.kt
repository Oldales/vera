package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Random
import kotlin.math.abs

/** What three places couldn't tell is listened to further (vera/proofs/BorrowSyncSpec.lean, section 6) */
class BorrowListenTest {
    private val hour = 3_600_000L

    /** [shift]: how much later the copy has what's at a place; null where nothing stands out */
    private class Copy(val shift: (Long) -> Long?, val heard: (Long) -> Boolean = { true }) : BorrowAsk {
        val looks = ArrayList<Triple<Long, Long, Long>>()
        override fun look(placeMs: Long, longMs: Long, reachMs: Long, aroundMs: Long): BorrowFitRules.Look {
            looks += Triple(placeMs, reachMs, aroundMs)
            return BorrowFitRules.Look(shift(placeMs)?.takeIf { abs(it - aroundMs) < reachMs }, heard(placeMs))
        }
        override fun cut(fromMs: Long, toMs: Long, leftMs: Long, rightMs: Long): LongRange? = null
    }

    private fun run(copy: Copy, both: Boolean = false, found: Map<Long, Long> = emptyMap(), free: Boolean = true, video: Long = hour): Pair<BorrowFit, BorrowListen> {
        val listen = BorrowListen(video, BorrowFitRules.pieceMs(both), both, found)
        while (true) {
            listen.verdict(free)?.let { return it to listen }
            assertTrue(listen.step(copy) { false })
        }
    }

    @Test fun aQuietDubIsFoundWithMorePlaces() {
        // only one place in three says anything
        val (fit, listen) = run(Copy({ if (it / 60_000 % 3 == 0L) 3_400 else null }))
        assertEquals(BorrowFit.Fits(3_400), fit)
        assertTrue("${listen.looked}", listen.looked <= BorrowListen.MOST_PLACES)
    }

    /** `one_part_never_decides` */
    @Test fun aSharedOpeningIsNeverEnough() {
        val (fit, listen) = run(Copy({ if (it < hour / 3) 0 else null }), found = mapOf(360_000L to 0L))
        assertEquals(BorrowFit.Unsure(0), fit)
        assertEquals(BorrowListen.MOST_PLACES, listen.looked)
        assertEquals("the opening and the credits", BorrowFit.Unsure(0), run(Copy({ if (it < hour / 5 || it > hour * 9 / 10) 0 else null })).first)
    }

    /** `chance_isnt_counted` */
    @Test fun aChanceLikenessNeitherDecidesNorStandsInTheWay() {
        assertEquals(BorrowFit.Fits(1_000), run(Copy({ 1_000 }), found = mapOf(1_800_000L to -21_000L)).first)
        val random = Random(3)
        repeat(3_000) {
            // another film: now and then something is a little alike, never at one shift
            val (fit, _) = run(Copy({ if (random.nextInt(5) == 0) random.nextInt(60_000) - 30_000L else null }))
            assertFalse("$fit", fit is BorrowFit.Fits)
        }
    }

    @Test fun oneThatWasCutOrRunsAtAnotherSpeedMoves() {
        val (fit, listen) = run(Copy({ if (it > hour / 2) 2_400 else 0 }))
        assertSame(BorrowFit.Moves, fit)
        assertEquals(setOf(0L, 2_400L), listen.places(fit).values.toSet())
        val (slow, other) = run(Copy({ it / 1000 }))
        assertSame(BorrowFit.Moves, slow)
        assertTrue("each with the shift it has there", other.places(slow).all { (place, off) -> abs(off - place / 1000) <= 1 } && other.places(slow).size >= 4)
    }

    @Test fun nothingAlikeInOneLanguageIsSomethingElse() {
        assertSame(BorrowFit.Another, run(Copy({ null }), both = true).first)
        assertEquals("a dub can be too much talk", BorrowFit.Unsure(null), run(Copy({ null })).first)
        assertEquals("silence says nothing", BorrowFit.Unsure(null), run(Copy({ null }, heard = { it > hour / 2 }), both = true).first)
    }

    /** `it_ends` */
    @Test fun itEndsAndCanBeTriedOnceMoreElsewhere() {
        assertEquals(BorrowListen.MOST_COUNTED, run(Copy({ null }), free = false).second.looked)
        val first = Copy({ null })
        val (_, listen) = run(first)
        listen.again()
        assertNull(listen.verdict(true))
        val second = Copy({ 500 })
        while (listen.verdict(true) == null) listen.step(second) { false }
        assertEquals(BorrowFit.Fits(500), listen.verdict(true))
        assertTrue("other places", second.looks.none { a -> first.looks.any { it.first == a.first } })
        // a video too short for all of them
        assertEquals(BorrowFit.Unsure(null), run(Copy({ null }), video = 90_000).first)
    }

    /** `never_another` */
    /** `one_shift_doesnt_wait`, `not_given_up_untried`, `only_once`, `nothing_to_go_on_from` */
    @Test fun itsOnlyAskedForPiecesWhenTwoPlacesDisagreeOrNothingElseIsLeft() {
        fun asks(vararg found: Long, tried: Boolean = false, ended: Boolean = false) =
            BorrowListen.asksPieces(found.withIndex().associate { (i, off) -> i * 60_000L to off }, tried, ended)
        assertFalse(asks(12_900) || asks(12_900, 12_950, 12_880))
        assertTrue(asks(12_900, 13_100) && asks(12_900, ended = true))
        assertFalse(asks(12_900, 13_100, tried = true) || asks(12_900, tried = true, ended = true))
        assertFalse(asks() || asks(ended = true))
        val (_, listen) = run(Copy({ 700 }), found = mapOf(360_000L to 700L))
        assertTrue(listen.found().size > 1 && listen.found().values.all { it == 700L })
    }

    @Test fun whatWasFoundBeforeHasToGoWithItWhereItIs() {
        val slow = mapOf(50_000L to 50L, 200_000L to 200L, 750_000L to 750L, 1_000_000L to 1_000L)
        assertFalse("its shift is right 650 seconds further on", BorrowListen.goesWith(slow, 100_000, 750))
        assertTrue(BorrowListen.goesWith(slow, 100_000, 110) && BorrowListen.goesWith(slow, 200_000, 210) && BorrowListen.goesWith(slow, 10_000, 20))
        val cut = mapOf(100_000L to 0L, 900_000L to -4_000L)
        assertTrue(BorrowListen.goesWith(cut, 400_000, -4_000) && BorrowListen.goesWith(cut, 400_000, 30))
        assertFalse(BorrowListen.goesWith(cut, 400_000, 2_000) || BorrowListen.goesWith(cut, 950_000, 0) || BorrowListen.goesWith(emptyMap(), 1, 0))
    }

    @Test fun whatWasFoundToBeSomethingElseIsntOffered() {
        assertEquals(0, BorrowListen.offers(listOf(BorrowFit.Unsure(0), BorrowFit.Unsure(5))))
        assertEquals("the first is another episode", 1, BorrowListen.offers(listOf(BorrowFit.Another, BorrowFit.Unsure(5))))
        assertEquals("the first is cut", 2, BorrowListen.offers(listOf(BorrowFit.Moves, BorrowFit.Another, BorrowFit.Unsure(5))))
        assertEquals("there's only a cut one", 1, BorrowListen.offers(listOf(BorrowFit.Another, BorrowFit.Moves)))
        assertNull(BorrowListen.offers(listOf(BorrowFit.Another, BorrowFit.Another)))
        assertNull(BorrowListen.offers(emptyList()))
    }

    @Test fun aLookThatWasCutShortIsMadeAgain() {
        val listen = BorrowListen(hour, BorrowFitRules.DUB_MS, false)
        val copy = Copy({ 0 })
        assertFalse(listen.step(copy) { true })
        assertEquals(0, listen.looked)
        listen.step(copy) { false }
        assertEquals(copy.looks[0].first, copy.looks.last().first)
    }
}
