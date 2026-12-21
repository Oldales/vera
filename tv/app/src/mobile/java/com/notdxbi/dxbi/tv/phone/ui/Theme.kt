package com.notdxbi.dxbi.tv.phone.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.R
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens

// Vera: Projection Darkroom — Neutral Film Charcoal, Silver-Screen Ivory chrome, Cinema Amber signature
object Dx {
    // Vera: the viewer's accent colour (their own, or Settings'), from the plugin's phone.viewers
    private val veraAccentState = androidx.compose.runtime.mutableStateOf(Color(0xFFE5A93C))
    // (a theme's accent unless the profile picked its own: VeraLook.kt)
    private val veraOwnAccent = androidx.compose.runtime.mutableStateOf(true)
    // (1:1 with vera/proofs/AccentThemeSpec.lean: "" = theme default, "poster" = Home's billboard poster, or fixed swatch key)
    val veraAccentKey = androidx.compose.runtime.mutableStateOf("")
    val veraPosterAccent = androidx.compose.runtime.mutableStateOf<Color?>(null)
    /** Non-poster base accent (AccentThemeSpec.baseAccent): used as fallback and non-circular source for accent billboard glow */
    val BaseAccent: Color get() = when {
        veraAccentKey.value == "poster" -> VeraLook.theme.value.accent ?: veraAccentState.value
        veraOwnAccent.value -> veraAccentState.value
        else -> VeraLook.theme.value.accent ?: veraAccentState.value
    }
    /** Effective UI accent (AccentThemeSpec.resolveAccent) */
    val Accent: Color get() = if (veraAccentKey.value == "poster") veraPosterAccent.value ?: BaseAccent else BaseAccent
    fun veraAccent(hex: String?, own: Boolean = true, key: String = "") {
        if (own != veraOwnAccent.value) veraOwnAccent.value = own
        if (key != veraAccentKey.value) veraAccentKey.value = key
        if (key != "poster" && veraPosterAccent.value != null) veraPosterAccent.value = null
        val colour = hex?.let { runCatching { Color(android.graphics.Color.parseColor(it)) }.getOrNull() } ?: return
        if (colour != veraAccentState.value) veraAccentState.value = colour
    }
    // Vera: the theme's (Stremio Premium's themes, or Vera's black: VeraLook.kt)
    val Background: Color get() = VeraLook.theme.value.background
    val Surface: Color get() = VeraLook.theme.value.surface
    val Raised: Color get() = VeraLook.theme.value.raised
    val Line: Color get() = VeraLook.theme.value.line
    val Text: Color get() = VeraLook.theme.value.text
    val Muted: Color get() = VeraLook.theme.value.muted
    val Faint: Color get() = VeraLook.theme.value.faint
    val Imdb = Color(0xFFF5C518)
}

// Vera 2-role SIL OFL typography (res/raw/ofl_{bricolage_grotesque,inter}.txt):
// Bricolage Grotesque for wordmark, screen headers, and headings; Inter for UI and metadata.
val VeraHeading = FontFamily(
    Font(R.font.bricolage_grotesque_600, FontWeight.SemiBold),
    Font(R.font.bricolage_grotesque_700, FontWeight.Bold),
)

val VeraEditorial = VeraHeading

val VeraUi = FontFamily(
    Font(R.font.inter_400, FontWeight.Normal),
    Font(R.font.inter_500, FontWeight.Medium),
    Font(R.font.inter_600, FontWeight.SemiBold),
    Font(R.font.inter_700, FontWeight.Bold),
)

