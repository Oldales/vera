package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Times and shapes from sheet 05 of the character guide; the hand-over rule from LumiMoodSpec.lean. */
class LumiMoodFaceTest {
    private fun LumiMoodFace.run(reaction: LumiStageReaction, ms: Int, each: () -> Unit = {}) =
        repeat(ms) { step(reaction, 0.001f); each() }

    @Test
    fun eachMoodArrivesAndLeavesOnTheGuidesTimes() {
        for ((reaction, enter, release) in listOf(
            Triple(LumiStageReaction.Happy, 185, 265),
            Triple(LumiStageReaction.Irritated, 145, 280),
            Triple(LumiStageReaction.Sad, 355, 390),
        )) {
            val face = LumiMoodFace()
            val part = when (reaction) {
                LumiStageReaction.Sad -> face.sad
                LumiStageReaction.Irritated -> face.irritated
                else -> face.happy
            }
            val drop = when (reaction) {
                LumiStageReaction.Sad -> 4f
                LumiStageReaction.Irritated -> 1f
                else -> 0f
            }
            face.run(reaction, enter / 2)
            assertEquals(0.5f, part.eye, 0.01f)
            assertTrue("the eyes lead, then the face, then the mouth", part.eye > part.lift && part.lift > part.mouth)
            face.run(reaction, enter - enter / 2 - 10)
            assertTrue(part.eye < 1f)
            face.run(reaction, 11)
            assertEquals(1f, part.eye, 0.0001f)
            assertEquals(1f, part.mouth, 0.0001f)
            assertEquals("Happy keeps the look's own face", if (drop == 0f) 1f else 0f, face.rest, 0.0001f)
            assertEquals(drop, face.drop, 0.0001f)
            face.run(reaction, 4000)
            assertEquals("it holds as long as the stage does", 1f, part.eye, 0f)
            face.run(LumiStageReaction.Awe, release / 2)
            assertEquals(0.5f, part.eye, 0.015f)
            assertEquals(part.eye, part.mouth, 0.0001f)
            face.run(LumiStageReaction.Awe, release / 2 + 1)
            assertEquals(1f, face.rest, 0.0001f)
            assertEquals(0f, face.drop, 0.0001f)
        }
    }

    @Test
    fun irritatedHandsOverToSadWithoutAJump() {
        for (held in listOf(20, 60, 100, 145, 900)) {
            val face = LumiMoodFace()
            face.run(LumiStageReaction.Irritated, held)
            var eyes = face.irritated.eye
            var mouth = face.irritated.mouth
            val smile = 1f - mouth
            face.run(LumiStageReaction.Sad, 500) {
                val a = face.irritated
                val b = face.sad
                assertTrue(a.eye + b.eye <= 1.0001f && a.mouth + b.mouth <= 1.0001f)
                assertTrue("the smile never comes back", 1f - a.mouth - b.mouth <= smile + 0.0001f)
                assertTrue(abs(a.eye - eyes) < 0.02f && abs(a.mouth - mouth) < 0.02f)
                eyes = a.eye
                mouth = a.mouth
            }
            assertEquals(0f, face.irritated.eye, 0f)
            assertEquals(1f, face.sad.mouth, 0f)
        }
    }

    @Test
    fun everyPokeHandsOverWithoutAJumpOrMoreThanOneFace() {
        val order = listOf(LumiStageReaction.Happy, LumiStageReaction.Irritated, LumiStageReaction.Sad)
        fun LumiMoodFace.eyes() = listOf(happy.eye, irritated.eye, sad.eye)
        fun LumiMoodFace.mouths() = listOf(happy.mouth, irritated.mouth, sad.mouth)
        for (gap in listOf(20, 60, 100, 140, 200, 500)) {
            val face = LumiMoodFace()
            var eyes = face.eyes()
            var mouths = face.mouths()
            repeat(9) { n ->
                val settled = gap == 500 && n > 0
                face.run(order[n % 3], gap) {
                    assertTrue(face.eyes().sum() <= 1.0001f && face.mouths().sum() <= 1.0001f)
                    if (settled) {
                        assertEquals("the resting face never shows between moods", 1f, face.eyes().sum(), 0.0001f)
                        assertEquals(1f, face.mouths().sum(), 0.0001f)
                    }
                    assertTrue("$gap ms", eyes.zip(face.eyes()).all { (a, b) -> abs(a - b) < 0.02f })
                    assertTrue("$gap ms", mouths.zip(face.mouths()).all { (a, b) -> abs(a - b) < 0.02f })
                    eyes = face.eyes()
                    mouths = face.mouths()
                }
            }
        }
    }

    @Test
    fun threeQuickPokesFromSadBackToSadNeverJump() {
        for (gap in listOf(20, 60, 100, 140, 200, 300)) {
            val face = LumiMoodFace()
            face.run(LumiStageReaction.Sad, 1000)
            var drop = face.drop
            var height = face.height
            for (next in listOf(LumiStageReaction.Happy, LumiStageReaction.Irritated, LumiStageReaction.Sad)) {
                face.run(next, if (next == LumiStageReaction.Sad) 500 else gap) {
                    assertTrue("$gap ms to $next", abs(face.drop - drop) < 0.05f && abs(face.height - height) < 0.02f)
                    drop = face.drop
                    height = face.height
                }
            }
            assertEquals(4f, face.drop, 0f)
        }
    }

