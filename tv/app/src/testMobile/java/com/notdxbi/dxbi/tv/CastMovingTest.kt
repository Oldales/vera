package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastMoving
import com.notdxbi.dxbi.tv.playback.CastMoving.Look
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same rules as `CastLoadSpec.lean`, "PLAYING isn't playing" */
class CastMovingTest {

    private fun seen(vararg looks: Look) = looks.fold(CastMoving(), CastMoving::look).seen

    /** What the owner's TV did: PLAYING at 10:00, and 3 s later still there */
    private val start = arrayOf(Look(600_000, 0, true), Look(600_000, 1_000, true), Look(600_000, 3_000, true))

    /** theWordIsntEnough */
    @Test
    fun theTvsWordAloneIsntPlaying() {
        assertFalse(seen(*start))
        assertFalse(seen(*Array(100) { Look(600_000, it * 1_000L, true) }))
    }

    @Test
    fun aSecondThatPlaysIs() {
        assertFalse(seen(*start, Look(600_700, 4_000, true)))
        assertTrue(seen(*start, Look(600_700, 4_000, true), Look(601_700, 5_000, true)))
        assertTrue("also when it's paused by then", seen(*start, Look(601_000, 4_000, false)))
    }

    /** aPauseTakesNothingAway */
    @Test
    fun aPauseOnTheWayTakesNothingAway() {
        val paused = arrayOf(*start, Look(600_700, 4_000, false), Look(600_700, 60_000, false))
        assertFalse(seen(*paused))
        assertTrue(seen(*paused, Look(600_700, 61_000, true), Look(601_100, 61_400, true)))
    }

    /** aJumpIsntEnough, playingIsSeen */
    @Test
    fun aSeekIsntPlayingButWhatPlaysAfterItIs() {
        for (to in listOf(610_000L, 590_000L, 0L)) {
            assertFalse("to $to", seen(*start, Look(to, 4_000, true)))
            assertTrue("to $to", seen(*start, Look(to, 4_000, true), Look(to + 1_000, 5_000, true)))
        }
        assertFalse("while it's paused", seen(Look(600_000, 0, false), Look(630_000, 60_000, false), Look(630_000, 61_000, true)))
        // (asked for on the phone: the TV can still tell the old place once)
        val asked = start.fold(CastMoving(), CastMoving::look).jump()
        assertFalse(asked.look(Look(600_000, 3_100, true)).look(Look(604_000, 3_400, true)).seen)
        assertTrue(asked.look(Look(604_000, 3_400, true)).look(Look(605_000, 4_400, true)).seen)
    }

    /** A TV that starts at the nearest whole picture, before or after the place it was sent */
    @Test
    fun theFirstPictureCanBeElsewhere() {
        assertFalse(seen(Look(600_000, 0, true), Look(598_200, 500, true)))
        assertFalse(seen(Look(600_000, 0, true), Look(602_500, 500, true)))
        assertTrue(seen(Look(600_000, 0, true), Look(598_200, 500, true), Look(599_200, 1_500, true)))
    }

    @Test
    fun aFasterVideoGoesFurtherInTheSameTime() {
        assertFalse(seen(Look(0, 0, true), Look(3_500, 2_000, true)))
        assertTrue(seen(Look(0, 0, true, speed = 1.5), Look(3_500, 2_000, true, speed = 1.5)))
    }

    /** seenStays */
    @Test
    fun onceSeenItStaysSo() {
        val moving = CastMoving().look(Look(0, 0, true)).look(Look(1_000, 1_000, true))
        assertTrue(moving.seen)
        assertEquals(moving, moving.look(Look(0, 2_000, false)))
        assertEquals(moving, moving.jump())
    }
}
