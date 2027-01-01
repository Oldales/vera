package com.notdxbi.dxbi.tv.phone.ui.detail

import android.content.Context
import android.content.SharedPreferences
import android.graphics.Bitmap
import android.os.Build
import android.os.SystemClock
import androidx.core.graphics.scale
import coil3.SingletonImageLoader
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.net.veraNet
import com.notdxbi.dxbi.tv.phone.ui.home.VeraLogoPick
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.ConcurrentHashMap

/** Where [VeraLogoDecider] gets logos and their pictures: TMDB and the image loader, or a test's */
internal interface VeraLogoSource {
    /** The title's logos on TMDB, best first; null when it couldn't be asked or didn't answer */
    suspend fun logos(context: Context, t: Title): List<String>?

    /** Whether TMDB can be asked at all */
    fun keyed(context: Context): Boolean

    /** [url]'s picture measured; null when it doesn't load */
    suspend fun ink(context: Context, url: String): VeraLogoInk?

    /** Puts [url]'s picture on disk; false when it doesn't load */
    suspend fun fetch(context: Context, url: String): Boolean
    suspend fun ink(bitmap: Bitmap): VeraLogoInk?
}

/** A dark logo on a title's page, made white */
internal object VeraTitleInk : VeraLogoDecider(VeraLogoPictures)

/**
 * Decides on a dark logo (VeraTitleInkRules.kt has the rules): one of the title's logos on TMDB that is white already,
 * else the logo itself: as it is, painted, or the title in words. Decided while the title's card is on screen
 * (VeraTitlePrefetch.kt) or as its page opens, and kept two weeks, so the page opens with it. Also which logo a title's
 * page settled on, for the visits after. It goes with the account (PhoneUiSessionAdapter).
 */
