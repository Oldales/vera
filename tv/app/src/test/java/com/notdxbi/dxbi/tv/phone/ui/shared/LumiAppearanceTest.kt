package com.notdxbi.dxbi.tv.phone.ui.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LumiAppearanceTest {
    @Test
    fun spiralHopUsesTheModelSheetAndLiftsCheeksBeforeContact() {
        val motion = LumiSpiralChoreo()
        val p = LumiSpiralChoreo.Pose()
        motion.pose(250f, p)
        assertEquals(0.9359f, p.sy, 0.0001f)
        motion.pose(380f, p)
        assertTrue(p.drop > 17f)
        motion.pose(LumiSpiralChoreo.APEX, p)
        assertEquals(14.852f, p.drop, 0.001f)
        assertEquals(29.2199f, p.clearance, 0.001f)
        assertEquals(0f, p.cheeks, 0f)
        assertEquals(1f, p.wonder, 0f)
        motion.pose(650f, p)
        assertTrue(p.clearance > 0f && p.cheeks > 0.6f)
        motion.pose(LumiSpiralChoreo.LAND, p)
        assertEquals(0f, p.clearance, 0f)
        assertTrue(p.drop > 15f)
        motion.pose(770f, p)
        assertEquals(0f, p.drop, 0f)
        assertTrue(p.puff > 2f)
    }

    @Test
    fun spiralFootStaysOnItsArcUnderExtraScaleAndCalmResetsTheRig() {
        val motion = LumiSpiralChoreo()
        val p = LumiSpiralChoreo.Pose()
        for (ms in 0..1250) {
            val time = ms.toFloat()
            motion.pose(time, p)
            assertTrue("scale at $ms", p.sy in 0.90f..1.05f && p.sx in 0.90f..1.06f)
            val foot = p.bodyDy + p.drop * p.sy
            if (time > LumiSpiralChoreo.TAKEOFF && time < LumiSpiralChoreo.LAND) {
                assertTrue("airborne at $ms", foot < 0f)
            } else {
                assertEquals("grounded at $ms", 0f, foot, 0.001f)
            }
            motion.pose(time, p, extraSY = 1.24f)
            assertEquals(foot, p.bodyDy + p.drop * p.sy, 0.0001f)
            motion.pose(time, p, rest = 1f)
            assertEquals(0f, p.drop, 0f)
            assertEquals(0f, p.cheeks, 0f)
            assertEquals(0f, p.faceY, 0f)
            assertEquals(1f, p.puff, 0.0001f)
        }
    }

    @Test
    fun lumiShadowTracksRestingDomeWidth() {
        assertEquals(37, lumiShadowAlpha(20f))
        assertEquals(37, lumiShadowAlpha(95.99f))
        assertEquals(63, lumiShadowAlpha(96f))
        assertEquals(63, lumiShadowAlpha(136f))
        assertEquals(63, lumiShadowAlpha(199.99f))
        assertEquals(76, lumiShadowAlpha(200f))
        assertEquals(76, lumiShadowAlpha(348f))
    }

    @Test
    fun fittedHatsHideTheWickAndRaiseOnlyTheSeatedStar() {
        val expected = mapOf("sailor" to 4f, "acorn" to 9f)
        assertEquals(expected.keys, LumiCatalog.ACCESSORIES.filter { it.coversWick }.map { it.id }.toSet())
        assertEquals("Director", LumiAppearance.parse("porcelain|amber|dots|simple|beret").accessory.label)
        val bare = LumiSpiralChoreo()
        val plain = LumiSpiralChoreo.Pose()
        val pose = LumiSpiralChoreo.Pose()
        for (id in listOf("sailor", "acorn", "beret", "nightcap", "none")) {
            val lift = expected[id] ?: 0f
            val motion = LumiSpiralChoreo(LumiCatalog.accessoryOf(id))
            for (t in listOf(0f, 3900f, LumiSpiralChoreo.CYCLE_MS)) {
                motion.pose(t, pose)
                assertEquals(id, LumiSpiralChoreo.REST_Y - lift, pose.starY, 0.02f)
            }
            motion.pose(LumiSpiralChoreo.APEX, pose, rest = 1f)
            assertEquals(id, LumiSpiralChoreo.REST_Y - lift, pose.starY, 0.02f)
            for (t in 0..4800 step 5) {
                motion.pose(t.toFloat(), pose)
                bare.pose(t.toFloat(), plain)
                if (lift == 0f || t.toFloat() in LumiSpiralChoreo.RELEASE_END..LumiSpiralChoreo.LOOP_END) {
                    assertEquals("$id at $t", plain.starX, pose.starX, 0.001f)
                    assertEquals("$id at $t", plain.starY, pose.starY, 0.001f)
                }
            }
        }
    }

    @Test
    fun hatsLagTheHopAndCatchThenSettle() {
        val choreo = LumiSpiralChoreo()
        val pose = LumiSpiralChoreo.Pose()
        for ((time, expected) in listOf(
            0f to 0f, 300f to -1.466f, 400f to 1.287f, 800f to -1.645f,
            1250f to 0f, 2000f to 0f, 3050f to 0f, 3098f to 0.268f, 4000f to 0f,
        )) {
            choreo.pose(time, pose)
            assertEquals("motion at $time", expected, pose.hatMotion, 0.002f)
            choreo.pose(time, pose, rest = 1f)
            assertEquals(0f, pose.hatMotion, 0f)
        }
    }

    @Test
    fun wickLayerAndFittedCrownFollowSheetTen() {
        assertEquals(setOf("beret", "nightcap"), LumiCatalog.ACCESSORIES.filter { it.wickInFront }.map { it.id }.toSet())
        val bare = LumiSpiralChoreo()
        val caught = LumiCatch()
        val a = LumiSpiralChoreo.Pose()
        val b = LumiSpiralChoreo.Pose()
        for (id in listOf("acorn", "sailor")) {
            val hat = LumiCatalog.accessoryOf(id)
            val fitted = LumiSpiralChoreo(hat)
            val k = if (id == "acorn") 0.81 else 0.6
            val height = if (id == "acorn") 22f else 18f
            for (t in listOf(300f, 410f, 3050f, 3110f)) {
                bare.pose(t, a)
                fitted.pose(t, b)
                val scale = Math.pow(a.sy.toDouble(), -k).toFloat()
                // The tuft bends under the star. The hat over it does not.
                caught.sample((t - LumiSpiralChoreo.HOME) / 1000f, LumiBodySize.DEFAULT)
                val lift = (hat.fittedCrownLift + height * (scale - 1f) + caught.wick) * a.sy
                val angle = Math.toRadians(a.leanDeg.toDouble())
                assertEquals(a.starX + lift * kotlin.math.sin(angle).toFloat(), b.starX, 0.001f)
                assertEquals(a.starY - lift * kotlin.math.cos(angle).toFloat(), b.starY, 0.001f)
            }
        }
    }

    @Test
    fun lumiCustomLooksKeepEverySavedSlot() {
        for (accessory in listOf("none", "beret", "nightcap", "sailor", "acorn", "seedling", "matinee", "marigold")) {
            for (eye in LumiCatalog.EYES.map { it.id }) {
                for (mouth in LumiCatalog.SMILES.map { it.id }) {
                    val saved = "periwinkle|rose|$eye|$mouth|$accessory"
                    assertEquals(saved, LumiAppearance.parse(saved).serialize())
                }
            }
        }
    }
}
