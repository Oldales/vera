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
        assertEquals(37.2087f, pose.dy * unit, 0.001f)
        assertEquals(1f, pose.lids, 0f)
        assertEquals(0f, pose.radius, 0.00001f)
    }

    @Test
    fun firstStudyCoordinatesAndExpressions() {
        // showLumi() from flare-star.html, 390 x 768, before Returning light.
        fun check(t: Float, x: Float, y: Float, angle: Float, hat: String = "none") {
            frame(t, hat)
            assertEquals(x, pose.starX, 0.002f)
            assertEquals(y, pose.starY, 0.002f)
            assertEquals(angle, pose.angle, 0.002f)
        }
        check(2.04f, 195f, 256.1426f, -94.0021f)
        assertEquals(1.8013f, pose.radius, 0.001f)
        check(2.60f, 199.5091f, 320.7942f, -0.86f)
        assertEquals(1f, pose.wonder, 0f)
        check(2.87f, 215.9941f, 519.5763f, -5.9319f)
        check(2.96f, 222.8827f, 536.5362f, -4.0992f)
        assertEquals(2.1726f, pose.wickDy, 0.001f)
        assertEquals(0.925f, pose.sy, 0.001f)
        check(3.13f, 213.4966f, 512.8526f, -6.1685f)
        assertEquals(1f, pose.joy, 0f)
        assertEquals(1f, pose.lids, 0f)
        check(3.28f, 214.7721f, 508.6604f, -6.2384f, "sailor")
        check(3.28f, 214.7458f, 497.9824f, -6.2384f, "acorn")
        for (hat in listOf("beret", "nightcap")) check(2.96f, 222.8827f, 536.5362f, -4.0992f, hat)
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
