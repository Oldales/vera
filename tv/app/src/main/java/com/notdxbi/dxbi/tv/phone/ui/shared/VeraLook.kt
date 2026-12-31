package com.notdxbi.dxbi.tv.phone.ui.shared

import android.content.Context
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.node.currentValueOf
import androidx.compose.ui.node.invalidateDraw
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import com.notdxbi.dxbi.tv.DevicePlatform
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard

/**
 * Vera: how the phone app looks.
 *
 * Themes are Stremio's (Stremio Premium: Settings → Interface → Theme on web.stremio.com), drawn the way
 * Stremio draws them: the ground is a gradient from the theme's background to its second background
 * colour (CSS linear-gradient(41deg), bottom left to top right, across the whole screen), cards are its
 * see-through surface colour on that, and the floating tab bar is tinted with its second background
 * colour. Vera's black stays the default.
 *
 * Each profile on this phone is on Vera's black or on a Stremio theme. Picking a Stremio theme saves it as
 * that profile's `interfaceTheme` in the Stremio page inside Vera, and the profile then shows what that
 * page says (nothing saved: Stremio's default, Blueberry). Stremio keeps this setting on each device, not
 * on the account (its servers have no settings), so Stremio's own apps keep their own theme and a change
 * there doesn't come here. Without Premium the theme is Vera's. Paper, Stremio's light theme, isn't
 * offered: Vera's screens are drawn for a dark background. A profile's own accent colour wins over the
 * theme's.
 *
 * Also kept here, on this phone: the tab bar's opacity and theme choices.
 */

/** Vera's uniform corner scale across cards, controls, sheets, and heroes. */
object VeraRadius {
    val Micro = 4.dp
    val Small = 6.dp
    val Poster = 8.dp
    val Control = 10.dp
    val Sheet = 16.dp
    val Hero = 18.dp
    /** Fully round ends (DESIGN.md radius-pill): type pills, the tab bar, pill buttons, thin indicators and handles */
    val Pill = androidx.compose.foundation.shape.RoundedCornerShape(percent = 50)
    /** A profile picture's rounded square: a fifth of its side (Who's watching?, Me, the chooser); a ring around it adds its gap */
    fun avatar(size: Dp): Dp = size / 5
}

/** Semantic colours shared across Vera's surfaces: Projection Darkroom Neutral Film Charcoal ramp so neutrals never drift per file. */
object VeraTokens {
    val ObsidianGround = Color(0xFF09090B)
    val Ivory = Color(0xFFF4F1EA)
    val BrandAmber = Color(0xFFE5A93C)
    val BrandAmberSoft = Color(0xFFE5B567)
    val BrandCopper = Color(0xFFDF863A)
    /** Canonical Lumi companion tokens (DESIGN.md §2). */
    val LumiBeamCore = Color(0xFFFFF4D2)
    val LumiEye = Color(0xFF0E0E12)
    val LumiBlush = Color(0xFFE68A7E)
    val LumiErrorAmber = Color(0xFFA68854)
    val LumiErrorCopper = Color(0xFF6B5233)
    val LumiAngerCoral = Color(0xFFE06B5E)
    val LumiGloomBlue = Color(0xFF7FA3C7)
    val OnLight = Color(0xFF09090B)
    val OnAccent: Color get() = onColour(Dx.Accent)
    /** Proved in vera/proofs/AccentThemeSpec.lean: WCAG AA (>= 4.58:1 across all sRGB) crossing at L = 0.179. */
    fun onColour(c: Color): Color = if (c.luminance() > 0.179f) Color.Black else Color.White
    /**
     * WCAG AA (>= 4.58:1) contrast-maximizing ink over any accent or poster-derived fill.
     * Choosing between pure Black (L=0) and pure White (L=1) crosses at L = sqrt(1.05 * 0.05) - 0.05 ≈ 0.179,
     * where both choices exceed 4.58:1 on every sRGB colour.
     */
    fun wcagOnAccent(bg: Color): Color {
        val lum = bg.luminance()
        val blackContrast = (lum + 0.05f) / 0.05f
        val whiteContrast = 1.05f / (lum + 0.05f)
        return if (blackContrast >= whiteContrast) Color.Black else Color.White
    }
    val LightSurface = Color(0xFFF4F1EA)
    val ChipSelectedBg = Color(0xFFF4F1EA)
    // Colour roles (main quest D3): use these, not raw white alphas.
    /**
     * Text roles. Where each one may sit, each proved at 4.5:1 in every theme by VeraContrastTest:
     * primary on the three grounds (background, surface, raised) and every surface role over them, FillStrong included;
     * secondary (and Dx.Muted) on the three grounds and Surface1 to Surface3 over them;
     * tertiary on the three grounds, Surface1 over background or surface, and Surface2 over background.
     * A themed ground's gradient end (backgroundTo) counts as background for each of them.
     */
    val TextPrimary: Color get() = Dx.Text
    val TextSecondary: Color get() = VeraLook.theme.value.secondary
    val TextTertiary: Color get() = Dx.Faint
    /** Neutral surfaces laid over a ground, quietest to strongest (cards, chips, circles, pressed rows) */
    val Surface1 = Color.White.copy(alpha = .04f)
    val Surface2 = Color.White.copy(alpha = .08f)
    val Surface3 = Color.White.copy(alpha = .12f)
    /** The strongest neutral fill: a selected pill, progress and slider tracks, a loading pulse at its brightest. Only primary text sits on it */
    val FillStrong = Color.White.copy(alpha = .20f)
    val ChipBg = Surface2
    val TextOnLightMuted = Color(0xFF555555)
    val Placeholder = Color(0xFF16161B)
    val PlaceholderTile = Color.White.copy(alpha = .05f)
    val Hairline = Color.White.copy(alpha = .08f)
    val Divider = Color.White.copy(alpha = .11f)
    val BorderSubtle = Color.White.copy(alpha = .14f)
    val BorderStrong: Color get() = Dx.Text.copy(alpha = 0.24f)
    /** The boldest neutral stroke: a dashed "add" outline, an unselected Home pill's edge, the poster you're on */
    val BorderBold = Color.White.copy(alpha = .44f)
    /** The tab bar's droplet, the light that follows a finger along it */
    val Glint = Color.White.copy(alpha = .16f)
    val SwitchTrackOff = Color(0xFF2B2B33)
    val SwitchKnobOff = Color(0xFFC8C8D0)
    val Handle = Color(0xFF6B6B76)
    val TriBorderOff = Color(0xFF9494A0)
    val TriBorderHide = Color(0xFFF4F1EA)
    /** Specular top-lit cinema glass fill and rim tokens, matching VeraBar's optical glass */
    val CinemaGlass = Color(0xFF121216).copy(alpha = 0.86f)
    val CinemaRimTop = Color.White.copy(alpha = 0.20f)
    val CinemaRimMid = Color.White.copy(alpha = 0.08f)
    val CinemaRimBottom = Color.White.copy(alpha = 0.04f)
    /** The tab bar's own rim: a little brighter than other glass, as it floats over everything */
    val BarRimTop = Color.White.copy(alpha = .24f)
    val BarRimMid = Color.White.copy(alpha = .10f)
    val BarRimBottom = Color.White.copy(alpha = .05f)
    val GlassButton = Color(0xFF1B1B20).copy(alpha = 0.78f)
    /** A secondary button's raised fill (Edit Home, Switch profile, Downloads) */
    val ButtonRaised = Color(0xFF1B1B20)
    /** A row's ⋮ menu */
    val MenuSurface = Color(0xFF121215)
    /** A pressed ⋮: the circle behind it */
    val PressCircle = Color.White.copy(alpha = .10f)
    /** The player's ink on the video itself (top and bottom bars, seek bar, Up next card on CinemaGlass): plain white
     * whatever the theme, as the frame under it can be any colour; the player's settings sheet uses the text roles */
    object Video {
        val Ink = Color.White
        val Secondary = Color.White.copy(alpha = .80f)
        val Tertiary = Color.White.copy(alpha = .60f)
        val Track = Color.White.copy(alpha = .25f)
        val Rule = Color.White.copy(alpha = .22f)
        val Fill = Color.White.copy(alpha = .12f)
    }
    val OpticalDarken = Color(0xFF5A5A60)
    val Scrim = Color(0xFF040406).copy(alpha = 0.56f)
    /** Over the screen while the bar's profile capsule is open */
    val BarDim = Color.Black.copy(alpha = .35f)
    val Destructive = Color(0xFFF05252)
    /** The button that deletes for good, filled: white words on it */
    val DestructiveFill = Color(0xFFC93A3A)
    val DestructiveSurface = Color(0x24F05252)
    val DestructiveSoft = Color(0xFFFCA5A5)
    val DestructiveBadge = Color(0xFF8C1D24)
    val WarningBadge = Color(0xFFE5A93C)
    val SnackbarAction = Color(0xFFE5A93C)
    val MoodFavorite = Color(0xFFE36C94)
    val StatusOk = Color(0xFF34D374)
    val StatusOkSurface = Color(0x2434D374)
    val StatusOkBadge = Color(0xFF1E6F43)
    val StatusWarn = Color(0xFFE5A93C)
    val StatusWarnSurface = Color(0x24E5A93C)
    val StatusWarnBadge = Color(0xFF8A5A12)
    val SubtitleFrameTop = Color(0xFF151519)
    val SubtitleFrameMid = Color(0xFF1F1F25)
    val SubtitleFrameBottom = Color(0xFF09090B)
    /**
     * Opacity of a title page's details (hero art, title or logo, facts and ratings) while its failure block shows
     * (main quest phase 3, #24): still readable, clearly behind "Couldn't reach your addons".
     */
    const val DetailsFaded = 0.5f
}

