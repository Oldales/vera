package com.notdxbi.dxbi.tv.phone.ui.home

import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import android.graphics.Bitmap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.toBitmap
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.net.VeraNet
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.async
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.animation.core.animateFloatAsState
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import com.notdxbi.dxbi.tv.phone.ui.TitleArt
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion

/**
 * The billboard's title, readable on its art (REV 44, the UX audit: The Odyssey's slate-blue logo was 2.2:1 on its
 * blue art). The addon's logo is measured against the part of the picture it sits on, under the card's gradient;
 * under 3:1, the title's other logos on TMDB are tried (another language, a white one beside a coloured one;
 * vera/search.js, logos) and the one that reads best is used. When none reaches 3:1, a light logo gets a soft dark
 * shade behind it and a dark one gives way to the title written in white. Decided once per title while the app runs.
 */
internal object VeraLogoPick {
    data class Pick(val logo: String?, val shade: Boolean)
    private val picks = java.util.concurrent.ConcurrentHashMap<String, Pick>()

    // (kept on disk too, so the banner opens with the logo it ends on: each start of the app chose again, and the
    // logo changed under the viewer's eyes a second or two after Home came up)
    private const val SAVED = "vera-logo-picks"
    private const val SAVED_MAX = 240
    private const val SAVED_TTL_MS = 14L * 86_400_000L
    @Volatile private var saved: android.content.SharedPreferences? = null
    @Volatile private var wipeSaved = false

    private fun saved(context: android.content.Context): android.content.SharedPreferences =
        saved ?: context.applicationContext.getSharedPreferences(SAVED, android.content.Context.MODE_PRIVATE).also {
            if (wipeSaved) { it.edit().clear().apply(); wipeSaved = false }
            saved = it
        }

    private fun key(t: Title, picture: String?, wide: Boolean, scrim: Float?) = "${t.type}:${t.id}:${t.logo}:${picture ?: ""}:$wide:${scrim ?: -1f}"

    /** Another profile: the picks stay (they're the titles', not the viewer's), the memory is let go */
    fun clear() = picks.clear()

    /** A TMDB key changed: the logos it offered may have too */
    fun forget() {
        picks.clear()
        val s = saved
        if (s != null) s.edit().clear().apply() else wipeSaved = true
    }

    fun known(context: android.content.Context, t: Title, picture: String?, wide: Boolean, scrim: Float? = null): Pick? {
        val k = key(t, picture, wide, scrim)
        picks[k]?.let { return it }
        val raw = runCatching { saved(context).getString(k, null) }.getOrNull() ?: return null
        val parts = raw.split('|', limit = 3)
        val at = parts.getOrNull(0)?.toLongOrNull() ?: return null
        if (parts.size < 3 || System.currentTimeMillis() - at > SAVED_TTL_MS) return null
        return Pick(parts[2].ifEmpty { null }, parts[1] == "1").also { picks[k] = it }
    }

    private fun save(context: android.content.Context, k: String, pick: Pick) {
        runCatching {
            val s = saved(context)
            val e = s.edit().putString(k, "${System.currentTimeMillis()}|${if (pick.shade) 1 else 0}|${pick.logo.orEmpty()}")
            val all = s.all
            if (all.size >= SAVED_MAX) {
                all.entries.sortedBy { (it.value as? String)?.substringBefore('|')?.toLongOrNull() ?: 0L }
                    .take(all.size - SAVED_MAX + SAVED_MAX / 6).forEach { e.remove(it.key) }
            }
            e.apply()
        }
    }

    private val LIN_LUT = FloatArray(256) { c ->
        val v = c / 255f
        if (v <= .04045f) v / 12.92f else Math.pow(((v + .055f) / 1.055f).toDouble(), 2.4).toFloat()
    }
    private fun lum(c: Int): Float = .2126f * LIN_LUT[(c shr 16) and 255] + .7152f * LIN_LUT[(c shr 8) and 255] + .0722f * LIN_LUT[c and 255]
    private fun contrast(a: Float, b: Float) = (maxOf(a, b) + .05f) / (minOf(a, b) + .05f)

    /** Whether a logo is too dark for a title's page, which then shows a white one (VeraTitleInk.kt) */
    fun hasDarkInk(bitmap: android.graphics.Bitmap): Boolean {
        if (bitmap.config == android.graphics.Bitmap.Config.HARDWARE) return false
        var brightness = 0f
        var samples = 0
        val stepX = (bitmap.width / 24).coerceAtLeast(1)
        val stepY = (bitmap.height / 12).coerceAtLeast(1)
        for (y in stepY / 2 until bitmap.height step stepY) {
            for (x in stepX / 2 until bitmap.width step stepX) {
                val pixel = bitmap.getPixel(x, y)
                if ((pixel ushr 24) < 128) continue
                brightness += lum(pixel)
                samples++
            }
        }
        return samples > 0 && brightness / samples < .10f
    }