private val Type = Typography(
    displaySmall = TextStyle(fontFamily = VeraHeading, fontWeight = FontWeight.Bold, fontSize = 28.sp, lineHeight = 33.sp, letterSpacing = (-0.025).em),
    headlineMedium = TextStyle(fontFamily = VeraHeading, fontWeight = FontWeight.Bold, fontSize = 26.sp, lineHeight = 31.sp, letterSpacing = (-0.025).em),
    headlineSmall = TextStyle(fontFamily = VeraHeading, fontWeight = FontWeight.Bold, fontSize = 22.sp, lineHeight = 27.sp, letterSpacing = (-0.02).em),
    titleLarge = TextStyle(fontFamily = VeraHeading, fontWeight = FontWeight.SemiBold, fontSize = 20.sp, lineHeight = 25.sp, letterSpacing = (-0.015).em),
    titleMedium = TextStyle(fontFamily = VeraHeading, fontWeight = FontWeight.SemiBold, fontSize = 17.sp, lineHeight = 22.sp, letterSpacing = (-0.01).em),
    titleSmall = TextStyle(fontFamily = VeraHeading, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, lineHeight = 20.sp, letterSpacing = (-0.01).em),
    bodyLarge = TextStyle(fontFamily = VeraUi, fontWeight = FontWeight.Normal, fontSize = 15.sp, lineHeight = 22.sp),
    bodyMedium = TextStyle(fontFamily = VeraUi, fontWeight = FontWeight.Normal, fontSize = 14.sp, lineHeight = 21.sp),
    bodySmall = TextStyle(fontFamily = VeraUi, fontWeight = FontWeight.Medium, fontSize = 12.sp, lineHeight = 16.sp, fontFeatureSettings = "tnum"),
    labelLarge = TextStyle(fontFamily = VeraUi, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, lineHeight = 18.sp),
    labelMedium = TextStyle(fontFamily = VeraUi, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, lineHeight = 16.sp, fontFeatureSettings = "tnum"),
    labelSmall = TextStyle(fontFamily = VeraUi, fontWeight = FontWeight.SemiBold, fontSize = 11.sp, lineHeight = 14.sp, letterSpacing = 0.05.em, fontFeatureSettings = "tnum"),
)

/** Hero display scale helper aligned with DESIGN.md §4 (Bricolage Grotesque, 1.18 line-height, -0.02em tracking). */
fun veraEditorialStyle(size: TextUnit, color: Color = VeraTokens.Ivory): TextStyle = TextStyle(
    fontFamily = VeraHeading,
    fontWeight = FontWeight.Bold,
    fontSize = size,
    lineHeight = (size.value * 1.18f).sp,
    letterSpacing = (-0.02).em,
    color = color,
)

/** The Vera wordmark: flat Bricolage Grotesque Bold in Silver-Screen Ivory with a Cinema Amber tungsten dot */
@Composable
fun Logo(size: TextUnit = 34.sp, modifier: Modifier = Modifier) {
    Text(
        androidx.compose.ui.text.buildAnnotatedString {
            append("Vera")
            pushStyle(androidx.compose.ui.text.SpanStyle(color = VeraTokens.BrandAmber))
            append(".")
            pop()
        },
        modifier = modifier,
        style = TextStyle(
            fontFamily = VeraHeading,
            fontWeight = FontWeight.Bold,
            fontSize = size,
            lineHeight = size,
            letterSpacing = (-0.03).em,
            color = VeraTokens.Ivory,
        ),
    )
}

/** Room the screens keep free at the bottom for the floating tab bar */
val LocalBarSpace = compositionLocalOf { 0.dp }

@Composable
fun DxTheme(content: @Composable () -> Unit) {
    // (Vera is always dark. Material's sheets ask the phone instead, and a phone in light mode got a black clock and
    // battery on the dimmed screen behind every one of them)
    val phone = androidx.compose.ui.platform.LocalConfiguration.current
    val dark = androidx.compose.runtime.remember(phone) {
        android.content.res.Configuration(phone).apply {
            uiMode = (uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK.inv()) or android.content.res.Configuration.UI_MODE_NIGHT_YES
        }
    }
    MaterialTheme(
        // (text boxes and menus: Material's own are nearly square, 4 dp)
        shapes = androidx.compose.material3.Shapes(extraSmall = androidx.compose.foundation.shape.RoundedCornerShape(VeraRadius.Control)),
        colorScheme = darkColorScheme(
            primary = Dx.Accent,
            onPrimary = VeraTokens.OnAccent,
            background = Dx.Background,
            onBackground = Dx.Text,
            surface = Dx.Surface,
            onSurface = Dx.Text,
            surfaceVariant = Dx.Raised,
            onSurfaceVariant = Dx.Muted,
            surfaceContainer = Dx.Surface,
            surfaceContainerHigh = Dx.Raised,
            surfaceContainerLow = Dx.Surface,
            outline = Dx.Muted.copy(alpha = .55f), // Vera: field edges you can see (Dx.Line was 1.05:1)
            secondaryContainer = Dx.Raised,
            onSecondaryContainer = Dx.Text,
        ),
        typography = Type,
        content = { androidx.compose.runtime.CompositionLocalProvider(androidx.compose.ui.platform.LocalConfiguration provides dark, content = content) },
    )
}
