package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which piece of the ending is heard when ([EndingTake]) */
class EndingTakeTest {
    private val long = 660_000L

    /** The player at [position] with [ahead] loaded and 2 s kept behind it; the sound stops [short] before the video does */
    private fun EndingTake.piece(position: Long, ahead: Long, short: Long = 0) = next(position, minOf(long, position + ahead)) { from, to ->
        (from..to).takeIf { from >= (position - 2_000) * 1000 && to <= minOf(long - short, position + ahead) * 1000 }
    }

    /** Plays from [from] to [to], 2 s at a time */
    private fun EndingTake.play(from: Long, ahead: Long = 60_000, short: Long = 0, to: Long = long) {
        for (at in from..to step 2_000) piece(at, ahead, short)?.let {
            java.util.Arrays.fill(print.state, it.at, it.at + it.steps, EndingPrint.LOUD)
            took(it, true)
        }
    }

    @Test
    fun theWholeEndingIsHeardBeforeItsOver() {
        val take = EndingTake(long)
        assertNull("nothing of it is loaded yet", take.piece(100_000, 60_000))
        take.play(300_000)
        assertTrue(take.whole && take.worthKeeping)
        // (a quarter second less: what a decoder gives at the very end is a little short)
        assertEquals(99, take.heardPercent)
        assertEquals(EndingPrint.UNHEARD, take.print.state.last())
        assertEquals(EndingPrint.LOUD, take.print.state[take.print.steps - 5])
        assertNull(take.piece(600_000, 60_000))
    }

    @Test
    fun itsDoneAMinuteBeforeTheEndWithThatMuchLoaded() {
        val take = EndingTake(long)
        for (at in 400_000..602_000L step 2_000) take.piece(at, 60_000)?.let { take.took(it, true) }
        assertTrue(take.whole)
    }

    @Test
    fun aSoundThatStopsBeforeTheVideoIsHeardToItsEnd() {
        val take = EndingTake(long)
        take.play(300_000, short = 1_300)
        assertTrue(take.whole && take.worthKeeping)
        assertTrue(take.heardPercent in 98..99)
    }

    @Test
    fun aJumpLeavesAHoleAndAMostlyUnheardEndingIsntKept() {
        val take = EndingTake(long)
        take.play(590_000)
        assertTrue(take.whole)
        assertFalse(take.worthKeeping)
        // (and what's before the jump is unheard, so a stretch from there doesn't count: EndingTune.counts)
        assertEquals(EndingPrint.UNHEARD, take.print.state[0])
    }

    @Test
    fun aPieceThatCantBeHeardIsTriedThreeTimes() {
        val take = EndingTake(long)
        val first = take.piece(420_000, 20_000)
        assertNotNull(first)
        repeat(3) { take.took(take.piece(420_000, 20_000)!!.also { p -> assertEquals(0, p.at) }, false) }
        assertEquals(160, take.piece(420_000, 20_000 + 10_000)!!.at)
    }

    @Test
    fun anEndThatCantBeHeardDoesntKeepTheRestFromBeingCompared() {
        val take = EndingTake(long)
        for (at in 300_000..long step 2_000) take.piece(at, 60_000)?.let { take.took(it, it.at + it.steps < take.print.steps - 4) }
        assertTrue(take.whole)
        assertFalse(take.worthKeeping)
        assertNull(take.piece(long, 0))
    }

    @Test
    fun goingBackFromTheEndHearsTheRestAndComparesOnceMore() {
        val take = EndingTake(long)
        take.play(640_000)
        assertTrue(take.toCompare)
        take.compared = true
        assertFalse(take.toCompare)
        take.play(400_000, to = 480_000)
        assertFalse("half of it isn't enough", take.toCompare)
        take.play(400_000)
        assertTrue(take.toCompare && take.worthKeeping)
    }

    @Test
    fun onlyATitleKnownNotToBeAdultIsHeard() {
        fun of(mark: String) = org.json.JSONObject().put("veraAdult", mark).put("veraAdultTitle", "Testshow")
        assertTrue(EndingEar.mayHear(of("clean"), null))
        assertTrue(EndingEar.mayHear(of("clean"), of("clean")))
        for (mark in listOf("adult", "legacy", "")) {
            assertFalse(EndingEar.mayHear(of(mark), null))
            assertFalse("the download was stored as '$mark'", EndingEar.mayHear(of("clean"), of(mark)))
        }
    }

    @Test
    fun aClipOfASecondHasNoEnding() {
        val take = EndingTake(1_000)
        assertNull(take.next(0, 1_000) { _, _ -> Unit })
        assertFalse(take.whole)
    }
}
