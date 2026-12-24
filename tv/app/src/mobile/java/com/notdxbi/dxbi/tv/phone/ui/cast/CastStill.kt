package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import coil3.compose.LocalPlatformContext
import coil3.request.ImageRequest
import coil3.size.Precision
import coil3.size.Scale
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.playback.CastUiState
import kotlinx.coroutines.delay

/** The picture's fade into the ground, from under its middle to well above its bottom edge */
private val STILL_FADE = listOf(
    .30f to 0f, .37f to .03f, .44f to .10f, .51f to .22f, .57f to .38f, .63f to .56f, .69f to .74f, .74f to .88f, .78f to .96f, .81f to .995f, .84f to 1f, 1f to 1f,
)

/** A picture is asked for in one size, large enough for the screen on any side, so the bar's, the screen's and the one between them are the same one */
@Composable
private fun rememberCastPicture(url: String): ImageRequest {
    val context = LocalPlatformContext.current
    val c = LocalConfiguration.current
    val wide = with(LocalDensity.current) { minOf(c.screenWidthDp, c.screenHeightDp).dp.roundToPx() }
    return remember(url, wide) { ImageRequest.Builder(context).data(url).size(wide, wide * 5 / 4).scale(Scale.FILL).precision(Precision.INEXACT).build() }
}

/** The picture of what plays, from its top edge down. The next video's fades in over it. */
@Composable
internal fun CastArt(url: String?, modifier: Modifier = Modifier, dim: Float = 0f) {
    val calm = VeraCalm.current()
    Crossfade(url, modifier.background(VeraTokens.Placeholder), if (calm) tween(0) else tween(VeraMotion.Dur.Move, easing = VeraMotion.Standard), label = "still") { art ->
        if (art != null) AsyncImage(
            model = rememberCastPicture(art), contentDescription = null, contentScale = ContentScale.Crop, alignment = Alignment.TopCenter,
            filterQuality = FilterQuality.Medium,
            colorFilter = if (dim > 0f) ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(1f - .25f * dim) }) else null,
            modifier = Modifier.fillMaxSize(),
        )
    }
}

/**
 * The picture gone at its bottom and a little at its sides: the ground itself shows there, whatever the theme draws it as.
 * [strength]: 0 is the whole picture.
 */
internal fun Modifier.castStillFade(strength: () -> Float = { 1f }): Modifier = graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithCache {
    fun gone(a: Float) = Color.Black.copy(alpha = a)
    val down = Brush.verticalGradient(*STILL_FADE.map { (at, a) -> at to gone(a) }.toTypedArray())
    val sides = Brush.horizontalGradient(0f to gone(.42f), .09f to gone(0f), .91f to gone(0f), 1f to gone(.42f))
    val mask = Brush.verticalGradient(.42f to Color.Transparent, .76f to Color.Black)
    val layer = Paint().apply { blendMode = BlendMode.DstOut }
    onDrawWithContent {
        val a = strength()
        // (its last row of pixels, where nothing of it is seen anyway: it escaped the fade, a thin line under a bright picture)
        clipRect(bottom = size.height - a * 1.dp.toPx()) { this@onDrawWithContent.drawContent() }
        drawRect(down, alpha = a, blendMode = BlendMode.DstOut)
        layer.alpha = a
        drawIntoCanvas { it.saveLayer(Rect(Offset.Zero, size), layer) }
        drawRect(sides)
        drawRect(mask, blendMode = BlendMode.DstIn)
        drawIntoCanvas { it.restore() }
    }
}

/**
 * The picture of what plays with its title at the bottom, and over it what the cast is waiting for or what went wrong.
 * [artHidden]: it is on its way to or from the bar over the tabs, which draws it.
 */
