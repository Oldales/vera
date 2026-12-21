package com.notdxbi.dxbi.tv.phone.ui.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LumiMarkPhysicsTest {
    private val ms = 1_000_000L

    @Test
    fun tripleTapAfterLongIdleSleepIsACombo() {
        val p = LumiMarkPhysics()
        val t0 = 10_000 * ms
        // The loop wakes on the first tap, then credits the whole sleep before it to the idle timers.
        p.onTap(t0)
        p.skipIdle(5f)
        p.step(0.016f, LumiMood.Idle)
        p.onTap(t0 + 200 * ms)
        p.onTap(t0 + 400 * ms)
        assertTrue("third quick tap must start the combo", p.comboTimer > 0f)
    }

    @Test
    fun tapsFurtherApartThanTheWindowDoNotCombo() {
        val p = LumiMarkPhysics()
        val t0 = 10_000 * ms
        p.onTap(t0)
        p.onTap(t0 + 1_500 * ms)
        p.onTap(t0 + 3_000 * ms)
        assertEquals(0f, p.comboTimer, 0f)
    }

    @Test
    fun expressionTimersFollowRealTimeWhenFramesDrop() {
        val p = LumiMarkPhysics()
        p.onTap(10_000 * ms)
        p.onTap(10_100 * ms)
        p.onTap(10_200 * ms)
        assertTrue(p.comboTimer > 0f)
        // Sustained 15 fps: the combo must end within its real length (about 1.25 s), not stretch to ~2 s.
        repeat(22) { p.step(1f / 15f, LumiMood.Idle) }
        assertEquals(0f, p.comboTimer, 0f)
    }
}
