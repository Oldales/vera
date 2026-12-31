package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Touch, the star and the nap on the three loading screens. The rules are in LumiTouchSpec.lean. */
class LumiTouchTest {
    private val styles = listOf("lumi", "lumi_flare", "lumi_spiral")

    /** Lumi's glances are random, and move the star a little: two stages with one [seed] glance the same way. */
    private fun stage(style: String, at: Float? = null, seed: Long? = null): LumiStagePhysics {
        val stage = LumiStagePhysics.forStyle(style)
        if (seed != null) LumiStagePhysics::class.java.getDeclaredField("rngState").apply { isAccessible = true }.setLong(stage, seed)
        // Entrance over, star home, the look up at it over too. For the Spiral, that is the quiet end of its cycle.
        val ready = at ?: when (style) { "lumi" -> 3.6f; "lumi_flare" -> 5.6f; else -> 3.3f }
        while (stage.introElapsed < ready) stage.step(DT)
        return stage
    }

    private fun LumiStagePhysics.run(seconds: Float, each: () -> Unit = {}) =
        repeat((seconds / DT).toInt()) { step(DT); each() }

    @Test
    fun aTapSquashesAtOnceAndBringsAMoodOnlyWhenItLifts() {
        for (style in styles) {
            val s = stage(style)
            s.pressBody(0.5f)
            assertEquals(LumiBuzz.Press, s.takeBuzz())
            assertEquals("asked once", LumiBuzz.None, s.takeBuzz())
            s.run(0.10f)
            assertTrue("$style gives under the finger", s.playSY < 0.95f && s.playSX > 1.03f)
            assertTrue("$style tips away from the side it is pressed on", s.playLean < -0.5f && s.playX < -0.5f)
            assertEquals(LumiStageReaction.Awe, s.reaction)
            s.releaseBody(lifted = true)
            assertEquals(style, LumiStageReaction.Happy, s.reaction)
            var top = 0f
            s.run(0.5f) { top = maxOf(top, s.playSY) }
            assertTrue("$style springs up past its own height", top > 1.02f)
            s.run(3f)
            assertEquals(1f, s.playSY, 0.004f)
        }
    }

    @Test
    fun aStillHoldPetsAndNeverPokes() {
        for (style in styles) {
            val s = stage(style)
            s.pokeDome()
            s.pokeDome()
            s.run(0.4f)
            assertEquals(LumiStageReaction.Irritated, s.reaction)
            s.pressBody(0f)
            s.run(0.36f)
            assertFalse(s.petting.on)
            s.run(0.08f)
            assertTrue(style, s.petting.on)
            assertEquals("$style is calmed", LumiStageReaction.Awe, s.reaction)
            s.run(0.5f)
            assertEquals(1f, s.petting.stroke, 0f)
            assertEquals(1f, s.petting.settled, 0f)
            s.releaseBody(lifted = true)
            s.run(0.35f)
            assertEquals("$style is glad of it", 1f, s.petting.cheer, 0.001f)
            assertEquals(LumiStageReaction.Awe, s.reaction)
            s.run(1f)
            assertEquals(0f, s.petting.stroke, 0f)
            assertEquals(0f, s.petting.cheer, 0f)
        }
    }

    @Test
    fun quickStrokesTickleAndSlowOnesDoNot() {
        fun strokes(gap: Float): Float {
            val s = stage("lumi_flare")
            s.pressBody(-0.4f)
            s.run(0.5f)
            var most = 0f
            repeat(6) { i ->
                s.dragBody(if (i % 2 == 0) 0.5f else -0.5f, 0f, 0f, moved = true)
                s.run(gap) { most = maxOf(most, s.petting.giggle) }
            }
            assertTrue("still petting", s.petting.on)
            s.releaseBody(lifted = true)
            s.run(1.2f)
            assertEquals("it stops laughing", 0f, s.petting.giggle, 0f)
            return most
        }
        assertEquals(1f, strokes(0.3f), 0.001f)
        assertEquals(0f, strokes(0.9f), 0f)
    }