object VeraLook {
    /**
     * A switch's knob / primary ink when over [Dx.Accent]: matches [VeraTokens.OnAccent] (`> .4f` luminance)
     * so switches, chips, and buttons always agree on bright accents (e.g. Lime).
     */
    fun knob(): Color = VeraTokens.OnAccent

    class Theme(
        val id: String,
        val name: String,
        val background: Color,
        val surface: Color,
        val raised: Color,
        val line: Color,
        val text: Color,
        val muted: Color,
        val faint: Color,
        /** null: the profile's or Settings' accent (Vera's own theme) */
        val accent: Color?,
        /** where the ground's gradient ends (top right); null: a flat ground (Vera's black) */
        val backgroundTo: Color? = null,
        /** the floating tab bar's tint */
        val pill: Color = Color(0xFF121215),
        /** cards' see-through fill (Stremio's surface-background-color); null: Dx.Surface */
        val glass: Color? = null,
        /** secondary text ([VeraTokens.TextSecondary]): DESIGN.md's #C8C8D0, or a Stremio theme's foreground-color-secondary */
        val secondary: Color = Color(0xFFC8C8D0),
    )

    /**
     * One of Stremio's dark themes, from the variables in web.stremio.com's own theme list:
     * background-color-primary and -secondary, foreground-color-primary and -secondary,
     * surface-background-color and accent-background-color
     */
    private fun stremio(id: String, name: String, background: Color, background2: Color, foreground: Color, secondary: Color, surface: Color, accent: Color): Theme {
        val text = foreground.compositeOver(background)
        // (cards: the see-through surface colour over the ground, here over the gradient's middle)
        val card = surface.compositeOver(lerp(background, background2, 0.5f))
        val raised = surface.compositeOver(card)
        return Theme(
            id, name,
            background = background,
            surface = card,
            raised = raised,
            line = lerp(background, text, 0.16f),
            text = text,
            muted = secondary,
            // (as faded as before, 0.42 toward the ground, only where it still reads at 4.5:1 on the lightest place it
            // sits: the raised surface, or a Surface2 chip over the gradient's end; UX audit #18, VeraContrastTest)
            faint = VeraContrast.quietest(
                secondary, background,
                listOf(raised, VeraTokens.Surface2.compositeOver(background2)).maxBy { it.luminance() },
                0.42f,
            ),
            accent = accent,
            backgroundTo = background2,
            pill = background2,
            glass = surface,
            secondary = secondary,
        )
    }

    private fun rgb(r: Int, g: Int, b: Int) = Color(r, g, b)
    private val fore = rgb(249, 249, 249)
    private val second = rgb(202, 196, 208)
    private val grey = Color(174, 174, 174).copy(alpha = 0.1f)

    val VERA = Theme(
        "vera", "Vera (Darkroom)",
        Color(0xFF09090B), Color(0xFF121215), Color(0xFF1B1B20), Color(0xFF26262C),
        // (faint #858592, TextTertiary: at least 4.5:1 on the raised #1B1B20, UX audit #18; muted #A2A2AD, not
        // DESIGN.md's #9E9EA9, which reads only 4.47:1 on Surface3 over the raised surface: VeraContrastTest)
        Color(0xFFF4F4F6), Color(0xFFA2A2AD), Color(0xFF858592), null,
    )

