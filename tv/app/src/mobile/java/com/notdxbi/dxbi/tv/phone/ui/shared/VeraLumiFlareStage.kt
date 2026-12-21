package com.notdxbi.dxbi.tv.phone.ui.shared

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import android.view.View
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

private val FlareButterYellow = Color(0xFFFFE958)
private val FlareButterRim = Color(0xFFFFCB24)
private val FlareAmberOuter = Color(0xFFF5911E)
private val FlareAmberInner = Color(0xFFFFD63B)
private val FlareAmberPale = Color(0xFFFFDF8A)
private val FlareAmberSoft = Color(0xFFE5B567)
private val FlarePureWhite = Color(0xFFFFFFFF)

private const val KIND_SQUARE = 0
private const val KIND_STAR = 1
private const val KIND_DIAMOND = 2

private class SwarmParticle(
    val x0: Float, val y0: Float, val x1: Float, val y1: Float,
    val s: Float, val f0: Float, val f1: Float, val kind: Int, val c: Color,
)

private class DebrisParticle(
    val x0: Float, val y0: Float, val x1: Float, val y1: Float,
    val s: Float, val kind: Int, val c: Color,
)

private class LinearBlade(
    val f0: Float, val f1: Float,
    val x0: Float, val y0: Float, val x1: Float, val y1: Float,
    val len: Float, val thick: Float, val sag: Float, val c: Color,
)

private class KeyedBlade(
    val f0: Float, val f1: Float,
    val xKeys: FloatArray, val yKeys: FloatArray,
    val lenKeys: FloatArray, val thkKeys: FloatArray, val angKeys: FloatArray,
    val sag: Float, val c: Color, val relativeToApex: Boolean, val whitePetalProfile: Boolean,
)

private class ConfettiSpec(
    val f0: Float, val f1: Float,
    val x0: Float, val y0: Float, val x1: Float, val y1: Float,
    val s: Float, val rot0: Float, val rot1: Float, val c: Color,
)

private class FlareStarSpec(
    val x0: Float, val y0: Float, val x1: Float, val y1: Float,
    val r: Float, val f0: Float, val f1: Float, val isDiamond: Boolean,
)

private val FLARE_SWARM = arrayOf(
    // Tight central knot (varied sizes: tiny 5.6 -> medium 8.4 -> bold 11.6 squares)
    SwarmParticle(-12f, -17f, -22f, -30f, 11.6f, 33.0f, 99f, KIND_SQUARE, FlareAmberOuter),
    SwarmParticle(5f, -22f, 10f, -37f, 6.4f, 33.0f, 99f, KIND_SQUARE, FlareAmberInner),
    SwarmParticle(-22f, -3f, -37f, -6f, 9.8f, 33.0f, 99f, KIND_SQUARE, FlareAmberOuter),
    SwarmParticle(18f, -7f, 33f, -12f, 6.0f, 33.0f, 99f, KIND_SQUARE, FlareAmberOuter),
    SwarmParticle(-5f, 5f, -8f, 10f, 11.0f, 33.0f, 99f, KIND_SQUARE, FlareAmberInner),
    SwarmParticle(15f, 8f, 28f, 16f, 7.8f, 33.0f, 99f, KIND_SQUARE, FlareAmberOuter),
    SwarmParticle(-20f, -24f, -40f, -42f, 5.6f, 33.0f, 99f, KIND_SQUARE, FlareAmberOuter),
    SwarmParticle(-15f, 15f, -30f, 27f, 10.6f, 33.2f, 99f, KIND_SQUARE, FlareAmberOuter),
    SwarmParticle(24f, -15f, 45f, -25f, 8.4f, 33.4f, 99f, KIND_SQUARE, FlareAmberOuter),
    // Crisp white 4-point stars mixed inside the central knot
    SwarmParticle(-10f, -10f, -17f, -17f, 13.8f, 33.0f, 99f, KIND_STAR, FlarePureWhite),
    SwarmParticle(12f, -3f, 22f, -3f, 8.4f, 33.0f, 99f, KIND_STAR, FlarePureWhite),
    SwarmParticle(-2f, 17f, -2f, 30f, 14.6f, 33.0f, 99f, KIND_STAR, FlarePureWhite),
    SwarmParticle(14f, 14f, 26f, 24f, 9.2f, 33.0f, 99f, KIND_STAR, FlarePureWhite),
    SwarmParticle(-20f, 7f, -36f, 14f, 11.4f, 33.0f, 99f, KIND_STAR, FlarePureWhite),
    // Far-flung outliers (far-right star exits cleanly before f37)
    SwarmParticle(-65f, -86f, -78f, -108f, 11.6f, 33.0f, 37.6f, KIND_SQUARE, FlareAmberOuter),
    SwarmParticle(-8f, -52f, -6f, -90f, 9.6f, 33.6f, 37.6f, KIND_SQUARE, FlareAmberOuter),
    SwarmParticle(92f, 26f, 162f, 44f, 15.2f, 33.5f, 36.6f, KIND_STAR, FlarePureWhite),
    SwarmParticle(68f, 18f, 116f, 38f, 10.8f, 33.6f, 37.4f, KIND_SQUARE, FlareAmberOuter),
    SwarmParticle(-20f, 46f, -34f, 84f, 13.6f, 34.4f, 36.7f, KIND_STAR, FlarePureWhite),
    SwarmParticle(-52f, -18f, -88f, -28f, 11.0f, 34.5f, 36.7f, KIND_DIAMOND, FlarePureWhite),
    SwarmParticle(-62f, -28f, -96f, -44f, 15.0f, 34.6f, 36.7f, KIND_STAR, FlarePureWhite),
)

private val FLARE_CENTER_DEBRIS = arrayOf(
    DebrisParticle(-8f, -6f, -16f, -14f, 5.4f, KIND_STAR, FlarePureWhite),
    DebrisParticle(8f, -8f, 16f, -18f, 9.0f, KIND_SQUARE, FlareAmberOuter),
    DebrisParticle(-2f, 6f, -6f, 10f, 8.5f, KIND_SQUARE, FlarePureWhite),
    DebrisParticle(12f, 6f, 24f, 14f, 5.0f, KIND_STAR, FlarePureWhite),
    DebrisParticle(-14f, 2f, -26f, -2f, 8.2f, KIND_SQUARE, FlareAmberOuter),
    DebrisParticle(-14f, 18f, -30f, 36f, 11.5f, KIND_SQUARE, FlareAmberOuter),
    DebrisParticle(-28f, 24f, -56f, 46f, 6.2f, KIND_SQUARE, FlareAmberOuter),
    DebrisParticle(-32f, 46f, -66f, 84f, 12.0f, KIND_SQUARE, FlareAmberOuter),
    DebrisParticle(-52f, 54f, -98f, 94f, 7.8f, KIND_SQUARE, FlareAmberOuter),
    DebrisParticle(-48f, 76f, -108f, 136f, 9.8f, KIND_SQUARE, FlareAmberOuter),
    DebrisParticle(-70f, 82f, -138f, 158f, 5.8f, KIND_SQUARE, FlareAmberOuter),
)

private val FLARE_F37_PETALS = arrayOf(
    LinearBlade(36.8f, 37.65f, -16f, 34f, -28f, 44f, 36f, 11.0f, 2.6f, FlarePureWhite),
    LinearBlade(36.8f, 37.65f, 24f, 30f, 34f, 48f, 38f, 11.0f, -2.6f, FlarePureWhite),
)

private val FLARE_KEYED_WHITE_PETALS = arrayOf(
    // Petal 1: upper-left -> top-center vertical
    KeyedBlade(
        f0 = 37.6f, f1 = 41.0f,
        xKeys = floatArrayOf(37.6f, -58f, 38.0f, -55f, 39.0f, -34f, 40.0f, -8f, 41.0f, 4f),
        yKeys = floatArrayOf(37.6f, 22f, 38.0f, 9f, 39.0f, -68f, 40.0f, -168f, 41.0f, -234f),
        lenKeys = floatArrayOf(37.6f, 52f, 38.0f, 69f, 39.0f, 86f, 40.0f, 94f, 41.0f, 40f),
        thkKeys = floatArrayOf(37.6f, 14f, 38.0f, 16f, 39.0f, 18f, 40.0f, 18f, 41.0f, 2f),
        angKeys = floatArrayOf(37.6f, -1.65f, 38.0f, -1.62f, 39.0f, -1.48f, 40.0f, -1.42f, 41.0f, -1.40f),
        sag = 4.5f, c = FlarePureWhite, relativeToApex = true, whitePetalProfile = true,
    ),
    // Petal 2: lower-left -> left edge
    KeyedBlade(
        f0 = 37.6f, f1 = 42.0f,
        xKeys = floatArrayOf(37.6f, -38f, 38.0f, -52f, 39.0f, -102f, 40.0f, -164f, 41.0f, -184f, 42.0f, -228f),
        yKeys = floatArrayOf(37.6f, 86f, 38.0f, 95f, 39.0f, 84f, 40.0f, 58f, 41.0f, 14f, 42.0f, 0f),
        lenKeys = floatArrayOf(37.6f, 38f, 38.0f, 49f, 39.0f, 72f, 40.0f, 84f, 41.0f, 48f, 42.0f, 6f),
        thkKeys = floatArrayOf(37.6f, 13f, 38.0f, 15f, 39.0f, 17f, 40.0f, 17f, 41.0f, 14f, 42.0f, 2f),
        angKeys = floatArrayOf(37.6f, 2.74f, 38.0f, 2.80f, 39.0f, 2.98f, 40.0f, 2.78f, 41.0f, 2.48f, 42.0f, 2.40f),
        sag = 5.0f, c = FlarePureWhite, relativeToApex = true, whitePetalProfile = true,
    ),
    // Petal 3: lower-right -> lower-left edge
    KeyedBlade(
        f0 = 37.6f, f1 = 42.0f,
        xKeys = floatArrayOf(37.6f, 34f, 38.0f, 30f, 39.0f, 8f, 40.0f, -56f, 41.0f, -148f, 42.0f, -224f),
        yKeys = floatArrayOf(37.6f, 92f, 38.0f, 112f, 39.0f, 168f, 40.0f, 198f, 41.0f, 255f, 42.0f, 310f),
        lenKeys = floatArrayOf(37.6f, 58f, 38.0f, 75f, 39.0f, 90f, 40.0f, 114f, 41.0f, 124f, 42.0f, 12f),
        thkKeys = floatArrayOf(37.6f, 15f, 38.0f, 17f, 39.0f, 18.5f, 40.0f, 19.5f, 41.0f, 18.5f, 42.0f, 2f),
        angKeys = floatArrayOf(37.6f, 1.62f, 38.0f, 1.72f, 39.0f, 2.02f, 40.0f, 2.28f, 41.0f, 2.52f, 42.0f, 2.55f),
        sag = -5.5f, c = FlarePureWhite, relativeToApex = true, whitePetalProfile = true,
    ),
    // Iconic f42-f45 vertical white stick -> sweeping white blade behind Lumi
    KeyedBlade(
        f0 = 41.4f, f1 = 45.85f,
        xKeys = floatArrayOf(41.4f, 28f, 42.0f, 48f, 43.0f, 78f, 44.0f, 70f, 45.0f, 20f, 45.85f, -14f),
        yKeys = floatArrayOf(41.4f, 10f, 42.0f, 33f, 43.0f, 98f, 44.0f, 227f, 45.0f, 387f, 45.85f, 528f),
        lenKeys = floatArrayOf(41.4f, 34f, 42.0f, 86f, 43.0f, 156f, 44.0f, 200f, 45.0f, 230f, 45.85f, 160f),
        thkKeys = floatArrayOf(41.4f, 8f, 42.0f, 16f, 43.0f, 23.5f, 44.0f, 31.5f, 45.0f, 32.0f, 45.85f, 22f),
        angKeys = floatArrayOf(41.4f, 1.04f, 42.0f, 1.17f, 43.0f, 1.53f, 44.0f, 1.81f, 45.0f, 1.96f, 45.85f, 2.00f),
        sag = -4.2f, c = FlarePureWhite, relativeToApex = true, whitePetalProfile = true,
    ),
)