    @Test
    fun aPullStretchesAndIsNotAPoke() {
        for (style in styles) {
            val s = stage(style)
            s.pressBody(0f)
            s.dragBody(0.2f, 30f, -90f, moved = true)
            s.run(0.45f)
            assertTrue("$style follows the finger up", s.playSY > 1.10f && s.playSX < 0.96f && s.playLean > 1f)
            assertFalse(s.petting.on)
            s.dragBody(0.2f, -30f, 4000f, moved = true)
            s.run(0.45f)
            assertTrue("only so far", s.playSY in 0.80f..0.92f)
            s.releaseBody(lifted = true)
            assertEquals(style, LumiStageReaction.Awe, s.reaction)
        }
    }

    @Test
    fun duringTheEntranceAPressOnlySquashesLightly() {
        for ((style, at) in listOf("lumi" to 0.3f, "lumi_flare" to 1f)) {
            val s = stage(style, at)
            s.pressBody(0f)
            var low = 1f
            s.run(0.3f) { low = minOf(low, s.playSY) }
            assertTrue(style, low in 0.86f..0.97f)
            s.releaseBody(lifted = true)
            assertEquals(LumiStageReaction.Awe, s.reaction)
        }
        // The finger lands in Flare's entrance and lifts after it, or stays down.
        for (hold in listOf(0.3f, 1.2f)) {
            val s = stage("lumi_flare", 2.9f)
            s.pressBody(0f)
            s.takeBuzz()
            s.dragBody(0f, 0f, -90f, moved = true)
            s.run(hold) { assertTrue("no stretching", s.playSY < 1.02f) }
            assertFalse(s.petting.on)
            s.releaseBody(lifted = true)
            assertEquals(LumiBuzz.None, s.takeBuzz())
            assertEquals(LumiStageReaction.Awe, s.reaction)
        }
    }

    @Test
    fun aTapOnAStarThatCannotFlyIsStillATapOnTheStar() {
        val s = stage("lumi_spiral", 4.4f, seed = 7L)
        val untouched = stage("lumi_spiral", 4.4f, seed = 7L)
        assertTrue("the finger finds the star, not the space that starts the scene over", s.starThere)
        s.tapStar(1f)
        s.run(0.1f)
        untouched.run(0.1f)
        assertFalse(s.star.thrown)
        assertTrue("it sways, from ${untouched.star.swing} to ${s.star.swing}", s.star.swing - untouched.star.swing > 2f)
        assertFalse(stage("lumi_spiral", 1.5f).starThere)
        for ((style, at) in listOf("lumi" to 1.2f, "lumi_flare" to 3f)) {
            val early = stage(style, at)
            assertTrue(early.starThere)
            early.tapStar(1f)
            assertFalse(early.star.thrown)
        }
        assertFalse(stage("lumi", 0.5f).starThere)
        assertFalse(stage("lumi_flare", 2.6f).starThere)
    }

    @Test
    fun theSpiralsLoopNeverSnatchesTheStarFromTheTuft() {
        val s = stage("lumi_spiral", 4.8f + 0.300f)
        s.pressBody(0f)
        var last = 0f
        var most = 0f
        s.run(0.4f) {
            // Falling is quick, but it never drops out in one frame.
            assertTrue("${s.star.lift} after $last", last - s.star.lift < 2.6f)
            last = s.star.lift
            most = maxOf(most, last)
        }
        assertTrue("the press left it behind ($most)", most > 1f)
        assertEquals(0f, s.star.lift, 0f)
    }

    @Test
    fun theTouchThatWakesLumiDoesNotThrowTheStar() {
        val s = stage("lumi_flare")
        s.run(18f)
        assertTrue(s.nap.asleep)
        s.tapStar(1f)
        assertFalse(s.star.thrown)
        s.run(0.5f)
        s.tapStar(1f)
        assertTrue(s.star.thrown)
    }

