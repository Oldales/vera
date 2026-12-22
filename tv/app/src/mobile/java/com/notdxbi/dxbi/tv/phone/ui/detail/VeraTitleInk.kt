package com.notdxbi.dxbi.tv.phone.ui.detail

import android.content.Context
import android.content.SharedPreferences
import android.graphics.Bitmap
import android.os.SystemClock
import androidx.core.graphics.scale
import coil3.SingletonImageLoader
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.net.VeraNet
import com.notdxbi.dxbi.tv.phone.ui.home.VeraLogoPick
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext

/**
 * A dark logo on a title's page, made white (VeraTitleInkRules.kt has the rules): one of the title's logos on TMDB
 * that is white already, else the logo itself: as it is, painted, or the title in words. Decided while the title's card is on
 * screen (VeraTitlePrefetch.kt) or as its page opens, and kept two weeks, so the page opens with it. Nothing here is
 * the viewer's.
 */
internal object VeraTitleInk {
    private const val FILE = "vera-title-ink"
    private const val MAX = 240
    private const val TTL_MS = 14L * 86_400_000L

    /** How long the page waits for a white logo before the logo itself decides */
    const val WAIT_MS = 1_200L

    /** How long a choice made without seeing every logo stands (no TMDB answer, a picture that didn't load) */
    private const val PASSING_MS = 10L * 60_000L

    private class Known(val choice: VeraLogoChoice, val until: Long)

    private val known = java.util.concurrent.ConcurrentHashMap<String, Known>()
    @Volatile private var file: SharedPreferences? = null
    @Volatile private var wipe = false
    @Volatile private var generation = 0

    private fun file(context: Context): SharedPreferences =
        file ?: context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE).also {
            if (wipe) { it.edit().clear().apply(); wipe = false }
            file = it
        }

    private fun key(t: Title, logo: String) = "${t.type}:${t.id}:$logo"

    /** A TMDB key changed: so may the logos it finds */
    fun forget() {
        generation++
        known.clear()
        val f = file
        if (f != null) f.edit().clear().apply() else wipe = true
    }

    /** What was decided for [logo] before; null for one that wasn't, or that isn't dark */
    fun known(context: Context, t: Title, logo: String): VeraLogoChoice? {
        val k = key(t, logo)
        known[k]?.let { if (SystemClock.elapsedRealtime() < it.until) return it.choice }
        val raw = runCatching { file(context).getString(k, null) }.getOrNull()
        return VeraLogoChoice.read(raw, System.currentTimeMillis(), TTL_MS)?.also { known[k] = Known(it, Long.MAX_VALUE) }
    }

    private fun pass(k: String, choice: VeraLogoChoice) {
        known[k] = Known(choice, SystemClock.elapsedRealtime() + PASSING_MS)
    }

    /** The white logo decided for [logo] is gone from TMDB: forgotten, so a later visit looks again */
    fun gone(context: Context, t: Title, logo: String, instead: VeraLogoChoice) {
        val k = key(t, logo)
        pass(k, instead)
        runCatching { file(context).edit().remove(k).apply() }
    }

    private fun save(context: Context, k: String, choice: VeraLogoChoice) {
        known[k] = Known(choice, Long.MAX_VALUE)
        runCatching {
            val f = file(context)
            val e = f.edit().putString(k, choice.saved(System.currentTimeMillis()))
            val all = f.all
            if (all.size >= MAX) all.entries
                .sortedBy { (it.value as? String)?.substringBefore('|')?.toLongOrNull() ?: 0L }
                .take(all.size - MAX + MAX / 6)
                .forEach { e.remove(it.key) }
            e.apply()
        }
    }

    /** What the logo itself allows, without asking anyone: as it is, painted, or the title in words */
    suspend fun own(bitmap: Bitmap): VeraLogoChoice = withContext(Dispatchers.Default) {
        VeraLogoChoice(measure(bitmap)?.own ?: VeraLogoLook.Written)
    }

    /** Decides for the dark [logo], whose picture is [bitmap]: a white one of the title's, best first, else [own] */
    suspend fun choose(context: Context, t: Title, logo: String, bitmap: Bitmap): VeraLogoChoice = withContext(Dispatchers.Default) {
        known(context, t, logo)?.let { return@withContext it }
        val asked = generation
        val own = own(bitmap)
        val others = try {
            VeraNet.get(context).tmdb.logos(t.type, t.id).filter { it != logo }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            emptyList()
        }
        // (two at a time, best first, and no more once a white one is found)
        var white: String? = null
        var missed = others.isEmpty()
        for (pair in others.chunked(2)) {
            val inks = coroutineScope {
                pair.map { u -> async { VeraLogoPick.bitmap(context, u, 320)?.let(::measure) } }.awaitAll()
            }
            if (inks.any { it == null }) missed = true
            white = pair.indices.firstOrNull { inks[it]?.white == true }?.let { veraFullLogo(pair[it]) }
            if (white != null) break
        }
        val choice = VeraLogoChoice(own.own, white)
        // (kept for good only when every logo TMDB has was seen: else a later visit asks again)
        if (asked == generation) {
            if (white != null || !missed) save(context, key(t, logo), choice) else pass(key(t, logo), choice)
        }
        choice
    }

    /** Has a dark logo decided, and the white one's picture on disk, before the page opens */
    suspend fun prepare(context: Context, t: Title, logo: String) {
        val choice = known(context, t, logo) ?: run {
            val b = VeraLogoPick.bitmap(context, logo, 320) ?: return
            if (!VeraLogoPick.hasDarkInk(b)) return
            choose(context, t, logo, b)
        }
        val white = choice.url ?: return
        SingletonImageLoader.get(context).execute(
            ImageRequest.Builder(context).data(white).size(96).memoryCachePolicy(CachePolicy.DISABLED).build(),
        )
    }

    private fun measure(bitmap: Bitmap): VeraLogoInk? {
        if (bitmap.config == Bitmap.Config.HARDWARE || bitmap.width <= 0 || bitmap.height <= 0) return null
        val row = IntArray(bitmap.width)
        val box = veraInkBoundsByRow(bitmap.width, bitmap.height) { y ->
            bitmap.getPixels(row, 0, bitmap.width, 0, y, bitmap.width, 1)
            row
        }
        val inked = if (box == null) bitmap else Bitmap.createBitmap(bitmap, box[0], box[1], box[2] - box[0], box[3] - box[1])
        val small = if (inked.width <= VERA_INK_WIDTH) inked
        else inked.scale(VERA_INK_WIDTH, (inked.height * VERA_INK_WIDTH / inked.width).coerceAtLeast(1))
        val px = IntArray(small.width * small.height)
        small.getPixels(px, 0, small.width, 0, 0, small.width, small.height)
        return veraLogoInk(px, small.width, small.height)
    }
}
