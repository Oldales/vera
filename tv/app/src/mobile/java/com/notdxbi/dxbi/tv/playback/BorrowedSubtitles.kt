package com.notdxbi.dxbi.tv.playback

import android.util.Log
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import com.notdxbi.dxbi.tv.BuildConfigVersion
import com.notdxbi.dxbi.tv.LateSubtitle
import com.notdxbi.dxbi.tv.PlayerHost
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject

/** What the borrowed subtitles need of the player and the page. On the main thread, but for [link] and [allowed]. */
interface BorrowSubtitleHost {
    /** 0: not known */
    val filmMs: Long
    val autoSync: Boolean
    /** The viewer is still the one this plays for, and may still see it */
    fun allowed(): Boolean
    /** The copies that may lend theirs, the best first; those among [opened] go in front. Null when it can't be said now. */
    suspend fun copies(opened: List<String>): List<BorrowCopySpec>?
    /** [size]: the file's, when it's known. [onBlocked]: this one may not be used. */
    fun link(copy: BorrowCopySpec, size: Long, onBlocked: () -> Unit): BorrowLink?
    /** Where a copy led when it was opened is still allowed */
    fun permits(url: String, led: String?, dispositions: List<String>): Boolean
    fun found(subtitles: List<LateSubtitle>)
    /** None of them may be shown any more, also the one that is on */
    fun lost()
}

/**
 * Subtitles, and the fonts they're drawn in, from another copy of what plays. Rules in `BorrowSubtitleSpec.lean`:
 * nothing is asked before the Subtitles menu opens, and its closing stops the look; the film and the borrowed sound go first
 * ([busy]); of the copies nobody opened yet at most two are. A line of the menu is only read when it's picked.
 *
 * On the main thread, but for [read], [isLoaded] and [remember].
 */
