package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BorrowAutoResumeTest {

    @Test
    fun `mayAutoBorrow waits for known duration, 15s buffered ahead, and playing`() {
        assertFalse(BorrowRules.mayAutoBorrow(videoMs = 0L, aheadMs = 20_000L, isPlaying = true))
        assertFalse(BorrowRules.mayAutoBorrow(videoMs = -1L, aheadMs = 20_000L, isPlaying = true))
        assertFalse(BorrowRules.mayAutoBorrow(videoMs = 120_000L, aheadMs = 14_999L, isPlaying = true))
        assertFalse(BorrowRules.mayAutoBorrow(videoMs = 120_000L, aheadMs = 20_000L, isPlaying = false))
        assertTrue(BorrowRules.mayAutoBorrow(videoMs = 120_000L, aheadMs = 15_000L, isPlaying = true))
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