    /** Vera's own first, then Stremio's dark themes in Stremio's order (its ids are what Stremio saves) */
    val THEMES = listOf(
        VERA,
        stremio("blueberry", "Blueberry", rgb(12, 11, 17), rgb(26, 23, 62), Color.White.copy(alpha = 0.9f), second, Color.White.copy(alpha = 0.05f), rgb(123, 91, 245)),
        stremio("lime", "Lime", rgb(2, 3, 2), rgb(16, 18, 0), fore, second, grey, rgb(209, 246, 0)),
        stremio("night", "Night", rgb(12, 11, 17), rgb(29, 27, 37), fore, second, grey, rgb(123, 91, 245)),
        stremio("ocean", "Ocean", rgb(4, 14, 28), rgb(30, 50, 75), fore, second, Color(140, 174, 173).copy(alpha = 0.1f), rgb(91, 127, 245)),
        stremio("vulcano", "Vulcano", rgb(8, 3, 2), rgb(32, 8, 8), fore, second, grey, rgb(187, 61, 36)),
    )

    /** Stremio's theme when none is saved (its DEFAULT) */
    const val STREMIO_DEFAULT = "blueberry"

    /**
     * A screen's ground, painted as Stremio paints its page: the theme's gradient across the whole window,
     * so a header or bar shows the part of it that's behind it (Vera's black is flat). [alpha]: a bar
     * that comes in as the page scrolls.
     */
    fun ground(alpha: Float = 1f, poster: Boolean = true): Modifier =
        VeraGroundElement(alpha, poster)

    /** "On every screen": the last Home poster's colour over the window's top, for a box at [at] (null: none) */
    private fun androidx.compose.ui.graphics.drawscope.DrawScope.posterTint(root: android.view.View, at: Offset): Brush? {
        val c = VeraBillboard.colour.value ?: return null
        val h = root.height.toFloat().takeIf { it > 0f } ?: size.height
        return Brush.verticalGradient(0f to c, 0.2f to c, 0.6f to Color.Transparent, startY = -at.y, endY = h - at.y)
    }

    /**
     * A fade into the ground (what was Transparent → Dx.Background): the ground, as [ground] paints it,
     * shown through [mask]'s alpha, so artwork and rows end in the colour of the page right there.
     * [themedOnly]: nothing on Vera's black (where the fade it adds to already ends in the ground), unless
     * the ground has the poster's colour ("On every screen"), which the art must end in too.
     */
    fun groundFade(mask: Brush, themedOnly: Boolean = false): Modifier =
        VeraGroundFadeElement(mask, themedOnly)

    private data class VeraGroundElement(
        val alpha: Float,
        val poster: Boolean,
    ) : androidx.compose.ui.node.ModifierNodeElement<VeraGroundNode>() {
        override fun create() = VeraGroundNode(alpha, poster)
        override fun update(node: VeraGroundNode) {
            node.updateConfig(alpha, poster)
        }
        override fun androidx.compose.ui.platform.InspectorInfo.inspectableProperties() {
            name = "veraGround"
            properties["alpha"] = alpha
            properties["poster"] = poster
        }
    }

    private class VeraGroundNode(
        private var alpha: Float,
        private var poster: Boolean,
    ) : Modifier.Node(),
        androidx.compose.ui.node.DrawModifierNode,
        androidx.compose.ui.node.LayoutAwareModifierNode,
        androidx.compose.ui.node.CompositionLocalConsumerModifierNode {
        private var at = Offset.Zero
        private var lastTheme: Theme? = null
        private var lastBg = Color.Unspecified
        private var lastBgTo: Color? = null
        private var lastAt = Offset.Unspecified
        private var lastSize = androidx.compose.ui.geometry.Size.Unspecified
        private var lastRootW = -1
        private var lastRootH = -1
        private var cachedGround: Brush? = null

        private var lastTintColor: Color? = null
        private var lastTintAt = Offset.Unspecified
        private var lastTintSize = androidx.compose.ui.geometry.Size.Unspecified
        private var lastTintRootH = -1
        private var cachedTint: Brush? = null

        fun updateConfig(newAlpha: Float, newPoster: Boolean) {
            if (alpha != newAlpha || poster != newPoster) {
                alpha = newAlpha
                poster = newPoster
                invalidateDraw()
            }
        }

        override fun onPlaced(coordinates: androidx.compose.ui.layout.LayoutCoordinates) {
            val next = coordinates.positionInWindow()
            if (next != at) {
                at = next
                invalidateDraw()
            }
        }

        override fun androidx.compose.ui.graphics.drawscope.ContentDrawScope.draw() {
            val t = theme.value
            val tinted = poster && posterColour.value == "everywhere"
            if (t.backgroundTo == null && !tinted) {
                drawRect(t.background.copy(alpha = t.background.alpha * alpha))
            } else {
                val root = currentValueOf(LocalView).rootView
                val rw = root.width
                val rh = root.height
                val ground = if (
                    cachedGround != null && lastTheme === t && lastBg == t.background &&
                    lastBgTo == t.backgroundTo && lastAt == at && lastSize == size &&
                    lastRootW == rw && lastRootH == rh
                ) cachedGround!! else {
                    groundBrush(t, root, at, size).also {
                        cachedGround = it
                        lastTheme = t
                        lastBg = t.background
                        lastBgTo = t.backgroundTo
                        lastAt = at
                        lastSize = size
                        lastRootW = rw
                        lastRootH = rh
                    }
                }
                drawRect(ground, alpha = alpha)
                if (tinted) {
                    val c = VeraBillboard.colour.value
                    val tint = if (c == null) null else if (
                        cachedTint != null && lastTintColor == c && lastTintAt == at &&
                        lastTintSize == size && lastTintRootH == rh
                    ) cachedTint else {
                        posterTint(root, at)?.also {
                            cachedTint = it
                            lastTintColor = c
                            lastTintAt = at
                            lastTintSize = size
                            lastTintRootH = rh
                        }
                    }
                    tint?.let { drawRect(it, alpha = alpha) }
                }
            }
            drawContent()
        }
    }

    private data class VeraGroundFadeElement(
        val mask: Brush,
        val themedOnly: Boolean,
    ) : androidx.compose.ui.node.ModifierNodeElement<VeraGroundFadeNode>() {
        override fun create() = VeraGroundFadeNode(mask, themedOnly)
        override fun update(node: VeraGroundFadeNode) {
            node.updateConfig(mask, themedOnly)
        }
        override fun androidx.compose.ui.platform.InspectorInfo.inspectableProperties() {
            name = "veraGroundFade"
            properties["themedOnly"] = themedOnly
        }
    }

