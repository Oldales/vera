package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BorrowAutoResumeTest {

    private fun may(video: Long = 1_200_000L, ahead: Long = 0L, left: Long = 1_200_000L, loading: Boolean = true, playing: Boolean = true, played: Long = 0L) =
        BorrowRules.mayResume(video, ahead, left, loading, playing, played)

    @Test
    fun `the video comes first - 15 s ahead, while it plays`() {
        assertFalse(may(ahead = 14_999L))
        assertTrue(may(ahead = 15_000L))
        assertFalse(may(ahead = 20_000L, playing = false))
        assertFalse(may(video = 0L, ahead = 20_000L))
        assertFalse(may(video = -1L, ahead = 20_000L, played = 60_000L))
    }

    @Test
    fun `and the sound still comes where 15 s ahead never will`() {
        assertTrue("the last 9 s, all loaded", may(ahead = 9_000L, left = 9_000L))
        assertTrue("a buffer full at 8 s", may(ahead = 8_000L, loading = false))
        assertFalse("a line that never gets far ahead", may(ahead = 3_000L, played = 29_999L))
        assertTrue(may(ahead = 3_000L, played = 30_000L))
    }

    @Test
    fun `automatic borrow never switches video on length mismatch`() {
        assertEquals(BorrowTurns.Answer.STAY, BorrowTurns.byItself(BorrowTurns.Answer.SWITCH))
        assertEquals(BorrowTurns.Answer.BORROW, BorrowTurns.byItself(BorrowTurns.Answer.BORROW))
        assertEquals(BorrowTurns.Answer.STAY, BorrowTurns.byItself(BorrowTurns.Answer.STAY))
        assertFalse(BorrowRules.sameLength(120_000L, 120_501L))
        assertTrue(BorrowRules.sameLength(120_000L, 120_500L))
    }
}
