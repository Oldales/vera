package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the phone listens to while a TV plays the video: `SubtitleSyncSpec.lean`, "What is listened to" */
class SyncHearingTest {
    private val heard = HashSet<Int>()
    private val sure = 0.99
    /** Where the lines belong at each piece, and how sure that is */
    private var truth: (Int) -> SyncGuess = { SyncGuess(SyncTiming.OWN, sure) }
    /** Looks that were taken, as the matcher's take long */
    private var looks = 0
    private val hearing = SyncHearing { looks++; { piece -> truth(piece) } }

    /** Gets all it wants with the TV at piece [now] */
    private fun getAll(now: Int, pieces: Int = 600): List<Int> {
        val got = ArrayList<Int>()
        while (true) {
            val piece = hearing.next(now, pieces) { it in heard } ?: return got
            assertTrue("$piece twice", heard.add(piece))
            assertTrue("$piece at $now", piece >= now && piece <= now + SyncHearing.AHEAD)
            got += piece
        }
    }

    @Test
    fun untilItsSureItHearsEverything() {
        truth = { SyncGuess(SyncTiming.OWN, 0.5) }
        for (now in 0..100) getAll(now)
        assertFalse(hearing.settled)
        assertEquals((0..100 + SyncHearing.NEAR).toList(), heard.sorted())
    }

    @Test
    fun onceItsSureItHearsTheEndOfEachStretch() {
        for (now in 0..500) getAll(now)
        assertTrue(hearing.settled)
        val skipped = (0..500).count { it !in heard }
        assertTrue("$skipped of 500", skipped in 280..340)
        // the pieces it leaves out are in between two ends that were heard
        for (gap in (0..500).filter { it !in heard }) assertTrue((gap..gap + SyncHearing.EVERY).count { it in heard } >= SyncHearing.WINDOW)
        assertTrue("one look at the most for each stretch: $looks", looks < 30)
    }

    /** goes_back_for_the_rest: an advert was left out at piece 200 */
    @Test
    fun whereTheTimingChangedItHearsAllOfTheStretch() {
        truth = { SyncGuess(SyncTiming(shift = if (it < 200) 1.0 else 26.0), sure) }
        for (now in 0..400) {
            getAll(now)
            // before the TV gets there it knows
            if (now == 190) assertTrue((190..200).all { it in heard })
        }
        val gaps = (0..400).filter { it !in heard }
        assertTrue(gaps.none { it in 196..204 })
        assertTrue(gaps.any { it < 180 } && gaps.any { it > 230 })
    }

    @Test
    fun afterAJumpItStartsAnew() {
        for (now in 0..100) getAll(now)
        assertEquals((300..300 + 3).toList(), getAll(300).take(4))
        // and back again: what was heard isn't got twice (getAll checks)
        getAll(20)
        // another file shows: the same sound, from the start
        hearing.again()
        getAll(20)
        assertTrue(hearing.settled)
    }

    @Test
    fun atTheEndOfTheVideoItStops() {
        for (now in 0..99) getAll(now, pieces = 100)
        assertTrue(99 in heard)
        assertEquals(99, heard.max())
        assertNull(hearing.next(99, 100) { it in heard })
    }

    /** together_is_what_it_needs: the iPhone gets a few in one go, from the one asked for up to here */
    @Test
    fun untilWhereMoreIsWanted() {
        for (now in 0..500) while (true) {
            val piece = hearing.next(now, 510) { it in heard } ?: break
            assertTrue("$piece at $now", hearing.until in piece + 1..510 && hearing.until <= now + SyncHearing.AHEAD)
            val run = (piece until hearing.until).takeWhile { it !in heard }.take(4)
            val settled = hearing.settled
            for (next in run) {
                // (once it's sure enough to skip, the rest of what it was getting is only a little too much)
                if (hearing.settled == settled) assertEquals(next, hearing.next(now, 510) { it in heard })
                heard += next
            }
        }
        assertTrue(hearing.settled)
        assertTrue((0..500).count { it !in heard } > 250)
    }

    /** A piece without anything to hear is done with, or it would be asked for without end */
    @Test
    fun silenceIsntAskedForAgain() {
        val silent = setOf(3, 4, 5)
        var asked = 0
        while (true) {
            val piece = hearing.next(0, 600) { it in heard || it in silent } ?: break
            assertFalse(piece in silent)
            heard += piece
            assertTrue(++asked < 100)
        }
    }
}
