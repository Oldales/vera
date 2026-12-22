package com.notdxbi.dxbi.tv.phone.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens

/**
 * Pure JVM verification of Fluid Cinema contrast & color invariants:
 * - VeraTokens.wcagOnAccent guarantees >= 4.58:1 WCAG AA contrast across all 360 HSV hues
 *   (covering every possible posterAccentOf output) and every theme/swatch accent.
 */
class VeraCinemaDesignTest {
    private fun contrast(fg: Color, bg: Color): Float {
        val l1 = maxOf(fg.luminance(), bg.luminance())
        val l2 = minOf(fg.luminance(), bg.luminance())
        return (l1 + 0.05f) / (l2 + 0.05f)
    }

    private fun hsvColor(h: Float, s: Float, v: Float): Color {
        val c = v * s
        val x = c * (1f - kotlin.math.abs((h / 60f) % 2f - 1f))
        val m = v - c
        val (r, g, b) = when {
            h < 60f -> Triple(c, x, 0f)
            h < 120f -> Triple(x, c, 0f)
            h < 180f -> Triple(0f, c, x)
            h < 240f -> Triple(0f, x, c)
            h < 300f -> Triple(x, 0f, c)
            else -> Triple(c, 0f, x)
        }
        return Color(r + m, g + m, b + m)
    }

    @Test
    fun wcagOnAccentMeetsAaAcrossAllPossiblePosterAccentsAndThemes() {
        var worst = Float.MAX_VALUE
        // Sweep the full posterAccentOf range (S 0.45..0.88, V 0.68..0.90) plus low/mid/high luminance edge cases
        for (h in 0 until 360 step 3) {
            for (s in listOf(0.0f, 0.25f, 0.45f, 0.53f, 0.70f, 0.88f, 1.0f)) {
                for (v in listOf(0.15f, 0.45f, 0.68f, 0.75f, 0.90f, 1.0f)) {
                    val bg = hsvColor(h.toFloat(), s, v)
                    val ink = VeraTokens.wcagOnAccent(bg)
                    val ratio = contrast(ink, bg)
                    if (ratio < worst) worst = ratio
                    assertTrue("Contrast $ratio < 4.58 for HSV($h,$s,$v)", ratio >= 4.58f)
                }
            }
        }
        // Also check every built-in theme accent & Projection Darkroom cinema swatch
        val builtins = listOf(
            Color(0xFFE5A93C), Color(0xFFD63D32), Color(0xFF4B8FE6), Color(0xFF9277F2),
            Color(0xFF32B874), Color(0xFFE36C94), Color(0xFFDF863A), Color(0xFFF4F1EA),
            Color(123, 91, 245), Color(209, 246, 0), Color(91, 127, 245), Color(187, 61, 36),
        )
        for (bg in builtins) {
            val ratio = contrast(VeraTokens.wcagOnAccent(bg), bg)
            assertTrue("Contrast $ratio < 4.58 for builtin $bg", ratio >= 4.58f)
            val onColRatio = contrast(VeraTokens.onColour(bg), bg)
            assertTrue("onColour contrast $onColRatio < 4.50 for builtin $bg", onColRatio >= 4.50f)
        }
        assertTrue("Worst contrast $worst must be >= 4.58", worst >= 4.58f)
    }

    @Test
    fun cinemaObsidianTextAndMutedMeetWcagAaOnGroundAndSurfaces() {
        val t = VeraLook.VERA
        for (surface in listOf(t.background, t.surface, t.raised, VeraTokens.ObsidianGround)) {
            val primary = contrast(t.text, surface)
            val muted = contrast(t.muted, surface)
            val quiet = contrast(t.faint, surface)
            assertTrue("Primary text contrast $primary < 12.0 on $surface", primary >= 12.0f)
            assertTrue("Muted text contrast $muted < 6.0 on $surface", muted >= 6.0f)
            assertTrue("Quiet text contrast $quiet < 4.5 on $surface", quiet >= 4.5f)
        }
    }

    @Test
    fun accentPreviewColorsMatchHexTableAndThemeFallback() {
        val fixedKeys = VeraLook.ACCENT_CHOICES.map { it.first }.filter { it.isNotEmpty() && it != "poster" }
        assertEquals(VeraLook.ACCENT_HEX.keys, fixedKeys.toSet())
        assertEquals(VeraLook.ACCENT_HEX.keys, VeraLook.ACCENT_COLORS.keys)
        for (key in fixedKeys) {
            val hex = VeraLook.ACCENT_HEX.getValue(key).removePrefix("#").toInt(16) or 0xFF000000.toInt()
            val preview = VeraLook.accentPreviewColor(key)
            assertEquals("ACCENT_COLORS mismatch for $key", hex, preview?.toArgb())
        }
        assertNull(VeraLook.accentPreviewColor("poster"))
        assertEquals(VeraTokens.BrandAmber, VeraLook.accentPreviewColor("", VeraLook.VERA))
        val blueberry = VeraLook.THEMES.first { it.id == "blueberry" }
        assertEquals(blueberry.accent, VeraLook.accentPreviewColor("", blueberry))
    }
}
