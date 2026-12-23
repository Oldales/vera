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
            Triple(LumiStageReaction.Irritated, 145, 280),
            Triple(LumiStageReaction.Sad, 355, 390),
        )) {
            val face = LumiMoodFace()
            val part = if (reaction == LumiStageReaction.Sad) face.sad else face.irritated
            face.run(reaction, enter / 2)
            assertEquals(0.5f, part.eye, 0.01f)
            assertTrue("the eyes lead, then the face, then the mouth", part.eye > part.lift && part.lift > part.mouth)
            face.run(reaction, enter - enter / 2 - 10)
            assertTrue(part.eye < 1f)
            face.run(reaction, 11)
            assertEquals(1f, part.eye, 0.0001f)
            assertEquals(1f, part.mouth, 0.0001f)
            assertEquals(0f, face.rest, 0.0001f)
            assertEquals(if (reaction == LumiStageReaction.Sad) 4f else 1f, face.drop, 0.0001f)
            face.run(reaction, 4000)
            assertEquals("it holds as long as the stage does", 1f, part.eye, 0f)
            face.run(LumiStageReaction.Awe, release / 2)
            assertEquals(0.5f, part.eye, 0.01f)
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
    fun happyClearsTheFeaturesAtOnceButTheFaceEasesBackUp() {
        for (mood in listOf(LumiStageReaction.Irritated, LumiStageReaction.Sad)) {
            val face = LumiMoodFace()
            face.run(mood, 500)
            var drop = face.drop
            var height = face.height
            face.step(LumiStageReaction.Happy, 0.001f)
            assertEquals(1f, face.rest, 0f)
            assertEquals(0f, face.irritated.mouth + face.sad.mouth, 0f)
            face.run(LumiStageReaction.Happy, 400) {
                assertTrue("no jump", drop - face.drop in 0f..0.02f && face.height - height in 0f..0.01f)
                assertEquals(1f, face.rest, 0f)
                drop = face.drop
                height = face.height
            }
            assertEquals(0f, face.drop, 0f)
            assertEquals(1f, face.height, 0f)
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
                    assertTrue("$gap ms to $next", abs(face.drop - drop) < 0.02f && abs(face.height - height) < 0.02f)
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
    fun pokesCycleTheFacesOnEveryStageAndHappyClearsThem() {
        for (style in listOf("lumi", "lumi_flare", "lumi_spiral")) {
            val stage = LumiStagePhysics.forStyle(style)
            stage.setPreviewState(LumiStageReaction.Awe)
            fun settle(seconds: Float) = repeat((seconds * 100).toInt()) { stage.step(0.01f) }
            stage.pokeDome()
            settle(0.5f)
            assertEquals(style, 1f, stage.mood.rest, 0f)
            stage.pokeDome()
            settle(0.5f)
            assertEquals(style, 1f, stage.mood.irritated.eye, 0f)
            stage.pokeDome()
            settle(0.5f)
            assertEquals(style, 1f, stage.mood.sad.eye, 0f)
            assertEquals(style, 0f, stage.mood.irritated.eye, 0f)
            stage.pokeDome()
            stage.step(0.01f)
            assertEquals(style, 1f, stage.mood.rest, 0f)
            stage.pokeDome()
            settle(5f)
            assertEquals(style, LumiStageReaction.Awe, stage.reaction)
            assertEquals("$style calms down by itself", 1f, stage.mood.rest, 0f)
        }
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
