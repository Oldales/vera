package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.VeraFrame
import com.notdxbi.dxbi.tv.playback.VeraFramePace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraFramePaceTest {
    private val pace = VeraFramePace()

    /** Frame [n] of a film: 23.976 a second, in whole ms as an MKV has them, at [speed] */
    private fun film(n: Int, speed: Int = 1) = VeraFrame(Math.round(n * 1001 / 24.0), 5_000_000_000 + n * 41_708_333L / speed)

    @Test
    fun aSteadyFilmsNextFrameIsKnown() {
        for (speed in 1..2) {
            pace.forget()
            for (n in 0..500) {
                val guess = pace.after(film(n, speed))
                if (n < 3) assertNull(guess) else {
                    assertEquals(film(n + 1, speed).timeMs.toDouble(), guess!!.timeMs.toDouble(), 1.0)
                    assertTrue(VeraFramePace.right(guess, film(n + 1, speed), 0, emptySequence()))
                }
            }
        }
    }

    @Test
    fun afterAJumpOrAStopItLooksAgain() {
        for (n in 0..10) pace.after(film(n))
        // (a jump: another place in the video, right away)
        assertNull(pace.after(VeraFrame(90_000, film(11).shownNs)))
        for (n in 0..10) pace.after(film(n))
        // (a stop: the next frame, but much later)
        assertNull(pace.after(VeraFrame(film(11).timeMs, film(11).shownNs + 2_000_000_000)))
        for (n in 0..10) pace.after(film(n))
        // (a frame left out)
        assertNull(pace.after(film(12)))
        assertNull(pace.after(film(13)))
        assertNull(pace.after(film(14)))
        assertNotNull(pace.after(film(15)))
    }

    @Test
    fun aGuessIsRightOnlyWithTheSameLines() {
        val guess = VeraFrame(1000, 0)
        fun right(timeMs: Long, shownMs: Long, vararg edges: Long, delay: Long = 0) =
            VeraFramePace.right(guess, VeraFrame(timeMs, shownMs * 1_000_000), delay, edges.asSequence())
        assertTrue(right(1000, 3, 1000, 1001))
        assertTrue(right(1001, 0, 1000, 1002))
        // (starts just then)
        assertFalse(right(1001, 0, 1001))
        assertFalse(right(999, 0, 1000))
        assertTrue(right(999, 0, 999))
        assertFalse(right(1001, 0, 501, delay = 500))
        // (another frame, or at another moment)
        assertFalse(right(1042, 0))
        assertFalse(right(1000, 20))
        // (lines not known)
        assertTrue(VeraFramePace.right(guess, VeraFrame(1000, 0), 0, null))
        assertFalse(VeraFramePace.right(guess, VeraFrame(1001, 0), 0, null))
    }
}
