package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.roundToLong

/** The TV's picture mode for a film (TvFrameRateSpec.lean) */
class VeraFilmModeTest {
    private fun hz(id: Int, rate: Int) = VeraMode(id, 3840, 2160, rate)
    private fun hd(id: Int, rate: Int) = VeraMode(id, 1920, 1080, rate)
    private val tv = listOf(
        hz(1, 60000), hz(2, 59940), hz(3, 50000), hz(4, 30000), hz(5, 29970), hz(6, 25000), hz(7, 24000), hz(8, 23976), hd(9, 23976), hd(10, 60000),
    )
    private val film23 = 41_708_333L
    private val film25 = 40_000_000L
    private val film29 = 33_366_667L
    private fun asked(film: Long, home: VeraMode, modes: List<VeraMode>) = VeraFilmMode.choose(VeraFilmMode.known(film), home, modes)?.id ?: 0

    @Test fun `each rate gets its own mode, 23_976 not 24`() {
        assertEquals(listOf(8, 7, 6, 5, 3, 2), listOf(film23, 41_666_667L, film25, film29, 20_000_000L, 16_683_333L).map { asked(it, tv[0], tv) })
    }

    @Test fun `multiples do, and 59_94 is none of 23_976`() {
        assertEquals(2, asked(film23, hz(1, 60000), listOf(hz(1, 60000), hz(2, 47952))))
        assertEquals(2, asked(film29, hz(1, 60000), listOf(hz(1, 60000), hz(2, 59940))))
        assertEquals(2, asked(film25, hz(1, 60000), listOf(hz(1, 60000), hz(2, 50000))))
        assertEquals(2, VeraFilmMode.tier(film23, hz(1, 59940)))
        assertEquals(0, VeraFilmMode.tier(film23, hz(1, 119880)))
    }

    @Test fun `a TV that suits the film already is left alone`() {
        assertEquals(0, asked(film29, hz(2, 59940), tv))
        assertEquals(0, asked(film23, hz(1, 119880), tv))
        assertEquals(0, asked(film23, tv[7], tv))
    }

    @Test fun `24 when there is no 23_976, and nothing when nothing suits`() {
        assertEquals(7, asked(film23, hz(1, 60000), listOf(hz(1, 60000), hz(7, 24000))))
        assertEquals(8, asked(film23, hz(7, 24000), tv))
        assertEquals(0, asked(film29, hz(1, 60000), listOf(hz(1, 60000), hz(7, 24000))))
        assertEquals(0, asked(film25, hz(1, 60000), listOf(hz(1, 60000), hz(2, 59940), hz(7, 24000), hz(8, 23976))))
    }

    @Test fun `never another resolution, less HDR, or what comes without a black screen`() {
        assertEquals(0, asked(film23, hz(1, 60000), listOf(hz(1, 60000), hd(9, 23976))))
        assertEquals(9, asked(film23, hd(10, 60000), tv))
        assertEquals(0, asked(film23, hz(1, 60000), listOf(hz(1, 60000), hz(8, 23976).copy(hdr = false))))
        assertEquals(0, asked(film23, hz(1, 60000), listOf(hz(1, 60000), hz(8, 23976).copy(free = true))))
    }

    @Test fun `an unknown rate changes nothing`() {
        assertNull(VeraFilmMode.choose(null, tv[0], tv))
        for (ns in listOf(0L, -1L, 1_000_000L, 1_000_000_000L, Long.MAX_VALUE)) assertNull(VeraFilmMode.known(ns))
        for (rate in listOf(-1f, 0f, 1f, 1000f, Float.NaN, Float.POSITIVE_INFINITY)) assertNull(VeraFilmMode.ofRate(rate))
    }

    @Test fun `rates as MP4s and playlists write them`() {
        assertEquals(8, asked(VeraFilmMode.ofRate(23.976f)!!, tv[0], tv))
        assertEquals(8, asked(VeraFilmMode.ofRate(23.98f)!!, tv[0], tv))
        assertEquals(7, asked(VeraFilmMode.ofRate(24f)!!, tv[0], tv))
        assertEquals(5, asked(VeraFilmMode.ofRate(29.97003f)!!, tv[0], tv))
        // (pictures that don't last equally long: an average that is no TV's rate)
        assertEquals(0, asked(VeraFilmMode.ofRate(23.4f)!!, tv[0], tv))
    }

    /** Against the same rules worked out another way, in decimals, on every film from 20 to 61 pictures a second */
    @Test fun `every film and every home, checked in decimals`() {
        fun worst(hz: Double, fps: Double): Double {
            val n = (hz / fps).roundToLong()
            return if (n == 0L) 1.0 else abs(hz / fps - n) / n
        }
        for (k in 2000..6100) {
            val fps = k / 100.0
            val film = (1e9 / fps).roundToLong()
            for (home in tv) {
                val pick = VeraFilmMode.choose(film, home, tv)
                val stays = worst(home.rate / 1000.0, fps)
                if (pick == null) {
                    if (stays > 0.0021) assertTrue("$fps at ${home.rate}", tv.filter { it.width == home.width }.all { worst(it.rate / 1000.0, fps) > 0.0019 })
                } else {
                    assertEquals(home.width to home.height, pick.width to pick.height)
                    val gets = worst(pick.rate / 1000.0, fps)
                    assertTrue("$fps at ${home.rate}: ${pick.rate}", gets < stays && gets <= 0.0021)
                }
            }
        }
    }