    @Test
    fun theScreenChangingHandsLetsGoWithoutAMood() {
        val s = stage("lumi_flare")
        s.pressBody(0f)
        s.run(0.1f)
        s.releaseBody(lifted = false)
        assertEquals(LumiStageReaction.Awe, s.reaction)
        s.pressBody(0f)
        s.run(0.6f)
        assertTrue(s.petting.on)
        s.releaseBody(lifted = false)
        s.run(0.3f)
        assertFalse(s.petting.on)
        assertEquals(0f, s.petting.cheer, 0f)
    }

    @Test
    fun aThrownStarTurnsOnceComesHomeUprightAndNeverSinksIntoTheTuft() {
        for (style in styles) for (side in listOf(-8f, 8f)) for (again in listOf(false, true)) {
            val s = stage(style)
            assertTrue(style, s.starReady)
            s.tapStar(side)
            s.run(DT * 2)
            assertTrue(s.star.thrown)
            var top = 0f
            var air = 0f
            var ticks = 0
            s.run(0.1f) { top = maxOf(top, s.star.lift) }
            if (again) s.tapStar(-side)
            while (s.star.thrown) {
                s.step(DT)
                air += DT
                if (s.takeBuzz() == LumiBuzz.Tick) ticks++
                top = maxOf(top, s.star.lift)
                assertTrue("it comes home", air < 0.725f)
            }
            assertTrue("$style up $top", top in 48f..92f)
            assertEquals("caught once", 1, ticks)
            assertTrue("upright, not ${s.star.spin}", abs(s.star.spin) < 3f)
            s.run(1.4f)
            assertEquals(0f, s.star.lift, 0.01f)
            assertEquals(0f, s.star.spin, 0.01f)
            assertEquals(0f, s.star.side, 0.01f)
        }
    }

    @Test
    fun noThrowIsLongerThanTheProofAllows() {
        // Tapped again anywhere on its way, also right at the top, it is home within 724 ms of the last tap.
        for (again in 1..60) for (then in listOf(0, 8, 25)) {
            val s = stage("lumi_spiral")
            s.tapStar(1f)
            s.run(again * DT)
            s.tapStar(-1f)
            if (then > 0) {
                s.run(then * DT)
                s.tapStar(1f)
            }
            var air = 0f
            while (s.star.thrown) {
                s.step(DT)
                air += DT
            }
            assertTrue("$again $then: $air", air <= 0.724f)
        }
    }

    @Test
    fun aSmileNeverDropsOutInOneFrame() {
        for (after in listOf(6, 12, 24, 40)) {
            val s = stage("lumi_flare")
            s.tapStar(1f)
            while (!s.star.caught) s.step(DT)
            s.run(0.2f + after * DT)
            assertTrue(s.star.cheer > 0.5f)
            var last = s.star.cheer
            s.tapStar(1f)
            s.run(0.9f) {
                assertTrue(last - s.star.cheer < 0.08f)
                last = s.star.cheer
                if (s.star.lift > 50f) assertEquals("eyes on the star", 0f, last, 0f)
            }
        }
        val p = stage("lumi_flare")
        p.pressBody(0f)
        p.run(0.8f)
        p.releaseBody(lifted = true)
        p.run(0.3f)
        assertTrue(p.petting.cheer > 0.9f)
        var last = p.petting.cheer
        p.pressBody(0f)
        p.run(0.9f) {
            assertTrue(last - p.petting.cheer < 0.08f)
            last = p.petting.cheer
        }
        assertEquals(0f, last, 0f)
    }

