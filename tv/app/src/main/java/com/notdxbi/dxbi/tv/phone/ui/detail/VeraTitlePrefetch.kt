package com.notdxbi.dxbi.tv.phone.ui.detail

import android.content.Context
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import coil3.SingletonImageLoader
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.net.AddonDescriptor
import com.notdxbi.dxbi.tv.phone.net.veraNet
import com.notdxbi.dxbi.tv.phone.net.VeraPreload
import com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.notdxbi.dxbi.tv.phone.ui.veraGridPoster
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * A title's page made ready while its card is on screen (README, REV 112): its About (the textless poster, logo,
 * cast and the rest) and, on Wi-Fi, the poster and logo pictures on disk, so the page opens with them. A card on
 * screen half a second (more on mobile data) is fetched; Home's banner and Search's top result first, a card under a
 * finger before anything. On mobile data only the banner's title and the top result get their pictures ahead. Off screen 10 s: its fetch
 * stops (VeraPrefetchQueue.kt). Battery saver stops all of it. What's fetched stays: About on disk 3 days, pictures in the image cache.
 */
internal object VeraTitlePrefetch {
    private const val SEEN_MS = 500L
    private const val SEEN_METERED_MS = 1_200L
    // (the banner's title and Search's top result: soon, but not each one typing goes through)
    private const val LIKELY_MS = 300L

    @Volatile private var app: Context? = null
    @Volatile private var defaultAudienceCheck: () -> Boolean = { false }
    private val titles = HashMap<String, Title>()
    private var settledAddons: List<AddonDescriptor> = emptyList()
    private val queue = VeraPrefetchQueue(CoroutineScope(SupervisorJob() + Dispatchers.IO), work = ::fetch)

    private fun key(t: Title) = "${t.type}:${t.id}"

    /** Settled addon list for the active viewer so likely/pressed prefetches can also warm `fetchMeta`. */
    fun setAddons(addons: List<AddonDescriptor>) {
        synchronized(titles) { settledAddons = addons }
    }

    /** Registers the live default-audience check from [com.notdxbi.dxbi.tv.phone.Stremio]; fails closed (`false`). */
    fun setAudienceCheck(check: () -> Boolean) {
        defaultAudienceCheck = check
    }

    /** About is IMDb's titles' (Cinemeta, TMDB and TVDB look them up by IMDb id) */
    fun eligible(t: Title) = (t.type == "movie" || t.type == "series") && t.id.startsWith("tt")

    fun show(context: Context, t: Title) {
        app = context.applicationContext
        synchronized(titles) {
            titles[key(t)] = t
            if (titles.size > 400) titles.keys.retainAll { queue.state(it) != null }
        }
        queue.show(key(t))
    }

    fun hide(t: Title) = queue.hide(key(t))

    fun want(t: Title, level: VeraPrefetchLevel) {
        val context = app ?: return
        // (battery saver: nothing is fetched before it is asked for)
        if (!eligible(t) || VeraPreload.now(context) == VeraPreload.Off) return
        val k = key(t)
        synchronized(titles) { titles.putIfAbsent(k, t) }
        queue.want(k, level)
    }

    fun dwell(context: Context, level: VeraPrefetchLevel): Long = when (level) {
        VeraPrefetchLevel.Seen -> if (metered(context)) SEEN_METERED_MS else SEEN_MS
        VeraPrefetchLevel.Likely -> LIKELY_MS
        VeraPrefetchLevel.Pressed -> 0L
    }

    /** Another profile or account: nothing carries over */
    fun clear() {
        queue.clear()
        synchronized(titles) {
            titles.clear()
            settledAddons = emptyList()
        }
    }

    private fun metered(context: Context): Boolean = VeraPreload.now(context) != VeraPreload.Full