    @Test fun `Android's own setting decides since 12, Vera's before`() {
        for (switch in listOf(true, false)) {
            assertTrue(VeraFilmMode.allowed(31, 2, switch))
            for (pref in listOf(-1, 0, 1)) assertFalse(VeraFilmMode.allowed(34, pref, switch))
            assertEquals(switch, VeraFilmMode.allowed(30, 2, switch))
        }
    }

    @Test fun `it waits for the mode, and for the picture after it`() {
        val hold = VeraModeHold(true, 1)
        assertFalse(hold.free)
        hold.decide(8, 100)
        assertEquals(8, hold.ask)
        assertEquals(3100L, hold.due())
        hold.display(8, 900)
        hold.display(8, 1500)
        assertEquals(2900L, hold.due())
        hold.tick(2899)
        assertFalse(hold.free)
        hold.tick(2900)
        assertTrue(hold.free)
        assertNull(hold.due())
        // (and nothing after that changes the request)
        hold.decide(7, 3000)
        hold.display(1, 3000)
        hold.tick(99_999)
        assertEquals(8, hold.ask)
    }

    @Test fun `a mode that never comes is let go`() {
        val hold = VeraModeHold(true, 1)
        hold.decide(8, 0)
        hold.tick(2999)
        assertFalse(hold.free)
        hold.tick(3000)
        assertTrue(hold.free)
        assertEquals(0 to 8, hold.ask to hold.refused)
        hold.leave()
        hold.back(5000)
        assertEquals(0, hold.ask)
        assertTrue(hold.free)
    }

    @Test fun `a TV that keeps changing starts after five seconds`() {
        val hold = VeraModeHold(true, 1)
        hold.decide(8, 0)
        for ((mode, at) in listOf(8 to 500L, 1 to 1500L, 8 to 2900L, 1 to 4000L, 8 to 4100L)) hold.display(mode, at)
        hold.tick(4999)
        assertFalse(hold.free)
        assertEquals(5000L, hold.due())
        hold.tick(5000)
        assertTrue(hold.free)
        assertEquals(8, hold.ask)
    }

    @Test fun `the next episode`() {
        val first = VeraModeHold(true, 1).apply { decide(8, 0); display(8, 500); tick(2500) }
        // the same rate: no wait, and the request is there from the start
        val same = VeraModeHold(true, 8, first.handOver())
        assertEquals(8, same.ask)
        same.decide(8, 10)
        assertTrue(same.free)
        assertEquals(1 to 8, same.handOver())
        // another: straight there, home stays the first one's
        val other = VeraModeHold(true, 8, same.handOver()).apply { decide(6, 10) }
        assertEquals(6, other.ask)
        assertFalse(other.free)
        assertEquals(1, other.home)
        // unknown: home again before it starts
        val unknown = VeraModeHold(true, 8, same.handOver()).apply { decide(0, 0) }
        assertEquals(0, unknown.ask)
        assertFalse(unknown.free)
        unknown.display(1, 700)
        unknown.tick(2700)
        assertTrue(unknown.free)
        assertNull(unknown.handOver())
    }

    @Test fun `the background lets go, and coming back asks again`() {
        val hold = VeraModeHold(true, 1).apply { decide(8, 0); display(8, 500); tick(2500); leave() }
        assertEquals(0, hold.ask)
        // (the TV went home meanwhile, so the film waits for it once more)
        hold.display(1, 6000)
        hold.back(9000)
        assertEquals(8, hold.ask)
        assertFalse(hold.free)
        hold.display(8, 9700)
        hold.tick(11_699)
        assertFalse(hold.free)
        hold.tick(11_700)
        assertTrue(hold.free)
        // (a rate that comes meanwhile waits)
        val early = VeraModeHold(true, 1).apply { leave(); decide(8, 50) }
        assertEquals(0, early.ask)
        assertTrue(early.free)
        early.back(60)
        assertEquals(8, early.ask)
        assertFalse(early.free)
        // (gone so shortly that the TV never changed)
        val short = VeraModeHold(true, 1).apply { decide(8, 0); display(8, 500); tick(2500); leave(); back(4000) }
        assertTrue(short.free)
    }

    @Test fun `a mode that only just came is waited out, whoever asked for it`() {
        val spare = VeraModeHold(true, 8, 1 to 8, moved = 1000)
        assertEquals(8, spare.ask)
        spare.decide(8, 1500)
        assertFalse(spare.free)
        assertEquals(3000L, spare.due())
        spare.tick(2999)
        assertFalse(spare.free)
        spare.tick(3000)
        assertTrue(spare.free)
        // (seen to change before the film's rate was known)
        val late = VeraModeHold(true, 1, 1 to 8).apply { display(8, 400); decide(8, 900) }
        assertFalse(late.free)
        assertEquals(2400L, late.due())
        assertTrue(VeraModeHold(true, 1, 1 to 8).apply { display(8, 400); decide(8, 2400) }.free)
    }

    @Test fun `not allowed, nothing is asked and nothing waits`() {
        val hold = VeraModeHold(false, 1, 1 to 8)
        fun nothing() = assertTrue(hold.free && hold.ask == 0 && hold.due() == null && hold.handOver() == null)
        nothing()
        hold.decide(8, 0); nothing()
        hold.display(8, 1); nothing()
        hold.leave(); nothing()
        hold.back(5); nothing()
        hold.tick(9999); nothing()
    }
}