    /** [url]'s picture about [size] big, for measuring; null when it doesn't load */
    internal suspend fun bitmap(context: android.content.Context, url: String, size: Int): android.graphics.Bitmap? = try {
        val r = SingletonImageLoader.get(context).execute(
            ImageRequest.Builder(context)
                .data(url)
                .size(size)
                .allowHardware(false)
                .memoryCachePolicy(coil3.request.CachePolicy.DISABLED)
                .build(),
        ) as? SuccessResult
        r?.image?.toBitmap()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    /** A logo's own brightness: its opaque pixels, null when it has none (or didn't load) */
    private suspend fun logoLum(context: android.content.Context, url: String): Float? {
        val b = bitmap(context, url, 160) ?: return null
        var sum = 0f
        var weight = 0f
        val px = IntArray(b.width * b.height)
        b.getPixels(px, 0, b.width, 0, 0, b.width, b.height)
        for (c in px) {
            val a = ((c ushr 24) and 255) / 255f
            if (a < .5f) continue
            sum += lum(c) * a
            weight += a
        }
        return if (weight > 0f) sum / weight else null
    }

    /** Where the title sits on the card: the picture there, under the gradient's colour */
    private suspend fun groundLum(context: android.content.Context, picture: String?, ground: Color, wide: Boolean, scrim: Float? = null): Float {
        val end = lum(ground.toArgb())
        val b = picture?.let { bitmap(context, it, 72) } ?: return end
        val x0 = if (wide) 0 else (b.width * .13f).toInt()
        val x1 = (if (wide) (b.width * .45f).toInt() else (b.width * .87f).toInt()).coerceAtMost(b.width)
        val y0 = if (wide) (b.height * .35f).toInt() else (b.height * .6f).toInt()
        val y1 = (if (wide) (b.height * .7f).toInt() else (b.height * .8f).toInt()).coerceAtMost(b.height)
        val rw = x1 - x0
        val rh = y1 - y0
        var sum = 0f
        var n = 0
        if (rw > 0 && rh > 0) {
            val px = IntArray(rw * rh)
            b.getPixels(px, 0, rw, x0, y0, rw, rh)
            for (c in px) sum += lum(c)
            n = px.size
        }
        val art = if (n > 0) sum / n else end
        // (the card's gradient: about half its colour over the picture where the logo is, most of it on a wide card or detail hero)
        val a = scrim ?: if (wide) .8f else .45f
        return art * (1f - a) + end * a
    }

    suspend fun choose(context: android.content.Context, t: Title, picture: String?, ground: Color, wide: Boolean, scrim: Float? = null): Pick = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
        val key = key(t, picture, wide, scrim)
        known(context, t, picture, wide, scrim)?.let { return@withContext it }
        val (g, first) = coroutineScope {
            val gDef = async { groundLum(context, picture, ground, wide, scrim) }
            val firstDef = async { t.logo?.let { u -> logoLum(context, u)?.let { u to it } } }
            gDef.await() to firstDef.await()
        }
        val pick = if (first != null && contrast(first.second, g) >= 3f) Pick(first.first, false) else {
            // (the title's other logos, best first; none without a TMDB key)
            val others = try {
                VeraNet.get(context).tmdb.logos(t.type, t.id)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                emptyList()
            }
            val otherResults = coroutineScope {
                others.take(6)
                    .filter { it.isNotEmpty() && it != t.logo }
                    .map { u -> async { logoLum(context, u)?.let { u to it } } }
                    .mapNotNull { it.await() }
            }
            val tried = buildList {
                first?.let { add(it) }
                addAll(otherResults)
            }
            val best = tried.maxByOrNull { contrast(it.second, g) }
            when {
                best == null -> Pick(t.logo, false)
                contrast(best.second, g) >= 3f -> Pick(best.first, false)
                best.second > g -> Pick(best.first, true)
                else -> Pick(null, false)
            }
        }
        picks[key] = pick
        // (only a pick made with the addon's logo in hand: one made while it didn't load could be the wrong one)
        if (first != null) save(context, key, pick)
        pick
    }
}

private const val LOGO_HOLD_MS = 1_200L

/** A title's logo checked through [VeraLogoPick] so dark logos swap to white or get a soft dark backing shade */
@Composable
internal fun VeraReadableTitle(
    t: Title,
    picture: String?,
    ground: Color,
    wide: Boolean,
    modifier: Modifier,
    textSize: Int = 30,
    start: Boolean = wide,
    scrim: Float? = null,
) {
    val context = LocalContext.current
    var pick by remember(t.type, t.id, t.logo, picture, wide) { mutableStateOf(VeraLogoPick.known(context, t, picture, wide, scrim)) }
    // (a logo not chosen yet waits a moment, unseen, for the one that reads: shown at once and then changed, the
    // swap a second later was what the viewer saw. One that takes longer shows the addon's in the meantime.)
    var held by remember(t.type, t.id, t.logo, picture, wide) { mutableStateOf(pick == null && t.logo != null) }
    LaunchedEffect(t.type, t.id, t.logo, picture, wide, scrim) {
        try {
            val known = VeraLogoPick.known(context, t, picture, wide, scrim)
            if (known != null) pick = known
            else if (t.logo != null) coroutineScope {
                val choosing = async { VeraLogoPick.choose(context, t, picture, ground, wide, scrim) }
                val soon = withTimeoutOrNull(LOGO_HOLD_MS) { choosing.await() }
                if (soon != null) pick = soon
                held = false
                if (soon == null) pick = choosing.await()
            }
        } finally {
            held = false
        }
    }
    val calm = VeraCalm.current()
    val shown by animateFloatAsState(if (held) 0f else 1f, if (calm) androidx.compose.animation.core.snap() else tween(VeraMotion.Dur.Ui, easing = VeraMotion.Decelerate), label = "logo")
    val p = pick
    Box(modifier.graphicsLayer { alpha = shown }, contentAlignment = if (start) Alignment.CenterStart else Alignment.Center) {
        if (p?.shade == true) Box(Modifier.matchParentSize().background(Brush.radialGradient(listOf(Color.Black.copy(alpha = .6f), Color.Transparent))))
        TitleArt(if (p == null) t else t.copy(logo = p.logo), Modifier.fillMaxWidth(), textSize = textSize, start = start)
    }
}

/** The billboard's logo as [VeraLogoPick] decides: the addon's until it has, then the one that reads */
@Composable
internal fun VeraBillboardTitle(t: Title, picture: String?, ground: Color, wide: Boolean, modifier: Modifier) {
    VeraReadableTitle(t, picture, ground, wide, modifier)
}
