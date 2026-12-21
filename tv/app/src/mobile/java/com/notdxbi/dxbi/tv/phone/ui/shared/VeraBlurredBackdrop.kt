package com.notdxbi.dxbi.tv.phone.ui.shared

import android.graphics.Bitmap
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import coil3.request.allowHardware
import coil3.size.Scale
import coil3.toBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The last backdrop made, so reopening the picker shows it at once. */
private object BlurredBackdropCache {
    var key: String? = null
    var image: ImageBitmap? = null
}

/**
 * [model] (a picture address or file) blurred strongly behind a screen with [VeraBackdropBlur]: one-time CPU
 * work off the main thread, drawn as an opaque picture at the screen's size (pixel for pixel, so its
 * dither survives). [dim] and [shade] darken it as an alpha over black and a scrim would.
 * Fades in over [fadeMs] once ready (0 to show it at once).
 */
@Composable
fun VeraBlurredBackdrop(
    model: Any,
    dim: Float,
    shade: (Float) -> Float,
    fadeMs: Int,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var size by remember { mutableStateOf(IntSize.Zero) }
    // full size: the random rounding only breaks the dark gradient's bands if nothing scales it afterwards
    val outW = size.width.coerceAtMost(1440)
    val outH = if (size.width > 0) (size.height.toLong() * outW / size.width).toInt() else 0
    val key = "$model|$outW x $outH|$dim"
    var image by remember { mutableStateOf(BlurredBackdropCache.image.takeIf { BlurredBackdropCache.key == key }) }
    LaunchedEffect(key) {
        if (outW <= 0 || outH <= 0) return@LaunchedEffect
        if (BlurredBackdropCache.key == key) { image = BlurredBackdropCache.image; return@LaunchedEffect }
        val made = withContext(Dispatchers.Default) {
            val req = ImageRequest.Builder(context).data(model).size(160, 360).scale(Scale.FILL).allowHardware(false).build()
            val src: Bitmap = SingletonImageLoader.get(context).execute(req).image?.toBitmap() ?: return@withContext null
            val sw = src.width
            val sh = src.height
            if (sw <= 0 || sh <= 0) return@withContext null
            val px = IntArray(sw * sh)
            src.getPixels(px, 0, sw, 0, 0, sw, sh)
            val out = VeraBackdropBlur.blur(px, sw, sh, outW, outH, dim = dim, shade = shade)
            Bitmap.createBitmap(out, outW, outH, Bitmap.Config.ARGB_8888).asImageBitmap()
        } ?: return@LaunchedEffect
        BlurredBackdropCache.key = key
        BlurredBackdropCache.image = made
        image = made
    }
    val shown = image
    val alpha by animateFloatAsState(if (shown != null) 1f else 0f, tween(fadeMs, easing = VeraMotion.EaseOut), label = "backdropIn")
    Canvas(modifier.fillMaxSize().onSizeChanged { size = it }) {
        val img = shown ?: return@Canvas
        drawImage(
            img,
            srcOffset = IntOffset.Zero,
            srcSize = IntSize(img.width, img.height),
            dstSize = IntSize(this.size.width.toInt(), this.size.height.toInt()),
            alpha = alpha,
            filterQuality = FilterQuality.Low,
        )
    }
}
