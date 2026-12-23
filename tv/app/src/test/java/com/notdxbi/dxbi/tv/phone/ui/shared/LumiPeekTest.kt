package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LumiPeekTest {
    @Test
    fun watchCatchOpenSmileAndSettle() {
        val motion = LumiPeek(LumiCatalog.accessoryOf(null))
        val p = motion.pose
        motion.sample(440f)
        assertTrue(p.gazeX < -0.7f && p.wonder > 0.99f && p.bodyDy > 0f)
        motion.sample(940f)
        assertEquals(29.4781f, p.clearance, 0.001f)
        assertTrue(motion.open < 0.02f)
        motion.sample(908f)
        assertTrue("eyes on the star until it touches", p.wonder > 0.95f && p.lids < 0.05f)
        motion.sample(985f)
        assertEquals("then shut", 1f, p.lids, 0f)
        motion.sample(1120f)
        assertEquals(1f, motion.open, 0f)
        assertTrue(p.cheeks > 0f)
        motion.sample(1400f)
        assertTrue(p.lids == 1f && p.joy == 1f)
        motion.sample(1820f)
        assertEquals(0f, p.joy, 0f)
        assertEquals(0f, p.bodyDy, 0.001f)
        assertEquals(0.13f, LumiPeek.beam(1.82f), 0.001f)
    }

    @Test
    fun seatedTipTracksWickOrFittedHatThroughOpeningAndLean() {
        for (id in listOf("none", "sailor", "acorn", "beret", "nightcap")) {
            val hat = LumiCatalog.accessoryOf(id)
            val motion = LumiPeek(hat)
            val p = motion.pose
            var lastY = 0f
            for (ms in 0..1900) {
                motion.sample(ms.toFloat(), shift = 2f, tilt = 3f, extraSY = 0.96f)
                assertTrue(p.starX.isFinite() && p.starY.isFinite())
                if (ms > 0) assertTrue("$id at $ms", abs(lastY - p.starY) < 1.5f)
                lastY = p.starY
                if (ms < 957) continue
                val lean = Math.toRadians(p.leanDeg.toDouble())
                val turn = Math.toRadians(p.starAngle.toDouble())
                val x = (13 + p.bend) * p.sx
                val y = (-81 + p.wickDy - hat.liftAt(p.sy)) * p.sy
                val radius = (3.8 + 33.2 * motion.open) * 0.86
                assertEquals(p.bodyDx + x * cos(lean) - y * sin(lean), p.starX - radius * sin(turn), 0.001)
                assertEquals(p.bodyDy + y * cos(lean) + x * sin(lean) - 4 - p.starHop, p.starY + radius * cos(turn), 0.001)
            }
        }
    }

    @Test
    fun replayHidesLightAndStartsBelowFrameWhileCalmIsAlreadySeated() {
        val stage = LumiStagePhysics.forStyle("lumi")
        val motion = LumiPeek(LumiCatalog.accessoryOf(null))
        stage.resetToCalm()
        motion.sample(stage.introElapsed * 1000f)
        assertEquals(1f, motion.open, 0f)
        assertEquals(0f, motion.pose.wonder, 0f)
        stage.replayIntro()
        assertTrue(stage.replayDipRemaining > 0f)
        motion.sample(stage.introElapsed * 1000f, dip = 1f)
        assertEquals(0f, motion.alpha, 0f)
        assertEquals(0f, motion.glow, 0f)
        val hidden = motion.pose.bodyDy
        repeat(20) { stage.step(0.01f) }
        assertTrue(stage.introElapsed < 0.04f)
        motion.sample(0f)
        assertEquals(hidden, motion.pose.bodyDy, 0.001f)
        assertEquals(0f, motion.open, 0f)
    }
}