    private suspend fun fetch(key: String, level: VeraPrefetchLevel, likely: Boolean): Boolean {
        val context = app ?: return true
        val (t, addonsSnap) = synchronized(titles) { titles[key] to settledAddons }
        if (t == null) return true
        val onMetered = metered(context)
        val allowPictures = likely || !onMetered
        val pressed = level == VeraPrefetchLevel.Pressed
        // Keep mobile-data prefetch light (Pressed is also finger-down at the start of a scroll):
        // warm addon meta on Likely always, and on Pressed only when unmetered.
        val wantMeta = (likely || (pressed && !onMetered)) && addonsSnap.isNotEmpty()
        val net = veraNet(context)
        val defaultAud = defaultAudienceCheck()
        val media = if (t.type == "movie") "movie" else "tv"
        val wantHeavyUnmetered = (pressed || likely) && !onMetered && defaultAud
        val loader = SingletonImageLoader.get(context)
        val card = veraGridPoster(t.art)
        val heroKey = VeraHeroPick.key(t.type, t.id, card)
        // Run About, likely/unmetered-pressed Meta (episodes/seasons), reviews, static shard warms, and
        // coalesced More-Like-This TMDB bundle warm in parallel instead of waiting for full About to finish.
        val about = coroutineScope {
            val outerScope = this
            val metaJob = if (wantMeta) launch {
                try { net.addons.fetchMeta(addonsSnap, t.type, t.id) }
                catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                catch (_: Exception) { /* best effort */ }
            } else null
            val reviewsJob = if (likely && allowPictures) launch {
                try { net.reviews.warm(t.type, t.id) }
                catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                catch (_: Exception) { /* best effort */ }
            } else null
            val warmedStaticNb = AtomicBoolean(false)
            val warmedBundle = AtomicBoolean(false)
            val staticWarmJob = if (wantHeavyUnmetered) launch {
                if (net.catalog.staticEnabled()) {
                    launch {
                        try { net.catalog.warmStaticFranchise(t.id) }
                        catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                        catch (_: Exception) {}
                    }
                }
                var tid = net.catalog.resolveCachedTmdbId(t.id, media)
                    ?: (if (net.catalog.staticEnabled()) net.catalog.resolveCachedOrDiskStaticTmdbId(media, t.id) else null)
                    ?: net.tmdb.cachedTmdbIdForImdb(t.id, media)
                if (tid == null && net.catalog.staticEnabled()) {
                    try { net.catalog.ensureStaticIdMap() }
                    catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                    catch (_: Exception) {}
                    tid = net.catalog.resolveCachedOrDiskStaticTmdbId(media, t.id)
                }
                if (tid != null) {
                    if (net.catalog.staticEnabled() && warmedStaticNb.compareAndSet(false, true)) {
                        launch {
                            try { net.catalog.warmStaticNeighbors(media, tid, limit = 18) }
                            catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                            catch (_: Exception) {}
                        }
                    }
                    if (warmedBundle.compareAndSet(false, true)) {
                        launch {
                            try { net.moreLike.warmMoreBundle(t.type, t.id, defaultAudience = true) }
                            catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                            catch (_: Exception) {}
                        }
                    }
                }
            } else null

            val earlyFired = AtomicBoolean(false)
            val earlyArtJob = AtomicReference<Job?>(null)
            val aboutDeferred = async {
                VeraAboutCache[t.type, t.id] ?: run {
                    val o = net.about.about(t.type, t.id, defaultAudience = defaultAud) { earlyJson ->
                        if (!allowPictures || !earlyFired.compareAndSet(false, true)) return@about
                        val earlyAbout = VeraAbout.from(earlyJson) ?: return@about
                        val job = outerScope.launch {
                            val earlyLogo = t.logo ?: earlyAbout.logo
                            if (earlyLogo != null) {
                                launch {
                                    try {
                                        loader.execute(
                                            ImageRequest.Builder(context).data(earlyLogo).size(96).memoryCachePolicy(CachePolicy.DISABLED).build(),
                                        )
                                        VeraTitleInk.prepare(context, t, earlyLogo)
                                    } catch (ce: kotlinx.coroutines.CancellationException) { throw ce } catch (_: Exception) {}
                                }
                            }
                            if (earlyAbout.heroPosters.isNotEmpty()) {
                                val hero = VeraHeroPick.ready(
                                    context,
                                    heroKey,
                                    card,
                                    earlyAbout.heroPosters,
                                    ahead = pressed && !onMetered,
                                    provisional = earlyAbout.heroProvisional,
                                )
                                if (hero != null) {
                                    launch {
                                        try { VeraDetailBlur.extract(context, hero) }
                                        catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                                        catch (_: Exception) {}
                                    }
                                    launch {
                                        try { VeraHeroFrame.face(context, hero) }
                                        catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                                        catch (_: Exception) {}
                                    }
                                }
                            }
                        }
                        earlyArtJob.set(job)
                    }
                    // (an answer made without TMDB, as it was too slow, isn't kept: the page asks again for the full one)
                    VeraAbout.from(o)?.also { if (o?.optBoolean("withoutTmdb") != true) VeraAboutCache[t.type, t.id] = it }
                }
            }
            val resolvedAbout = aboutDeferred.await()
            if (wantHeavyUnmetered) {
                val tid = net.catalog.resolveCachedTmdbId(t.id, media)
                    ?: net.tmdb.cachedTmdbIdForImdb(t.id, media)
                if (tid != null) {
                    if (net.catalog.staticEnabled() && warmedStaticNb.compareAndSet(false, true)) {
                        launch {
                            try { net.catalog.warmStaticNeighbors(media, tid, limit = 18) }
                            catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                            catch (_: Exception) {}
                        }
                    }
                    if (warmedBundle.compareAndSet(false, true)) {
                        launch {
                            try { net.moreLike.warmMoreBundle(t.type, t.id, defaultAudience = true) }
                            catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                            catch (_: Exception) {}
                        }
                    }
                }
            }
            if (resolvedAbout == null) {
                earlyArtJob.get()?.join()
                metaJob?.join()
                reviewsJob?.join()
                staticWarmJob?.join()
                return@coroutineScope null
            }
            if (!allowPictures) {
                metaJob?.join()
                staticWarmJob?.join()
                return@coroutineScope resolvedAbout
            }
            // The logo, and the hero poster with its ambient palette and face framing, while meta/reviews finish.
            val logoUrl = t.logo ?: resolvedAbout.logo
            if (logoUrl != null) {
                launch {
                    try {
                        loader.execute(
                            ImageRequest.Builder(context).data(logoUrl).size(96).memoryCachePolicy(CachePolicy.DISABLED).build(),
                        )
                        VeraTitleInk.prepare(context, t, logoUrl)
                    } catch (ce: kotlinx.coroutines.CancellationException) { throw ce } catch (_: Exception) {}
                }
            }
            // Finish any in-flight early hero job before starting the final one so early never overtakes final.
            earlyArtJob.get()?.join()
            // (a finger on it: the likeliest poster is downloaded while they're compared)
            val hero = VeraHeroPick.ready(context, heroKey, card, resolvedAbout.heroPosters, ahead = pressed && !onMetered)
            if (hero != null) {
                launch {
                    // Hero is now on disk: extract dual ambient palette and face crop concurrently so Detail opens with both ready.
                    launch {
                        try { VeraDetailBlur.extract(context, hero) }
                        catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                        catch (_: Exception) {}
                    }
                    launch {
                        try { VeraHeroFrame.face(context, hero) }
                        catch (ce: kotlinx.coroutines.CancellationException) { throw ce }
                        catch (_: Exception) {}
                    }
                }
            }
            resolvedAbout
        } ?: return true
        return allowPictures
    }
}