private val FLARE_AUX_BLADES = arrayOf(
    LinearBlade(43.7f, 44.85f, 15f, 76f, 16f, 140f, 122f, 26.0f, -7.5f, FlareAmberOuter),
    LinearBlade(43.7f, 45.85f, -70f, 44f, -124f, 78f, 104f, 24.0f, 7.0f, FlareAmberPale),
    LinearBlade(45.4f, 46.75f, 52f, 24f, 84f, 26f, 74f, 22.0f, 6.0f, FlareAmberOuter),
)

private val FLARE_KEYED_HERO_BLADES = arrayOf(
    // f45 top-left orange blade
    KeyedBlade(
        f0 = 44.4f, f1 = 45.85f,
        xKeys = floatArrayOf(44.4f, 122f, 45.0f, 95f, 45.85f, 68f),
        yKeys = floatArrayOf(44.4f, 168f, 45.0f, 122f, 45.85f, 22f),
        lenKeys = floatArrayOf(44.4f, 68f, 45.0f, 128f, 45.85f, 118f),
        thkKeys = floatArrayOf(44.4f, 20f, 45.0f, 29f, 45.85f, 26f),
        angKeys = floatArrayOf(44.4f, 1.35f, 45.0f, 1.38f, 45.85f, 1.42f),
        sag = -7.0f, c = FlareAmberOuter, relativeToApex = false, whitePetalProfile = false,
    ),
    // f45-f46 lower-left orange blade exiting left edge at full size
    KeyedBlade(
        f0 = 44.4f, f1 = 46.9f,
        xKeys = floatArrayOf(44.4f, 196f, 45.0f, 172f, 46.0f, 38f, 46.9f, -76f),
        yKeys = floatArrayOf(44.4f, 314f, 45.0f, 399f, 46.0f, 549f, 46.9f, 648f),
        lenKeys = floatArrayOf(44.4f, 96f, 45.0f, 170f, 46.0f, 142f, 46.9f, 136f),
        thkKeys = floatArrayOf(44.4f, 22f, 45.0f, 30f, 46.0f, 30f, 46.9f, 28f),
        angKeys = floatArrayOf(44.4f, 2.04f, 45.0f, 2.15f, 46.0f, 2.38f, 46.9f, 2.46f),
        sag = -7.5f, c = FlareAmberOuter, relativeToApex = false, whitePetalProfile = false,
    ),
    // f46 upper-left cream blade
    KeyedBlade(
        f0 = 45.4f, f1 = 46.85f,
        xKeys = floatArrayOf(45.4f, 184f, 46.0f, 167f, 46.85f, 140f),
        yKeys = floatArrayOf(45.4f, 152f, 46.0f, 108f, 46.85f, 8f),
        lenKeys = floatArrayOf(45.4f, 92f, 46.0f, 144f, 46.85f, 136f),
        thkKeys = floatArrayOf(45.4f, 22f, 46.0f, 30f, 46.85f, 28f),
        angKeys = floatArrayOf(45.4f, 2.06f, 46.0f, 2.12f, 46.85f, 2.18f),
        sag = 7.0f, c = FlareAmberPale, relativeToApex = false, whitePetalProfile = false,
    ),
    // f47 upper-right cream blade
    KeyedBlade(
        f0 = 46.4f, f1 = 47.82f,
        xKeys = floatArrayOf(46.4f, 240f, 47.0f, 278f, 47.82f, 376f),
        yKeys = floatArrayOf(46.4f, 122f, 47.0f, 61f, 47.82f, -32f),
        lenKeys = floatArrayOf(46.4f, 96f, 47.0f, 138f, 47.82f, 132f),
        thkKeys = floatArrayOf(46.4f, 22f, 47.0f, 29f, 47.82f, 28f),
        angKeys = floatArrayOf(46.4f, 2.60f, 47.0f, 2.68f, 47.82f, 2.74f),
        sag = -7.5f, c = FlareAmberPale, relativeToApex = false, whitePetalProfile = false,
    ),
    // f47-f50 sweeping lower-center -> lower-left cream blade exiting bottom-left at full size
    KeyedBlade(
        f0 = 46.45f, f1 = 50.85f,
        xKeys = floatArrayOf(46.45f, 268f, 47.0f, 267f, 48.0f, 210f, 49.0f, 109f, 50.0f, 30f, 50.85f, -56f),
        yKeys = floatArrayOf(46.45f, 286f, 47.0f, 359f, 48.0f, 476f, 49.0f, 615f, 50.0f, 715f, 50.85f, 798f),
        lenKeys = floatArrayOf(46.45f, 88f, 47.0f, 138f, 48.0f, 184f, 49.0f, 218f, 50.0f, 200f, 50.85f, 190f),
        thkKeys = floatArrayOf(46.45f, 22f, 47.0f, 29f, 48.0f, 31f, 49.0f, 32f, 50.0f, 32f, 50.85f, 30f),
        angKeys = floatArrayOf(46.45f, 1.72f, 47.0f, 1.85f, 48.0f, 2.16f, 49.0f, 2.28f, 50.0f, 2.43f, 50.85f, 2.48f),
        sag = -8.5f, c = FlareAmberPale, relativeToApex = false, whitePetalProfile = false,
    ),
    // f47-f49 left chunky orange wing (extends to 49.2 for far-left edge sliver!)
    KeyedBlade(
        f0 = 46.5f, f1 = 49.25f,
        xKeys = floatArrayOf(46.5f, 134f, 47.0f, 108f, 48.0f, 42f, 49.0f, -44f, 49.25f, -72f),
        yKeys = floatArrayOf(46.5f, 224f, 47.0f, 224f, 48.0f, 196f, 49.0f, 128f, 49.25f, 108f),
        lenKeys = floatArrayOf(46.5f, 82f, 47.0f, 114f, 48.0f, 136f, 49.0f, 128f, 49.25f, 120f),
        thkKeys = floatArrayOf(46.5f, 26f, 47.0f, 31f, 48.0f, 34f, 49.0f, 30f, 49.25f, 26f),
        angKeys = floatArrayOf(46.5f, 0.20f, 47.0f, 0.22f, 48.0f, 0.72f, 49.0f, 0.76f, 49.25f, 0.78f),
        sag = -9.0f, c = FlareAmberOuter, relativeToApex = false, whitePetalProfile = false,
    ),
    // f47 right chunky orange wing
    KeyedBlade(
        f0 = 46.5f, f1 = 48.18f,
        xKeys = floatArrayOf(46.5f, 286f, 47.0f, 324f, 48.0f, 392f, 48.18f, 430f),
        yKeys = floatArrayOf(46.5f, 228f, 47.0f, 228f, 48.0f, 236f, 48.18f, 240f),
        lenKeys = floatArrayOf(46.5f, 88f, 47.0f, 122f, 48.0f, 86f, 48.18f, 72f),
        thkKeys = floatArrayOf(46.5f, 26f, 47.0f, 31f, 48.0f, 26f, 48.18f, 22f),
        angKeys = floatArrayOf(46.5f, 0.12f, 47.0f, 0.06f, 48.0f, -0.08f, 48.18f, -0.10f),
        sag = 8.0f, c = FlareAmberOuter, relativeToApex = false, whitePetalProfile = false,
    ),
)

private val FLARE_CONFETTI = arrayOf(
    ConfettiSpec(40.6f, 44.3f, -44f, -32f, -108f, -88f, 13.5f, 0.4f, 1.4f, FlarePureWhite),
    ConfettiSpec(40.6f, 44.2f, -26f, -22f, -72f, -66f, 10.5f, 0.6f, 1.6f, FlareAmberOuter),
    ConfettiSpec(40.6f, 44.4f, -8f, -24f, -24f, -72f, 12.0f, 0.2f, 1.1f, FlarePureWhite),
    ConfettiSpec(40.6f, 44.5f, 12f, -20f, 38f, -64f, 14.0f, 0.5f, 1.4f, FlareAmberOuter),
    ConfettiSpec(40.6f, 44.1f, 28f, -12f, 78f, -36f, 11.0f, 0.7f, 1.5f, FlareAmberOuter),
    ConfettiSpec(40.6f, 44.2f, 42f, -6f, 106f, -18f, 8.5f, 0.3f, 1.2f, FlareAmberOuter),
    ConfettiSpec(40.6f, 44.4f, -16f, -10f, -46f, -34f, 8.0f, 0.5f, 1.3f, FlareAmberInner),
    ConfettiSpec(40.6f, 44.5f, -48f, 12f, -116f, 32f, 14.5f, 0.6f, 1.5f, FlareAmberOuter),
    ConfettiSpec(40.6f, 44.3f, -38f, 28f, -96f, 76f, 12.5f, 0.3f, 1.2f, FlarePureWhite),
    ConfettiSpec(40.6f, 44.4f, -56f, 38f, -132f, 102f, 11.5f, 0.4f, 1.3f, FlareAmberOuter),
    ConfettiSpec(40.7f, 44.6f, -62f, 52f, -146f, 128f, 8.5f, 0.7f, 1.5f, FlareAmberOuter),
    ConfettiSpec(44.6f, 48.2f, 68f, -24f, 116f, -32f, 25.0f, 0.6f, 1.2f, FlareAmberOuter),
    ConfettiSpec(45.2f, 48.8f, -82f, 34f, -162f, 74f, 24.5f, 0.7f, 1.4f, FlareAmberOuter),
    ConfettiSpec(46.8f, 50.6f, -26f, -68f, -38f, -152f, 23.0f, 0.2f, 0.8f, FlareAmberOuter),
    ConfettiSpec(47.8f, 51.8f, -70f, 38f, -124f, 108f, 23.5f, 0.7f, 1.3f, FlareAmberOuter),
    ConfettiSpec(50.0f, 54.4f, 84f, -34f, 124f, -56f, 26.5f, 0.5f, 1.0f, FlareAmberOuter),
    ConfettiSpec(51.2f, 54.6f, 98f, 36f, 152f, 68f, 23.0f, 0.6f, 1.3f, FlareAmberOuter),
)

private val FLARE_OUTER_STARS = arrayOf(
    FlareStarSpec(-82f, -122f, -148f, -168f, 11.2f, 37.6f, 40.8f, false),
    FlareStarSpec(-148f, -29f, -168f, -67f, 11.5f, 37.6f, 39.6f, true),
    FlareStarSpec(58f, -126f, 188f, -196f, 11.5f, 37.6f, 41.6f, false),
    FlareStarSpec(-86f, 112f, -122f, 132f, 9.0f, 37.6f, 39.8f, false),
    FlareStarSpec(-28f, 182f, -88f, 302f, 12.6f, 39.2f, 42.6f, false),
    FlareStarSpec(24f, -72f, 132f, -168f, 13.2f, 39.2f, 42.6f, false),
    FlareStarSpec(92f, -8f, 172f, 48f, 10.6f, 39.2f, 42.2f, false),
    FlareStarSpec(-145f, -65f, -172f, -74f, 8.8f, 37.6f, 39.4f, false),
)

