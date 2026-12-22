package com.notdxbi.dxbi.tv.phone.ui.detail

import android.content.Context
import android.graphics.Bitmap
import androidx.compose.animation.Animatable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.node.CompositionLocalConsumerModifierNode
import androidx.compose.ui.node.DrawModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.currentValueOf
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.platform.LocalContext
import coil3.SingletonImageLoader
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import coil3.request.allowHardware
import coil3.toBitmap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens

/** Dual ambient color pair extracted from a title's hero artwork (primary upper hue + secondary lower wash). */
@Immutable
data class VeraDetailPalette(val top: Color, val bottom: Color)

internal object VeraDetailBlur {
    private const val MAX = 64
    private val cache = object : LinkedHashMap<String, VeraDetailPalette>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, VeraDetailPalette>?): Boolean = size > MAX
    }
    private val extractScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val inflight = java.util.concurrent.ConcurrentHashMap<String, Deferred<VeraDetailPalette?>>()

    operator fun get(url: String?): VeraDetailPalette? = url?.let { synchronized(cache) { cache[it] } }

    suspend fun extract(context: Context, url: String?): VeraDetailPalette? {
        if (url.isNullOrBlank()) return null
        get(url)?.let { return it }
        val app = context.applicationContext ?: context
        // Create LAZY deferred outside the map so invokeOnCompletion can never run inside ConcurrentHashMap.computeIfAbsent.
        val candidate = extractScope.async(start = CoroutineStart.LAZY) {
            val pal = runCatching {
                val loader = SingletonImageLoader.get(app)
                val req = ImageRequest.Builder(app)
                    .data(url)
                    .size(72)
                    .allowHardware(false)
                    .memoryCachePolicy(CachePolicy.DISABLED)
                    .build()
                loader.execute(req).image?.toBitmap()
            }.getOrNull()?.let(::fromBitmap)
            if (pal != null) synchronized(cache) { cache[url] = pal }
            pal
        }
        val existing = inflight.putIfAbsent(url, candidate)
        if (existing != null) {
            candidate.cancel()
            return existing.await()
        }
        candidate.invokeOnCompletion { inflight.remove(url, candidate) }
        candidate.start()
        return candidate.await()
    }

    internal fun fromBitmap(b: Bitmap): VeraDetailPalette? {
        val w = b.width
        val h = b.height
        if (w <= 0 || h <= 0) return null
        val px = IntArray(w * h)
        b.getPixels(px, 0, w, 0, 0, w, h)
        val weight = FloatArray(24)
        val sumH = FloatArray(24)
        val sumS = FloatArray(24)
        val sumV = FloatArray(24)
        var counted = 0
        val hsv = FloatArray(3)
        for (p in px) {
            if ((p ushr 24) < 128) continue
            android.graphics.Color.colorToHSV(p, hsv)
            val s = hsv[1]
            val v = hsv[2]
            if (v < 0.08f) continue
            counted++
            if (s < 0.08f) continue
            val k = (hsv[0] / 15f).toInt().coerceIn(0, 23)
            val vivid = s * v
            weight[k] += vivid
            sumH[k] += hsv[0] * vivid
            sumS[k] += s * vivid
            sumV[k] += v * vivid
        }
        if (counted == 0) return null

        fun pickBucket(exclude: Int): Int {
            var best = -1
            var bestW = -1f
            for (k in 0 until 24) {
                if (exclude >= 0) {
                    val dist = minOf(kotlin.math.abs(k - exclude), 24 - kotlin.math.abs(k - exclude))
                    if (dist < 4) continue // at least 60 degrees away for a true secondary accent
                }
                val around = weight[(k + 23) % 24] + weight[k] + weight[(k + 1) % 24]
                if (around > bestW) {
                    bestW = around
                    best = k
                }
            }
            return if (bestW > counted * 0.006f) best else -1
        }

        fun colorFrom(bucket: Int, valueMax: Float, satScale: Float): Color {
            val total = weight[bucket]
            val h = if (total > 0f) sumH[bucket] / total else bucket * 15f + 7.5f
            var s = 0f
            var v = 0f
            var all = 0f
            for (k in intArrayOf((bucket + 23) % 24, bucket, (bucket + 1) % 24)) {
                s += sumS[k]; v += sumV[k]; all += weight[k]
            }
            if (all > 0f) { s /= all; v /= all }
            return VeraLook.gradeCinemaShadow(
                hue = h,
                sat = s,
                value = 0.14f + 0.22f * v,
                satMin = 0.26f,
                satMax = 0.66f,
                valueMin = 0.16f,
                valueMax = valueMax,
                satScale = satScale,
            )
        }

        val primaryIdx = pickBucket(-1)
        val top = if (primaryIdx >= 0) colorFrom(primaryIdx, valueMax = 0.34f, satScale = 0.92f)
        else VeraTokens.Placeholder

        val secondaryIdx = if (primaryIdx >= 0) pickBucket(primaryIdx) else -1
        val bottom = if (secondaryIdx >= 0) {
            colorFrom(secondaryIdx, valueMax = 0.24f, satScale = 0.78f)
        } else {
            // Subtle cool/warm deeper shift when the poster is monochromatic
            val baseHsv = FloatArray(3)
            android.graphics.Color.colorToHSV(
                android.graphics.Color.argb(255, (top.red * 255).toInt(), (top.green * 255).toInt(), (top.blue * 255).toInt()),
                baseHsv,
            )
            baseHsv[0] = (baseHsv[0] + 22f) % 360f
            baseHsv[1] = (baseHsv[1] * 0.75f).coerceIn(0.16f, 0.45f)
            baseHsv[2] = (baseHsv[2] * 0.62f).coerceIn(0.08f, 0.19f)
            Color(android.graphics.Color.HSVToColor(baseHsv))
        }
        return VeraDetailPalette(top, bottom)
    }
}

