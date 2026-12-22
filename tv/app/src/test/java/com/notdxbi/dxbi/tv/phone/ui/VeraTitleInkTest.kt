package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoChoice
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoInk
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoLook
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraWhiteSearch
import com.notdxbi.dxbi.tv.phone.ui.detail.veraFindWhite
import com.notdxbi.dxbi.tv.phone.ui.detail.veraFullLogo
import com.notdxbi.dxbi.tv.phone.ui.detail.veraLogoInk
import com.notdxbi.dxbi.tv.phone.ui.detail.veraLogoLook
import com.notdxbi.dxbi.tv.phone.ui.detail.veraPaintWhite
import kotlinx.coroutines.runBlocking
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

    private fun disc(x: Int, y: Int) = (x - 30) * (x - 30) + (y - 30) * (y - 30) < 900

    @Test
    fun aPlateWithoutLettersGivesWayToTheWords() {
        assertEquals(VeraLogoLook.Written, ink { _, _ -> black }!!.own)
        // (its soft shadow doesn't make it anything else)
        assertEquals(VeraLogoLook.Written, ink { x, y -> if (x in 20..139 && y in 12..47) black else 0x40000000 }!!.own)
        assertEquals(VeraLogoLook.Written, ink(60, 60) { x, y -> if (disc(x, y)) black else 0 }!!.own)
        assertFalse(ink(60, 60) { x, y -> if (disc(x, y)) white else 0 }!!.white)
        // (letters cut out of it do)
        assertEquals(VeraLogoLook.Painted, ink { x, y -> if (y in 15..45 && bar(x)) 0 else black }!!.own)
        assertFalse(ink { x, _ -> if (x < 10) black else white }!!.white)
    }

    /** IT, bold: a bar, and a bar under a wider one */
    private fun it(x: Int, y: Int) = x < 24 || x in 34..93 && (y < 18 || x in 52..75)

    @Test
    fun aBoldTitleOfTwoLettersIsNotAPlate() {
        val m = ink(94, 60) { x, y -> if (it(x, y)) black else 0 }!!
        assertTrue(m.outline < 18f)
        assertEquals(VeraLogoLook.Painted, m.own)
        assertTrue(ink(94, 60) { x, y -> if (it(x, y)) white else 0 }!!.white)
        // (a plate with a speck beside it is still one)
        val plate = ink { x, y -> if (x < 130 || x in 150..154 && y < 5) black else 0 }!!
        assertFalse(plate.apart)
        assertEquals(VeraLogoLook.Written, plate.own)
    }

    @Test
    fun darkIsMeasuredOverAllTheInk() {
        assertTrue(ink { x, _ -> if (bar(x)) black else 0 }!!.dark)
        assertFalse(ink { x, _ -> if (bar(x)) white else 0 }!!.dark)
        // (half white, half black reads; what's clear, whatever its colour, doesn't count)
        assertFalse(ink { x, _ -> if (x < 80) black else white }!!.dark)
        assertTrue(ink { x, _ -> if (bar(x)) black else 0x40FFFFFF }!!.dark)
        assertFalse(VeraLogoInk.NONE.dark)
    }

    @Test
    fun whiteLogos() {
        assertTrue(ink { x, _ -> if (bar(x)) white else 0 }!!.white)
        assertFalse(ink { x, _ -> if (!bar(x)) 0 else if (x > 100) red else white }!!.white)
        // cream is white enough; gold, yellow and cyan are only as bright
        assertTrue(ink { x, _ -> if (bar(x)) 0xFFF5EEDC.toInt() else 0 }!!.white)
        for (c in listOf(0xFFFFD700, 0xFFFFFF00, 0xFF00FFFF, 0xFFFFFF90)) {
            assertFalse(ink { x, _ -> if (bar(x)) c.toInt() else 0 }!!.white)
        }
    }

    @Test
    fun aFaintLogoIsNotPainted() {
        // half there, white would be a fifth there
        assertEquals(VeraLogoLook.Written, ink { x, _ -> if (bar(x)) 0x88000000.toInt() else 0 }!!.own)
        assertEquals(VeraLogoLook.Painted, ink { x, _ -> if (bar(x)) 0xC0000000.toInt() else 0 }!!.own)
    }

    private val whiteInk = VeraLogoInk(light = 1f, strong = 1f, outline = 40f, inner = 0f, lum = 1f, apart = true)
    private val darkInk = whiteInk.copy(light = 0f, lum = 0f)
    private fun tmdb(n: Int) = "https://image.tmdb.org/t/p/w500/$n.png"

    @Test
    fun theFirstWhiteLogoIsTakenAndNoMoreAreLoaded() = runBlocking {
        val asked = java.util.Collections.synchronizedList(ArrayList<String>())
        val r = veraFindWhite((1..6).map(::tmdb)) { u -> asked += u; if (u == tmdb(1)) null else if (u == tmdb(2)) darkInk else whiteInk }
        // (one that didn't load before it doesn't matter)
        assertEquals(VeraWhiteSearch("https://image.tmdb.org/t/p/original/3.png", seen = true), r)
        assertEquals((1..4).map(::tmdb), asked.sorted())
    }

    @Test
    fun noWhiteLogoIsOnlyCertainOnceAllWereSeen() = runBlocking {
        assertEquals(VeraWhiteSearch(null, seen = true), veraFindWhite(listOf(tmdb(1), tmdb(2), tmdb(3))) { darkInk })
        assertEquals(VeraWhiteSearch(null, seen = false), veraFindWhite(listOf(tmdb(1), tmdb(2))) { u -> darkInk.takeIf { u == tmdb(1) } })
        // TMDB has none for it, or didn't answer
        assertEquals(VeraWhiteSearch(null, seen = true), veraFindWhite(emptyList()) { darkInk })
        assertEquals(VeraWhiteSearch(null, seen = false), veraFindWhite(null) { darkInk })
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
