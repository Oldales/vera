package com.notdxbi.dxbi.tv

import androidx.media3.common.Format
import com.notdxbi.dxbi.tv.playback.VeraFrameClock
import org.junit.Assert.assertEquals
import org.junit.Test

/** Signs move with the frame on screen, not with the sound */
class VeraFrameClockTest {
    private var nowMs = 0L
    private var told = 0
    private val clock = VeraFrameClock({ nowMs * 1_000_000 }) { _, _ -> told++ }

    private fun frame(timeMs: Long, shownMs: Long) = clock.onVideoFrameAboutToBeRendered(timeMs * 1000, shownMs * 1_000_000, Format.Builder().build(), null)

    @Test
    fun itIsTheTimeOfTheFrameOnScreen() {
        nowMs = 1000
        frame(40_000, 990)
        frame(40_042, 1032)
        frame(40_083, 1073)
        assertEquals("the sound is behind", 40_000, clock.at(39_900))
        nowMs = 1010
        assertEquals("shows by the time a drawing does", 40_042, clock.at(39_910))
        nowMs = 9000
        assertEquals("the last one stays while paused", 40_083, clock.at(39_920))
        assertEquals(3, told)
    }

    @Test
    fun withoutAFrameItIsThePlayersOwn() {
        assertEquals(5000, clock.at(5000))
        nowMs = 1000
        frame(40_000, 2000)
        assertEquals("not on screen yet", 39_990, clock.at(39_990))
        nowMs = 2000
        assertEquals("a jump: that frame is from before it", 90_000, clock.at(90_000))
        frame(90_010, 2000)
        assertEquals(90_010, clock.at(90_000))
    }

    @Test
    fun itOnlyKeepsAFew() {
        for (i in 0L..1000L) frame(i * 40, i * 40)
        nowMs = 40_000
        assertEquals(40_000, clock.at(40_100))
        nowMs = 0
        assertEquals("long gone", 7, clock.at(7))
    }
}