    private class VeraGroundFadeNode(
        private var mask: Brush,
        private var themedOnly: Boolean,
    ) : Modifier.Node(),
        androidx.compose.ui.node.DrawModifierNode,
        androidx.compose.ui.node.LayoutAwareModifierNode,
        androidx.compose.ui.node.CompositionLocalConsumerModifierNode {
        private val layerPaint = androidx.compose.ui.graphics.Paint()
        private var at = Offset.Zero
        private var lastTheme: Theme? = null
        private var lastBg = Color.Unspecified
        private var lastBgTo: Color? = null
        private var lastAt = Offset.Unspecified
        private var lastSize = androidx.compose.ui.geometry.Size.Unspecified
        private var lastRootW = -1
        private var lastRootH = -1
        private var cachedGround: Brush? = null

        private var lastTintColor: Color? = null
        private var lastTintAt = Offset.Unspecified
        private var lastTintSize = androidx.compose.ui.geometry.Size.Unspecified
        private var lastTintRootH = -1
        private var cachedTint: Brush? = null

        fun updateConfig(newMask: Brush, newThemedOnly: Boolean) {
            if (mask != newMask || themedOnly != newThemedOnly) {
                mask = newMask
                themedOnly = newThemedOnly
                invalidateDraw()
            }
        }

        override fun onPlaced(coordinates: androidx.compose.ui.layout.LayoutCoordinates) {
            val next = coordinates.positionInWindow()
            if (next != at) {
                at = next
                invalidateDraw()
            }
        }

        override fun androidx.compose.ui.graphics.drawscope.ContentDrawScope.draw() {
            val t = theme.value
            val tinted = posterColour.value == "everywhere"
            if (!(themedOnly && t.backgroundTo == null && !tinted)) {
                if (t.backgroundTo == null && !tinted) {
                    drawRect(mask, colorFilter = androidx.compose.ui.graphics.ColorFilter.tint(t.background, BlendMode.SrcIn))
                    drawContent()
                    return
                }
                val root = currentValueOf(LocalView).rootView
                val rw = root.width
                val rh = root.height
                val ground = if (
                    cachedGround != null && lastTheme === t && lastBg == t.background &&
                    lastBgTo == t.backgroundTo && lastAt == at && lastSize == size &&
                    lastRootW == rw && lastRootH == rh
                ) cachedGround!! else {
                    groundBrush(t, root, at, size).also {
                        cachedGround = it
                        lastTheme = t
                        lastBg = t.background
                        lastBgTo = t.backgroundTo
                        lastAt = at
                        lastSize = size
                        lastRootW = rw
                        lastRootH = rh
                    }
                }
                val tint = if (!tinted) null else {
                    val c = VeraBillboard.colour.value
                    if (c == null) null else if (
                        cachedTint != null && lastTintColor == c && lastTintAt == at &&
                        lastTintSize == size && lastTintRootH == rh
                    ) cachedTint else {
                        posterTint(root, at)?.also {
                            cachedTint = it
                            lastTintColor = c
                            lastTintAt = at
                            lastTintSize = size
                            lastTintRootH = rh
                        }
                    }
                }
                val canvas = drawContext.canvas
                canvas.saveLayer(androidx.compose.ui.geometry.Rect(Offset.Zero, size), layerPaint)
                try {
                    drawRect(ground)
                    tint?.let { drawRect(it) }
                    drawRect(mask, blendMode = BlendMode.DstIn)
                } finally {
                    canvas.restore()
                }
            }
            drawContent()
        }
    }

    /** The ground's brush for a box at [at] in the window (the gradient spans the whole window) */
    private fun groundBrush(t: Theme, root: android.view.View, at: Offset, size: Size): Brush {
        val to = t.backgroundTo ?: return SolidColor(t.background)
        val w = root.width.toFloat().takeIf { it > 0f } ?: size.width
        val h = root.height.toFloat().takeIf { it > 0f } ?: size.height
        val (start, end) = cssGradientLine(w, h, 41f)
        return Brush.linearGradient(listOf(t.background, to), start = start - at, end = end - at)
    }

    /**
     * A card's fill: on a Stremio theme its see-through surface colour, so the ground shows through as in
     * Stremio; on Vera's black, Dx.Surface (menus and sheets keep Dx.Surface, solid, as Stremio's are)
     */
    fun card(): Color = theme.value.let { it.glass ?: it.surface }

    /** CSS linear-gradient(<degrees>deg) over a w × h box: where its 0% and 100% fall */
    internal fun cssGradientLine(w: Float, h: Float, degrees: Float): Pair<Offset, Offset> {
        val a = Math.toRadians(degrees.toDouble())
        val dx = sin(a).toFloat()
        val dy = -cos(a).toFloat()
        val half = (abs(w * dx) + abs(h * dy)) / 2f
        val c = Offset(w / 2f, h / 2f)
        return Offset(c.x - dx * half, c.y - dy * half) to Offset(c.x + dx * half, c.y + dy * half)
    }

    /** The theme on screen (Dx's colours read it) */
    val theme = mutableStateOf(VERA)

    /** Whether the account has Stremio Premium (themes are Premium's), as Stremio last said */
    val premium = mutableStateOf(false)

    private var prefs: android.content.SharedPreferences? = null
    private var viewerId: String = ""
    /** Stremio's theme for the Stremio profile in use, as Stremio's page last said (kept per viewer for the next start) */
    private var stremioTheme: String = ""

    private fun savedStremioTheme(viewer: String): String {
        val p = prefs ?: return ""
        return if (viewer.isNotEmpty()) p.getString("stremioTheme.$viewer", "").orEmpty() else ""
    }

    /** At start: what this phone had last time, so the first screen already has it */
    fun init(context: Context) {
        if (prefs != null) return
        val p = context.applicationContext.getSharedPreferences("vera-look", Context.MODE_PRIVATE)
        prefs = p
        premium.value = p.getBoolean("premium", false)
        viewerId = p.getString("viewer", "").orEmpty()
        // One-time migration of legacy global stremioTheme to the stored active viewer only (removed after migrating so it never bleeds into other viewers)
        val legacy = p.getString("stremioTheme", "").orEmpty()
        if (legacy.isNotEmpty()) {
            val ed = p.edit().remove("stremioTheme")
            if (viewerId.isNotEmpty() && !p.contains("stremioTheme.$viewerId")) ed.putString("stremioTheme.$viewerId", legacy)
            ed.apply()
        }
        stremioTheme = savedStremioTheme(viewerId)
        barOpacity.floatValue = p.getFloat("barOpacity", DEFAULT_BAR_OPACITY)
        posterColour.value = p.getString("posterColour", "home") ?: "home"
        searchAi.value = p.getBoolean("searchAi", false)
        posterLabels.value = p.getBoolean("posterLabels", false)
        combinedRating.value = p.getBoolean("combinedRating", false)
        restartAccent.value = p.getBoolean("restartAccent", true)
        startScreenStyle.value = loadStartScreenStyleFrom(p)
        libraryAddTo.value = cleanLibraryAddTo(p.getString("libraryAddTo", null))
        librarySelect.value = cleanLibrarySelect(p.getString("librarySelect", null))
        lumiAppearance.value = loadLumiAppearanceFrom(p)
        appIcon.value = DevicePlatform.appIcon(context)
        VeraBillboard.preload(context)
        show()
    }