// Keyframe tables (interleaved [x0, y0, x1, y1, ...]) for zero-allocation sampling
private val KEYS_CONFETTI_Y = floatArrayOf(
    40.6f, 240f, 42.0f, 224f, 44.0f, 204f, 45.0f, 196f, 49.5f, 200f, 50.0f, 204f, 51.0f, 222f, 52.0f, 250f,
)
private val KEYS_FLARE_R = floatArrayOf(
    37.55f, 440f, 38.0f, 540f, 39.5f, 720f, 41.0f, 960f, 43.0f, 960f, 44.0f, 680f, 45.0f, 420f, 46.0f, 210f, 46.8f, 0f,
)
private val KEYS_FLARE_ALPHA = floatArrayOf(
    37.55f, 0.96f, 38.2f, 1.00f, 43.2f, 0.98f, 44.2f, 0.84f, 45.2f, 0.56f, 46.1f, 0.24f, 46.8f, 0.00f,
)
private val KEYS_BLEACH = floatArrayOf(
    40.4f, 0.0f, 41.0f, 0.48f, 42.0f, 0.88f, 43.2f, 0.92f, 44.2f, 0.35f, 44.8f, 0.0f,
)
private val KEYS_CORNER_A = floatArrayOf(
    37.6f, 0.34f, 38.2f, 0.38f, 39.5f, 0.24f, 40.6f, 0.0f,
)
private val KEYS_BURST_R = floatArrayOf(
    32.8f, 162f, 34.0f, 178f, 35.0f, 190f, 36.0f, 206f, 36.8f, 214f,
)
private val KEYS_BURST_A = floatArrayOf(
    33.0f, 0.72f, 34.0f, 0.78f, 35.0f, 0.84f, 36.0f, 0.89f, 36.8f, 0.92f,
)
private val KEYS_STICK_X0 = floatArrayOf(48.55f, 246f, 49.0f, 258f, 50.0f, 296f, 51.0f, 282f, 52.0f, 234f, 52.45f, 206f)
private val KEYS_STICK_Y0 = floatArrayOf(48.55f, 226f, 49.0f, 240f, 50.0f, 352f, 51.0f, 514f, 52.0f, 706f, 52.45f, 792f)
private val KEYS_STICK_X1 = floatArrayOf(48.55f, 292f, 49.0f, 302f, 50.0f, 274f, 51.0f, 208f, 52.0f, 156f, 52.45f, 130f)
private val KEYS_STICK_Y1 = floatArrayOf(48.55f, 348f, 49.0f, 386f, 50.0f, 538f, 51.0f, 728f, 52.0f, 932f, 52.45f, 1020f)
private val KEYS_STICK_THK = floatArrayOf(48.55f, 24.0f, 49.0f, 26.0f, 50.0f, 29.0f, 51.0f, 30.0f, 52.0f, 29.0f, 52.45f, 26.0f)
private val KEYS_STICK_SAG = floatArrayOf(48.55f, -14f, 49.0f, -15f, 50.0f, -12f, 51.0f, -10f, 52.0f, -8f)
private val KEYS_STICK_DOT_X = floatArrayOf(48.55f, 304f, 49.0f, 312f, 50.0f, 316f, 50.6f, 320f)
private val KEYS_STICK_DOT_Y = floatArrayOf(48.55f, 360f, 49.0f, 394f, 50.0f, 494f, 50.6f, 540f)

/**
 * Monotone Fritsch-Carlson cubic Hermite (PCHIP) keyframe sampler: hits every keyframe value
 * exactly with zero overshoot and C1-continuous velocity so 120Hz subframes glide seamlessly.
 */
private fun sampleKeys(value: Float, keys: FloatArray, smooth: Boolean = false): Float {
    if (value <= keys[0]) return keys[1]
    val lastIdx = keys.size - 2
    var i = 0
    while (i < lastIdx) {
        val x0 = keys[i]
        val x1 = keys[i + 2]
        if (value <= x1) {
            val h = (x1 - x0).coerceAtLeast(1e-5f)
            val y0 = keys[i + 1]
            val y1 = keys[i + 3]
            val p = ((value - x0) / h).coerceIn(0f, 1f)
            if (smooth && keys.size <= 4) {
                return lerpF(y0, y1, smoothstep(p))
            }
            val d1 = (y1 - y0) / h
            val m0 = if (i == 0) {
                if (smooth) 0f else d1
            } else {
                val hPrev = (x0 - keys[i - 2]).coerceAtLeast(1e-5f)
                val d0 = (y0 - keys[i - 1]) / hPrev
                if (d0 * d1 <= 0f) 0f else (2f * d0 * d1) / (d0 + d1)
            }
            val m1 = if (i + 2 >= lastIdx) {
                if (smooth) 0f else d1
            } else {
                val hNext = (keys[i + 4] - x1).coerceAtLeast(1e-5f)
                val d2 = (keys[i + 5] - y1) / hNext
                if (d1 * d2 <= 0f) 0f else (2f * d1 * d2) / (d1 + d2)
            }
            val p2 = p * p
            val p3 = p2 * p
            return (2f * p3 - 3f * p2 + 1f) * y0 +
                (p3 - 2f * p2 + p) * h * m0 +
                (-2f * p3 + 3f * p2) * y1 +
                (p3 - p2) * h * m1
        }
        i += 2
    }
    return keys[lastIdx + 1]
}

private tailrec fun Context.findHostActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findHostActivity()
    else -> null
}

private fun LumiFlamePreset.mapColor(c: Color): Color = when (c) {
    FlareAmberOuter -> outer
    FlareAmberInner -> inner
    FlareButterYellow -> core
    FlareButterRim -> rim
    FlareAmberPale -> pale
    FlareAmberSoft -> soft
    else -> c
}

/** Star landing. The burst still uses
 * the original 18 fps keyframes. The character and star share one continuous pose. */
