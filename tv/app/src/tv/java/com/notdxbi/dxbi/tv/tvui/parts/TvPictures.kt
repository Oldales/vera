package com.notdxbi.dxbi.tv.tvui.parts

import android.content.Context
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import coil3.SingletonImageLoader
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.request.allowRgb565
import coil3.size.Precision
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.veraGridPoster
import com.notdxbi.dxbi.tv.phone.ui.veraPosterPlaceholder
import com.notdxbi.dxbi.tv.phone.ui.veraTmdbPosterSize
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.tvWeak

/** A picture's request; it's decoded at the size it's shown (or [width] x [height] pixels), in half the memory on a weak TV. */
internal fun tvPicture(context: Context, url: String?, width: Int = 0, height: Int = 0): ImageRequest =
    ImageRequest.Builder(context).data(url).allowRgb565(tvWeak(context)).apply { if (width > 0) size(width, height).precision(Precision.INEXACT) }.build()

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
