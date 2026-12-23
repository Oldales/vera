package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LumiFlarePoseTest {
    private val pose = LumiFlarePose()
    private val unit = 390f * 0.74f / 136f

    private fun frame(t: Float, accessory: String = "none") {
        val hat = LumiCatalog.accessoryOf(accessory)
        pose.sample(t, hat.coversWick)
        pose.placeStar(
            t, 195f, 267.55f, 1f, unit, hat.fittedCrownLift,
            195f, 768f - unit + pose.dy * unit, pose.sx, pose.sy, pose.tilt,
        )
    }

    @Test
    fun roundLightBrakesAndHoldsBeforeBurst() {
        var previous = 0f
        for (ms in 0..1280) {
            frame(ms / 1000f)
            assertTrue(pose.approach >= previous - 0.000002f)
            previous = pose.approach
        }
        for (ms in 1280..1480) {
            frame(ms / 1000f)
            assertEquals(1f, pose.approach, 0f)
            assertEquals(13.8f, pose.emberRadius, 0f)
            assertEquals(1f, pose.emberAlpha, 0f)
        }
        frame(1.87f)
        assertEquals(0f, pose.emberAlpha, 0f)
        assertEquals(30.0733f, pose.dy * unit, 0.001f)
        assertEquals(0.9873f, pose.lids, 0.001f)
        assertEquals(0f, pose.radius, 0.00001f)
    }

    @Test
    fun lumiReachesHoldsItsBreathAndStartsAtTheBurst() {
        // Values from the approved page's own code (lumi-motion-1223/study/expect.mjs).
        fun check(t: Float, sx: Float, sy: Float, startled: Float, lit: Float) {
            frame(t)
            assertEquals(sx, pose.sx, 0.0002f)
            assertEquals(sy, pose.sy, 0.0002f)
            assertEquals(startled, pose.startled, 0.0002f)
            assertEquals(lit, pose.litTop, 0.0002f)
        }
        check(1.20f, 0.9800f, 1.0360f, 0f, 0.3362f)
        check(1.52f, 1.0520f, 0.9340f, 0f, 0.4919f)
        check(1.68f, 0.9640f, 1.0660f, 1f, 0.4354f)
        assertEquals("the eyes stay open for the burst", 0f, pose.lids, 0f)
        check(1.87f, 1.0439f, 0.9382f, 0.0055f, 0.92f)
        assertEquals(0.85f, pose.litAll, 0f)
    }

    @Test
    fun theStarBouncesOnceAndTheLightLeavesNothingBehind() {
        // LumiFlareSpec.lean: home before 2995 ms and from 3370 ms, off the wick in between, never into it.
        for (ms in 2870..4600) {
            pose.sample(ms / 1000f, false)
            if (ms <= 2994 || ms >= 3371) assertEquals("$ms", 0f, pose.hop, 0.001f) else assertTrue("$ms", pose.hop >= 0f)
        }
        frame(3.1825f)
        assertEquals(9.5f, pose.hop, 0.001f)
        frame(4f)
        assertEquals(0f, pose.litTop + pose.litAll + pose.litNear, 0f)
        for (ms in 0..6000 step 40) {
            pose.sample(ms / 1000f, false, calm = true)
            assertEquals("no light in Calm", 0f, pose.litTop + pose.litAll + pose.litNear, 0f)
        }
    }

    @Test
    fun firstStudyCoordinatesAndExpressions() {
        // 390 x 768, from the approved page's own code (lumi-motion-1223/study/expect.mjs).
        fun check(t: Float, x: Float, y: Float, angle: Float, hat: String = "none") {
            frame(t, hat)
            assertEquals(x, pose.starX, 0.003f)
            assertEquals(y, pose.starY, 0.003f)
            assertEquals(angle, pose.angle, 0.003f)
        }
        check(2.04f, 195f, 256.1426f, -94.1496f)
        assertEquals(1.8013f, pose.radius, 0.001f)
        check(2.60f, 199.4341f, 320.5565f, -0.86f)
        assertEquals(1f, pose.wonder, 0f)
        assertEquals(0.3716f, pose.litNear, 0.001f)
        check(2.87f, 215.5286f, 518.3489f, -6f)
        check(2.95f, 225.9033f, 550.8956f, -3.6824f)
        assertEquals(5.5014f, pose.wickDy, 0.001f)
        assertEquals(0.8813f, pose.sy, 0.001f)
        check(3.13f, 223.5293f, 492.2520f, -3.8668f)
        assertEquals(8.7552f, pose.hop, 0.001f)
        assertEquals(1f, pose.joy, 0f)
        assertEquals(1f, pose.lids, 0f)
        check(3.425f, 214.9734f, 528.7687f, -6.0237f)
        check(3.28f, 212.7669f, 488.5373f, -6.5324f, "sailor")
        check(3.28f, 212.6834f, 477.5466f, -6.5324f, "acorn")
        for (hat in listOf("beret", "nightcap")) check(2.95f, 225.9033f, 550.8956f, -3.6824f, hat)
    }

    @Test
    fun restingTipKeepsClearThroughDragAndCalm() {
        for (lift in listOf(0f, 4f, 9f)) for (rotation in listOf(-8f, 0f, 8f)) {
            pose.sample(6f, lift > 0f, calm = true)
            pose.placeStar(6f, 195f, 267.55f, 1f, unit, lift, 188f, 760f, 1.07f, 0.94f, rotation)
            val a = rotation * PI.toFloat() / 180f
            val wickY = 760f + (13f * 1.07f * sin(a) - (81f + lift) * 0.94f * cos(a)) * unit
            val lowerTip = pose.starY + 37f * pose.radius * cos(pose.angle * PI.toFloat() / 180f)
            assertEquals(4f, (wickY - lowerTip) / unit, 0.001f)
        }
        assertTrue(0.62f * 0.72f * LumiFlarePose.BEAM < 0.09f)
    }

    @Test
    fun slowFramesStayOnTimeAndHandoffCannotCountTheSameFrameTwice() {
        val flare = LumiStagePhysics(flareMode = true)
        val baseline = 1_000_000_000L
        flare.advanceTo(baseline)
        for (i in 1..41) {
            val now = baseline + i * 70_000_000L
            assertTrue(flare.advanceTo(now))
            assertTrue(!flare.advanceTo(now))
        }
        assertEquals(LumiFlarePose.LAND, flare.introElapsed, 0.00001f)
        flare.advanceTo(baseline + 5_000_000_000L)
        assertEquals(LumiFlarePose.LAND + 0.08f, flare.introElapsed, 0.00001f)
        val classic = LumiStagePhysics()
        classic.advanceTo(baseline)
        classic.advanceTo(baseline + 70_000_000L)
        assertEquals(0.04f, classic.introElapsed, 0.00001f)
    }

    @Test
    fun replayStartsWithTheSameBodyAndNoOldStar() {
        val stage = LumiStagePhysics(flareMode = true)
        repeat(200) { stage.step(0.016f) }
        stage.replayIntro()
        pose.sample(stage.introElapsed, false, dip = 1f)
        val start = listOf(pose.dy, pose.sx, pose.sy, pose.tilt, pose.tip)
        repeat(12) { stage.step(0.016f) }
        frame(stage.introElapsed)
        listOf(pose.dy, pose.sx, pose.sy, pose.tilt, pose.tip).forEachIndexed { i, v ->
            assertEquals(start[i], v, 0.0001f)
        }
        assertEquals(0f, pose.radius, 0.00001f)
    }
}