@OptIn(UnstableApi::class)
class BorrowedSubtitles(
    val possible: Boolean, private val scope: CoroutineScope, private val host: BorrowSubtitleHost,
    private val parse: (String, BorrowSubtitleTrack, VeraSignLines?) -> VeraSubtitleFile = ::parsed,
) {
    /** [n]: its number in the addresses of its tracks */
    private class Copy(val n: Int, val spec: BorrowCopySpec, val index: BorrowSubtitleIndex, val size: Long, val led: String?, val dispositions: List<String>)

    var looking by mutableStateOf(false)
        private set
    /** The one that was picked and isn't there yet */
    var getting by mutableStateOf<String?>(null)
        private set
    var failed by mutableStateOf<Set<String>>(emptySet())
        private set

    private var menuOpen = false
    private var job: Job? = null
    private var watch: Job? = null
    @Volatile private var over = false
    private val free = MutableStateFlow(true)

    private var copies: List<BorrowCopySpec>? = null
    private var askedWith: Set<String> = emptySet()
    private val opened = LinkedHashMap<String, Copy>()
    /** Those nobody had opened: how often each was begun */
    private val begun = LinkedHashMap<String, Int>()
    private val done = HashSet<String>()
    private var numbers = 0

    private val tracks = ConcurrentHashMap<String, Pair<Copy, BorrowSubtitleTrack>>()
    /** The last few, as turning one off and on again shouldn't cost anything */
    private val loaded = object : LinkedHashMap<String, VeraSubtitleFile>(8, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, VeraSubtitleFile>?) = size > KEPT
    }
    private val readsLock = Object()
    @Volatile private var want: String? = null
    @Volatile private var looks: BorrowPatience? = null
    @Volatile private var reads: BorrowPatience? = null

    /** The film buffers, or borrowed sound is getting ready */
    fun busy(now: Boolean) {
        free.value = !now
        looks?.busy(now)
        synchronized(readsLock) { reads }?.busy(now)
    }

    /** A copy that was opened for its sound: its subtitles cost no request */
    fun remember(copy: BorrowCopySpec, index: BorrowSubtitleIndex, size: Long, led: String?, dispositions: List<String>) {
        scope.launch {
            if (over || copy.url in opened) return@launch
            opened[copy.url] = Copy(++numbers, copy, index, size, led, dispositions)
            if (menuOpen) look()
        }
    }

    // ---- The look

    /** The Subtitles menu, with its More languages, opens or closes */
    fun menu(open: Boolean) {
        if (!possible || over || menuOpen == open) return
        menuOpen = open
        if (open) look() else stopLook()
    }

    private fun stopLook() {
        job?.cancel()
        job = null
        looks?.stop()
        looking = false
    }

    private fun look() {
        if (job?.isActive == true || !host.allowed()) return
        val known = copies
        if (known != null && askedWith.containsAll(opened.keys)) {
            known.forEach { offer(opened[it.url]) }
            if (known.none(::mayOpen)) return
        }
        looking = true
        lateinit var mine: Job
        mine = scope.launch(start = CoroutineStart.LAZY) {
            try {
                // (a menu that's passed through asks nothing)
                delay(SETTLE_MS)
                // (of a film whose length isn't known nothing can be said to fit)
                if (host.filmMs <= 0) return@launch
                val with = opened.keys.toSet()
                val all = copies.takeIf { askedWith.containsAll(with) } ?: host.copies(with.toList())?.also { copies = it; askedWith = with } ?: return@launch
                if (!host.allowed()) return@launch
                all.forEach { offer(opened[it.url]) }
                for (copy in all) {
                    if (!mayOpen(copy)) continue
                    free.first { it }
                    begun[copy.url] = (begun[copy.url] ?: 0) + 1
                    val new = open(copy)
                    // (stopped halfway: that says nothing about this copy, and the next isn't begun)
                    ensureActive()
                    done += copy.url
                    if (new == null || !host.allowed()) continue
                    if (copy.url !in opened) { opened[copy.url] = new; askedWith += copy.url }
                    offer(opened[copy.url])
                }
            } finally {
                if (job === mine) { job = null; looking = false }
            }
        }
        job = mine
        mine.start()
    }

    private fun mayOpen(copy: BorrowCopySpec): Boolean {
        val starts = begun[copy.url] ?: if (begun.size < BorrowSubtitleRules.MAX_NEW_COPIES) 0 else return false
        return copy.url !in opened && copy.url !in done && starts < BorrowSubtitleRules.MAX_STARTS
    }

    /** Null when nothing can be had from it */
    private suspend fun open(copy: BorrowCopySpec): Copy? {
        val link = host.link(copy, -1) {} ?: return null
        val patience = BorrowPatience(link, link::hurry, link::again, busy = !free.value)
        patience.allow(COPY_MS)
        looks = patience
        val ticks = tick(patience)
        try {
            val index = withContext(Dispatchers.IO) { BorrowSubtitleMkv.open(patience) } ?: return null
            return Copy(++numbers, copy, index, link.size, link.ledUrl, link.lastDispositions)
        } catch (e: CancellationException) {
            throw e
        } catch (e: IOException) {
            Log.i(TAG, "not this copy: ${BorrowLog.words(e)}")
        } catch (e: RuntimeException) {
            Log.w(TAG, "not this copy: ${BorrowLog.words(e)}")
        } catch (e: OutOfMemoryError) {
            Log.w(TAG, "not this copy: ${BorrowLog.words(e)}")
        } finally {
            ticks.cancel()
            if (looks === patience) looks = null
            link.close()
            Log.i(TAG, "a look: ${link.requestCount} requests, ${link.byteCount} bytes")
        }
        return null
    }

    private fun tick(patience: BorrowPatience) = scope.launch {
        while (isActive) {
            delay(TICK_MS)
            patience.tick(TICK_MS)
        }
    }

    private fun offer(copy: Copy?) {
        if (copy == null || !host.permits(copy.spec.url, copy.led, copy.dispositions)) return
        val film = host.filmMs
        if (!BorrowSubtitleRules.offersLength(film, copy.index.durationMs, host.autoSync)) return
        val same = BorrowRules.sameLength(film, copy.index.durationMs)
        val new = copy.index.tracks.mapNotNull { track ->
            val url = BorrowSubtitleRules.urlFor(copy.n, track.number)
            if (tracks.putIfAbsent(url, copy to track) != null) null
            else LateSubtitle(url, track.lang, track.label.ifEmpty { track.lang }, source = "copy", mimeType = track.mime, sameLength = same)
        }
        if (new.isEmpty()) return
        // (18+ can be turned off, or the viewer change, while one of these is on)
        if (watch == null) watch = scope.launch {
            while (host.allowed()) delay(WATCH_MS)
            drop()
        }
        host.found(new)
    }

    private fun drop() {
        watch = null
        stopLook()
        picked(null)
        copies = null
        askedWith = emptySet()
        opened.clear()
        tracks.clear()
        failed = emptySet()
        synchronized(loaded) { loaded.clear() }
        host.lost()
    }

    // ---- One that is picked

    /** The viewer picked [url], or with null another subtitle or none: only the last one is waited for */
    fun picked(url: String?) {
        val prev = synchronized(readsLock) {
            if (over || url != null && url == want) return
            want = url
            reads
        }
        prev?.stop()
        getting = null
        if (url != null) failed -= url
    }

    fun isGetting(url: String) = want == url

    fun isLoaded(url: String): Boolean = synchronized(loaded) { url in loaded }

    /** True when [lateUrl] is a *From another copy* row pointing at the exact same [copyUrl] and MKV [trackNumber]. */
    fun matchesTrack(lateUrl: String?, copyUrl: String, trackNumber: Long): Boolean {
        if (lateUrl == null || copyUrl.isEmpty() || trackNumber < 0L) return false
        val (copy, track) = tracks[lateUrl] ?: return false
        return copy.spec.url == copyUrl && track.number == trackNumber
    }

    /** Only one that was picked is fetched. Off the main thread, and takes as long as it takes; null when it can't be had.
     *  [stage]: draws the signs, in fonts that have to be there before the lines are. */
    fun read(url: String, stage: VeraSignStage?, lines: VeraSignLines): VeraSubtitleFile? {
        synchronized(loaded) { loaded[url] }?.let { return it }
        if (want != url || over || !host.allowed()) return null
        val (copy, track) = tracks[url] ?: return null
        val shown = scope.launch { if (want == url) getting = url }
        val file = if (host.permits(copy.spec.url, copy.led, copy.dispositions)) fetch(url, copy, track, stage, lines) else null
        shown.cancel()
        scope.launch {
            if (getting == url) getting = null
            if (want != url) return@launch
            want = null
            if (file == null) failed += url
        }
        return file
    }

    private fun wanted(url: String) = !over && want == url && host.allowed()

    private fun fetch(url: String, copy: Copy, track: BorrowSubtitleTrack, stage: VeraSignStage?, lines: VeraSignLines): VeraSubtitleFile? {
        val link = host.link(copy.spec, copy.size) {} ?: return null
        val patience = BorrowPatience(link, link::hurry, link::again, busy = !free.value)
        val registered = synchronized(readsLock) {
            if (!wanted(url)) false else {
                reads = patience
                true
            }
        }
        if (!registered) {
            link.close()
            return null
        }
        // (what came in between link creation and registration)
        patience.busy(!free.value)
        if (!wanted(url)) patience.stop()
        val ticks = tick(patience)
        val prefetchRef = java.util.concurrent.atomic.AtomicReference<BorrowSubtitleMkv.FontPrefetch?>(null)
        val prefetchErr = java.util.concurrent.atomic.AtomicReference<Throwable?>(null)
        val textDone = java.util.concurrent.atomic.AtomicBoolean(false)
        var prefetchThread: Thread? = null
        var prefetchStarted = false
        try {
            patience.allow(TRACK_MS)
            if (track.ass && stage != null && copy.index.attachmentsAt >= 0 && patience.maxParallelReads > 1) {
                val headerAss = String(track.header, Charsets.UTF_8)
                prefetchStarted = true
                prefetchThread = Thread({
                    try {
                        prefetchRef.set(BorrowSubtitleMkv.prefetchFonts(patience, copy.index, headerAss, late = textDone::get))
                    } catch (t: Throwable) {
                        prefetchErr.set(t)
                    }
                }, "vera-sub-fonts").apply { isDaemon = true; start() }
            }
            // Reserve 1 worker slot for the font prefetch thread so total concurrent reads never exceed maxParallelReads.
            val textWorkers = if (prefetchStarted) (patience.maxParallelReads - 1).coerceAtLeast(1) else patience.maxParallelReads
            val text = try {
                BorrowSubtitleMkv.text(patience, copy.index, track, maxWorkers = textWorkers)
            } catch (e: BorrowRefused) {
                if (!prefetchStarted || e is BorrowBlocked) throw e
                // Host may reject concurrent connections while the font thread ran beside text(); stop prefetch and retry serially once.
                textDone.set(true)
                prefetchThread?.let { t ->
                    try { t.join() } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
                }
                prefetchThread = null
                if (prefetchErr.get() is BorrowStopped) throw BorrowStopped()
                BorrowSubtitleMkv.text(patience, copy.index, track, maxWorkers = 1)
            }
            textDone.set(true)
            if (track.ass && stage != null) {
                patience.allow(FONTS_MS)
                prefetchThread?.let { t ->
                    try { t.join() } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
                }
                prefetchThread = null
                if (prefetchErr.get() is BorrowStopped) throw BorrowStopped()
                val prefetched = prefetchRef.get()
                val fonts = if (prefetched != null) {
                    prefetched.finish(patience, text)
                } else {
                    // Prefetch didn't run or hit a transient/concurrency refusal before parsing attachments: fetch fonts under FONTS_MS.
                    BorrowSubtitleMkv.fonts(patience, copy.index, text)
                }
                if (!wanted(url)) return null
                for ((name, data) in fonts) stage.font(name, data)
            }
            val file = parse(text, track, lines.takeIf { stage != null })
            if (!wanted(url)) return null
            synchronized(loaded) { loaded[url] = file }
            return file
        } catch (e: BorrowStopped) {
            return null
        } catch (e: IOException) {
            Log.i(TAG, "not these subtitles: ${BorrowLog.words(e)}")
        } catch (e: RuntimeException) {
            Log.w(TAG, "not these subtitles: ${BorrowLog.words(e)}")
        } catch (e: OutOfMemoryError) {
            Log.w(TAG, "not these subtitles: ${BorrowLog.words(e)}")
        } finally {
            textDone.set(true)
            ticks.cancel()
            synchronized(readsLock) { if (reads === patience) reads = null }
            patience.stop()
            link.close()
            prefetchThread?.let { t ->
                try { t.join(500) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
            }
            Log.i(TAG, "a pick: ${link.requestCount} requests, ${link.byteCount} bytes")
        }
        return null
    }

    /** The player closes: everything stops at once */
    fun release() {
        val prev = synchronized(readsLock) {
            if (over) return
            over = true
            want = null
            reads
        }
        menuOpen = false
        stopLook()
        prev?.stop()
        scope.cancel()
        opened.clear()
        tracks.clear()
        synchronized(loaded) { loaded.clear() }
    }

    private companion object {
        fun parsed(text: String, track: BorrowSubtitleTrack, lines: VeraSignLines?) = VeraSubtitleFile.parse(
            text.toByteArray(), Format.Builder().setSampleMimeType(track.mime).setLanguage(track.lang).build(), VeraSubtitleClean.parserFactory(signs = true, lines = lines),
        )

        const val TAG = "VeraBorrowSub"
        const val SETTLE_MS = 250L
        const val TICK_MS = 500L
        const val WATCH_MS = 1_000L
        /** For one copy's index, for a track, and for its fonts; time the film needed the line for itself doesn't count */
        const val COPY_MS = 15_000L
        const val TRACK_MS = 45_000L
        const val FONTS_MS = 20_000L
        const val KEPT = 3
    }
}