    /**
     * A profile is on Vera's black (the default) or on a Stremio theme: then its theme is whatever Stremio's
     * page says for it, as it says it (nothing saved: Stremio's default, Blueberry; one Vera doesn't draw,
     * Paper: Vera's black). Stored per viewer so switching between two Stremio-themed profiles never bleeds.
     */
    private fun follows(viewer: String) = prefs?.getString("mode.$viewer", null) == "stremio"
    @Synchronized private fun show() {
        val id = if (premium.value && follows(viewerId)) stremioTheme.ifEmpty { STREMIO_DEFAULT } else null
        val t = THEMES.firstOrNull { it.id == id } ?: VERA
        if (t != theme.value) theme.value = t
    }

    /** The profile in use changed: its theme */
    @Synchronized fun viewer(id: String?) {
        val v = id.orEmpty()
        if (v == viewerId) return
        viewerId = v
        stremioTheme = savedStremioTheme(v)
        prefs?.edit()?.putString("viewer", v)?.apply()
        show()
    }

    /** What Stremio's page says: Premium or not, and the interfaceTheme of the Stremio profile in use */
    @Synchronized fun fromStremio(hasPremium: Boolean, interfaceTheme: String?, forViewer: String = "") {
        val now = interfaceTheme.orEmpty()
        val p = prefs?.edit()
        if (hasPremium != premium.value) { premium.value = hasPremium; p?.putBoolean("premium", hasPremium) }
        // Never attribute an unsettled or outgoing profile's ctx theme to the active viewer
        if (forViewer == "__unsettled__") {
            p?.apply()
            show()
            return
        }
        if (forViewer.isNotEmpty() && viewerId.isNotEmpty() && forViewer != viewerId) {
            p?.putString("stremioTheme.$forViewer", now)
            p?.apply()
            show()
            return
        }
        val target = forViewer.ifEmpty { viewerId }
        if (target.isNotEmpty()) p?.putString("stremioTheme.$target", now)
        if (now != stremioTheme) stremioTheme = now
        p?.apply()
        show()
    }

    /**
     * Picked in Vera settings: Vera's black, or a Stremio theme, which this profile then follows (the caller
     * saves it in Stremio's page; it shows at once, before the page answers)
     */
    @Synchronized fun choose(id: String) {
        val p = prefs?.edit()
        if (id == VERA.id) p?.putString("mode.$viewerId", "vera")
        else {
            p?.putString("mode.$viewerId", "stremio")
            stremioTheme = id
            if (viewerId.isNotEmpty()) p?.putString("stremioTheme.$viewerId", id)
        }
        p?.apply()
        show()
    }

    /**
     * Clears per-account Premium flag and per-viewer theme preferences on sign-out or account switch
     * while preserving device-local display settings (barOpacity, posterColour, searchAi) (REV 88).
     */
    @Synchronized fun onSignOut() {
        premium.value = false
        viewerId = ""
        stremioTheme = ""
        val p = prefs
        if (p != null) {
            val ed = p.edit().remove("premium").remove("viewer").remove("stremioTheme")
            for (k in p.all.keys) {
                if (k.startsWith("mode.") || k.startsWith("stremioTheme.")) ed.remove(k)
            }
            ed.apply()
        }
        show()
    }

    // ---- the tab bar (this phone only) ----

    /** Default floating tab bar tint opacity (matches DESIGN.md §5 rgba(18, 18, 22, 0.86)). */
    const val DEFAULT_BAR_OPACITY = 0.86f

    /** How see-through the floating tab bar is: 0 clear glass … 1 solid (default 0.86) */
    val barOpacity = mutableFloatStateOf(DEFAULT_BAR_OPACITY)
    val BAR_OPACITIES = listOf(0.15f to "15% (most see-through)", 0.30f to "30%", 0.50f to "50%", 0.70f to "70%", 0.86f to "86% (default)", 1f to "Solid")

    fun setBarOpacity(v: Float) {
        barOpacity.floatValue = v
        prefs?.edit()?.putFloat("barOpacity", v)?.apply()
    }

    // ---- Home's card colour (VeraBillboard.kt) ----

    /**
     * Where the colour of Home's card spreads: "home" (around the card), "everywhere" (and every other screen
     * keeps the colour of the last poster Home showed, at its top), "accent" (uses your accent colour around
     * Home's card) or "off"
     */
    val posterColour = mutableStateOf("home")
    val POSTER_COLOURS = listOf(
        "home" to "Around Home's card",
        "everywhere" to "On every screen",
        "accent" to "Accent colour",
        "off" to "Off",
    )

    /** Accent choices shown in Settings → Look & sound (mirrors ACCENTS in dxbi.plugin.js + theme default + Home's poster) */
    val ACCENT_CHOICES: List<Pair<String, String>> = listOf(
        "" to "Use theme accent",
        "poster" to "Home's poster",
        "amber" to "Cinema Amber",
        "red" to "Warm Vermilion",
        "blue" to "Cobalt",
        "purple" to "Iris",
        "green" to "Sage Emerald",
        "pink" to "Dusty Rose",
        "copper" to "Projector Copper",
        "white" to "Silver Bone",
    )
    val ACCENT_HEX: Map<String, String> = mapOf(
        "amber" to "#e5a93c",
        "red" to "#d63d32",
        "blue" to "#4b8fe6",
        "purple" to "#9277f2",
        "green" to "#32b874",
        "pink" to "#e36c94",
        "copper" to "#df863a",
        "white" to "#f4f1ea",
    )
    val ACCENT_COLORS: Map<String, Color> = mapOf(
        "amber" to Color(0xFFE5A93C),
        "red" to Color(0xFFD63D32),
        "blue" to Color(0xFF4B8FE6),
        "purple" to Color(0xFF9277F2),
        "green" to Color(0xFF32B874),
        "pink" to Color(0xFFE36C94),
        "copper" to Color(0xFFDF863A),
        "white" to Color(0xFFF4F1EA),
    )