    @Test
    fun aThrowWhileLumiIsPulledStillLandsUpright() {
        for (up in listOf(-90f, 60f)) {
            val s = stage("lumi_flare")
            s.tapStar(1f)
            s.pressBody(0f)
            s.dragBody(0f, 0f, up, moved = true)
            var spin = 0f
            var gasp = 0f
            while (s.star.thrown) {
                s.step(DT)
                assertTrue("no jerk", abs(s.star.spin - spin) < 30f || s.star.caught)
                assertTrue(abs(s.star.gasp - gasp) < 0.13f)
                spin = s.star.spin
                gasp = s.star.gasp
            }
            assertTrue("${s.star.spin}", abs(s.star.spin) < 3f)
        }
    }

    @Test
    fun aGiggleComesAndGoesWithoutASnapWhateverTheStrokes() {
        for (gap in listOf(0.2f, 0.35f, 0.5f, 0.65f, 0.8f, 0.95f, 1.05f)) {
            val s = stage("lumi_flare")
            s.pressBody(-0.4f)
            s.run(0.5f)
            var last = 0f
            fun watch(seconds: Float) = s.run(seconds) {
                assertTrue("$gap", abs(s.petting.giggle - last) < 0.10f)
                last = s.petting.giggle
            }
            for ((i, wait) in listOf(0.2f, 0.2f, 0.2f, gap, gap, gap, gap).withIndex()) {
                s.dragBody(if (i % 2 == 0) 0.5f else -0.5f, 0f, 0f, moved = true)
                watch(wait)
            }
        }
    }

    @Test
    fun aTouchEndsAGlanceGently() {
        val s = stage("lumi_flare")
        while (s.nap.look < 1f) s.step(DT)
        var last = 1f
        s.wake()
        s.run(0.3f) {
            assertTrue(last - s.nap.look < 0.09f)
            last = s.nap.look
        }
        assertEquals(0f, last, 0f)
    }

    @Test
    fun aHoldThatASlowFrameKeptFromPettingIsNoPoke() {
        val s = stage("lumi_flare")
        s.pressBody(0f)
        s.run(0.1f)
        s.releaseBody(lifted = true, heldMs = 500L)
        assertEquals(LumiStageReaction.Awe, s.reaction)
    }

    @Test
    fun aSpiralReplayLeavesTheStarWhereItIs() {
        val s = stage("lumi_spiral").apply { pointerActive = true; pointerX = 0f }
        s.pressBody(0.9f)
        s.run(0.1f)
        s.releaseBody(lifted = false)
        s.replayIntro()
        var swing = s.star.swing
        var most = 0f
        // Lumi's glances are random, so its swing after the press peaks at 2.6 to 3.2 degrees a step. A snap is 16 or more.
        s.run(0.5f) {
            assertTrue("$swing to ${s.star.swing}", abs(s.star.swing - swing) < 4f)
            swing = s.star.swing
            most = maxOf(most, abs(swing))
        }
        assertTrue(most > 3f)
    }

    @Test
    fun theSpiralsStarIsHomeBeforeItsLoopHoweverLateTheTap() {
        for (at in listOf(3.14f, 4.19f)) {
            val s = stage("lumi_spiral", at)
            assertTrue(s.starReady)
            s.tapStar(1f)
            s.run(0.16f)
            s.tapStar(1f) // and another in the air
            while (!LumiSpiralChoreo.starAway(s.introElapsed)) {
                s.step(DT)
                if (LumiSpiralChoreo.cycleMs(s.introElapsed) in 300f..365f) assertEquals("at $at", 0f, s.star.lift, 0.5f)
            }
        }
        assertFalse(stage("lumi_spiral", 1.5f).starReady)
        assertFalse(stage("lumi_spiral", 4.3f).starReady)
    }

    @Test
    fun aPettedSpiralWaitsForTheHandBeforeItHops() {
        val s = stage("lumi_spiral", 3.9f)
        s.pressBody(0f)
        s.run(4f)
        assertTrue(s.petting.on)
        assertEquals(4.79f, s.introElapsed, 0.001f)
        s.releaseBody(lifted = true)
        s.run(0.5f)
        assertEquals(5.29f, s.introElapsed, 0.01f)
    }

