package com.notdxbi.dxbi.tv.phone.ui.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** One screen fading into the next with Remove animations on; the rules are proved in vera/proofs/CalmFadeSpec.lean */
class CalmFadeTest {
    private fun fade(frame: Float): List<Float> {
        val seen = mutableListOf(1f)
        var clock = 0f
        while (seen.last() > 0f) {
            clock = CalmFade.after(clock, frame)
            seen += CalmFade.left(clock)
        }
        return seen
    }

    @Test fun `it lasts as long as DESIGN says, at any frame rate`() {
        assertEquals(120, VeraMotion.Dur.Calm)
        for (frame in listOf(4f, 8f, 10f, 20f)) assertEquals(VeraMotion.Dur.Calm / frame, (fade(frame).size - 1).toFloat(), 1f)
    }

    @Test fun `the old screen only ever goes`() {
        val seen = fade(1000f / 60)
        assertEquals(seen.sortedDescending(), seen)
        assertEquals(0f, seen.last(), 0f)
    }

    @Test fun `a new screen that takes long to come up still fades in`() {
        assertEquals(88f / 120, CalmFade.left(CalmFade.after(0f, 700f)), 1e-4f)
    }

    @Test fun `only another screen without a flight of its own fades`() {
        fun fades(from: String?, to: String?, grows: Boolean = false, flying: Boolean = false, refits: Boolean = false) =
            CalmFade.fades(from, to, grows, flying, refits)
        assertTrue(fades("home", "library"))
        assertFalse(fades("home", "home"))
        assertFalse(fades("home", "title", grows = true))
        assertFalse(fades("title", "home", flying = true))
        // (on its side, with the rail going away)
        assertFalse(fades("profile", "settings", refits = true))
        // (the first screen of all, and none)
        assertFalse(fades(null, "home"))
        assertFalse(fades("home", null))
    }

    @Test fun `the tab bar comes and goes with its screen`() {
        assertEquals(1f, CalmFade.bar(was = 1f, has = true, left = .4f), 0f)
        assertEquals(.4f, CalmFade.bar(was = 1f, has = false, left = .4f), 0f)
        assertEquals(.6f, CalmFade.bar(was = 0f, has = true, left = .4f), 1e-6f)
        // (Back while it was half gone: it goes on from there)
        assertEquals(.5f, CalmFade.bar(was = .5f, has = true, left = 1f), 0f)
        assertEquals(1f, CalmFade.bar(was = .5f, has = true, left = 0f), 0f)
    }
}
