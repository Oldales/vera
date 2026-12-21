package com.notdxbi.dxbi.tv.phone.ui.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LumiWardrobeTest {
    @Test
    fun allCatalogIdsFollowTheWardrobeSpec() {
        val bare = setOf("none")
        val low = bare + "airmail"
        val high = low + "axolotl"
        val sides = high + setOf("catnap", "lop", "biscuit", "pip", "hifi", "luna")
        val allowed = mapOf(
            "none" to sides,
            "beret" to high, "seedling" to high,
            "matinee" to low, "marigold" to low,
            "sailor" to bare, "acorn" to bare, "nightcap" to bare,
        )
        assertEquals(allowed.keys, LumiCatalog.ACCESSORIES.map { it.id }.toSet())
        assertEquals(sides, LumiCatalog.EARS.map { it.id }.toSet())
        for ((head, matches) in allowed) for (side in sides) {
            assertEquals("$head and $side", side in matches, LumiAppearance.fits(head, side))
        }
    }

    @Test
    fun compactMarksKeepContextualColoursAndTheSelectedFlame() {
        val look = LumiAppearance(bodyId = "charcoal", flameId = "amethyst", earsId = "luna")
        val ivory = VeraTokens.Ivory
        val muted = VeraTokens.LumiEye.copy(alpha = .6f)
        val dim = VeraTokens.BrandAmber.copy(alpha = .35f)
        assertEquals(muted, look.markBody(muted, VeraTokens.LumiEye).swatch)
        assertEquals(dim, look.markGlint(LumiMood.Idle, muted, dim))
        assertEquals(look.body, look.markBody(ivory, VeraTokens.LumiEye))
        assertEquals(null, look.markGlint(LumiMood.Idle, ivory, VeraTokens.BrandAmber))
        val error = VeraTokens.LumiErrorAmber
        assertEquals(error, look.markGlint(LumiMood.Error, ivory, error))
        assertEquals(dim, look.copy(flameId = "amber").markGlint(LumiMood.Welcome, ivory, dim))
        val tap = LumiMarkPhysics(LumiMood.Idle, look)
        tap.onTap()
        tap.step(.01f, LumiMood.Idle)
        assertEquals(.71f, tap.pose.hopStrength, 0f)
    }

    @Test
    fun olderLooksKeepTheirMeaningAndTheirEncoding() {
        val base = "charcoal|amethyst|starry|adventure|"
        for (id in listOf("none", "beret", "sailor", "acorn", "nightcap")) {
            val look = LumiAppearance.parse(base + id)
            assertEquals(base + id, look.serialize())
            assertEquals(id, look.accessoryId)
            assertEquals("none", look.earsId)
            assertFalse(look.hasGlasses)
            assertEquals(LumiBodySize.DEFAULT, look.bodySize)
        }
        val partial = LumiAppearance.parse(base + "sailor|unknown|lop|glasses")
        assertEquals("sailor", partial.accessoryId)
        assertEquals("none", partial.earsId)
        assertTrue(partial.hasGlasses)
        assertEquals(LumiBodySize.DEFAULT, partial.bodySize)
        assertEquals("charcoal", partial.bodyId)
        assertEquals("starry", partial.eyeId)
        assertFalse(partial.isDefault)
    }

    @Test
    fun retiredPiecesOpenAsTheirSuccessors() {
        val ids = listOf(LumiCatalog.ACCESSORIES, LumiCatalog.EARS, LumiCatalog.EYEWEAR).flatten().map { it.id }
        for (id in listOf("sprout", "bow", "halo", "cat_ears", "glasses")) assertFalse(id, id in ids)

        // Five fields: one slot held every kind of accessory.
        val base = "charcoal|amethyst|starry|adventure|"
        val bare = LumiAppearance("charcoal", "amethyst", "starry", "adventure")
        for ((saved, look) in mapOf(
            "sprout" to bare.copy(accessoryId = "seedling"),
            "bow" to bare.copy(accessoryId = "matinee"),
            "halo" to bare,
            "cat_ears" to bare.copy(earsId = "catnap"),
            "glasses" to bare.copy(eyewearId = "bookworm"),
        )) {
            assertEquals(saved, look, LumiAppearance.parse(base + saved))
            assertEquals(saved, look, LumiAppearance.parse(look.serialize()))
        }

        // Eight fields: every pairing the old wardrobe allowed keeps its other pieces.
        val full = bare.copy(sizeId = "fullest")
        assertEquals(
            full.copy(accessoryId = "seedling", earsId = "axolotl", eyewearId = "bookworm"),
            LumiAppearance.parse("${base}sprout|fullest|axolotl|glasses"),
        )
        assertEquals(
            full.copy(accessoryId = "matinee", earsId = "airmail"),
            LumiAppearance.parse("${base}bow|fullest|airmail|none"),
        )
        assertEquals(
            full.copy(earsId = "catnap", eyewearId = "bookworm"),
            LumiAppearance.parse("${base}halo|fullest|cat_ears|glasses"),
        )
        assertTrue(LumiAppearance.parse("porcelain|amber|dots|simple|halo").isDefault)
    }

    @Test
    fun hatsEarsAndEyewearAreIndependentExceptForConflicts() {
        val base = LumiAppearance("blossom", "sakura", "cozy", "cat")
        for (size in LumiBodySize.entries) for (specs in LumiCatalog.EYEWEAR) {
            val look = base.copy(sizeId = size.id, eyewearId = specs.id)
            for (hat in LumiCatalog.ACCESSORIES) for (ears in LumiCatalog.EARS) {
                val headLast = look.withEars(ears.id).withHeadwear(hat.id)
                val earsLast = look.withHeadwear(hat.id).withEars(ears.id)
                assertEquals(hat.id, headLast.accessoryId)
                assertEquals(ears.id, earsLast.earsId)
                if (LumiAppearance.fits(hat.id, ears.id)) {
                    assertEquals(headLast, earsLast)
                } else {
                    assertEquals("none", headLast.earsId)
                    assertEquals("none", earsLast.accessoryId)
                }
                for (item in listOf(headLast, earsLast)) {
                    assertEquals(look, item.withHeadwear("none").withEars("none"))
                    assertEquals(item, LumiAppearance.parse(item.serialize()))
                }
            }
        }
        assertTrue(LumiAppearance.fits("seedling", "airmail"))
        assertFalse(LumiAppearance.fits("acorn", "catnap"))
    }

    @Test
    fun glassesStayBelowLowBrimsWithoutChangingTheBareGaze() {
        for (hat in listOf("sailor", "acorn", "beret", "nightcap", "matinee", "marigold")) {
            val bare = LumiAppearance(accessoryId = hat)
            for (unit in listOf(.4f, 1f, 3.6f)) for (dy in -12..12) {
                assertEquals(dy * unit, bare.faceOffsetY(dy * unit, unit), 0f)
                val fit = bare.copy(eyewearId = "bookworm").faceOffsetY(dy * unit, unit)
                assertTrue(fit in 3f * unit..7f * unit)
            }
        }
    }

    @Test
    fun everyRigHasItsOwnCompressionAndTheSameContactFrame() {
        val sizes = LumiBodySize.entries
        assertEquals(listOf(.25f, .39f, .53f, .89f, 1.25f), sizes.map { it.cheeks })
        assertEquals(listOf(89f, 62f, 35f, 22.3f, 9.5f), sizes.map { it.firmness })
        val hat = LumiCatalog.accessoryOf("acorn")
        var lastSpread = 0f
        var flareSpread = 0f
        for (size in sizes) {
            val spiral = LumiSpiralChoreo(hat, size)
            val peek = LumiPeek(hat, size)
            val pose = LumiSpiralChoreo.Pose()
            var spread = 0f
            for (ms in 0..1250) {
                spiral.pose(ms.toFloat(), pose)
                peek.sample(ms + 440f)
                val gap = -pose.bodyDy - pose.drop * pose.sy
                if (ms in 311..689) assertTrue("$size at $ms", gap > 0f)
                else assertEquals(0f, gap, .001f)
                assertEquals(pose.drop, peek.pose.drop, .001f)
                assertEquals(pose.sx, peek.pose.sx, .001f)
                assertEquals(pose.cheeks, peek.pose.cheeks, .001f)
                spread = maxOf(spread, pose.sx)
            }
            assertTrue("$size spread $spread", spread > lastSpread)
            lastSpread = spread
            val flare = LumiFlarePose(size)
            flare.sample(LumiFlarePose.LAND + .09f, fitted = true)
            assertTrue(flare.sx > flareSpread)
            flareSpread = flare.sx
            spiral.pose(770f, pose, rest = 1f)
            assertEquals(1f, pose.sx, .0001f)
            assertEquals(0f, pose.cheeks, .0001f)
            assertEquals(0f, pose.hatMotion, .0001f)
        }
    }
}