    @Test
    fun theStarLeansWithATouchAndSettles() {
        val s = stage("lumi_flare").apply { naps = false; pointerActive = true; pointerX = 0f } // no glances: they sway the star too
        s.pressBody(0.9f)
        var most = 0f
        s.run(0.3f) { most = maxOf(most, abs(s.star.swing)) }
        assertTrue("$most", most in 4f..30f)
        s.releaseBody(lifted = false)
        s.run(4f)
        assertTrue(abs(s.star.swing) < 1.5f)
    }

    @Test
    fun aLongQuietWaitEndsInADozeAndATouchOnlyWakes() {
        for (style in listOf("lumi", "lumi_flare")) {
            val s = stage(style)
            var glances = 0
            var glancing = false
            var yawned = 0f
            s.run(13.5f) {
                if (s.nap.glancing && !glancing) glances++
                glancing = s.nap.glancing
                yawned = maxOf(yawned, s.nap.yawn)
            }
            assertEquals(2, glances)
            assertEquals(1f, yawned, 0f)
            assertFalse(s.nap.doze > 0f)
            s.run(4f)
            assertEquals(style, 1f, s.nap.doze, 0f)
            s.pressBody(0f)
            s.takeBuzz()
            s.dragBody(0f, 0f, -90f, moved = true)
            s.run(0.15f)
            assertTrue(s.nap.startled > 0.9f)
            s.run(0.1f)
            s.releaseBody(lifted = true)
            assertEquals("that touch is spent on waking", LumiStageReaction.Awe, s.reaction)
            assertEquals(LumiBuzz.None, s.takeBuzz())
            assertEquals(0f, s.nap.sleepy, 0f)
            s.pressBody(0f)
            s.run(0.1f)
            s.releaseBody(lifted = true)
            assertEquals(LumiStageReaction.Happy, s.reaction)
        }
        val spiral = stage("lumi_spiral")
        spiral.run(40f) { assertEquals(0f, spiral.nap.sleepy, 0f) }
        val dressing = stage("lumi_flare").apply { naps = false }
        dressing.run(30f) { assertEquals(0f, dressing.nap.doze + dressing.nap.sleepy, 0f) }
    }

    @Test
    fun wakingNeverJumps() {
        for (after in listOf(10.4f, 11f, 13.7f, 14f, 16f)) {
            val s = stage("lumi_flare")
            s.run(after)
            var sy = s.playSY
            var lid = s.nap.sleepy
            s.wake()
            s.run(1f) {
                assertTrue("$after s", abs(s.playSY - sy) < 0.03f && abs(s.nap.sleepy - lid) < 0.15f)
                sy = s.playSY
                lid = s.nap.sleepy
            }
        }
    }

    @Test
    fun calmAndAReplayPutEverythingBack() {
        val s = stage("lumi_flare")
        s.tapStar(1f)
        s.pressBody(0.5f)
        s.run(0.2f)
        s.resetToCalm()
        assertEquals(LumiBuzz.None, s.takeBuzz())
        for (v in listOf(s.playSX - 1f, s.playSY - 1f, s.playLean, s.playX, s.playFaceX, s.playFaceY, s.playWick,
            s.star.swing, s.star.lift, s.star.spin, s.star.side, s.nap.sleepy, s.petting.stroke)) assertEquals(0f, v, 0f)

        val r = stage("lumi_flare")
        r.tapStar(1f)
        r.run(0.1f)
        r.replayIntro()
        r.run(0.2f)
        assertEquals(0f, r.star.lift, 0f)
        assertFalse(r.starReady)
    }