/** Fetches [t]'s page ahead while this is on screen (VeraTitlePrefetch) */
@Composable
internal fun VeraPrefetchOnScreen(t: Title, level: VeraPrefetchLevel = VeraPrefetchLevel.Seen) {
    if (!VeraTitlePrefetch.eligible(t)) return
    val context = LocalContext.current
    DisposableEffect(t.type, t.id) {
        VeraTitlePrefetch.show(context, t)
        onDispose { VeraTitlePrefetch.hide(t) }
    }
    LaunchedEffect(t.type, t.id, level) {
        delay(VeraTitlePrefetch.dwell(context, level))
        VeraTitlePrefetch.want(t, level)
    }
}

/** How long a finger rests on a card before its streams are searched: a scroll has moved by then */
private const val REST_MS = 120L

/**
 * A finger on the card puts its title first in the queue, before the tap even counts (it doesn't take the touch). One
 * that rests there also starts the title's stream search: a film's, or the episode [videoId]'s.
 */
internal fun Modifier.veraPrefetchPress(t: Title, videoId: String? = null): Modifier =
    if (!VeraTitlePrefetch.eligible(t)) this
    else composed {
        val context = LocalContext.current.applicationContext
        pointerInput(t.type, t.id, videoId) {
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                VeraTitlePrefetch.want(t, VeraPrefetchLevel.Pressed)
                val left = withTimeoutOrNull(REST_MS) {
                    do {
                        val e = awaitPointerEvent(PointerEventPass.Initial)
                        val moved = e.changes.any { (it.position - down.position).getDistance() > viewConfiguration.touchSlop }
                    } while (!moved && e.changes.any { it.pressed })
                }
                if (left == null) VeraStreamsAhead.search(context, t.type, t.id, videoId, light = true)
            }
        }
    }