    @Test
    fun aReplayInTheMiddleOfTheHandOverStillLeavesSmoothly() {
        val face = LumiMoodFace()
        face.run(LumiStageReaction.Irritated, 400)
        face.run(LumiStageReaction.Sad, 170)
        var rest = face.rest
        face.run(LumiStageReaction.Awe, 400) {
            assertTrue(face.rest - rest in -0.0001f..0.02f)
            rest = face.rest
        }
        assertEquals(1f, face.rest, 0f)
    }

    @Test
    fun pokesCycleTheFacesOnEveryStage() {
        for (style in listOf("lumi", "lumi_flare", "lumi_spiral")) {
            val stage = LumiStagePhysics.forStyle(style)
            stage.setPreviewState(LumiStageReaction.Awe)
            fun settle(seconds: Float) = repeat((seconds * 100).toInt()) { stage.step(0.01f) }
            stage.pokeDome()
            assertEquals("$style eases into Happy", 0f, stage.mood.happy.eye, 0f)
            settle(0.5f)
            assertEquals(style, 1f, stage.mood.happy.eye, 0f)
            stage.pokeDome()
            settle(0.5f)
            assertEquals(style, 1f, stage.mood.irritated.eye, 0f)
            stage.pokeDome()
            settle(0.5f)
            assertEquals(style, 1f, stage.mood.sad.eye, 0f)
            assertEquals(style, 0f, stage.mood.irritated.eye, 0f)
            stage.pokeDome()
            settle(0.5f)
            assertEquals(style, 1f, stage.mood.happy.eye, 0f)
            assertEquals(style, 1f, stage.mood.rest, 0f)
            stage.pokeDome()
            settle(5f)
            assertEquals(style, LumiStageReaction.Awe, stage.reaction)
            assertEquals("$style calms down by itself", 1f, stage.mood.rest, 0f)
        }
    }

    @Test
    fun aTouchDuringAnEntranceEasesLumisOwnMovementIn() {
        for (style in listOf("lumi", "lumi_flare")) for (tap in listOf(true, false)) {
            val stage = LumiStagePhysics.forStyle(style)
            val start = if (style == "lumi") 1f else 3.3f
            while (stage.introElapsed < start) stage.step(0.01f)
            var last = stage.live(0f)
            assertEquals("$style: the entrance is untouched until then", 0f, last, 0f)
            fun run(ms: Int) = repeat(ms) {
                stage.step(0.001f)
                assertTrue("$style never jumps", abs(stage.live(0f) - last) < 0.01f)
                last = stage.live(0f)
            }
            if (tap) stage.pokeDome() else stage.pointerActive = true
            run(260)
            assertEquals(1f, last, 0f)
            // A replay starts the entrance over, and a lifted finger hands back to it: both ease out.
            if (tap) stage.replayIntro() else stage.pointerActive = false
            run(260)
            assertEquals(0f, last, 0f)
            assertEquals("it never holds the entrance's own hand-over back", 1f, stage.live(1f), 0f)
        }
    }

    @Test
    fun blinksFollowTheGuideAndFinishUnderHappy() {
        val stage = LumiStagePhysics.forStyle("lumi")
        stage.setPreviewState(LumiStageReaction.Awe)
        fun untilBlink() {
            var ms = 0
            while (stage.blinkClose == 0f) { stage.step(0.001f); assertTrue(++ms < 6000) }
        }
        untilBlink()
        val lids = mutableListOf(0f)
        while (stage.blinkClose > 0f) { lids += stage.blinkClose; stage.step(0.001f) }
        assertEquals("the whole blink", 190f, lids.size.toFloat(), 3f)
        assertEquals("half shut", 0.5f, lids[30], 0.03f)
        assertTrue("held shut", (62..82).all { lids[it] > 0.999f })
        assertEquals("half open", 0.5f, lids[137], 0.03f)

        untilBlink()
        repeat(60) { stage.step(0.001f) }
        stage.pokeDome()
        var last = stage.blinkClose
        repeat(400) {
            stage.step(0.001f)
            val shut = maxOf(stage.blinkClose, stage.mood.happy.eye)
            assertTrue("the lids never pop on a poke", abs(shut - last) < 0.04f)
            last = shut
        }
        assertEquals(1f, stage.mood.happy.eye, 0f)
        repeat(3000) { stage.step(0.001f); assertEquals("no new blink in Happy", 0f, stage.blinkClose, 0f) }
    }

    @Test
    fun calmAndPreviewsJumpStraightToTheFace() {
        val stage = LumiStagePhysics.forStyle("lumi")
        stage.setPreviewState(LumiStageReaction.Sad)
        assertEquals(1f, stage.mood.sad.mouth, 0f)
        stage.step(0.01f)
        assertEquals(1f, stage.mood.sad.mouth, 0f)
        stage.resetToCalm()
        assertEquals(1f, stage.mood.rest, 0f)
        assertEquals(0f, stage.mood.drop, 0f)
    }
}