    /** Swatch colour shown next to an accent option in Settings (null for dynamic "poster"). */
    fun accentPreviewColor(key: String?, activeTheme: Theme = theme.value): Color? = when (key) {
        "poster" -> null
        null, "" -> activeTheme.accent ?: VeraTokens.BrandAmber
        else -> ACCENT_COLORS[key]
    }

    /**
     * Sonnenfeld-inspired cinema shadow grading for dynamic poster washes (Billboard & detail backdrop).
     * Bends darkened yellows away from muddy khaki toward warm burnt-amber, cools harsh greens toward
     * filmic emerald-teal, balances perceptual luminance so white ink reads cleanly on every hue, and
     * anchors the shadow toe gently into Cinema Obsidian so ambient glows never feel ungraded.
     */
    fun gradeCinemaShadow(
        hue: Float,
        sat: Float,
        value: Float,
        satMin: Float = 0.24f,
        satMax: Float = 0.62f,
        valueMin: Float = 0.16f,
        valueMax: Float = 0.36f,
        satScale: Float = 0.90f,
    ): Color {
        var h = ((hue % 360f) + 360f) % 360f
        var s = sat * satScale
        // Anti-mud yellow/ochre curve: pull murky olive-yellow shadows toward rich burnt-amber
        val yellowDist = abs(h - 56f)
        if (yellowDist < 24f) {
            val pull = 1f - yellowDist / 24f
            h = (h - pull * 18f + 360f) % 360f
            s *= (1f + 0.14f * pull)
        } else if (h in 80f..148f) {
            // Cool harsh neon greens slightly toward cinema emerald-teal
            h = (h + 10f) % 360f
            s *= 0.88f
        }
        val clampedS = s.coerceIn(satMin, satMax)
        val clampedV = value.coerceIn(valueMin, valueMax)
        // Perceptual luminance cap: bright-perceived hues (yellow/green/beige) stay velvety dark so both
        // cinema white ink and crimson accent ("Welcome, <name>") pop with high contrast
        val hsv = floatArrayOf(h, clampedS, clampedV)
        val raw = Color(android.graphics.Color.HSVToColor(hsv))
        val lum = raw.luminance()
        val lumCap = 0.042f
        val graded = if (lum > lumCap) {
            val scale = kotlin.math.sqrt(lumCap / lum).coerceIn(0.52f, 1f)
            hsv[2] = (clampedV * scale).coerceAtLeast(valueMin * 0.72f)
            Color(android.graphics.Color.HSVToColor(hsv))
        } else {
            raw
        }
        return lerp(graded, VeraTokens.ObsidianGround, 0.22f)
    }

    /** Dark billboard-glow version of a UI accent colour so white text and cards over Home stay crisp */
    fun accentGlow(accent: Color): Color {
        val hsv = FloatArray(3)
        android.graphics.Color.colorToHSV(accent.toArgb(), hsv)
        return gradeCinemaShadow(
            hue = hsv[0],
            sat = hsv[1].coerceAtMost(0.75f),
            value = hsv[2].coerceIn(0.18f, 0.30f),
            satMin = 0.20f,
            satMax = 0.72f,
            valueMin = 0.18f,
            valueMax = 0.30f,
            satScale = 1f,
        )
    }

    /** Vivid, readable UI accent derived from a dark poster background colour (VeraBillboard.posterColour) */
    fun posterAccentOf(raw: Color): Color {
        val hsv = FloatArray(3)
        android.graphics.Color.colorToHSV(raw.toArgb(), hsv)
        if (hsv[1] >= 0.12f) hsv[1] = (hsv[1] * 1.15f).coerceIn(0.45f, 0.88f)
        hsv[2] = (hsv[2] * 2.2f).coerceIn(0.68f, 0.90f)
        return Color(android.graphics.Color.HSVToColor(hsv))
    }

    /** Whether typed Search asks the addons' AI search lists too (AIOMetadata's AI Search): off unless turned on (REV 121) */
    val searchAi = mutableStateOf(false)

    fun setSearchAi(v: Boolean) {
        searchAi.value = v
        prefs?.edit()?.putBoolean("searchAi", v)?.apply()
    }

    /** Whether posters across Home, Search, Library, and More Like This show title & year underneath */
    val posterLabels = mutableStateOf(false)
    val combinedRating = mutableStateOf(false)
    /** Whether the Restart button next to Resume matches Play's accent fill (true) or stays dark Surface3 (false) */
    val restartAccent = mutableStateOf(true)
    val startScreenStyle = mutableStateOf("cinema")
    val lumiAppearance = mutableStateOf(LumiAppearance.Default)
    val appIcon = mutableStateOf("default")

    /** Library's hold menu: where Add to category sits (a button in the card's header, or a fourth row) */
    val libraryAddTo = mutableStateOf("button")
    val LIBRARY_ADD_TO = listOf("button" to "Button at the top", "row" to "Row in the menu")

    /** Where ✕, the count and Confirm show while picking titles (only the header for now; the tab bar comes later) */
    val librarySelect = mutableStateOf("tabbar")
    val LIBRARY_SELECT = listOf("tabbar" to "Tab bar", "header" to "Header")

    internal fun cleanLibraryAddTo(v: String?): String = v?.takeIf { s -> LIBRARY_ADD_TO.any { it.first == s } } ?: "button"
    internal fun cleanLibrarySelect(v: String?): String = v?.takeIf { s -> LIBRARY_SELECT.any { it.first == s } } ?: "tabbar"

    fun setLibraryAddTo(v: String) {
        val clean = cleanLibraryAddTo(v)
        libraryAddTo.value = clean
        prefs?.edit()?.putString("libraryAddTo", clean)?.apply()
    }

    fun setLibrarySelect(v: String) {
        val clean = cleanLibrarySelect(v)
        librarySelect.value = clean
        prefs?.edit()?.putString("librarySelect", clean)?.apply()
    }

    val START_SCREEN_STYLES = listOf(
        "cinema" to "Cinema backdrop",
        "lumi" to "Lumi",
        "lumi_flare" to "Lumi flare",
        "lumi_spiral" to "Lumi spiral",
    )

    internal fun loadLumiAppearanceFrom(p: android.content.SharedPreferences): LumiAppearance {
        val saved = p.getString("lumiAppearanceV2", null) ?: p.getString("lumiAppearance", null)
        return LumiAppearance.parse(saved)
    }

