package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoChoice
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoLook
import com.notdxbi.dxbi.tv.phone.ui.detail.veraFullLogo
import com.notdxbi.dxbi.tv.phone.ui.detail.veraLogoInk
import com.notdxbi.dxbi.tv.phone.ui.detail.veraLogoLook
import com.notdxbi.dxbi.tv.phone.ui.detail.veraPaintWhite
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The cases of vera/proofs/TitleLogoSpec.lean, and the measuring behind them */
class VeraTitleInkTest {
    private val black = 0xFF000000.toInt()
    private val white = 0xFFFFFFFF.toInt()
    private val red = 0xFFFF0000.toInt()

    private val owns = listOf(VeraLogoLook.AsIs, VeraLogoLook.Painted, VeraLogoLook.Written)

    private fun ink(w: Int = 160, h: Int = 60, at: (Int, Int) -> Int) = veraLogoInk(IntArray(w * h) { at(it % w, it / w) }, w, h)

    /** Bars 10 wide, 10 apart: letters, near enough */
    private fun bar(x: Int) = x % 20 < 10

    @Test
    fun looksMatchTheProof() {
        val both = listOf(false, true)
        for (e in both) for (p in both) {
            for (w in both) assertEquals(VeraLogoLook.AsIs, veraLogoLook(dark = false, white = w, edged = e, paints = p))
            assertEquals(VeraLogoLook.White, veraLogoLook(dark = true, white = true, edged = e, paints = p))
        }
        for (p in both) assertEquals(VeraLogoLook.AsIs, veraLogoLook(dark = true, white = false, edged = true, paints = p))
        assertEquals(VeraLogoLook.Painted, veraLogoLook(dark = true, white = false, edged = false, paints = true))
        assertEquals(VeraLogoLook.Written, veraLogoLook(dark = true, white = false, edged = false, paints = false))
    }

    @Test
    fun plainLettersArePainted() {
        val m = ink { x, _ -> if (bar(x)) black else 0 }!!
        assertEquals(VeraLogoLook.Painted, m.own)
        assertFalse(m.white)
    }

    @Test
    fun aSecondColourBesideTheLettersIsPainted() {
        // One Flew Over the Cuckoo's Nest: black words, a red glove apart from them
        assertEquals(VeraLogoLook.Painted, ink { x, _ -> if (!bar(x)) 0 else if (x > 120) red else black }!!.own)
    }

    @Test
    fun lettersOutlinedInAnotherColourStayAsTheyAre() {
        // Spider-Man: Across the Spider-Verse, black letters edged in red: painted, they'd run into one shape
        assertEquals(VeraLogoLook.AsIs, ink { x, _ -> if (!bar(x)) 0 else if (x % 20 in 3..6) red else black }!!.own)
        // (letters on a plate of their own, too)
        assertEquals(VeraLogoLook.AsIs, ink { x, _ -> if (bar(x)) red else black }!!.own)
    }

    @Test
    fun aFilledBoxIsNeitherPaintedNorAWhiteLogo() {
        assertEquals(VeraLogoLook.Written, ink { _, _ -> black }!!.own)
        assertFalse(ink { x, _ -> if (x < 10) black else white }!!.white)
    }

    @Test
    fun whiteLogos() {
        assertTrue(ink { x, _ -> if (bar(x)) white else 0 }!!.white)
        assertFalse(ink { x, _ -> if (!bar(x)) 0 else if (x > 100) red else white }!!.white)
    }

    @Test
    fun nothingDrawnMeasuresNothing() {
        assertNull(ink { _, _ -> 0 })
        // (a shadow alone isn't ink)
        assertNull(ink { _, _ -> 0x40000000 })
    }

    @Test
    fun paintDropsSoftShadowsAndKeepsInk() {
        fun alpha(a: Int) = (veraPaintWhite[18] * a + veraPaintWhite[19]).coerceIn(0f, 255f)
        assertEquals(255f, alpha(255), .01f)
        assertEquals(0f, alpha(95), .01f)
        assertTrue(alpha(128) in 40f..60f)
        for (row in 0..2) assertEquals(listOf(0f, 0f, 0f, 0f, 255f), veraPaintWhite.slice(row * 5 until row * 5 + 5))
    }

    @Test
    fun aWhiteLogoThatDoesNotLoadFallsBack() {
        for (own in owns) {
            val c = VeraLogoChoice(own, "https://x/a.png")
            assertEquals(VeraLogoLook.White, c.look)
            assertEquals(own, c.withoutWhite().look)
            assertNull(c.withoutWhite().url)
        }
    }

    @Test
    fun choicesAreReadBackAsSaved() {
        for (c in owns.flatMap { listOf(VeraLogoChoice(it), VeraLogoChoice(it, "https://x/a|b.png")) }) {
            assertEquals(c, VeraLogoChoice.read(c.saved(1_000), now = 1_500, ttlMs = 500))
            assertNull(VeraLogoChoice.read(c.saved(1_000), now = 1_501, ttlMs = 500))
            // (the clock went back)
            assertNull(VeraLogoChoice.read(c.saved(1_000), now = 999, ttlMs = 500))
        }
        assertNull(VeraLogoChoice.read(null, 0, 1))
        assertNull(VeraLogoChoice.read("nonsense", 0, 1))
        assertNull(VeraLogoChoice.read("0|White|", 0, 1))
    }

    @Test
    fun tmdbLogosAreDrawnFromTheFullCopy() {
        assertEquals("https://image.tmdb.org/t/p/original/a.png", veraFullLogo("https://image.tmdb.org/t/p/w500/a.png"))
        assertEquals("https://example.com/a.png", veraFullLogo("https://example.com/a.png"))
    }
}