/**
 * Dual blurred ambient backdrop behind the detail page.
 * Respects active VeraLook theme (uses theme ground when a non-Vera Stremio theme is active,
 * and smoothly animated dual ambient wash over Cinema Obsidian on Vera's default theme).
 * Animates top & bottom blooms strictly in the draw phase via ModifierNodeElement (zero recompositions)
 * and snaps immediately under VeraCalm.
 */
internal fun Modifier.veraDetailBackdrop(palette: VeraDetailPalette?): Modifier {
    val theme = VeraLook.theme.value
    if (theme != VeraLook.VERA) return this.then(VeraLook.ground(poster = false))
    return this.then(VeraDetailBackdropElement(palette))
}

private data class VeraDetailBackdropElement(
    val palette: VeraDetailPalette?,
) : ModifierNodeElement<VeraDetailBackdropNode>() {
    override fun create() = VeraDetailBackdropNode(palette)
    override fun update(node: VeraDetailBackdropNode) {
        node.updatePalette(palette)
    }
    override fun InspectorInfo.inspectableProperties() {
        name = "veraDetailBackdrop"
        properties["hasPalette"] = palette != null
    }
}

private class VeraDetailBackdropNode(
    private var target: VeraDetailPalette?,
) : Modifier.Node(), DrawModifierNode, CompositionLocalConsumerModifierNode {
    private val topAnim = Animatable(target?.top ?: Color.Transparent)
    private val bottomAnim = Animatable(target?.bottom ?: Color.Transparent)
    private var animJob: Job? = null
    private var lastTopColor = Color.Unspecified
    private var lastTopSize = Size.Unspecified
    private var cachedTopBrush: Brush? = null
    private var lastBottomColor = Color.Unspecified
    private var lastBottomSize = Size.Unspecified
    private var cachedBottomBrush: Brush? = null

    override fun onAttach() {
        val p = target ?: return
        if (topAnim.value != p.top || bottomAnim.value != p.bottom) animateTo(p)
    }

    fun updatePalette(next: VeraDetailPalette?) {
        if (next == target) return
        target = next
        if (isAttached) animateTo(next)
    }

    private fun animateTo(next: VeraDetailPalette?) {
        val goalTop = next?.top ?: Color.Transparent
        val goalBottom = next?.bottom ?: Color.Transparent
        val calm = VeraCalm.isOn(currentValueOf(LocalContext))
        animJob?.cancel()
        animJob = coroutineScope.launch {
            if (calm) {
                topAnim.snapTo(goalTop)
                bottomAnim.snapTo(goalBottom)
            } else {
                launch { topAnim.animateTo(goalTop, VeraMotion.cinemaGradeSpec) }
                launch { bottomAnim.animateTo(goalBottom, VeraMotion.cinemaGradeSpec) }
            }
        }
    }

    override fun ContentDrawScope.draw() {
        drawRect(VeraTokens.ObsidianGround)
        val top = topAnim.value
        val bottom = bottomAnim.value
        if (top.alpha > 0.005f) {
            val cached = cachedTopBrush
            val brush = if (cached != null && top == lastTopColor && size == lastTopSize) cached
            else Brush.radialGradient(
                0f to top.copy(alpha = 0.76f * top.alpha),
                0.50f to top.copy(alpha = 0.30f * top.alpha),
                0.82f to top.copy(alpha = 0.08f * top.alpha),
                1f to Color.Transparent,
                center = Offset(size.width * 0.5f, size.height * 0.18f),
                radius = maxOf(size.width * 1.15f, size.height * 0.58f),
            ).also {
                cachedTopBrush = it
                lastTopColor = top
                lastTopSize = size
            }
            drawRect(brush = brush)
        }
        if (bottom.alpha > 0.005f) {
            val cached = cachedBottomBrush
            val brush = if (cached != null && bottom == lastBottomColor && size == lastBottomSize) cached
            else Brush.radialGradient(
                0f to bottom.copy(alpha = 0.54f * bottom.alpha),
                0.56f to bottom.copy(alpha = 0.18f * bottom.alpha),
                0.85f to bottom.copy(alpha = 0.04f * bottom.alpha),
                1f to Color.Transparent,
                center = Offset(size.width * 0.82f, size.height * 0.62f),
                radius = maxOf(size.width * 1.0f, size.height * 0.55f),
            ).also {
                cachedBottomBrush = it
                lastBottomColor = bottom
                lastBottomSize = size
            }
            drawRect(brush = brush)
        }
        drawContent()
    }

    override fun onDetach() {
        animJob?.cancel()
    }
}

private val VeraHeroBottomMaskBrush: Brush = Brush.verticalGradient(
    0f to Color.Black,
    0.48f to Color.Black,
    0.76f to Color.Black.copy(alpha = 0.52f),
    0.92f to Color.Black.copy(alpha = 0.12f),
    1f to Color.Transparent,
)

/**
 * Stationary bottom-edge alpha dissolve mask for the detail hero box.
 * Applying the mask on the stationary outer container (instead of the parallax-translated image)
 * guarantees the image never produces a hard straight horizontal cut line while scrolling.
 */
internal fun Modifier.veraHeroBottomMask(): Modifier = this
    .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
    .drawWithContent {
        drawContent()
        drawRect(
            brush = VeraHeroBottomMaskBrush,
            blendMode = BlendMode.DstIn,
        )
    }