@Composable
fun VeraLumiFlareStage(
    physics: LumiStagePhysics,
    apertureIntensity: Float,
    calm: Boolean,
    modifier: Modifier = Modifier,
    appearance: LumiAppearance = VeraLook.lumiAppearance.value,
    consumeDrag: Boolean = false,
) {
    val frameTick = remember { mutableLongStateOf(0L) }
    val domeHitBounds = remember { FloatArray(4) }
    val hostView = LocalView.current

    // Vote for native 120Hz (high refresh rate) on LTPO displays while the flare animation is visible,
    // and restore power-saving adaptive refresh rate as soon as playback takes over or Calm mode is active.
    DisposableEffect(calm, hostView) {
        if (calm) {
            onDispose {}
        } else {
            val prevRequestedRate = if (Build.VERSION.SDK_INT >= 35) hostView.requestedFrameRate else 0f
            if (Build.VERSION.SDK_INT >= 35) {
                hostView.requestedFrameRate = View.REQUESTED_FRAME_RATE_CATEGORY_HIGH
            }
            val window = hostView.context.findHostActivity()?.window
            val prevPreferredHz = window?.attributes?.preferredRefreshRate ?: 0f
            val maxHz = runCatching {
                val display = if (Build.VERSION.SDK_INT >= 30) hostView.display else null
                display?.supportedModes?.maxOfOrNull { it.refreshRate } ?: 0f
            }.getOrDefault(0f)
            var changedWindowRate = false
            if (window != null && maxHz >= 90f && prevPreferredHz < maxHz) {
                val lp = window.attributes
                lp.preferredRefreshRate = maxHz
                window.attributes = lp
                changedWindowRate = true
            }
            onDispose {
                if (Build.VERSION.SDK_INT >= 35) {
                    hostView.requestedFrameRate = prevRequestedRate
                }
                if (changedWindowRate && window != null) {
                    val lp = window.attributes
                    lp.preferredRefreshRate = prevPreferredHz
                    window.attributes = lp
                }
            }
        }
    }

    LaunchedEffect(calm, physics) {
        if (calm) {
            physics.resetToCalm()
            frameTick.longValue = frameTick.longValue + 1L
            return@LaunchedEffect
        }
        while (true) {
            withFrameNanos { nowNs ->
                if (physics.advanceTo(nowNs)) {
                    frameTick.longValue = nowNs
                }
            }
        }
    }

    val touchMod = if (calm) {
        Modifier
    } else {
        Modifier.pointerInput(physics, consumeDrag) {
            val slop = viewConfiguration.touchSlop
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val cx = domeHitBounds[0]
                val topY = domeHitBounds[1]
                val rx = domeHitBounds[2].coerceAtLeast(1f)
                val ry = domeHitBounds[3].coerceAtLeast(1f)
                val downPos = down.position
                var moved = false

                fun updatePointer(p: Offset) {
                    val nx = ((p.x - cx) / (size.width * 0.46f).coerceAtLeast(1f)).coerceIn(-1f, 1f)
                    val ny = ((p.y - (topY + ry * 0.45f)) / (size.height * 0.42f).coerceAtLeast(1f)).coerceIn(-1f, 0.7f)
                    physics.pointerActive = true
                    physics.pointerX = nx
                    physics.pointerY = ny
                }

                try {
                    updatePointer(downPos)
                    while (true) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed) break
                        if (hypot(change.position.x - downPos.x, change.position.y - downPos.y) > slop) {
                            moved = true
                        }
                        if (consumeDrag) change.consume()
                        updatePointer(change.position)
                    }
                } finally {
                    physics.pointerActive = false
                }

                if (!moved) {
                    val dx = (downPos.x - cx) / (rx * 1.06f)
                    val dy = (downPos.y - (topY + ry * 0.62f)) / (ry * 0.85f)
                    val insideDome = downPos.y >= topY - ry * 0.06f && (dx * dx + dy * dy) <= 1.05f
                    val isLandscape = size.width > size.height
                    val replayTopLimit = size.height * if (isLandscape) 0.34f else 0.25f
                    if (insideDome) {
                        physics.pokeDome()
                    } else if (downPos.y < topY && downPos.y > replayTopLimit && abs(downPos.x - cx) <= size.width * 0.36f) {
                        physics.replayIntro()
                    }
                }
            }
        }
    }

    Box(modifier.fillMaxSize().clearAndSetSemantics {}.then(touchMod)) {
        // Layer A: Reuse the exact 3 GPU-cached tungsten projector beam layers (Normal, Irritated, Sad)
        StageBeamLayer(
            variant = LumiStageReaction.Awe,
            frameTick = frameTick,
            flame = appearance.flame,
            alphaProvider = {
                val base = LumiFlarePose.BEAM * computeStageBeamAlpha(physics, apertureIntensity, calm)
                base * if (calm) 1f else physics.normalBeamW
            },
        )
        StageBeamLayer(
            variant = LumiStageReaction.Irritated,
            frameTick = frameTick,
            alphaProvider = {
                if (calm) 0f else LumiFlarePose.BEAM * computeStageBeamAlpha(physics, apertureIntensity, false) * physics.irritatedBeamW
            },
        )
        StageBeamLayer(
            variant = LumiStageReaction.Sad,
            frameTick = frameTick,
            alphaProvider = {
                if (calm) 0f else LumiFlarePose.BEAM * computeStageBeamAlpha(physics, apertureIntensity, false) * physics.sadBeamW
            },
        )

        // Flare effects, Lumi and the landing star share the same drawing surface.
        key(appearance) {
            val bodyPreset = appearance.body
            val flamePreset = appearance.flame
            val isDefaultAmber = flamePreset.id == LumiCatalog.DEFAULT_FLAME
            Spacer(
                Modifier
                    .fillMaxSize()
                    .graphicsLayer()
                    .drawWithCache {
                        val w = size.width
                        val h = size.height
                        val cx = w * 0.5f
                        val isLandscape = w > h

                        // Responsive bottom-anchored dome tucked a little lower so Lumi's default head sits cozily at the bottom
                        val domeW = minOf(w * 0.74f, h * if (isLandscape) 0.42f else 0.44f, 348.dp.toPx()).coerceAtLeast(148.dp.toPx())
                            .coerceAtMost(w * 130f / appearance.artworkWidth)
                        val art = LumiStageArt(appearance, domeW, cx, h, density, closeUp = true)
                        val domeH = art.bodyHeight
                        val baseY = art.baseY
                        val crownY = art.crownY
                        val u = domeW / 320f

                        // Canonical 390x768 upper-stage scale anchored cleanly in the upper stage (portrait + landscape safe!)
                        val s = minOf(w / 390f, h / 768f)
                        val apexY = h * (267.55f / 768f)
                        fun mapX(dx: Float): Float = cx + (dx - 195f) * s
                        fun mapY(dy: Float): Float = apexY + (dy - 267.55f) * s

                        domeHitBounds[0] = cx
                        domeHitBounds[1] = baseY - domeH
                        domeHitBounds[2] = domeW * 0.5f
                        domeHitBounds[3] = domeH

                    val eyeR = art.eyeRadius
                    val eyeYBase = art.eyeY
                    val leftEyeC = Offset(cx - art.eyeOffset, art.eyeY)
                    val rightEyeC = Offset(cx + art.eyeOffset, art.eyeY)
                    val leftEyeClip = Path().apply {
                        addOval(Rect(leftEyeC.x - eyeR, leftEyeC.y - eyeR, leftEyeC.x + eyeR, leftEyeC.y + eyeR))
                    }
                    val rightEyeClip = Path().apply {
                        addOval(Rect(rightEyeC.x - eyeR, rightEyeC.y - eyeR, rightEyeC.x + eyeR, rightEyeC.y + eyeR))
                    }
                    val angryLeftClip = Path().apply {
                        moveTo(leftEyeC.x - eyeR - 4f * u, leftEyeC.y - 16f * u)
                        lineTo(leftEyeC.x + eyeR + 4f * u, leftEyeC.y + 4f * u)
                        lineTo(leftEyeC.x + eyeR + 4f * u, leftEyeC.y + eyeR + 6f * u)
                        lineTo(leftEyeC.x - eyeR - 4f * u, leftEyeC.y + eyeR + 6f * u)
                        close()
                    }
                    val angryRightClip = Path().apply {
                        moveTo(rightEyeC.x - eyeR - 4f * u, rightEyeC.y + 4f * u)
                        lineTo(rightEyeC.x + eyeR + 4f * u, rightEyeC.y - 16f * u)
                        lineTo(rightEyeC.x + eyeR + 4f * u, rightEyeC.y + eyeR + 6f * u)
                        lineTo(rightEyeC.x - eyeR - 4f * u, rightEyeC.y + eyeR + 6f * u)
                        close()
                    }
                    val sadLeftClip = Path().apply {
                        moveTo(leftEyeC.x - eyeR - 4f * u, leftEyeC.y + 3f * u)
                        lineTo(leftEyeC.x + eyeR + 4f * u, leftEyeC.y - 15f * u)
                        lineTo(leftEyeC.x + eyeR + 4f * u, leftEyeC.y + eyeR + 6f * u)
                        lineTo(leftEyeC.x - eyeR - 4f * u, leftEyeC.y + eyeR + 6f * u)
                        close()
                    }
                    val sadRightClip = Path().apply {
                        moveTo(rightEyeC.x - eyeR - 4f * u, rightEyeC.y - 15f * u)
                        lineTo(rightEyeC.x + eyeR + 4f * u, rightEyeC.y + 3f * u)
                        lineTo(rightEyeC.x + eyeR + 4f * u, rightEyeC.y + eyeR + 6f * u)
                        lineTo(rightEyeC.x - eyeR - 4f * u, rightEyeC.y + eyeR + 6f * u)
                        close()
                    }
                    val happyLeftArc = Path().apply {
                        val r = 23f * u
                        moveTo(leftEyeC.x - r, leftEyeC.y + r * 0.24f)
                        cubicTo(leftEyeC.x - r * 0.45f, leftEyeC.y - r * 0.64f, leftEyeC.x + r * 0.45f, leftEyeC.y - r * 0.64f, leftEyeC.x + r, leftEyeC.y + r * 0.24f)
                    }
                    val happyRightArc = Path().apply {
                        val r = 23f * u
                        moveTo(rightEyeC.x - r, rightEyeC.y + r * 0.24f)
                        cubicTo(rightEyeC.x - r * 0.45f, rightEyeC.y - r * 0.64f, rightEyeC.x + r * 0.45f, rightEyeC.y - r * 0.64f, rightEyeC.x + r, rightEyeC.y + r * 0.24f)
                    }
                    val surprisedBrowLeft = Path().apply {
                        val wideR = eyeR * 1.16f
                        moveTo(leftEyeC.x - 12f * u, eyeYBase - wideR - 3f * u)
                        quadraticTo(leftEyeC.x + 2f * u, eyeYBase - wideR - 11f * u, leftEyeC.x + 15f * u, eyeYBase - wideR - 5f * u)
                    }
                    val surprisedBrowRight = Path().apply {
                        val wideR = eyeR * 1.16f
                        moveTo(rightEyeC.x - 15f * u, eyeYBase - wideR - 5f * u)
                        quadraticTo(rightEyeC.x - 2f * u, eyeYBase - wideR - 11f * u, rightEyeC.x + 12f * u, eyeYBase - wideR - 3f * u)
                    }
                    val hidingLeftEye = Path().apply {
                        moveTo(leftEyeC.x - 18f * u, eyeYBase - 12f * u)
                        lineTo(leftEyeC.x + 12f * u, eyeYBase)
                        lineTo(leftEyeC.x - 18f * u, eyeYBase + 12f * u)
                    }
                    val hidingRightEye = Path().apply {
                        moveTo(rightEyeC.x + 18f * u, eyeYBase - 12f * u)
                        lineTo(rightEyeC.x - 12f * u, eyeYBase)
                        lineTo(rightEyeC.x + 18f * u, eyeYBase + 12f * u)
                    }
                    val hidingEyeStroke = Stroke(width = (7.4f * u).coerceAtLeast(2.4f), cap = StrokeCap.Round, join = StrokeJoin.Round)

                    val mCx = cx
                    val mCy = art.mouthY
                    val mouthIrritated = Path().apply {
                        moveTo(mCx - 20f * u, mCy + 6f * u)
                        cubicTo(mCx - 10f * u, mCy - 4f * u, mCx - 4f * u, mCy + 6f * u, mCx, mCy + 2f * u)
                        cubicTo(mCx + 4f * u, mCy + 6f * u, mCx + 10f * u, mCy - 4f * u, mCx + 20f * u, mCy + 6f * u)
                    }
                    val mouthSad = Path().apply {
                        moveTo(mCx - 17f * u, mCy + 11f * u)
                        quadraticTo(mCx, mCy - 2f * u, mCx + 17f * u, mCy + 11f * u)
                    }

                    val mouthHiding = Path().apply {
                        moveTo(mCx - 14f * u, mCy + 6f * u)
                        quadraticTo(mCx - 7f * u, mCy - 1f * u, mCx, mCy + 4f * u)
                        quadraticTo(mCx + 7f * u, mCy - 1f * u, mCx + 14f * u, mCy + 6f * u)
                    }

                    // 6 settled wavy side rays (rippling softly outward like warm light waves)
                    val rTop = 118f * u
                    val rMid = 72f * u
                    val rBot = 26f * u
                    val rays = floatArrayOf(
                        cx - domeW * 0.43f, crownY - rTop, cx - domeW * 0.60f, crownY - rTop - 16f * u,
                        cx - domeW * 0.46f, crownY - rMid, cx - domeW * 0.65f, crownY - rMid - 6f * u,
                        cx - domeW * 0.45f, crownY - rBot, cx - domeW * 0.62f, crownY - rBot + 6f * u,
                        cx + domeW * 0.43f, crownY - rTop, cx + domeW * 0.60f, crownY - rTop - 16f * u,
                        cx + domeW * 0.46f, crownY - rMid, cx + domeW * 0.65f, crownY - rMid - 6f * u,
                        cx + domeW * 0.45f, crownY - rBot, cx + domeW * 0.62f, crownY - rBot + 6f * u,
                    )

                    // Pre-allocated unit-radius gradient brushes parameterized by active flamePreset (ZERO per-frame allocations!)
                    val unitR = 200f * s
                    val f37GlowBrush = if (isDefaultAmber) Brush.radialGradient(
                        0.00f to Color(0xFFCF9C0D),
                        0.09f to Color(0xFFCB980E),
                        0.22f to Color(0xFFB27616),
                        0.31f to Color(0xFF98531B),
                        0.40f to Color(0xFF7B3C24),
                        0.62f to Color(0xDB52281A),
                        0.84f to Color(0x70261410),
                        1.00f to Color.Transparent,
                        center = Offset.Zero,
                        radius = unitR,
                    ) else Brush.radialGradient(
                        0.00f to flamePreset.inner.copy(alpha = 0.90f),
                        0.22f to flamePreset.outer.copy(alpha = 0.78f),
                        0.44f to flamePreset.deepGlow.copy(alpha = 0.72f),
                        0.72f to flamePreset.deepGlow.copy(alpha = 0.36f),
                        1.00f to Color.Transparent,
                        center = Offset.Zero,
                        radius = unitR,
                    )
                    val floodWarmBrush = if (isDefaultAmber) Brush.radialGradient(
                        0.00f to Color(0xFFFEBF18),
                        0.32f to Color(0xFFF9B008),
                        0.66f to Color(0xE6E06C10),
                        0.90f to Color(0x6B802A0E),
                        1.00f to Color.Transparent,
                        center = Offset.Zero,
                        radius = unitR,
                    ) else Brush.radialGradient(
                        0.00f to flamePreset.inner,
                        0.32f to flamePreset.outer,
                        0.66f to flamePreset.deepGlow.copy(alpha = 0.90f),
                        0.90f to flamePreset.deepGlow.copy(alpha = 0.42f),
                        1.00f to Color.Transparent,
                        center = Offset.Zero,
                        radius = unitR,
                    )
                    val floodBleachBrush = if (isDefaultAmber) Brush.radialGradient(
                        0.00f to Color(0xFFFFF0B8),
                        0.32f to Color(0xFAFFE28C),
                        0.66f to Color(0xE6FAC65C),
                        0.90f to Color(0x6B802A0E),
                        1.00f to Color.Transparent,
                        center = Offset.Zero,
                        radius = unitR,
                    ) else Brush.radialGradient(
                        0.00f to flamePreset.core,
                        0.32f to flamePreset.pale.copy(alpha = 0.96f),
                        0.66f to flamePreset.inner.copy(alpha = 0.88f),
                        0.90f to flamePreset.deepGlow.copy(alpha = 0.42f),
                        1.00f to Color.Transparent,
                        center = Offset.Zero,
                        radius = unitR,
                    )
                    val floodRecedeBrush = if (isDefaultAmber) Brush.radialGradient(
                        0.00f to Color(0xFFFFB62C),
                        0.32f to Color(0xFAF08216),
                        0.66f to Color(0xE6B24610),
                        0.90f to Color(0x6B802A0E),
                        1.00f to Color.Transparent,
                        center = Offset.Zero,
                        radius = unitR,
                    ) else Brush.radialGradient(
                        0.00f to flamePreset.inner,
                        0.32f to flamePreset.outer.copy(alpha = 0.96f),
                        0.66f to flamePreset.deepGlow.copy(alpha = 0.88f),
                        0.90f to flamePreset.deepGlow.copy(alpha = 0.42f),
                        1.00f to Color.Transparent,
                        center = Offset.Zero,
                        radius = unitR,
                    )
                    val cornerRadius = 260f * s
                    val cornerColor = if (isDefaultAmber) Color(0xFFC44C0E) else flamePreset.deepGlow
                    val cornerMidColor = if (isDefaultAmber) Color(0x61D25810) else flamePreset.deepGlow.copy(alpha = 0.38f)
                    val cornerLeftBrush = Brush.radialGradient(
                        0.00f to cornerColor,
                        0.55f to cornerMidColor,
                        1.00f to Color.Transparent,
                        center = Offset(0f, 0f),
                        radius = cornerRadius,
                    )
                    val cornerRightBrush = Brush.radialGradient(
                        0.00f to cornerColor,
                        0.55f to cornerMidColor,
                        1.00f to Color.Transparent,
                        center = Offset(w, 0f),
                        radius = cornerRadius,
                    )
                    val bandTopY = mapY(320f).coerceAtLeast(h * 0.35f)
                    val bottomBandDarkBrush = Brush.verticalGradient(
                        0.00f to Color.Transparent,
                        0.24f to flamePreset.deepGlow.copy(alpha = 0.24f),
                        0.49f to flamePreset.deepGlow.copy(alpha = 0.84f),
                        0.83f to Color(0xF5261A1C),
                        1.00f to Color(0xF51B1214),
                        startY = bandTopY,
                        endY = h,
                    )
                    val bottomBandPeachBrush = if (isDefaultAmber) Brush.verticalGradient(
                        0.00f to Color.Transparent,
                        0.24f to Color(0x2EFEC486),
                        0.49f to Color(0x8FFEC486),
                        0.83f to Color(0xE0FDB077),
                        1.00f to Color(0xE0B67852),
                        startY = bandTopY,
                        endY = h,
                    ) else Brush.verticalGradient(
                        0.00f to Color.Transparent,
                        0.24f to flamePreset.peachWash.copy(alpha = 0.18f),
                        0.49f to flamePreset.peachWash.copy(alpha = 0.56f),
                        0.83f to flamePreset.peachWash.copy(alpha = 0.86f),
                        1.00f to flamePreset.deepGlow.copy(alpha = 0.86f),
                        startY = bandTopY,
                        endY = h,
                    )
                    val pose = LumiFlarePose(appearance.bodySize)
                    val headwear = appearance.accessory
                    val ember = if (isDefaultAmber) Color(0xFFF5BD4A) else flamePreset.outer
                    val charged = if (isDefaultAmber) Color(0xFFFFF1AD) else flamePreset.core
                    val starStart = if (isDefaultAmber) Color(0xFFFFE682) else flamePreset.pale
                    val starEnd = if (isDefaultAmber) VeraTokens.BrandAmber else flamePreset.outer
                    val emberGlow = Brush.radialGradient(
                        listOf(if (isDefaultAmber) Color(0x66F9BC45) else ember.copy(alpha = 0.4f), starEnd.copy(alpha = 0f)),
                        center = Offset.Zero, radius = unitR,
                    )
                    val revealGlow = Brush.radialGradient(
                        listOf(if (isDefaultAmber) Color(0xFFF5B233) else ember, starEnd.copy(alpha = 0f)),
                        center = Offset.Zero, radius = 106f * s,
                    )
                    val burstCoreOliveBrush = if (isDefaultAmber) Brush.radialGradient(
                        0.00f to Color(0xD1AE8F20),
                        0.36f to Color(0x8CB0641A),
                        0.68f to Color(0x577C3416),
                        1.00f to Color.Transparent,
                        center = Offset.Zero,
                        radius = unitR,
                    ) else Brush.radialGradient(
                        0.00f to flamePreset.inner.copy(alpha = 0.78f),
                        0.36f to flamePreset.outer.copy(alpha = 0.55f),
                        0.68f to flamePreset.deepGlow.copy(alpha = 0.34f),
                        1.00f to Color.Transparent,
                        center = Offset.Zero,
                        radius = unitR,
                    )
                    // Reusable scratch paths & point buffers (ZERO per-frame allocations!)
                    val scratchPath = Path()
                    val bufLX = FloatArray(48)
                    val bufLY = FloatArray(48)
                    val bufRX = FloatArray(48)
                    val bufRY = FloatArray(48)

                    val happyStroke = Stroke(width = (8.8f * u).coerceAtLeast(2.6f), cap = StrokeCap.Round)
                    val browStroke = Stroke(width = (4.2f * u).coerceAtLeast(1.6f), cap = StrokeCap.Round)
                    val lidStrokeW = (6.8f * u).coerceAtLeast(2.2f)
                    val mouthStroke = Stroke(width = (6.0f * u).coerceAtLeast(2.0f), cap = StrokeCap.Round, join = StrokeJoin.Round)
                    val rayStrokeW = (1.7f * s).coerceAtLeast(1.3f)
                    val rayStroke = Stroke(width = rayStrokeW, cap = StrokeCap.Round, join = StrokeJoin.Round)
                    val angerStrokeW = (4.2f * u).coerceAtLeast(1.6f)
                    val gloomStrokeW = (4.4f * u).coerceAtLeast(1.7f)
                    val dustBaseX = floatArrayOf(-0.26f, 0.24f, -0.10f, 0.14f, -0.20f, 0.28f)
                    val dustPhase = floatArrayOf(0.08f, 0.42f, 0.74f, 0.19f, 0.56f, 0.89f)
                    val pivot = Offset(cx, baseY)

                    onDrawBehind {
                        @Suppress("UNUSED_EXPRESSION")
                        frameTick.longValue

                        val t = if (calm) LumiStagePhysics.FLARE_INTRO_DURATION_S + 1f else physics.introElapsed
                        val f = 25f + (t - LumiStagePhysics.FLARE_T_F25) * LumiStagePhysics.FLARE_FPS
                        val dipProgress = if (!calm && physics.replayDipRemaining > 0f) {
                            smoothstep(1f - physics.replayDipRemaining / LumiStagePhysics.REPLAY_DIP_S)
                        } else {
                            0f
                        }
                        val replayKeep = 1f - dipProgress
                        val beamAlpha = LumiFlarePose.BEAM * computeStageBeamAlpha(physics, apertureIntensity, calm)
                        pose.sample(t, headwear.coversWick, dipProgress, calm)
                        val introOffsetY = pose.dy * art.unit
                        val totalSX = (pose.sx * (1f + physics.pokeSX)).coerceIn(0.80f, 1.24f)
                        val totalSY = (pose.sy * (1f + physics.pokeSY)).coerceIn(0.78f, 1.24f)
                        val liveCrownTopY = baseY + introOffsetY - domeH * totalSY

                        val confettiCenterDesignY = sampleKeys(f, KEYS_CONFETTI_Y, smooth = true)
                        val confettiCenterY = mapY(confettiCenterDesignY)

                        // ─── LAYER 2A: Exact-Scanline f37 Glow -> f38-f40 Tungsten Flood -> f41-f43 Peach Bleach -> Darkroom Recede ───
                        if (!calm && replayKeep > 0.01f && f >= 36.2f && f < 46.8f) {
                            if (f < 37.55f) {
                                val p37 = smoothstep(((f - 36.2f) / 0.72f).coerceIn(0f, 1f))
                                val r37 = lerpF(340f, 460f, p37) * s
                                val sc = (r37 / unitR).coerceAtLeast(0.05f)
                                translate(left = cx, top = apexY) {
                                    scale(scaleX = sc, scaleY = sc, pivot = Offset.Zero) {
                                        drawCircle(f37GlowBrush, radius = unitR, center = Offset.Zero, alpha = (p37 * replayKeep).coerceIn(0f, 1f))
                                    }
                                }
                            } else {
                                val flareR = sampleKeys(f, KEYS_FLARE_R, smooth = true) * s
                                val flareAlpha = sampleKeys(f, KEYS_FLARE_ALPHA, smooth = true) * replayKeep
                                val bleach = sampleKeys(f, KEYS_BLEACH, smooth = true)
                                val warmRecede = smoothstep(((f - 43.4f) / 1.4f).coerceIn(0f, 1f))
                                if (flareR > 8f && flareAlpha > 0.01f) {
                                    val fy = if (f < 41.5f) apexY + 12f * s else confettiCenterY
                                    val sc = (flareR / unitR).coerceAtLeast(0.05f)
                                    val wWarm = (1f - bleach) * (1f - warmRecede)
                                    val wBleach = bleach * (1f - warmRecede)
                                    val wRecede = warmRecede
                                    translate(left = cx, top = fy + 8f * s) {
                                        scale(scaleX = sc, scaleY = sc, pivot = Offset.Zero) {
                                            if (wWarm > 0.01f) drawCircle(floodWarmBrush, radius = unitR, center = Offset.Zero, alpha = (flareAlpha * wWarm).coerceIn(0f, 1f))
                                            if (wBleach > 0.01f) drawCircle(floodBleachBrush, radius = unitR, center = Offset.Zero, alpha = (flareAlpha * wBleach).coerceIn(0f, 1f))
                                            if (wRecede > 0.01f) drawCircle(floodRecedeBrush, radius = unitR, center = Offset.Zero, alpha = (flareAlpha * wRecede).coerceIn(0f, 1f))
                                        }
                                    }

                                    // Seamless dual top-corner gradients fading cleanly to 0 by r=260s (ZERO horizontal seam!)
                                    if (f >= 37.6f && f < 40.6f) {
                                        val cornerA = sampleKeys(f, KEYS_CORNER_A, smooth = true) * replayKeep
                                        if (cornerA > 0.01f) {
                                            drawCircle(cornerLeftBrush, radius = cornerRadius, center = Offset(0f, 0f), alpha = cornerA)
                                            drawCircle(cornerRightBrush, radius = cornerRadius, center = Offset(w, 0f), alpha = cornerA)
                                        }
                                    }

                                    // Warm-dark bottom band (f38-f40) -> warm peach bottom (f41-f43)
                                    if (f >= 37.55f && f < 43.8f) {
                                        val darkW = smoothstep(((40.6f - f) / 2.2f).coerceIn(0f, 1f)) *
                                            smoothstep(((f - 37.55f) / 0.45f).coerceIn(0f, 1f))
                                        val peachW = smoothstep(((f - 39.2f) / 1.6f).coerceIn(0f, 1f)) *
                                            smoothstep(((43.8f - f) / 1.2f).coerceIn(0f, 1f))
                                        if (darkW > 0.01f) drawRect(bottomBandDarkBrush, topLeft = Offset(0f, bandTopY), size = Size(w, h - bandTopY), alpha = darkW * replayKeep)
                                        if (peachW > 0.01f) drawRect(bottomBandPeachBrush, topLeft = Offset(0f, bandTopY), size = Size(w, h - bandTopY), alpha = peachW * replayKeep)
                                    }
                                }
                            }

                            // Center debris & organic lower-left trail across f37.5..f40.8
                            if (f >= 37.5f && f < 40.8f) {
                                val dp = ((f - 37.5f) / 3.3f).coerceIn(0f, 1f)
                                val dsc = if (dp < 0.76f) 1f else lerpF(1f, 0f, (dp - 0.76f) / 0.24f)
                                val edp = easeOutCubic(dp)
                                for (d in FLARE_CENTER_DEBRIS) {
                                    val dx = cx + lerpF(d.x0, d.x1, edp) * s
                                    val dy = apexY + lerpF(d.y0, d.y1, edp) * s
                                    if (d.kind == KIND_STAR) {
                                        drawFlareStar(scratchPath, dx, dy, d.s * dsc * s, flamePreset.mapColor(d.c), 0f, 0.30f)
                                    } else {
                                        drawFlareRoundedSquare(dx, dy, d.s * dsc * s, flamePreset.mapColor(d.c), (0.35f + dp * 0.85f) * RAD_TO_DEG)
                                    }
                                }
                            }
                        }

                        // The same round light brakes, holds, then bursts in place.
                        if (!calm && replayKeep > 0.01f) {
                            if (pose.emberAlpha > 0f) {
                                val y = lerpF(-19f * s, apexY, pose.approach)
                                val alpha = pose.emberAlpha * replayKeep
                                val sc = (38f + 14f * pose.charge) * s / unitR
                                translate(cx, y) {
                                    scale(sc, sc, Offset.Zero) {
                                        drawCircle(emberGlow, unitR, Offset.Zero, alpha)
                                    }
                                }
                                val fill = if (pose.charge > 0.6f) charged else ember
                                drawCircle(fill.copy(alpha = alpha), pose.emberRadius * s, Offset(cx, y))
                            }

                            // Beat 2c (f32.8..f37.8): Olive-gold burst core + varied-size swarm
                            if (f >= 32.8f && f < 37.8f) {
                                val shrink = if (f < 36.6f) 1f else (1f - (f - 36.6f) / 1.2f).coerceIn(0f, 1f)
                                val glowR = sampleKeys(f, KEYS_BURST_R) * s
                                val fade = smoothstep((f - 32.8f) / 2f) * replayKeep
                                val coreA = sampleKeys(f, KEYS_BURST_A) * shrink * fade
                                val gsc = (glowR / unitR).coerceAtLeast(0.05f)
                                translate(left = cx, top = apexY) {
                                    scale(scaleX = gsc, scaleY = gsc, pivot = Offset.Zero) {
                                        drawCircle(burstCoreOliveBrush, radius = unitR, center = Offset.Zero, alpha = coreA.coerceIn(0f, 1f))
                                    }
                                }
                                for (spItem in FLARE_SWARM) {
                                    if (f < spItem.f0 || f > spItem.f1) continue
                                    val sp = easeOutCubic(((f - spItem.f0) / 3.8f).coerceIn(0f, 1f))
                                    val sx = cx + lerpF(spItem.x0, spItem.x1, sp) * s
                                    val sy = apexY + lerpF(spItem.y0, spItem.y1, sp) * s
                                    val locShrink = if (spItem.f1 < 90f) minOf(shrink, ((spItem.f1 - f) / 0.5f).coerceIn(0f, 1f)) else shrink
                                    val sz = spItem.s * locShrink * s
                                    val scColor = flamePreset.mapColor(spItem.c).copy(alpha = fade)
                                    when (spItem.kind) {
                                        KIND_STAR -> drawFlareStar(scratchPath, sx, sy, sz, scColor, 0f, 0.28f)
                                        KIND_DIAMOND -> drawFlareRoundedSquare(sx, sy, sz, scColor, 45f)
                                        else -> drawFlareRoundedSquare(sx, sy, sz, scColor, (sp * 1.4f + spItem.x0 * 0.1f) * RAD_TO_DEG)
                                    }
                                }
                            }

                            // Pure #FFFFFF f37 glints drawn AFTER burst glow
                            if (f >= 36.6f && f < 37.65f) {
                                val g37 = smoothstep(((f - 36.6f) / 0.40f).coerceIn(0f, 1f))
                                drawFlareStar(scratchPath, mapX(78f), mapY(185f), 9.8f * g37 * s, FlarePureWhite, 0f, 0.28f)
                                drawFlareStar(scratchPath, mapX(146f), mapY(155f), 8.2f * g37 * s, FlarePureWhite, 0f, 0.28f)
                                drawFlareStar(scratchPath, mapX(208f), mapY(176f), 6.2f * g37 * s, FlarePureWhite, 0f, 0.28f)
                                drawFlareStar(scratchPath, mapX(133f), mapY(343f), 8.8f * g37 * s, FlarePureWhite, 0f, 0.28f)
                                drawFlareRoundedSquare(mapX(73f), mapY(210f), 9.8f * g37 * s, FlarePureWhite, 45f)
                                drawFlareRoundedSquare(mapX(131f), mapY(270f), 11.0f * g37 * s, flamePreset.outer, 23f)
                                drawFlareRoundedSquare(mapX(259f), mapY(296f), 9.5f * g37 * s, flamePreset.outer, 40f)
                            }

                            // Outer crisp pure-white 4-point sparkles + left diamond across f37.55..f42.6
                            if (f >= 37.55f && f < 42.6f) {
                                for (st in FLARE_OUTER_STARS) {
                                    if (f < st.f0 || f > st.f1) continue
                                    val sp = ((f - st.f0) / (st.f1 - st.f0)).coerceIn(0f, 1f)
                                    val env = if (sp < 0.14f) lerpF(0.70f, 1f, sp / 0.14f) else if (sp < 0.78f) 1f else lerpF(1f, 0f, (sp - 0.78f) / 0.22f)
                                    val sx = cx + lerpF(st.x0, st.x1, sp) * s
                                    val sy = apexY + lerpF(st.y0, st.y1, sp) * s
                                    if (st.isDiamond) {
                                        drawFlareRoundedSquare(sx, sy, st.r * env * s, FlarePureWhite, 45f)
                                    } else {
                                        drawFlareStar(scratchPath, sx, sy, st.r * env * s, FlarePureWhite, 0f, 0.34f)
                                    }
                                }
                            }

                            // f37 white petal pair
                            for (wp in FLARE_F37_PETALS) {
                                if (f < wp.f0 || f > wp.f1) continue
                                val p = ((f - wp.f0) / (wp.f1 - wp.f0)).coerceIn(0f, 1f)
                                val ep = easeOutCubic(p)
                                val px = cx + lerpF(wp.x0, wp.x1, ep) * s
                                val py = apexY + lerpF(wp.y0, wp.y1, ep) * s
                                val ang = atan2(wp.y1 - wp.y0, wp.x1 - wp.x0)
                                val sc = if (p < 0.14f) lerpF(0.65f, 1f, p / 0.14f) else if (p < 0.78f) 1f else lerpF(1f, 0f, (p - 0.78f) / 0.22f)
                                drawWhitePetalPath(scratchPath, bufLX, bufLY, bufRX, bufRY, px, py, ang, wp.len * (0.55f + 0.45f * sc) * s, wp.thick * sc * s, wp.sag * sc * s, wp.c)
                            }

                            // Keyframed white speed petals (f38-f41) + sweeping f42-f45 white stick/blade
                            for (kp in FLARE_KEYED_WHITE_PETALS) {
                                if (f < kp.f0 || f > kp.f1) continue
                                val px = cx + sampleKeys(f, kp.xKeys) * s
                                val py = apexY + sampleKeys(f, kp.yKeys) * s
                                val len = sampleKeys(f, kp.lenKeys) * s
                                val thk = sampleKeys(f, kp.thkKeys) * s
                                val ang = sampleKeys(f, kp.angKeys)
                                drawWhitePetalPath(scratchPath, bufLX, bufLY, bufRX, bufRY, px, py, ang, len, thk, kp.sag * s, kp.c)
                            }

                            // Auxiliary blades (f44-f46)
                            for (bl in FLARE_AUX_BLADES) {
                                if (f < bl.f0 || f > bl.f1) continue
                                val p = ((f - bl.f0) / (bl.f1 - bl.f0)).coerceIn(0f, 1f)
                                val ep = easeOutCubic(p)
                                val px = cx + lerpF(bl.x0, bl.x1, ep) * s
                                val py = confettiCenterY + lerpF(bl.y0, bl.y1, ep) * s
                                val ang = atan2(bl.y1 - bl.y0, bl.x1 - bl.x0)
                                val sc = if (p < 0.14f) lerpF(0.76f, 1f, p / 0.14f) else if (p < 0.70f) 1f else lerpF(1f, 0f, (p - 0.70f) / 0.30f)
                                drawTaperedBladePath(scratchPath, bufLX, bufLY, bufRX, bufRY, px, py, ang, bl.len * (0.50f + 0.50f * sc) * s, bl.thick * sc * s, bl.sag * sc * s, flamePreset.mapColor(bl.c))
                            }

                            // Keyframed hero blades (f45-f50) with smooth semicircular caps & full-size exits
                            for (kb in FLARE_KEYED_HERO_BLADES) {
                                if (f < kb.f0 || f > kb.f1) continue
                                val px = mapX(sampleKeys(f, kb.xKeys))
                                val py = mapY(sampleKeys(f, kb.yKeys))
                                val len = sampleKeys(f, kb.lenKeys) * s
                                val thk = sampleKeys(f, kb.thkKeys) * s
                                val ang = sampleKeys(f, kb.angKeys)
                                val hl = len * 0.5f
                                val ca = cos(ang)
                                val sa = sin(ang)
                                drawSmoothCapsulePath(scratchPath, bufLX, bufLY, bufRX, bufRY, px - ca * hl, py - sa * hl, px + ca * hl, py + sa * hl, kb.sag * s, thk, flamePreset.mapColor(kb.c))
                            }

                            // Smooth semicircular-cap falling orange capsule (f49-f52, passes cleanly behind Lumi!)
                            if (f >= 48.55f && f < 52.45f) {
                                val x0 = mapX(sampleKeys(f, KEYS_STICK_X0))
                                val y0 = mapY(sampleKeys(f, KEYS_STICK_Y0))
                                val x1 = mapX(sampleKeys(f, KEYS_STICK_X1))
                                val y1 = mapY(sampleKeys(f, KEYS_STICK_Y1))
                                val thk = sampleKeys(f, KEYS_STICK_THK) * s
                                val sag = sampleKeys(f, KEYS_STICK_SAG) * s
                                drawSmoothCapsulePath(scratchPath, bufLX, bufLY, bufRX, bufRY, x0, y0, x1, y1, sag, thk, flamePreset.outer)
                                if (f < 50.6f) {
                                    val sqSc = if (f < 50.0f) 1f else lerpF(1f, 0f, (f - 50.0f) / 0.6f)
                                    val dotX = mapX(sampleKeys(f, KEYS_STICK_DOT_X))
                                    val dotY = mapY(sampleKeys(f, KEYS_STICK_DOT_Y))
                                    drawFlareRoundedSquare(dotX, dotY, 14.0f * sqSc * s, flamePreset.outer, 0.45f * RAD_TO_DEG)
                                }
                            }

                            // Confetti squares across f40.6..f54.6
                            for (sq in FLARE_CONFETTI) {
                                if (f < sq.f0 || f > sq.f1) continue
                                val p = ((f - sq.f0) / (sq.f1 - sq.f0)).coerceIn(0f, 1f)
                                val ep = easeOutCubic(p)
                                val sx = cx + lerpF(sq.x0, sq.x1, ep) * s
                                val sy = confettiCenterY + lerpF(sq.y0, sq.y1, ep) * s
                                val sc = if (p < 0.12f) lerpF(0.70f, 1f, p / 0.12f) else if (p < 0.74f) 1f else lerpF(1f, 0f, (p - 0.74f) / 0.26f)
                                drawFlareRoundedSquare(sx, sy, sq.s * sc * s, flamePreset.mapColor(sq.c), lerpF(sq.rot0, sq.rot1, p) * RAD_TO_DEG)
                            }
                        }

                        // The six side strokes share the dimmer beam (peak alpha 0.08928).
                        val rayTrim = if (calm) 0f else easeOutCubic(((f - 60.5f) / 8.5f).coerceIn(0f, 1f)) * replayKeep
                        val rayDissipate = if (calm) 1f else smoothstep(((f - 100.0f) / 9.0f).coerceIn(0f, 1f))
                        val rayFade = 0.72f * (1f - rayDissipate)
                        if (rayTrim > 0.01f && rayFade > 0.01f) {
                            val rayBase = lerp(
                                lerp(flamePreset.soft, VeraTokens.LumiAngerCoral, if (calm) 0f else physics.irritatedBeamW),
                                VeraTokens.LumiGloomBlue,
                                if (calm) 0f else physics.sadBeamW,
                            )
                            val rayColor = rayBase.copy(alpha = (0.62f - 0.30f * if (calm) 0f else physics.sadBeamW) * beamAlpha * rayFade)
                            val waveTime = if (calm) 0f else physics.clock
                            var ri = 0
                            var rIdx = 0
                            while (ri < rays.size) {
                                val x0 = rays[ri]; val y0 = rays[ri + 1]
                                val dx = rays[ri + 2] - x0; val dy = rays[ri + 3] - y0
                                val len = hypot(dx, dy).coerceAtLeast(1f)
                                val ux = dx / len; val uy = dy / len
                                val nx = -uy; val ny = ux
                                val drift = rayDissipate * 10f * u
                                scratchPath.rewind()
                                val steps = 18
                                for (k in 0..steps) {
                                    val frac = k.toFloat() / steps
                                    val along = frac * rayTrim
                                    val env = 0.28f + 0.72f * smoothstep((frac / 0.35f).coerceIn(0f, 1f))
                                    val wave = sin(along * 2.15f * PI.toFloat() - waveTime * 4.4f + rIdx * 1.15f) * 4.2f * u * env
                                    val px = x0 + dx * along + ux * drift + nx * wave
                                    val py = y0 + dy * along + uy * drift + ny * wave
                                    if (k == 0) scratchPath.moveTo(px, py) else scratchPath.lineTo(px, py)
                                }
                                drawPath(scratchPath, color = rayColor, style = rayStroke)
                                ri += 4
                                rIdx++
                            }
                        }
                        if (!calm && f > 61.0f && replayKeep > 0.01f) {
                            val dustFade = smoothstep(((f - 61.0f) / 13.0f).coerceIn(0f, 1f)) * replayKeep
                            val sadMute = 1f - 0.60f * physics.sadBeamW
                            val topY = h * if (isLandscape) 0.28f else 0.24f
                            val spanY = (crownY - 18f * u - topY).coerceAtLeast(40f * u)
                            val baseMote = if (isDefaultAmber) VeraTokens.LumiBeamCore else flamePreset.core
                            val moteTint = lerp(
                                lerp(baseMote, VeraTokens.BrandAmberSoft, physics.irritatedBeamW * 0.55f),
                                VeraTokens.LumiGloomBlue,
                                physics.sadBeamW * 0.65f,
                            )
                            for (e in 0 until 6) {
                                val speed = 0.09f + (e % 3) * 0.03f
                                val rawPhase = (physics.emberDriftPhase * speed + dustPhase[e]) % 1f
                                val yNorm = if (rawPhase < 0f) rawPhase + 1f else rawPhase
                                val sway = sin(physics.clock * (0.95f + (e % 3) * 0.30f) + e * 1.9f) * domeW * 0.06f
                                val mx = cx + dustBaseX[e] * domeW + sway
                                val my = topY + yNorm * spanY
                                val edgeFade = smoothstep((yNorm / 0.18f).coerceIn(0f, 1f)) * smoothstep(((1f - yNorm) / 0.22f).coerceIn(0f, 1f))
                                val ea = edgeFade * dustFade * beamAlpha * sadMute * 0.48f
                                if (ea > 0.01f) {
                                    drawCircle(moteTint.copy(alpha = ea), (1.5f + (e % 3) * 0.55f) * u, Offset(mx, my))
                                }
                            }
                        }

                        // ─── LAYER 4: LUMI CHARACTER RIG (Watching -> Surprised -> Cushion Squash -> Happy -> Interactive Awe) ───
                        val react = if (calm) LumiStageReaction.Awe else physics.reaction
                        val propReact = if (calm) LumiStageReaction.Awe else physics.propReaction
                        val propAlpha = if (calm) 0f else smoothstep(physics.reactionBlend)
                        val useInteractiveMood = !calm && (t >= LumiStagePhysics.FLARE_INTRO_DURATION_S || react != LumiStageReaction.Awe)

                        val shakePx = if (!calm && physics.shakeTimer > 0f) {
                            sin(physics.clock * 58f) * (6.5f * u) * (physics.shakeTimer / 0.42f).coerceIn(0f, 1f)
                        } else 0f
                        val leanXPx = if (calm) 0f else (physics.leanX * 12f * u) + shakePx
                        val rotDeg = (if (calm) 0f else (physics.leanRot * 2.8f) + pose.tilt + physics.moodTiltDeg).coerceIn(-8f, 8f)

                        domeHitBounds[0] = cx + leanXPx
                        domeHitBounds[1] = liveCrownTopY
                        domeHitBounds[2] = domeW * 0.5f * totalSX
                        domeHitBounds[3] = domeH * totalSY

                        translate(left = leanXPx, top = introOffsetY) {
                            rotate(degrees = rotDeg, pivot = pivot) {
                                scale(scaleX = totalSX, scaleY = totalSY, pivot = pivot) {

                                    // Ease into live gaze without changing the scripted catch.
                                    val live = when {
                                        calm -> 0f
                                        react != LumiStageReaction.Awe || physics.pointerActive -> 1f
                                        else -> smoothstep((t - 3.84f) / 0.89f)
                                    }
                                    val faceDx = physics.faceX * 14f * u * live
                                    val faceDy = lerpF((5f * LumiFlarePose.gaze(t) + pose.faceY) * art.unit,
                                        (physics.faceY * 12.5f - 3.5f) * u, live)
                                    val eyeDx = if (calm) 0f else (physics.eyeX - physics.faceX * 0.40f) * 10f * u
                                    val eyeDy = if (calm) -7.5f * u else ((physics.eyeY - physics.faceY * 0.40f) * 10.5f - 3.0f) * u

                                    art.drawFlareBody(drawContext.canvas.nativeCanvas, pose, physics.clock, calm, faceDy / art.unit, totalSX, totalSY)
                                    translate(left = faceDx, top = appearance.faceOffsetY(faceDy, art.unit)) {
                                        val isHappy = react == LumiStageReaction.Happy || (!useInteractiveMood && pose.joy > 0.5f)
                                        val isSurprised = !useInteractiveMood && pose.wonder > 0.85f
                                        val isHiding = !useInteractiveMood && pose.lids > 0.62f && !isHappy
                                        val isCurious = !useInteractiveMood && pose.wonder in 0.3f..0.85f
                                        val useArt = react == LumiStageReaction.Awe || isHappy
                                        if (!useInteractiveMood) {
                                            art.drawFlareFace(drawContext.canvas.nativeCanvas, pose)
                                        } else if (useArt) {
                                            art.drawFace(drawContext.canvas.nativeCanvas, physics.blinkClose, isHappy)
                                        }

                                        if (!useArt || !art.dotEyes) {
                                            if (isHappy) {
                                                drawPath(happyLeftArc, color = bodyPreset.eyeInk, style = happyStroke)
                                                drawPath(happyRightArc, color = bodyPreset.eyeInk, style = happyStroke)
                                            } else if (isHiding) {
                                                drawPath(hidingLeftEye, color = bodyPreset.eyeInk, style = hidingEyeStroke)
                                                drawPath(hidingRightEye, color = bodyPreset.eyeInk, style = hidingEyeStroke)
                                            } else if (isSurprised) {
                                                val wideR = eyeR * 1.16f
                                                val irisCol = if (bodyPreset.darkBody) Color(0xFF0A0A0F) else bodyPreset.eyeInk
                                                drawPath(surprisedBrowLeft, color = bodyPreset.eyeInk, style = browStroke)
                                                drawPath(surprisedBrowRight, color = bodyPreset.eyeInk, style = browStroke)
                                                drawCircle(irisCol, wideR, leftEyeC)
                                                drawCircle(VeraTokens.LumiBeamCore, 10.0f * u, Offset(leftEyeC.x - 7f * u, leftEyeC.y - 11f * u))
                                                drawCircle(VeraTokens.LumiCatchlight, 4.6f * u, Offset(leftEyeC.x + 9f * u, leftEyeC.y + 9f * u))
                                                drawCircle(irisCol, wideR, rightEyeC)
                                                drawCircle(VeraTokens.LumiBeamCore, 10.0f * u, Offset(rightEyeC.x - 7f * u, rightEyeC.y - 11f * u))
                                                drawCircle(VeraTokens.LumiCatchlight, 4.6f * u, Offset(rightEyeC.x + 9f * u, rightEyeC.y + 9f * u))
                                            } else {
                                                val lidProgress = if (useInteractiveMood) physics.blinkClose else pose.lids
                                                val glisten = useInteractiveMood && react == LumiStageReaction.Sad
                                                val leftMoodClip = if (!useInteractiveMood) null else when (react) {
                                                    LumiStageReaction.Irritated -> angryLeftClip
                                                    LumiStageReaction.Sad -> sadLeftClip
                                                    else -> null
                                                }
                                                val rightMoodClip = if (!useInteractiveMood) null else when (react) {
                                                    LumiStageReaction.Irritated -> angryRightClip
                                                    LumiStageReaction.Sad -> sadRightClip
                                                    else -> null
                                                }
                                                drawLumiModularEye(
                                                    eyeId = appearance.eyeId, body = bodyPreset, center = leftEyeC, radius = eyeR,
                                                    eyeClip = leftEyeClip, moodClip = leftMoodClip, lookX = eyeDx, lookY = eyeDy,
                                                    lidProgress = lidProgress, glisten = glisten, beamAlpha = beamAlpha, u = u,
                                                    lidStrokeW = lidStrokeW, scratch = scratchPath,
                                                )
                                                drawLumiModularEye(
                                                    eyeId = appearance.eyeId, body = bodyPreset, center = rightEyeC, radius = eyeR,
                                                    eyeClip = rightEyeClip, moodClip = rightMoodClip, lookX = eyeDx, lookY = eyeDy,
                                                    lidProgress = lidProgress, glisten = glisten, beamAlpha = beamAlpha, u = u,
                                                    lidStrokeW = lidStrokeW, scratch = scratchPath,
                                                )
                                                if (useInteractiveMood && react == LumiStageReaction.Irritated) {
                                                    drawLine(bodyPreset.eyeInk, Offset(leftEyeC.x - eyeR - 3f * u, leftEyeC.y - 16f * u), Offset(leftEyeC.x + eyeR + 2f * u, leftEyeC.y + 4f * u), strokeWidth = lidStrokeW, cap = StrokeCap.Round)
                                                    drawLine(bodyPreset.eyeInk, Offset(rightEyeC.x - eyeR - 2f * u, rightEyeC.y + 4f * u), Offset(rightEyeC.x + eyeR + 3f * u, rightEyeC.y - 16f * u), strokeWidth = lidStrokeW, cap = StrokeCap.Round)
                                                } else if (useInteractiveMood && react == LumiStageReaction.Sad) {
                                                    drawLine(bodyPreset.eyeInk, Offset(leftEyeC.x - eyeR - 3f * u, leftEyeC.y + 3f * u), Offset(leftEyeC.x + eyeR + 2f * u, leftEyeC.y - 15f * u), strokeWidth = lidStrokeW, cap = StrokeCap.Round)
                                                    drawLine(bodyPreset.eyeInk, Offset(rightEyeC.x - eyeR - 2f * u, rightEyeC.y - 15f * u), Offset(rightEyeC.x + eyeR + 3f * u, rightEyeC.y + 3f * u), strokeWidth = lidStrokeW, cap = StrokeCap.Round)
                                                }
                                            }
                                        }

                                        if (appearance.hasGlasses) {
                                            art.drawGlasses(drawContext.canvas.nativeCanvas)
                                        }

                                        if (!useArt || !art.simpleSmile) {
                                            when {
                                                isCurious -> {
                                                    drawOval(bodyPreset.mouthInk, Offset(mCx - 11f * u, mCy - 7.5f * u), Size(22f * u, 19f * u))
                                                    drawOval(bodyPreset.blush, Offset(mCx - 6f * u, mCy + 2.9f * u), Size(12f * u, 7.2f * u))
                                                }
                                                isHiding -> {
                                                    drawPath(mouthHiding, color = bodyPreset.mouthInk, style = mouthStroke)
                                                }
                                                isSurprised -> {
                                                    drawOval(bodyPreset.mouthInk, Offset(mCx - 14.5f * u, mCy - 14.5f * u), Size(29f * u, 37f * u))
                                                    drawOval(bodyPreset.blush, Offset(mCx - 8.5f * u, mCy + 8.8f * u), Size(17f * u, 10.4f * u))
                                                }
                                                isHappy -> {
                                                    art.drawSmile(drawContext.canvas.nativeCanvas, true)
                                                }
                                                useInteractiveMood && react == LumiStageReaction.Irritated -> {
                                                    drawPath(mouthIrritated, color = bodyPreset.mouthInk, style = mouthStroke)
                                                }
                                                useInteractiveMood && react == LumiStageReaction.Sad -> {
                                                    drawPath(mouthSad, color = bodyPreset.mouthInk, style = mouthStroke)
                                                }
                                                else -> {
                                                    art.drawSmile(drawContext.canvas.nativeCanvas, false)
                                                }
                                            }
                                        }

                                        if (useInteractiveMood && propReact == LumiStageReaction.Sad && propAlpha > 0.02f) {
                                            val re = physics.reactionElapsed
                                            drawTeardrop(scratchPath, leftEyeC.x - 16f * u, leftEyeC.y + eyeR + 5f * u, re, 0f, u, VeraTokens.LumiGloomBlue, propAlpha)
                                            drawTeardrop(scratchPath, rightEyeC.x + 16f * u, rightEyeC.y + eyeR + 5f * u, re, 0.55f, u, VeraTokens.LumiGloomBlue, propAlpha)
                                        }
                                    }

                                    // Settled interactive cartoon props (Happy hearts, Irritated steam/anger mark, Sad gloom lines)
                                    if (useInteractiveMood && propReact != LumiStageReaction.Awe && propAlpha > 0.02f) {
                                        val re = physics.reactionElapsed
                                        when (propReact) {
                                            LumiStageReaction.Happy -> {
                                                drawFloatingHeart(scratchPath, cx - 72f * u, crownY - 16f * u, re, 0f, u, VeraTokens.LumiAngerCoral, propAlpha)
                                                drawFloatingHeart(scratchPath, cx + 68f * u, crownY - 24f * u, re, 0.45f, u, VeraTokens.LumiBeamCore, propAlpha)
                                            }
                                            LumiStageReaction.Irritated -> {
                                                val pulse = 0.88f + 0.16f * sin(physics.clock * 14f)
                                                drawAngerMark(cx + 106f * u, crownY - 22f * u, 12.5f * u * pulse, angerStrokeW, VeraTokens.LumiAngerCoral.copy(alpha = propAlpha))
                                                drawSteamCloud(scratchPath, cx - 90f * u, crownY - 20f * u, re, 0f, -1f, u, VeraTokens.LumiSteam, propAlpha)
                                                drawSteamCloud(scratchPath, cx + 82f * u, crownY - 38f * u, re, 0.38f, 1f, u, VeraTokens.LumiSteam, propAlpha)
                                            }
                                            LumiStageReaction.Sad -> {
                                                val drop = (re % 1.4f) / 1.4f
                                                val gloomAlpha = (0.76f * sin(drop * PI.toFloat()).coerceAtLeast(0.28f)) * propAlpha
                                                val gx = cx + 96f * u
                                                val gy = crownY - 46f * u + drop * 18f * u
                                                for (i in 0 until 3) {
                                                    val lx = gx + i * 11f * u
                                                    val len = (32f - i * 4f) * u
                                                    drawLine(VeraTokens.LumiGloomBlue.copy(alpha = gloomAlpha), Offset(lx, gy), Offset(lx, gy + len), strokeWidth = gloomStrokeW, cap = StrokeCap.Round)
                                                }
                                            }
                                            LumiStageReaction.Awe -> Unit
                                        }
                                    }
                                }
                            }
                        }

                        if (t > LumiFlarePose.REVEAL && replayKeep > 0f) {
                            pose.placeStar(
                                t, cx, apexY, s, art.unit, headwear.liftAt(totalSY),
                                cx + leanXPx, baseY + introOffsetY, totalSX, totalSY, rotDeg,
                            )
                            // The saved halo occupies the resting star's position.
                            val alpha = if (art.halo) replayKeep * (1f - smoothstep((t - 2.72f) / 0.15f)) else replayKeep
                            if (alpha > 0f) translate(pose.starX, pose.starY) {
                                if (pose.flash > 0f) {
                                    drawCircle(revealGlow, 106f * s, Offset.Zero, 0.34f * pose.flash * alpha)
                                }
                                rotate(pose.angle, Offset.Zero) {
                                    scale(pose.radius / pose.stretch, pose.radius * pose.stretch, Offset.Zero) {
                                        val tint = lerp(starStart, starEnd, pose.warmth)
                                        art.drawStarShape(drawContext.canvas.nativeCanvas, tint.toArgb(), alpha)
                                    }
                                }
                            }
                        }
                    }
                },
        )
        }
    }
}

