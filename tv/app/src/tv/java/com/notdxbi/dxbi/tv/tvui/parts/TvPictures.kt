package com.notdxbi.dxbi.tv.tvui.parts

import android.content.Context
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import coil3.SingletonImageLoader
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.request.allowRgb565
import coil3.size.Precision
import coil3.size.Scale
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.home.VeraLogoPick
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.veraGridPoster
import com.notdxbi.dxbi.tv.phone.ui.veraPosterPlaceholder
import com.notdxbi.dxbi.tv.phone.ui.veraTmdbPosterSize
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.tvWeak
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull

/**
 * A picture's request; it's decoded at the size it's shown (or [width] x [height] pixels), in half the memory on a weak TV.
 * Filling that size, as TvPicture draws it: a picture loaded early (tvReady) is then the one drawn, not loaded again.
 */
internal fun tvPicture(context: Context, url: String?, width: Int = 0, height: Int = 0): ImageRequest =
    ImageRequest.Builder(context).data(url).allowRgb565(tvWeak(context)).apply { if (width > 0) size(width, height).precision(Precision.INEXACT).scale(Scale.FILL) }.build()

/**
 * A title's poster in the size a card [width] wide needs: the sources' big ones are slow to fetch and unpack. None when
 * it's only an addon's "no poster" picture: the card then says the title's name.
 */
@Composable
internal fun tvPosterArt(title: Title, width: Dp): String? {
    val pixels = with(LocalDensity.current) { width.toPx() }
    return remember(title.art, pixels) { veraGridPoster(title.art, veraTmdbPosterSize(pixels))?.takeUnless(veraPosterPlaceholder::containsMatchIn) }
}

/** Loads a picture before it's shown, true once it's decoded. */
internal suspend fun tvReady(context: Context, url: String, width: Int, height: Int): Boolean =
    SingletonImageLoader.get(context).execute(tvPicture(context, url, width, height)).image != null

/** A picture, filling its place. Nothing while it loads or when it can't: what's behind it shows. */
@Composable
internal fun TvPicture(url: String?, modifier: Modifier = Modifier.fillMaxSize(), align: Alignment = Alignment.Center, width: Int = 0, height: Int = 0) {
    if (url == null) return
    val context = LocalContext.current
    val request = remember(url, width, height) { tvPicture(context, url, width, height) }
    AsyncImage(request, contentDescription = null, modifier, contentScale = ContentScale.Crop, alignment = align)
}

/** A title's logo at the bottom left of its room, or its name when there is none, or it won't load. */
@Composable
internal fun TvLogo(title: Title, size: Int, modifier: Modifier = Modifier, logo: String? = title.logo) {
    var failed by remember(logo) { mutableStateOf(false) }
    Box(modifier, contentAlignment = Alignment.BottomStart) {
        if (logo == null || failed) TvText(title.name, TvType.heading(size), maxLines = 2)
        else AsyncImage(logo, contentDescription = title.name, Modifier.fillMaxSize(), contentScale = ContentScale.Fit, alignment = Alignment.BottomStart, onError = { failed = true })
    }
}

/** A title's wide picture: its backdrop, never its poster standing in for one (a poster cut wide isn't one). */
internal fun tvWide(title: Title): String? = title.backdrop?.takeIf { it != title.poster }

/**
 * A title's logo over the dark at the bottom of a wide picture ([picture]), as the phone's billboard chooses it
 * (VeraLogoPick): one that can't be read on it gives way to a lighter one of the title's, gets a soft shade, or to its
 * name. Unseen for a moment while that is chosen, so it doesn't change under the viewer's eyes.
 */
@Composable
internal fun TvReadableLogo(title: Title, picture: String?, size: Int, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    var pick by remember(title.type, title.id, title.logo, picture) { mutableStateOf(VeraLogoPick.known(context, title, picture, true)) }
    var held by remember(title.type, title.id, title.logo, picture) { mutableStateOf(pick == null && title.logo != null) }
    LaunchedEffect(title.type, title.id, title.logo, picture) {
        try {
            if (pick == null && title.logo != null) coroutineScope {
                val choosing = async { VeraLogoPick.choose(context, title, picture, TvColour.Ground, wide = true) }
                withTimeoutOrNull(LOGO_HOLD_MS) { choosing.await() }?.let { pick = it }
                held = false
                pick = choosing.await()
            }
        } finally {
            held = false
        }
    }
    val shown = animateFloatAsState(if (held) 0f else 1f, tween(if (VeraCalm.current()) 0 else 200, easing = VeraMotion.EaseOut), label = "tvLogo")
    val now = pick
    Box(modifier.graphicsLayer { alpha = shown.value }) {
        if (now?.shade == true) Box(Modifier.matchParentSize().background(Shade))
        TvLogo(title, size, Modifier.fillMaxSize(), logo = if (now == null) title.logo else now.logo)
    }
}

private const val LOGO_HOLD_MS = 1_200L
private val Shade = Brush.radialGradient(listOf(Color.Black.copy(alpha = .6f), Color.Transparent))