    internal fun saveLumiAppearanceTo(p: android.content.SharedPreferences, v: LumiAppearance) {
        p.edit().putString("lumiAppearanceV2", v.serialize()).remove("lumiAppearance").apply()
    }

    fun setLumiAppearance(v: LumiAppearance) {
        lumiAppearance.value = v
        prefs?.let { saveLumiAppearanceTo(it, v) }
    }

    /** A known Video loading screen key, or `cinema` (the default) for anything else. */
    internal fun cleanStartScreenStyle(style: String?): String =
        style?.takeIf { s -> START_SCREEN_STYLES.any { it.first == s } } ?: "cinema"

    internal fun loadStartScreenStyleFrom(p: android.content.SharedPreferences): String =
        cleanStartScreenStyle(p.getString("startScreenStyle", "cinema"))

    fun setStartScreenStyle(style: String) {
        val clean = cleanStartScreenStyle(style)
        startScreenStyle.value = clean
        prefs?.edit()?.putString("startScreenStyle", clean)?.apply()
    }

    fun setCombinedRating(combined: Boolean) {
        combinedRating.value = combined
        prefs?.edit()?.putBoolean("combinedRating", combined)?.apply()
    }

    fun setRestartAccent(accent: Boolean) {
        restartAccent.value = accent
        prefs?.edit()?.putBoolean("restartAccent", accent)?.apply()
    }

    fun setPosterLabels(v: Boolean) {
        posterLabels.value = v
        prefs?.edit()?.putBoolean("posterLabels", v)?.apply()
    }

    fun setPosterColour(v: String) {
        posterColour.value = v
        prefs?.edit()?.putString("posterColour", v)?.apply()
    }

    /**
     * A poster's colour made to sit with the look: on a Stremio theme it leans a third of the way to the
     * theme's own second colour (Ocean stays blue-ish, Vulcano warm); a profile's own accent (one that isn't
     * dx.bi's red) gives it a hint of that colour at the poster's own depth, so the two never clash
     */
    fun blend(c: Color, accent: Color): Color {
        var out = c
        theme.value.backgroundTo?.let { to -> out = lerp(out, lerp(to, theme.value.accent ?: to, 0.15f), 0.33f) }
        if (accent != BRAND_AMBER && accent != theme.value.accent) {
            val a = FloatArray(3)
            val o = FloatArray(3)
            android.graphics.Color.colorToHSV(accent.toArgb(), a)
            android.graphics.Color.colorToHSV(out.toArgb(), o)
            // (the accent's hue, a little of its strength, the poster colour's depth)
            val tint = Color(android.graphics.Color.HSVToColor(floatArrayOf(a[0], (a[1] * 0.7f).coerceAtMost(0.6f), o[2])))
            out = lerp(out, tint, 0.22f)
        }
        return out
    }

    private val BRAND_AMBER = Color(0xFFE5A93C)
}

/**
 * A line of a menu that chooses one thing (Theme, Season, a setting's choices, Filter episodes): its name, and a
 * check at the end for the current choice. The check's place is always there, empty on the other lines, so no
 * name shifts when the choice moves. A screen reader says the current one is selected.
 */
@Composable
fun VeraChoiceItem(label: String, selected: Boolean, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(label) },
        trailingIcon = { Box(Modifier.size(24.dp)) { if (selected) Icon(VeraUiIcons.Check, null) } },
        onClick = onClick,
        modifier = Modifier.semantics { this.selected = selected },
    )
}

/** A poster grid's columns: three upright, about one per 150 dp on its side (REV 44: three 640 px posters filled a turned phone) */
@androidx.compose.runtime.Composable
internal fun veraColumns(): Int {
    val c = androidx.compose.ui.platform.LocalConfiguration.current
    return if (c.screenWidthDp > c.screenHeightDp) (c.screenWidthDp / 150).coerceIn(4, 8) else 3
}

/** Poster columns per row by breakpoint: 3 upright on phones (<= 600 dp), 5 / 6 / 7 on wider screens */
internal fun veraPosterColumns(widthDp: Int): Int = when {
    widthDp <= 600 -> 3
    widthDp <= 900 -> 5
    widthDp <= 1200 -> 6
    else -> 7
}

/**
 * Horizontal row poster width (dp): `(screenWidth - 2 * margin - (cols - 1) * gap) / cols`
 * with Vera's gutter and poster gap ([VeraSpace]). On a 411 dp phone: `(411 - 40 - 16) / 3 ≈ 118 dp`.
 */
internal fun veraPosterWidthDp(
    widthDp: Int,
    marginDp: Float = VeraSpace.gutter.value,
    gapDp: Float = VeraSpace.posterGap.value,
): Float {
    val cols = veraPosterColumns(widthDp)
    return ((widthDp - marginDp * 2f - gapDp * (cols - 1)) / cols).coerceAtLeast(100f)
}

/**
 * Vera's spacing, on the 4 dp grid (DESIGN.md §5). These were the "More breathing room" values, which became
 * the app's only spacing in the main quest (Phase 0b); the old toggle's stored pref ("relaxedSpacing" in
 * vera-look) is no longer read. [gutter] is the page margin and matches the sheets' 20 dp side padding.
 */
object VeraSpace {
    // ---- the 4 dp scale: every padding, gap and spacer uses one of these steps ----
    val xs: Dp = 4.dp
    val sm: Dp = 8.dp
    val md: Dp = 12.dp
    val lg: Dp = 16.dp
    val xl: Dp = 20.dp
    val xxl: Dp = 24.dp
    val section: Dp = 28.dp
    val xxxl: Dp = 32.dp

    // ---- the only off-grid exceptions ----
    /** Hairline inset: badge text, chip insides, thin rule offsets */
    val hair: Dp = 2.dp
    /** Optical nudge: keeps a glyph's side bearing from clipping */
    val nudge: Dp = 1.dp

    // ---- named roles ----
    /** Page margin left and right (sheets use the same 20 dp) */
    val gutter: Dp = 20.dp
    /** A VeraTypeTabs row's side inset: each tab's own 12 dp padding then puts the first word on the gutter */
    val tabsInset: Dp = gutter - md
    /** A heading row's end beside a text action that keeps its own 8 dp inset: the action's words end on the gutter */
    val actionEnd: Dp = gutter - sm
    val posterGap: Dp = 8.dp
    val gridRowGap: Dp = 16.dp
    val billboardGap: Dp = 16.dp
    val rowBottom: Dp = 28.dp
    val rowHeadBottom: Dp = 12.dp
    val detailPlayTop: Dp = 16.dp
    val detailActionsTop: Dp = 24.dp
    val detailStoryTop: Dp = 24.dp
    val detailMakerTop: Dp = 16.dp
    val detailBrandsTop: Dp = 24.dp
    val detailSectionTop: Dp = 28.dp
    val detailSectionBottom: Dp = 16.dp
    /** From a title page's hero bottom to its failure block's top (main quest phase 3, #24) */
    val detailFailTop: Dp = 31.dp
    val searchHeadTop: Dp = 32.dp
    val listRowVertical: Dp = 16.dp
    /** Gap between Search's mood tiles */
    val tileGap: Dp = 8.dp
}