private const val RAD_TO_DEG = (180.0 / PI).toFloat()

private fun DrawScope.drawFlareStar(
    path: Path, cx: Float, cy: Float, r: Float, color: Color, rotDeg: Float, fatness: Float,
) {
    if (r <= 0.5f) return
    val inner = r * fatness
    path.rewind()
    for (i in 0 until 8) {
        val a = (i * PI / 4.0).toFloat()
        val rad = if (i % 2 == 0) r else inner
        val px = cx + cos(a) * rad
        val py = cy + sin(a) * rad
        if (i == 0) path.moveTo(px, py) else path.lineTo(px, py)
    }
    path.close()
    if (rotDeg == 0f) {
        drawPath(path, color = color)
    } else {
        rotate(rotDeg, pivot = Offset(cx, cy)) { drawPath(path, color = color) }
    }
}

private fun DrawScope.drawFlareRoundedSquare(
    cx: Float, cy: Float, size: Float, color: Color, rotDeg: Float,
) {
    if (size <= 1.0f) return
    val h = size * 0.5f
    val r = size * 0.18f
    rotate(rotDeg, pivot = Offset(cx, cy)) {
        drawRoundRect(
            color = color,
            topLeft = Offset(cx - h, cy - h),
            size = Size(size, size),
            cornerRadius = CornerRadius(r, r),
        )
    }
}
private fun DrawScope.drawWhitePetalPath(
    path: Path, lx: FloatArray, ly: FloatArray, rx: FloatArray, ry: FloatArray,
    cx: Float, cy: Float, angleRad: Float, len: Float, thick: Float, sag: Float, color: Color,
) {
    if (len <= 4f || thick <= 1.5f) return
    val hl = len * 0.5f
    val steps = 16
    for (i in 0..steps) {
        val u = i / steps.toFloat()
        val x = lerpF(-hl, hl, u)
        val y = 4f * u * (1f - u) * sag
        val dx = len
        val dy = 4f * (1f - 2f * u) * sag
        val inv = 1f / hypot(dx, dy).coerceAtLeast(0.001f)
        val nx = -dy * inv
        val ny = dx * inv
        val hw = thick * 0.5f * sin(u * PI).toFloat().coerceAtLeast(0f).pow(0.68f)
        lx[i] = x + nx * hw; ly[i] = y + ny * hw
        rx[i] = x - nx * hw; ry[i] = y - ny * hw
    }
    path.rewind()
    path.moveTo(lx[0], ly[0])
    for (i in 1..steps) path.lineTo(lx[i], ly[i])
    for (i in steps downTo 0) path.lineTo(rx[i], ry[i])
    path.close()
    translate(left = cx, top = cy) {
        rotate(angleRad * RAD_TO_DEG, pivot = Offset.Zero) {
            drawPath(path, color = color)
        }
    }
}