    @Test
    fun aLeaningStarKeepsItsTipOnTheWick() {
        // The same rule as at rest, on each stage's own placement: the lower tip stays four units above the wick.
        val s = stage("lumi")
        s.pressBody(0.9f)
        s.run(0.12f)
        while (s.star.lift > 0f) s.step(DT) // a quick press leaves the star behind for a moment
        assertTrue(abs(s.star.swing) > 2f)
        val rad = PI.toFloat() / 180f

        val peek = LumiPeek(LumiCatalog.accessoryOf(null))
        peek.sample(3000f, play = s.star)
        val p = peek.pose
        val lean = p.leanDeg * rad
        val tx = (13f + p.bend) * p.sx
        val ty = (-81f + p.wickDy) * p.sy
        assertEquals(p.bodyDx + tx * cos(lean) - ty * sin(lean), p.starX - 37f * 0.86f * sin(p.starAngle * rad), 0.01f)
        assertEquals(p.bodyDy + ty * cos(lean) + tx * sin(lean) - 4f, p.starY + 37f * 0.86f * cos(p.starAngle * rad), 0.01f)

        val q = LumiSpiralChoreo.Pose()
        LumiSpiralChoreo().pose(4500f, q, play = s.star)
        assertEquals(13f, q.starX - 37f * q.starSize * sin(q.starAngle * rad), 0.01f)
        assertEquals(-85f, q.starY + 37f * q.starSize * cos(q.starAngle * rad), 0.01f)

        val flare = LumiFlarePose()
        flare.sample(6f, false, calm = true)
        flare.placeStar(6f, 0f, 0f, 1f, 1f, 0f, 0f, 0f, 1f, 1f, 0f, s.star)
        assertEquals(13f + flare.bend, flare.starX - 37f * 0.86f * sin(flare.angle * rad), 0.02f)
        assertEquals(-85f, flare.starY + 37f * 0.86f * cos(flare.angle * rad), 0.02f)
    }

    @Test
    fun aSpiralReplayNeverUnwindsTheStarThroughLumi() {
        val choreo = LumiSpiralChoreo()
        val q = LumiSpiralChoreo.Pose()
        for (dip in 0..20) {
            choreo.pose(4700f, q, rest = dip / 20f)
            assertEquals(LumiSpiralChoreo.REST_ANGLE, q.starAngle, 0.001f)
            assertEquals(LumiSpiralChoreo.REST_Y, q.starY, 0.02f)
        }
    }

    @Test
    fun theGoodbyeIsOverWithTheCurtainsFade() {
        assertEquals(180, LumiGoodbye.MS)
        assertEquals(0f, LumiGoodbye.duck(58f), 0f)
        assertEquals(1f, LumiGoodbye.duck(180f), 0f)
        assertEquals(0f, LumiGoodbye.pop(0f) + LumiGoodbye.pop(180f) + LumiGoodbye.joy(0f), 0f)
        var last = 0f
        for (ms in 0..180) {
            assertTrue(LumiGoodbye.duck(ms.toFloat()) >= last)
            last = LumiGoodbye.duck(ms.toFloat())
        }
        assertEquals("at rest until the video is there", 1f, curtainFade(0f), 0f)
        assertEquals(0f, curtainFade(1f), 0.0001f)
    }

    @Test
    fun sixtyAndOneTwentyFramesASecondFeelTheSame() {
        fun peak(dt: Float): Pair<Float, Float> {
            val s = LumiStagePhysics.forStyle("lumi_flare")
            while (s.introElapsed < 4.9f) s.step(dt)
            s.tapStar(1f)
            var top = 0f
            repeat((0.6f / dt).toInt()) { s.step(dt); top = maxOf(top, s.star.lift) }
            s.pressBody(0f)
            var low = 1f
            repeat((0.3f / dt).toInt()) { s.step(dt); low = minOf(low, s.playSY) }
            return top to low
        }
        val a = peak(1f / 60f)
        val b = peak(1f / 120f)
        assertEquals(a.first, b.first, 5f)
        assertEquals(a.second, b.second, 0.03f)
    }

    private companion object {
        const val DT = 1f / 120f
    }
}
