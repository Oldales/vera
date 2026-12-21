package com.notdxbi.dxbi.tv.phone.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraContrast
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** UX audit #5 and #18: Faint, error and accent-name inks reach WCAG AA (4.5:1) where they sit */
class VeraContrastTest {
    private val accents = listOf(
        Color(0xFFE50914), Color(0xFFD81F3C), Color(0xFF2F80FF), Color(0xFF8B5CF6),
        Color(0xFF1DB954), Color(0xFFF5A524), Color(0xFFEC4899), Color(0xFFF4F4F5),
        Color(123, 91, 245), Color(209, 246, 0), Color(91, 127, 245), Color(187, 61, 36),
    )

    /** A theme's grounds: background, surface, raised, and the gradient's end (backgroundTo) where it has one */
    private fun grounds(t: VeraLook.Theme): List<Pair<String, Color>> =
        listOf("background" to t.background, "surface" to t.surface, "raised" to t.raised) +
            listOfNotNull(t.backgroundTo?.let { "backgroundTo" to it })

    @Test
    fun everyThemesFaintReadsOnEverySurfaceItSitsOn() {
        for (t in VeraLook.THEMES) {
            for ((where, ground) in grounds(t)) {
                val r = VeraContrast.ratio(t.faint, ground)
                println("contrast ${t.id} faint on $where: ${"%.2f".format(r)}")
                assertTrue("${t.id} faint on $where: $r", r >= VeraContrast.AA)
            }
        }
    }

    /**
     * Main quest D3: every text role reads at 4.5:1 on every surface it may sit on, in every theme.
     * Where each role sits is the contract written on VeraTokens' text roles.
     */
    @Test
    fun everyTextRoleReadsOnEverySurfaceItSitsOnInEveryTheme() {
        val before = VeraLook.theme.value
        try {
            for (t in VeraLook.THEMES) {
                VeraLook.theme.value = t
                // (the roles follow the theme)
                assertEquals(t.text, VeraTokens.TextPrimary)
                assertEquals(t.secondary, VeraTokens.TextSecondary)
                assertEquals(t.faint, VeraTokens.TextTertiary)
                assertEquals(t.muted, Dx.Muted)
                val grounds = grounds(t)
                // (the page's own grounds: background and the gradient's end, not the cards)
                val pageGrounds = grounds.filter { it.first == "background" || it.first == "backgroundTo" }
                val cardGrounds = grounds.filter { it.first == "background" || it.first == "surface" || it.first == "backgroundTo" }
                fun over(layer: String, c: Color, on: List<Pair<String, Color>>) = on.map { (n, g) -> "$layer/$n" to c.compositeOver(g) }
                val all = grounds +
                    over("Surface1", VeraTokens.Surface1, grounds) + over("Surface2", VeraTokens.Surface2, grounds) +
                    over("Surface3", VeraTokens.Surface3, grounds) + over("ChipBg", VeraTokens.ChipBg, grounds)
                val sitsOn = mapOf(
                    "TextPrimary" to (VeraTokens.TextPrimary to all + over("FillStrong", VeraTokens.FillStrong, grounds)),
                    "TextSecondary" to (VeraTokens.TextSecondary to all),
                    "Muted" to (Dx.Muted to all),
                    "TextTertiary" to (VeraTokens.TextTertiary to grounds +
                        over("Surface1", VeraTokens.Surface1, cardGrounds) + over("Surface2", VeraTokens.Surface2, pageGrounds)),
                )
                for ((role, pair) in sitsOn) {
                    val (ink, on) = pair
                    for ((where, ground) in on) {
                        val r = VeraContrast.ratio(ink, ground)
                        assertTrue("${t.id} $role on $where: $r", r >= VeraContrast.AA)
                    }
                    val worst = on.minOf { VeraContrast.ratio(ink, it.second) }
                    println("contrast ${t.id} $role worst: ${"%.2f".format(worst)} over ${on.size} surfaces")
                }
            }
        } finally {
            VeraLook.theme.value = before
        }
    }

    @Test
    fun textRolesStepDownInOrder() {
        for (t in VeraLook.THEMES) {
            val p = VeraContrast.ratio(t.text, t.background)
            val s = VeraContrast.ratio(t.secondary, t.background)
            val q = VeraContrast.ratio(t.faint, t.background)
            assertTrue("${t.id}: primary $p > secondary $s > tertiary $q", p > s && s > q)
        }
    }

    @Test
    fun faintStaysQuieterThanMuted() {
        for (t in VeraLook.THEMES) {
            assertTrue("${t.id}: faint must stay below muted on the ground",
                VeraContrast.ratio(t.faint, t.background) < VeraContrast.ratio(t.muted, t.background))
        }
    }

    @Test
    fun errorTextReadsOnGroundAndSheetsOfEveryTheme() {
        // (error lines use DestructiveSoft, as the Darkroom screens do: Destructive #F05252 is for actions)
        for (t in VeraLook.THEMES) {
            for ((where, ground) in listOf("background" to t.background, "surface" to t.surface, "raised" to t.raised)) {
                val r = VeraContrast.ratio(VeraTokens.DestructiveSoft, ground)
                assertTrue("${t.id} DestructiveSoft on $where: $r", r >= VeraContrast.AA)
            }
        }
    }

    @Test
    fun readableKeepsAnInkThatAlreadyPasses() {
        val white = Color(0xFFF2F2F5)
        assertEquals(white, VeraContrast.readable(white, listOf(Color(0xFF08090C))))
    }

    @Test
    fun readableLiftsEveryAccentOnEveryThemeGroundAndDarkTint() {
        // (a billboard tint: the card's colour, here dark and mid tints of each accent and grey over the ground)
        for (t in VeraLook.THEMES) for (a in accents) {
            val tints = listOf(a.copy(alpha = .35f), Color(0xFF2D2D2D), Color(0xFF3A2020), t.surface)
            for (tint in tints) {
                // (as VeraWelcome: the tint over the ground, opaque)
                val grounds = listOf(t.background, tint.compositeOver(t.background))
                val ink = VeraContrast.readable(a, grounds)
                for (g in grounds) {
                    val r = VeraContrast.ratio(ink, g)
                    assertTrue("${t.id} accent $a on $g: $r", r >= VeraContrast.AA)
                }
            }
        }
    }

    @Test
    fun readableMovesTowardBlackOnLightGrounds() {
        val ink = VeraContrast.readable(Color(0xFFF5A524), listOf(Color(0xFFF2F2F5)))
        assertTrue(VeraContrast.ratio(ink, Color(0xFFF2F2F5)) >= VeraContrast.AA)
    }

    @Test
    fun quietestNeverFadesPastTheLimitAndStillReads() {
        val ink = Color(0xFFCAC4D0)
        val ground = Color(0xFF0C0B11)
        val raised = Color(0xFF283B4B)
        val c = VeraContrast.quietest(ink, ground, raised, 0.42f)
        assertTrue(VeraContrast.ratio(c, raised) >= VeraContrast.AA)
        assertTrue(VeraContrast.ratio(c, ground) >= VeraContrast.ratio(androidx.compose.ui.graphics.lerp(ink, ground, 0.42f), ground))
    }
}