private fun DrawScope.drawTaperedBladePath(
    path: Path, lx: FloatArray, ly: FloatArray, rx: FloatArray, ry: FloatArray,
    cx: Float, cy: Float, angleRad: Float, len: Float, thick: Float, sag: Float, color: Color,
) {
    if (len <= 4f || thick <= 1.8f) return
    val hl = len * 0.5f
    val steps = 16
    for (i in 0..steps) {
        val u = i / steps.toFloat()
        val x = lerpF(-hl, hl, u)
        val y = 4f * u * (1f - u) * sag
        val dx = len
        val dy = 4f * (1f - 2f * u) * sag
        val inv = 1f / hypot(dx, dy).coerceAtLeast(0.001f)
        val nx = -dy * inv
        val ny = dx * inv
        val prof = if (u < 0.72f) {
            (u / 0.72f).pow(0.64f)
        } else {
            val capU = (u - 0.72f) / 0.28f
            sqrt((1f - capU * capU).coerceAtLeast(0f))
        }
        val hw = thick * 0.5f * prof
        lx[i] = x + nx * hw; ly[i] = y + ny * hw
        rx[i] = x - nx * hw; ry[i] = y - ny * hw
    }
    path.rewind()
    path.moveTo(lx[0], ly[0])
    for (i in 1..steps) path.lineTo(lx[i], ly[i])
    for (i in steps downTo 0) path.lineTo(rx[i], ry[i])
    path.close()
    translate(left = cx, top = cy) {
        rotate(angleRad * RAD_TO_DEG, pivot = Offset.Zero) {
            drawPath(path, color = color)
        }
    }
}