/** Fixed control sizes (main quest phase 1 mockup, Round 2): touch targets, the bar's circle, Home's buttons and menus */
object VeraSize {
    /** Android's smallest touch target, and the height of Vera's buttons and menu items */
    val touch: Dp = 48.dp
    /** A row's ⋮ and Continue Watching's two actions, drawn inside their 48 dp targets */
    val icon: Dp = 22.dp
    /** A button's or menu item's icon */
    val iconSmall: Dp = 20.dp
    /** The sort arrow / tick beside a picked option in a Filter or Sort sheet */
    val sheetMark: Dp = 19.dp
    /** The picture inside the bar's circle (it shrinks to 0.9 of this while Profile is lit) */
    val barPicture: Dp = 40.dp
    /** The ivory ring around the lit circle */
    val ring: Dp = 2.dp
    /** The pressed ⋮ circle */
    val pressCircle: Dp = 40.dp
    /** A row's ⋮ menu */
    val rowMenu: Dp = 220.dp
    /** Home's failure state: Lumi, each button, and the message's longest line */
    val failMark: Dp = 64.dp
    val failButton: Dp = 156.dp
    val failText: Dp = 320.dp
    /** A Home chip, drawn inside its 48 dp target */
    val chip: Dp = 36.dp
    /** The lift (shadow) under a popup menu, as the hold menu's */
    val menuLift: Dp = 18.dp

    // ---- main quest phase 2: Search ----
    /** A Filter/Sort sheet's heights are whole steps of this */
    val sheetStep: Dp = 8.dp
    /** Pulled this far under its resting height, a Filter/Sort sheet closes when let go */
    val sheetCloseDrop: Dp = 96.dp
    /** A flick faster than this (per second) sends a Filter/Sort sheet on to its next stop */
    val sheetFlingPerSecond: Dp = 600.dp
    /** Library's Sort list (tabs, four sorts, the hint): the least its Filter/Sort sheet rests at */
    val librarySort: Dp = 311.dp
    /** A mood title dragged this far left goes to Browse when let go */
    val swipeCommit: Dp = 96.dp
    /** ... or flicked faster than [swipeFlingPerSecond] once it has moved this far */
    val swipeFlingStart: Dp = 24.dp
    val swipeFlingPerSecond: Dp = 1500.dp
    /** The first-open nudge of a mood title */
    val swipeNudge: Dp = 24.dp
    /** A title row (no results, "Without these filters", "Close to"): its height and its picture */
    val titleRow: Dp = 76.dp
    val titleThumbWidth: Dp = 40.dp
    val titleThumbHeight: Dp = 60.dp
    /** Search Home: a list row, a Recent row, a two-column row, and the lead slot before a row's words */
    val homeRow: Dp = 56.dp
    val recentRow: Dp = 48.dp
    val pairRow: Dp = 52.dp
    val leadSlot: Dp = 36.dp
    /** The gap between a Search Home row's lead slot and its words */
    val leadGap: Dp = 14.dp
    /** Search Home's Browse card, its fanned posters' width, and its page dots (the shown one is wider) */
    val browseCard: Dp = 168.dp
    val browseFan: Dp = 70.dp
    val dot: Dp = 6.dp
    val dotOn: Dp = 16.dp
    /** The Browse card's fan box (right 14, top 26), its line's width, and each fanned poster's start and drop in the box */
    val browseFanBoxWidth: Dp = 160.dp
    val browseFanBoxHeight: Dp = 120.dp
    val browseFanEnd: Dp = 14.dp
    val browseFanTop: Dp = 26.dp
    val browseLine: Dp = 150.dp
    val browseFanStarts: List<Dp> = listOf(92.dp, 48.dp, 4.dp)
    val browseFanDrops: List<Dp> = listOf(0.dp, 4.dp, 12.dp)
    /** Where a Search Home row's hairline starts (lead slot + gap + gutter) and the Create a mood circle's dashed stroke */
    val rowRuleStart: Dp = 70.dp
    val dashStroke: Dp = 1.5.dp
    val dashOn: Dp = 4.5.dp
    val dashOff: Dp = 4.dp
    /** A small icon at the start of a muted line ("IMDb suggestions didn't load.") or a text button's chevron */
    val iconTiny: Dp = 16.dp
    /** A row's end chevron (title rows) */
    val chevron: Dp = 18.dp
    /** The icon inside a no-results circle (the circle is [failMark]) */
    val stateIcon: Dp = 28.dp

    // ---- main quest phase 3: Detail and Downloads ----
    /** The action row under Play: circle 48 + gap 8 + one 16 dp label line */
    val actionRow: Dp = 72.dp
    /** The hero's ratings line, reserved from the first frame, and each source's placeholder tile width */
    val ratingLine: Dp = 18.dp
    val ratingTileImdb: Dp = 54.dp
    val ratingTileRt: Dp = 47.dp
    val ratingTileMc: Dp = 38.dp
    val ratingTileTmdb: Dp = 60.dp
    /** The "Directed by" / "Created by" placeholder tile */
    val makerTileWidth: Dp = 120.dp
    val makerTileHeight: Dp = 12.dp
    /** The story's held lines (D9): its last tile's share of the line, so the block reads as a paragraph */
    const val storyTileLastLine = 0.6f
    /** A Production / Network pill (and its placeholder tile) */
    val brandPillWidth: Dp = 92.dp
    val brandPill: Dp = 28.dp
    /** The ⋮ drawn inside a line of text (Downloads' empty note) */
    val inlineGlyph: Dp = 18.dp
    /** Downloads' empty note: its longest line */
    val emptyText: Dp = 348.dp
    /** Downloads' empty note: Inter 15 on this line height */
    val emptyTextLine: TextUnit = 21.4.sp
}

/** Responsive poster width for horizontal rows, with Vera's gutter and poster gap */
@androidx.compose.runtime.Composable
internal fun veraPosterWidth(): Dp = veraPosterWidthDp(
    androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp,
).dp
