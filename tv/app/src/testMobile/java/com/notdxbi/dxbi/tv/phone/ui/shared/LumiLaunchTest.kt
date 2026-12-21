package com.notdxbi.dxbi.tv.phone.ui.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LumiLaunchTest {
    private val motion = LaunchIntro.Motion()
    private fun at(ms: Int) = motion.sample(ms.toDouble(), 1535.0)

    @Test
    fun splashAndCalmKeepTheOriginalOutlineEvenAfterSamplingTheFlight() {
        at(1750)
        val p = at(0)
        assertEquals(0f, motion.softness, 0f)
        assertEquals(1f, p.sx, 0f)
        assertEquals(1f, p.sy, 0f)
        assertEquals(0f, p.bodyDy, 0f)
        assertEquals(0f, p.bend, 0f)
        assertEquals(0f, p.wickDy, 0f)
        assertEquals(0f, p.joy + p.wonder + p.cheeks + p.lids, 0f)
        at(95)
        assertEquals(0f, motion.softness, 0f)
        at(160)
        assertTrue(motion.softness in 0.5f..0.7f)
        at(210)
        assertEquals(1f, motion.softness, 0f)
    }

    @Test
    fun softLandingMatchesTheApprovedLaunchStudy() {
        // Measurements from the 412 x 915 Soft Landing study, before the gaze rotation.
        assertEquals(0.9359f, at(210).sy, 0.0001f)
        assertEquals(1f, at(440).wonder, 0f)
        val apex = at(480)
        assertEquals(-64.2167f, apex.bodyDy, 0.002f)
        assertEquals(14.852f, apex.drop, 0.001f)
        assertEquals(-0.4747f, apex.bend, 0.001f)
        assertEquals(-0.3361f, apex.wickDy, 0.001f)
        assertEquals(0f, apex.cheeks, 0f)
        val fall = at(610)
        assertEquals(0.6409f, fall.cheeks, 0.001f)
        assertEquals(-34.7684f, fall.bodyDy, 0.002f)
        assertEquals(15.2495f, at(650).drop, 0.001f)
        assertEquals(0.9221f, at(710).sy, 0.0001f)
        assertEquals(0f, at(710).drop, 0f)
    }

    @Test
    fun bellyClearsFloorUntilLandingThenSpreadsInPlace() {
        for (ms in 0..1210) {
            val p = at(ms)
            val bottom = p.bodyDy + p.drop * p.sy
            if (ms in 271..649) assertTrue("contact at $ms", bottom < 0f)
            else assertEquals("floating at $ms", 0f, bottom, 0.001f)
        }
    }

    @Test
    fun secondHopFollowsTheReturningStarAndResets() {
        val p = at(1750)
        assertEquals(1f, p.joy, 0f)
        assertEquals(2.9096f, p.drop, 0.001f)
        assertEquals(1.0323f, p.sy, 0.0001f)
        assertEquals(0f, motion.sample(1750.0, 1800.0).drop, 0f)
        assertEquals(2.9096f, motion.sample(2015.0, 1800.0).drop, 0.001f)
        assertEquals(0f, at(1935).drop, 0f)
        assertEquals(0f, at(2010).joy, 0f)
    }
}