/** Smooth curved capsule with true 16-segment semicircular arcs at both ends (zero jagged corners). */
private fun DrawScope.drawSmoothCapsulePath(
    path: Path, lx: FloatArray, ly: FloatArray, rx: FloatArray, ry: FloatArray,
    x0: Float, y0: Float, x1: Float, y1: Float, sag: Float, maxThick: Float, color: Color,
) {
    val dx = x1 - x0
    val dy = y1 - y0
    val len = hypot(dx, dy)
    if (len < 8f || maxThick < 2f) return
    val px = -dy / len
    val py = dx / len
    val rStart = minOf(maxThick * 0.25f, len * 0.16f)
    val rEnd = minOf(maxThick * 0.50f, len * 0.28f)
    val u0 = rStart / len
    val u1 = 1f - rEnd / len
    val steps = 32
    val capSteps = 12

    for (i in 0..steps) {
        val t = i / steps.toFloat()
        val u = lerpF(u0, u1, t)
        val bx = lerpF(x0, x1, u) + px * (4f * u * (1f - u) * sag)
        val by = lerpF(y0, y1, u) + py * (4f * u * (1f - u) * sag)
        val tx = dx + px * (4f * (1f - 2f * u) * sag)
        val ty = dy + py * (4f * (1f - 2f * u) * sag)
        val inv = 1f / hypot(tx, ty).coerceAtLeast(0.001f)
        val nx = -ty * inv
        val ny = tx * inv
        val hw = lerpF(rStart, rEnd, t.pow(0.72f))
        lx[i] = bx + nx * hw; ly[i] = by + ny * hw
        rx[i] = bx - nx * hw; ry[i] = by - ny * hw
    }

    path.rewind()
    path.moveTo(lx[0], ly[0])
    for (i in 1..steps) path.lineTo(lx[i], ly[i])

    // Semicircular arc at leading end (u = u1)
    run {
        val bx = lerpF(x0, x1, u1) + px * (4f * u1 * (1f - u1) * sag)
        val by = lerpF(y0, y1, u1) + py * (4f * u1 * (1f - u1) * sag)
        val tx0 = dx + px * (4f * (1f - 2f * u1) * sag)
        val ty0 = dy + py * (4f * (1f - 2f * u1) * sag)
        val inv = 1f / hypot(tx0, ty0).coerceAtLeast(0.001f)
        val tx = tx0 * inv; val ty = ty0 * inv; val nx = -ty; val ny = tx
        for (i in 1 until capSteps) {
            val th = (i / capSteps.toFloat()) * PI.toFloat()
            val cn = cos(th); val ct = sin(th)
            path.lineTo(bx + (nx * cn + tx * ct) * rEnd, by + (ny * cn + ty * ct) * rEnd)
        }
    }

    for (i in steps downTo 0) path.lineTo(rx[i], ry[i])

    // Semicircular arc at trailing end (u = u0)
    run {
        val bx = lerpF(x0, x1, u0) + px * (4f * u0 * (1f - u0) * sag)
        val by = lerpF(y0, y1, u0) + py * (4f * u0 * (1f - u0) * sag)
        val tx0 = dx + px * (4f * (1f - 2f * u0) * sag)
        val ty0 = dy + py * (4f * (1f - 2f * u0) * sag)
        val inv = 1f / hypot(tx0, ty0).coerceAtLeast(0.001f)
        val tx = tx0 * inv; val ty = ty0 * inv; val nx = -ty; val ny = tx
        for (i in 1 until capSteps) {
            val th = (i / capSteps.toFloat()) * PI.toFloat()
            val cn = -cos(th); val ct = -sin(th)
            path.lineTo(bx + (nx * cn + tx * ct) * rStart, by + (ny * cn + ty * ct) * rStart)
        }
    }

    path.close()
    drawPath(path, color = color)
}
