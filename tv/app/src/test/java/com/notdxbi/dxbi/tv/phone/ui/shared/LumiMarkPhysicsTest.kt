package com.notdxbi.dxbi.tv.phone.ui.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LumiMarkPhysicsTest {
    private val ms = 1_000_000L

    @Test
    fun savedCheeksAndFittedCrownsFollowTheHopEvenWhenTheThirdTapInterruptsIt() {
        for (size in LumiBodySize.entries) for (id in listOf("none", "sailor", "acorn")) {
            val look = LumiAppearance(sizeId = size.id, accessoryId = id, eyewearId = "bookworm")
            val mark = LumiMarkPhysics(LumiMood.Idle, look)
            val expected = LumiSpiralChoreo.Pose()
            repeat(3) { i ->
                mark.onTap((10_000 + i * 290) * ms)
                repeat(if (i == 2) 125 else 29) {
                    mark.step(.01f, LumiMood.Idle)
                    val p = mark.pose
                    val tip = -81f + p.wickDy - look.accessory.liftAt(p.sy)
                    assertTrue(p.starSize > 0f)
                    assertTrue(p.starY + 37f * p.starSize < tip * p.sy)
                    assertTrue(67.5f + p.bodyDy + p.starY - 37f * p.starSize >= -look.artworkWidth / 2)
                    // (the shape it had in the hop before gives way first)
                    if (mark.comboTimer > 0f && mark.comboTimer < 1.13f) {
                        sampleSpiralHop(p.hopMs, expected, size)
                        assertEquals(expected.hatMotion, p.hatMotion, .0001f)
                        assertEquals(expected.puff, p.puff, .0001f)
                    }
                }
            }
        }
    }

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

    @Test
    fun onlyTheThirdTapGetsTheSpinningStarAndBurst() {
        val p = LumiMarkPhysics()
        repeat(2) { i ->
            p.onTap((10_000 + i * 200) * ms)
            repeat(20) { p.step(.01f, LumiMood.Idle) }
            assertEquals(0f, p.comboTimer, 0f)
            assertTrue(p.pose.starAngle in -6f..10f)
        }
        val height = p.pose.bodyDy
        p.onTap(10_400 * ms)
        p.step(.01f, LumiMood.Idle)
        assertEquals(height, p.pose.bodyDy, .5f)
        assertTrue(p.comboTimer > 1.2f && p.sparkProgress < .02f)
        var maxAngle = 0f
        var minY = 0f
        repeat(130) {
            p.step(.01f, LumiMood.Idle)
            val a = p.pose
            maxAngle = maxOf(maxAngle, a.starAngle)
            minY = minOf(minY, a.bodyDy)
            assertTrue(67.5f + a.bodyDy + a.starY - 37f * a.starSize >= -90f)
            assertTrue(a.starY + 37f * a.starSize < (-81f + a.wickDy) * a.sy)
        }
        assertTrue(maxAngle > 175f && minY < -10f)
        assertEquals(-6f, p.pose.starAngle, .1f)
        assertEquals(0f, p.comboTimer, 0f)
        assertEquals(0f, p.pose.bodyDy, .001f)
        // The star swings out, then Lumi sleeps until the next look.
        repeat(60) { p.step(.01f, LumiMood.Idle) }
        assertTrue(p.idleWaitS(LumiMood.Idle) > 0f)
    }

    @Test
    fun lumiStaysUprightAfterTheCheerWhereverTheIdleLoopWas() {
        for (mood in listOf(LumiMood.Idle, LumiMood.Empty, LumiMood.Welcome)) for (before in 0..41) {
            val p = LumiMarkPhysics(mood)
            p.skipIdle(before * .1f)
            repeat(3) { p.onTap((10_000 + it * 200) * ms) }
            while (p.comboTimer > 0f) p.step(.01f, mood)
            repeat(240) {
                assertEquals("$mood, $before", 0f, p.pose.leanDeg, .001f)
                assertEquals(0f, p.faceX, .001f)
                p.step(.01f, mood)
            }
            repeat(70) { p.step(.01f, mood) }
            assertTrue("the idle glance still comes back", p.faceX > 0f)
        }
        // The Party greeting must not play again.
        val party = LumiMarkPhysics(LumiMood.Party)
        party.skipIdle(5f)
        repeat(3) { party.onTap((10_000 + it * 200) * ms) }
        repeat(200) { party.step(.01f, LumiMood.Party) }
        assertEquals(0f, party.spark, 0f)
    }

    @Test
    fun tapSoftensInFlightAndLandsBeforeTheSmileFades() {
        val p = LumiMarkPhysics()
        p.onTap()
        p.skipIdle(4.2f)
        repeat(29) { p.step(.01f, LumiMood.Idle) }
        assertTrue(p.pose.round > 0f && p.pose.drop > 0f && p.pose.bodyDy < 0f)
        assertTrue(p.pose.cheeks > 0f && p.pose.joy == 1f)
        repeat(21) { p.step(.01f, LumiMood.Idle) }
        assertEquals(0f, p.pose.bodyDy + p.pose.drop * p.pose.sy, .1f)
        assertTrue(p.spark > 0f && p.pose.joy > .9f)
    }

    @Test
    fun petFollowsTheHandAndOnlyRewardsACompletedHold() {
        for (success in listOf(false, true)) {
            val p = LumiMarkPhysics()
            p.onHoldStart(-1f)
            repeat(40) { p.step(.01f, LumiMood.Idle) }
            assertTrue(p.pose.leanDeg < -3f && p.settled == 1f)
            p.onHoldMove(1f)
            repeat(40) { p.step(.01f, LumiMood.Idle) }
            assertTrue(p.pose.leanDeg > 3f)
            p.onHoldEnd(success)
            repeat(20) { p.step(.01f, LumiMood.Idle) }
            assertEquals(success, p.spark > 0f)
            assertEquals(success, p.pose.joy > 0f)
            repeat(80) { p.step(.01f, LumiMood.Idle) }
            assertEquals(0f, p.pose.leanDeg, .001f)
        }
    }

    @Test
    fun ambientExpressionsAndOnePartyGreetingOnTheTv() {
        fun at(mood: LumiMood, time: Float) = LumiMarkPhysics(mood, lively = false).also {
            it.skipIdle(time - .01f)
            it.step(.01f, mood)
        }
        val early = at(LumiMood.Idle, 1.85f)
        assertTrue(early.faceX > 0f && early.pose.leanDeg == 0f)
        assertTrue(at(LumiMood.Empty, 2.1f).pose.wonder > .9f)
        val loading = at(LumiMood.Loading, 1.6f)
        assertTrue(loading.pose.faceY < -3f && loading.pose.wonder == 1f)
        assertEquals(0f, loading.idleWaitS(LumiMood.Loading), 0f)
        assertEquals(1f, at(LumiMood.Error, 1.5f).concern, 0f)
        assertTrue(at(LumiMood.Party, .8f).spark > 0f)
        assertEquals(0f, at(LumiMood.Party, 5f).spark, 0f)
    }
}