internal open class VeraLogoDecider(
    private val source: VeraLogoSource,
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
    private val clock: () -> Long = System::currentTimeMillis,
    private val searchMs: Long = 15_000L,
) : VeraLogoDesk {
    /** How long the page waits for a white logo and its picture before the logo itself decides */
    override val waitMs = 1_200L

    private class Known(val choice: VeraLogoChoice, val until: Long)

    private val known = ConcurrentHashMap<String, Known>()

    /** The searches under way: a card's and its page's are one, and go on when the page stops waiting */
    private val running = ConcurrentHashMap<String, Deferred<VeraLogoChoice>>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val lock = Any()
    private var file: SharedPreferences? = null
    private var wipe = false
    private var generation = 0

    private fun file(context: Context): SharedPreferences = synchronized(lock) {
        file ?: context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE).also {
            if (wipe) { it.edit().clear().apply(); wipe = false }
            context.applicationContext.deleteSharedPreferences("vera-title-ink")
            file = it
        }
    }

    private fun key(t: Title, logo: String) = "${t.type}:${t.id}:$logo"

    /** The logo [t]'s page settled on in the last two weeks: the same one on every visit, whichever card opens it */
    fun last(context: Context, t: Title): String? {
        val (at, logo) = runCatching { file(context).getString(key(t, ""), null) }.getOrNull()?.split('|', limit = 2)
            ?.takeIf { it.size == 2 } ?: return null
        return logo.takeIf { clock() - (at.toLongOrNull() ?: 0L) in 0..TTL_MS }
    }

    /** [t]'s page settled on [logo]. Its two weeks start with the first visit, so a new logo gets its turn after them. */
    fun settled(context: Context, t: Title, logo: String) {
        if (last(context, t) != logo) runCatching { write(context, key(t, ""), "${clock()}|$logo") }
    }

    /** A TMDB key changed: so may the logos it finds. Another account: its titles aren't this one's */
    fun forget() = synchronized(lock) {
        generation++
        running.clear()
        known.clear()
        val f = file
        if (f != null) f.edit().clear().apply() else wipe = true
    }

    /** What was decided for [logo] before; null for one that wasn't, or that isn't dark */
    fun known(context: Context, t: Title, logo: String): VeraLogoChoice? {
        val k = key(t, logo)
        known[k]?.let { if (elapsed() < it.until) return it.choice }
        val raw = runCatching { file(context).getString(k, null) }.getOrNull()
        return VeraLogoChoice.read(raw, clock(), TTL_MS)?.also { known[k] = Known(it, Long.MAX_VALUE) }
    }

    private fun pass(k: String, choice: VeraLogoChoice) {
        known[k] = Known(choice, elapsed() + PASSING_MS)
    }

    /** The white logo decided for [logo] is gone from TMDB: forgotten, so a later visit looks again */
    override fun gone(context: Context, t: Title, logo: String, instead: VeraLogoChoice) {
        val k = key(t, logo)
        pass(k, instead)
        runCatching { file(context).edit().remove(k).apply() }
    }

    private fun save(context: Context, k: String, choice: VeraLogoChoice) {
        known[k] = Known(choice, Long.MAX_VALUE)
        runCatching { write(context, k, choice.saved(clock())) }
    }

    private fun write(context: Context, k: String, line: String) {
        val f = file(context)
        val e = f.edit().putString(k, line)
        // (its old line, if it has one, isn't in the way of the new)
        val all = f.all - k
        if (all.size >= MAX) all.entries
            .sortedBy { (it.value as? String)?.substringBefore('|')?.toLongOrNull() ?: 0L }
            .take(all.size - MAX + MAX / 6)
            .forEach { e.remove(it.key) }
        e.apply()
    }

    override suspend fun ink(bitmap: Bitmap): VeraLogoInk? = source.ink(bitmap)

    /** Decides for the dark [logo]: a white one of the title's, best first and its picture on disk, else [own] */
    override suspend fun choose(context: Context, t: Title, logo: String, own: VeraLogoLook): VeraLogoChoice =
        known(context, t, logo) ?: start(context, t, logo, own).await()

    /** The search for [logo], begun unless it is under way */
    private fun start(context: Context, t: Title, logo: String, own: VeraLogoLook): Deferred<VeraLogoChoice> {
        val k = key(t, logo)
        val search = synchronized(lock) {
            val asked = generation
            running.getOrPut(k) { scope.async { search(context, t, logo, own, asked) } }
        }
        search.invokeOnCompletion { running.remove(k, search) }
        return search
    }

    private suspend fun search(context: Context, t: Title, logo: String, own: VeraLogoLook, asked: Int): VeraLogoChoice {
        // (another search may have settled it just now)
        known(context, t, logo)?.let { return it }
        val found = withTimeoutOrNull(searchMs) {
            val others = try {
                source.logos(context, t)?.filter { it != logo }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            veraFindWhite(others) { u -> source.ink(context, u) }
                .let { if (it.url == null || source.fetch(context, it.url)) it else VeraWhiteSearch(null, seen = false) }
        } ?: VeraWhiteSearch(null, seen = false)
        val choice = VeraLogoChoice(own, found.url)
        // (kept for good only when every logo TMDB has was seen, or it can't be asked: else a later visit asks again)
        val sure = found.seen || !source.keyed(context)
        synchronized(lock) {
            if (asked == generation) if (sure) save(context, key(t, logo), choice) else pass(key(t, logo), choice)
        }
        return choice
    }

    /**
     * Has a dark logo decided, and the white one's picture on disk, before the page opens. Returns while the search
     * goes on: a slow TMDB mustn't hold up the other cards (VeraPrefetchQueue.kt runs three at once).
     */
    suspend fun prepare(context: Context, t: Title, logo: String) {
        val before = known(context, t, logo)
        if (before != null) {
            before.url?.let { source.fetch(context, it) }
            return
        }
        val ink = source.ink(context, logo) ?: return
        if (ink.dark) start(context, t, logo, ink.own)
    }

    private companion object {
        /** (the first file, without the 2, could hold another title's logo: TitleIdentitySpec.lean) */
        const val FILE = "vera-title-ink-2"
        const val MAX = 480
        const val TTL_MS = 14L * 86_400_000L

        /** How long a choice made without seeing every logo stands (no TMDB answer, a picture that didn't load) */
        const val PASSING_MS = 10L * 60_000L
    }
}

private object VeraLogoPictures : VeraLogoSource {
    override suspend fun logos(context: Context, t: Title) = veraNet(context).tmdb.logosOrNull(t.type, t.id)

    override fun keyed(context: Context) = veraNet(context).tmdb.keyed

    override suspend fun ink(context: Context, url: String): VeraLogoInk? =
        VeraLogoPick.bitmap(context, url, 320)?.let { ink(it) ?: VeraLogoInk.NONE }

    override suspend fun fetch(context: Context, url: String): Boolean = SingletonImageLoader.get(context).execute(
        ImageRequest.Builder(context).data(url).size(96).memoryCachePolicy(CachePolicy.DISABLED).build(),
    ) is SuccessResult

    override suspend fun ink(bitmap: Bitmap): VeraLogoInk? = withContext(Dispatchers.Default) { measure(bitmap) }

    private fun measure(bitmap: Bitmap): VeraLogoInk? {
        // (Android 7 has no HARDWARE pictures, nor the name)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && bitmap.config == Bitmap.Config.HARDWARE) return null
        if (bitmap.width <= 0 || bitmap.height <= 0) return null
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