@Composable
internal fun CastStill(
    s: CastUiState, sizes: CastSizes, offer: CastSkipOffer?, modifier: Modifier, artHidden: () -> Boolean,
    onAsk: (CastAsk) -> Unit, onOffer: (CastSkipOffer) -> Unit, onRetrySubtitles: () -> Unit,
) {
    val words = CastRules.words(s)
    val dim by rememberCastFade(words != null)
    Box(modifier.clip(RoundedCornerShape(topStart = VeraRadius.Hero, topEnd = VeraRadius.Hero))) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = if (artHidden()) 0f else 1f }.castStillFade()) {
            CastArt(s.title?.art, Modifier.fillMaxSize().graphicsLayer { alpha = 1f - .66f * dim }, dim)
        }
        CastStillWords(s, sizes, onRetrySubtitles)
        CastOverlay(words, onAsk)
        CastSkipPill(offer, onOffer)
    }
}

/** [size] in the viewer's text size, but no larger than [most]: a long title at twice the size would leave no picture */
private fun Density.capped(size: Float, most: Dp) = if (size.sp.toPx() > most.toPx()) most.toSp() else size.sp

@Composable
private fun BoxScope.CastStillWords(s: CastUiState, sizes: CastSizes, onRetrySubtitles: () -> Unit) {
    Column(
        Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(start = VeraSpace.md, end = VeraSpace.md, bottom = sizes.wordsBottom),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val large = LocalDensity.current.capped(sizes.title, 38.dp)
        Text(
            CastRules.title(s), Modifier.semantics { heading() }, color = VeraTokens.TextPrimary,
            style = castHeading(sizes.title, line = if (sizes.roomy) 1.08f else 1.14f, tight = -.02f).copy(fontSize = large),
            textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
        val under = CastRules.under(s)
        if (under.isNotEmpty()) Text(
            under, Modifier.padding(top = sizes.lineGap), color = VeraTokens.TextSecondary, style = castStyle(sizes.line, FontWeight.Medium, line = if (sizes.roomy) 1.18f else 1.3f),
            textAlign = TextAlign.Center, maxLines = if (sizes.roomy) 2 else 1, overflow = TextOverflow.Ellipsis,
        )
        CastStatusLine(CastRules.line(s), onRetrySubtitles)
    }
}

@Composable
private fun CastStatusLine(line: CastLine?, onRetry: () -> Unit) {
    var shown by remember { mutableStateOf(line.takeIf { CastRules.lineWaitMs(it) == 0L }) }
    LaunchedEffect(line) {
        delay(CastRules.lineWaitMs(line))
        shown = line
    }
    val it = shown ?: return
    val ink = if (it.warns) VeraTokens.BrandAmberSoft else VeraTokens.TextSecondary
    Row(
        Modifier.padding(top = VeraSpace.sm).heightIn(min = 20.dp).semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        if (it.turns) VeraCinemaArc(Modifier.clearAndSetSemantics {}, size = 14.dp, strokeWidth = 2.dp, trackColor = VeraTokens.BorderSubtle)
        else Icon(if (it.warns) VeraUiIcons.ErrorOutline else VeraUiIcons.Info, null, Modifier.size(16.dp), tint = ink)
        Text(it.words, color = ink, style = castStyle(12.5f, FontWeight.Medium, line = 1.25f))
        if (it == CastLine.SUBTITLES_FAILED) CastTextButton("Retry", Modifier.castTall(20.dp), label = "Retry the subtitles", onClick = onRetry)
    }
}

@Composable
private fun BoxScope.CastOverlay(words: CastWords?, onAsk: (CastAsk) -> Unit) {
    // (what it said stays while it fades)
    val last = remember { arrayOf(words) }
    val fade = rememberCastFade(words != null)
    SideEffect { if (words != null) last[0] = words }
    val said = words ?: last[0]
    if (said == null || (words == null && fade.value == 0f)) return
    Column(
        Modifier.align(Alignment.TopCenter).fillMaxSize().padding(start = VeraSpace.xxl, end = VeraSpace.xxl, bottom = 80.dp).graphicsLayer { alpha = fade.value }
            .then(if (words == null) Modifier.clearAndSetSemantics {} else Modifier.semantics { liveRegion = LiveRegionMode.Polite }),
        verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterVertically), horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (said.failed) Icon(VeraUiIcons.ErrorOutline, null, Modifier.size(28.dp), tint = VeraTokens.DestructiveSoft)
        else VeraCinemaArc(size = 30.dp, strokeWidth = 2.5.dp, trackColor = VeraTokens.BorderSubtle)
        Text(said.title, color = VeraTokens.TextPrimary, style = castHeading(18f, FontWeight.SemiBold), textAlign = TextAlign.Center)
        if (said.sub.isNotEmpty()) Text(
            said.sub, Modifier.widthIn(max = 260.dp), color = VeraTokens.TextSecondary, style = castStyle(13f, line = 1.4f), textAlign = TextAlign.Center,
        )
        if (said.asks.isNotEmpty()) Column(
            Modifier.padding(top = if (said.failed) 6.dp else 0.dp).widthIn(max = 236.dp),
            verticalArrangement = Arrangement.spacedBy(VeraSpace.sm), horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            said.asks.forEach { ask ->
                val tap = { if (words != null) onAsk(ask) }
                when (ask) {
                    CastAsk.CANCEL_START, CastAsk.CANCEL_LOOKING -> CastTonalPill("Cancel", onClick = tap)
                    CastAsk.RETRY -> CastPrimaryPill("Try again", VeraUiIcons.Refresh, onClick = tap)
                    CastAsk.SWITCH_STREAM -> CastTonalPill("Switch stream", onClick = tap)
                }
            }
        }
    }
}