/** [BorrowSubtitleHost] for the player that's on */
@OptIn(UnstableApi::class)
internal class BorrowSubtitlePlayer(
    private val host: PlayerHost, private val stream: JSONObject, private val length: () -> Long, private val sync: () -> Boolean,
) : BorrowSubtitleHost {
    override val filmMs get() = length()
    override val autoSync get() = sync()

    private val viewer get() = stream.optString("viewer")

    override fun allowed(): Boolean = (viewer.isEmpty() || VeraSaved.stremio?.viewer?.value?.id == viewer) &&
        (!stream.optBoolean("veraAdultAllowed") || VeraSaved.stremio?.veraAdultOn(viewer) == true)

    private fun guard() = VeraMediaGuard(stream, ::allowed)

    override fun permits(url: String, led: String?, dispositions: List<String>): Boolean =
        guard().let { it.permits(url) && it.permits(led) && dispositions.all(it::permitsDisposition) }

    override suspend fun copies(opened: List<String>): List<BorrowCopySpec>? {
        val app = VeraSaved.stremio ?: return null
        val what = JSONObject().put("type", stream.optString("metaType")).put("metaId", stream.optString("veraTitle"))
            .put("videoId", stream.optString("videoId")).put("hash", stream.optString("hash")).put("opened", JSONArray(opened))
        val method = "phone.veraSubtitleCopies"
        val all = (if (viewer.isEmpty()) app.veraCall(method, what) else app.veraCallForViewer(viewer, method, what)) as? JSONArray ?: return null
        return (0 until all.length()).map { all.getJSONObject(it) }.map { copy ->
            val headers = copy.optJSONObject("headers")
            BorrowCopySpec(copy.getString("url"), headers?.keys()?.asSequence()?.associateWith(headers::getString).orEmpty())
        }
    }

    override fun link(copy: BorrowCopySpec, size: Long, onBlocked: () -> Unit): BorrowLink? {
        val agent = "dxbi-tv/${BuildConfigVersion.name(host.activity)}"
        val place = copy.url.toHttpUrlOrNull() ?: return null
        val http = VeraHttp.streamClientBuilder().connectTimeout(8, TimeUnit.SECONDS).readTimeout(12, TimeUnit.SECONDS)
            .addNetworkInterceptor(VeraStreamHeaderInterceptor(place, copy.headers, agent))
        return BorrowLink(http, copy.url, agent, guard(), onBlocked, expects = size, reserve = BorrowPace.RESERVE)
    }

    override fun found(subtitles: List<LateSubtitle>) = host.addLateSubtitles(subtitles)
    override fun lost() = host.dropBorrowedSubtitles()
}