@Composable
private fun BoxScope.CastSkipPill(offer: CastSkipOffer?, onOffer: (CastSkipOffer) -> Unit) {
    val calm = VeraCalm.current()
    val last = remember { arrayOf(offer) }
    val fade = rememberCastFade(offer != null)
    SideEffect { if (offer != null) last[0] = offer }
    val said = offer ?: last[0]
    if (said == null || (offer == null && fade.value == 0f)) return
    val touch = rememberCastTouch()
    Row(
        Modifier.align(Alignment.BottomEnd).padding(end = VeraSpace.md, bottom = 84.dp)
            .graphicsLayer { alpha = fade.value; if (!calm) translationX = (1f - fade.value) * 10.dp.toPx() }
            .heightIn(min = VeraSize.touch).castTap(touch, null, enabled = offer != null, scale = .95f) { onOffer(said) }
            .then(if (offer == null) Modifier.clearAndSetSemantics {} else Modifier)
            .castRing(touch, insetY = 3.dp).castGlass(touch, 3.dp).padding(horizontal = VeraSpace.lg, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        val ink = touch.mix(VeraTokens.TextPrimary, VeraTokens.TextSecondary)
        Icon(VeraUiIcons.SkipNext, null, Modifier.size(18.dp), tint = ink)
        Text(said.words, color = ink, style = castStyle(13.5f, FontWeight.SemiBold), maxLines = 1)
    }
}

/** The app's glass, lit from above and lifted a little */
private fun Modifier.castGlass(touch: CastTouch, inset: Dp): Modifier = padding(vertical = inset)
    .shadow(10.dp, VeraRadius.Pill)
    .drawWithCache {
        val rim = Brush.verticalGradient(0f to VeraTokens.BarRimTop, .3f to Color.Transparent)
        val r = CornerRadius(size.height / 2)
        val w = 1.dp.toPx()
        onDrawBehind {
            drawRoundRect(touch.mix(VeraTokens.CinemaGlass, Color(0xEB22222A)), cornerRadius = r)
            drawRoundRect(rim, Offset(w / 2, w / 2), Size(size.width - w, size.height - w), r, style = Stroke(w))
        }
    }
