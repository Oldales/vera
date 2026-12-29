package com.notdxbi.dxbi.tv.playback

import android.app.Activity
import android.app.ActivityManager
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.Process
import android.util.Log
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import com.notdxbi.dxbi.tv.BuildConfigVersion
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import java.io.IOException
import java.util.Collections
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject

/** Device-local preference for Settings > Player > Seek previews (on by default). */
object SeekPreviewPrefs {
    private const val PREFS = "vera-player"
    const val KEY = "player.seekPreviews"

    fun on(context: Context): Boolean =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY, true)

    fun set(context: Context, enabled: Boolean) {
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY, enabled).apply()
    }
}

sealed class SeekPreviewFrame {
    class Exact(val bitmap: Bitmap) : SeekPreviewFrame()
    class Nearest(val bitmap: Bitmap) : SeekPreviewFrame()
    data object Loading : SeekPreviewFrame()
    data object None : SeekPreviewFrame()
}

private data class SeekCandidateCopy(
    val url: String,
    val headers: Map<String, String>,
    val res: Int,
    val rateMbps: Double,
    val self: Boolean,
)

/**
 * The small pictures over the seek bar: finds a small copy of the film (or the film itself, when it's small), reads single keyframes
 * of it over [BorrowLink], decodes them with a software decoder on a thread of its own, and keeps them in [SeekPreviewCache].
 *
 * The film comes first. Nothing is asked while [SeekPreviewRules.envBlockReason] has a reason not to, and what is under way is
 * dropped as soon as there is one ([guardRead]). Off the screen (background, small window) it rests and has no decoder. It never moves the video.
 *
 * Main thread: what the seek bar calls, and the fields without a note. The worker has [decoder] and does all reading.
 */
@OptIn(UnstableApi::class)
class SeekPreviewController(
    private val activity: Activity,
    private val stream: JSONObject,
    private val isStreaming: Boolean,
    private val isLocal: Boolean,
    private val borrowBusy: () -> Boolean,
) : ComponentCallbacks2 {
    private val context = activity.applicationContext

    /** A copy of the same length is open: pictures can come */
    var available by mutableStateOf(false)
        private set

    /** Aspect ratio of the preview video frames (width / height). */
    var aspect by mutableFloatStateOf(16f / 9f)
        private set

    /** Incremented whenever a new frame lands or the cache is cleared so UI recomposes cleanly. */
    var generation by mutableIntStateOf(0)
        private set

    private val main = Handler(Looper.getMainLooper())
    private val scope = MainScope()
    /** Marked 18+ when it started, or by the time the copies were asked for */
    @Volatile private var adult = stream.optBoolean("veraAdultAllowed")
    private val viewerId = stream.optString("viewer")
    private val blockedUrls = Collections.synchronizedSet(HashSet<String>())
    /** [SeekPreviewCache.clearings] now: what's deleted from here on isn't written again */
    private val clearings = SeekPreviewCache.clearings

    private var exo: ExoPlayer? = null
    private var worker: HandlerThread? = null
    @Volatile private var workerHandler: Handler? = null
    @Volatile private var link: BorrowLink? = null
    /** One that is being tried */
    @Volatile private var opening: BorrowLink? = null
    @Volatile private var media: SeekPreviewMedia? = null
    @Volatile private var decoder: SeekPreviewDecoder? = null
    @Volatile private var cache: SeekPreviewCache? = null
    private var candidates: List<SeekCandidateCopy>? = null
    @Volatile private var durationMs = 0L
    @Volatile private var totalSlots = 0
    private var firstFrameSeen = false
    /** Looking for a copy, or done with that */
    private var started = false
    @Volatile private var closed = false
    @Volatile private var revoked = false
    @Volatile private var onScreen = true
    @Volatile private var hadBandwidthStall = false
    private var bufferSinceMs = -1L
    private var recentSeek = false
    @Volatile private var saidWhyNot: String? = null
    @Volatile private var snapBuffering = false
    @Volatile private var snapBufferedMs = 0L
    @Volatile private var snapBorrowBusy = false
    @Volatile private var draggingSlot: Int? = null
    /** Reading for nobody's finger: a drag needn't wait for it */
    @Volatile private var readingAhead = false
    @Volatile private var activeBatchCenter: Int? = null
    @Volatile private var usedMs = 0L

    /** Main: a request for this drag is out, and since when there was nothing to show */
    private var coming = false
    private var waitingSinceMs = 0L

    // The worker's own
    /** Fetched ahead once, whether it worked or not: not again while nobody drags (`ahead` in the spec) */
    private val tried = HashSet<Int>()
    /** No picture can be had there */
    private val failed = HashSet<Int>()
    private var unreadable = 0
    /** In a row */
    private var brokenReads = 0
    private val seenFrameSizes = ArrayDeque<Int>(64)
    private val dragRun = Runnable { draggingSlot?.let { fetch(SeekPreviewMode.DRAG, it) } }
    private val idleRun = Runnable { if (draggingSlot == null) fetch(SeekPreviewMode.IDLE, -1) }

    // Telemetry (local logcat only, no URLs or titles)
    private var decodeCount = 0
    private var totalDecodeMs = 0L
    private var maxDecodeMs = 0L

    private val playerListener = object : Player.Listener {
        override fun onRenderedFirstFrame() {
            if (!firstFrameSeen && !closed) {
                firstFrameSeen = true
                look()
            }
        }

        override fun onPositionDiscontinuity(old: Player.PositionInfo, new: Player.PositionInfo, reason: Int) {
            if (reason == Player.DISCONTINUITY_REASON_SEEK || reason == Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT) {
                recentSeek = true
                bufferSinceMs = -1L
            }
        }

        override fun onPlaybackStateChanged(state: Int) {
            syncPlayerSnapshot()
            when (state) {
                Player.STATE_BUFFERING -> {
                    if (firstFrameSeen && !recentSeek && exo?.playWhenReady == true && bufferSinceMs < 0L) {
                        bufferSinceMs = now()
                    }
                    stopReading()
                }
                Player.STATE_READY -> {
                    if (bufferSinceMs >= 0L) {
                        val waitedMs = now() - bufferSinceMs
                        if (waitedMs >= STALL_THRESHOLD_MS && !recentSeek) hadBandwidthStall = true
                    }
                    bufferSinceMs = -1L
                    recentSeek = false
                    look()
                }
                else -> bufferSinceMs = -1L
            }
        }
    }

    private fun syncPlayerSnapshot() {
        val player = exo ?: return
        snapBuffering = player.playbackState == Player.STATE_BUFFERING
        snapBufferedMs = if (player.isLoading) player.totalBufferedDuration else Long.MAX_VALUE
        snapBorrowBusy = borrowBusy()
    }

    fun start(player: ExoPlayer) {
        if (closed || exo != null) return
        exo = player
        syncPlayerSnapshot()
        player.addListener(playerListener)
        activity.registerComponentCallbacks(this)
        scope.launch {
            while (true) {
                delay(IDLE_TICK_MS)
                look()
            }
        }
    }

    /** Every few seconds, and when the film plays again: whether there's something to do, or to stop */
    private fun look() {
        if (closed || revoked) return
        syncPlayerSnapshot()
        val shown = !stopped && !activity.isInPictureInPictureMode
        if (shown != onScreen) {
            onScreen = shown
            if (!shown) stopReading()
        }
        if (!stillAllowed()) {
            // (before anything was opened there's nothing to take back: the viewer may only not be known yet)
            if (cache != null || opening != null) revoke()
            return
        }
        // (a player that already showed its first picture when we came says it by playing)
        if (exo?.playbackState == Player.STATE_READY && (exo?.currentPosition ?: 0) > 0) firstFrameSeen = true
        if (!onScreen || now() - usedMs > DECODER_REST_MS && draggingSlot == null) workerHandler?.post { decoder?.release() }
        if (!onScreen) return
        if (!started && firstFrameSeen) scheduleStart() else if (available) wakeIdle()
    }

    private var stopped = false
    fun onActivityStop() { stopped = true; look() }
    fun onActivityStart() { stopped = false; look() }

    private fun stopReading() {
        link?.hurry()
        opening?.close()
    }

    fun onDragStart(targetMs: Long) {
        if (closed || !available) return
        coming = false
        waitingSinceMs = now()
        syncPlayerSnapshot()
        draggingSlot = SeekPreviewRules.slotOfMs(targetMs, totalSlots)
        if (readingAhead) link?.hurry()
        requestDrag()
    }

    fun onDragMove(targetMs: Long) {
        if (closed || !available) return
        val slot = SeekPreviewRules.slotOfMs(targetMs, totalSlots)
        if (draggingSlot == slot) return
        syncPlayerSnapshot()
        draggingSlot = slot
        val center = activeBatchCenter
        if (center != null && abs(slot - center) > SeekPreviewRules.COARSE_STEP_SLOTS) link?.hurry()
        requestDrag()
    }

    fun onDragEnd() {
        draggingSlot = null
        coming = false
        if (available && !closed) wakeIdle()
    }

    /** What to show for [targetMs], from memory alone. [SeekPreviewFrame.None]: the plain time, as without previews. */
    fun frameAt(targetMs: Long): SeekPreviewFrame {
        val c = cache
        if (c == null || closed || !available || totalSlots <= 0 || !stillAllowed()) return SeekPreviewFrame.None
        val slot = SeekPreviewRules.slotOfMs(targetMs, totalSlots)
        c.get(slot, allowDisk = false)?.let { waitingSinceMs = now(); return SeekPreviewFrame.Exact(it) }
        SeekPreviewRules.nearestCached(slot, c.ramSlots())?.let { near ->
            c.get(near, allowDisk = false)?.let { waitingSinceMs = now(); return SeekPreviewFrame.Nearest(it) }
        }
        return if (SeekPreviewRules.mayWait(coming, now() - waitingSinceMs)) SeekPreviewFrame.Loading else SeekPreviewFrame.None
    }

    @Suppress("OVERRIDE_DEPRECATION")
    override fun onLowMemory() = forgetPictures()
    override fun onConfigurationChanged(newConfig: Configuration) = Unit
    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) { if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) forgetPictures() }

    private fun forgetPictures() {
        cache?.clearRam()
        generation++
    }

    fun release() {
        if (closed) return
        closed = true
        available = false
        scope.cancel()
        main.removeCallbacksAndMessages(null)
        activity.unregisterComponentCallbacks(this)
        exo?.removeListener(playerListener)
        exo = null
        link?.close()
        opening?.close()
        val t = worker
        val h = workerHandler
        worker = null
        workerHandler = null
        h?.removeCallbacksAndMessages(null)
        h?.post {
            link?.close() // (one that opened just now)
            decoder?.release()
            cache?.clearRam()
            logSummary(link?.requestCount ?: 0, link?.byteCount ?: 0L)
            t?.quitSafely()
        }
    }

    private fun now() = System.nanoTime() / 1_000_000L

    private fun viewerMatches(): Boolean =
        viewerId.isEmpty() || VeraSaved.stremio?.viewer?.value?.id == viewerId

    private fun stillAllowed(): Boolean {
        if (closed || revoked) return false
        if (!viewerMatches()) return false
        if (adult && VeraSaved.stremio?.veraAdultOn(viewerId) != true) return false
        return true
    }

    /** Another viewer, or 18+ went off: nothing of it stays. From any thread. */
    private fun revoke() {
        if (revoked) return
        revoked = true
        link?.close()
        opening?.close()
        cache?.clearRam()
        workerHandler?.post { decoder?.release() }
        main.post { available = false; generation++ }
        Log.i(TAG, "revoked: cleared preview state and RAM cache")
    }

    /** It won't work with this copy, or the host said no */
    private fun giveUp(why: String) {
        Log.i(TAG, "preview stopped: $why")
        link?.close()
        cache?.clearRam()
        decoder?.release()
        main.post { available = false; generation++ }
    }

    private fun currentEnv(paceLeft: Long): SeekPreviewEnv {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val (bucket, _) = VeraNetSpeed.currentNetwork(context)
        val metered = cm?.isActiveNetworkMetered ?: true
        val speedMbps = VeraNetSpeed.peek(context)?.mbps
        val am = context.getSystemService(ActivityManager::class.java)
        return SeekPreviewEnv(
            enabled = SeekPreviewPrefs.on(context),
            onScreen = onScreen,
            wifiOrEthernet = bucket == "wifi" || bucket == "ethernet",
            metered = metered,
            vpn = bucket == "vpn",
            speedMbps = speedMbps,
            hadBandwidthStall = hadBandwidthStall,
            lowRam = am?.isLowRamDevice != false,
            maxHeapBytes = Runtime.getRuntime().maxMemory(),
            cpuCores = Runtime.getRuntime().availableProcessors(),
            streaming = isStreaming,
            localFile = isLocal,
            videoBuffering = snapBuffering,
            borrowPriming = snapBorrowBusy,
            borrowStarving = false,
            bufferedMs = snapBufferedMs,
            paceLeft = paceLeft,
        )
    }

    private fun scheduleStart() {
        if (started || closed) return
        started = true
        scope.launch {
            delay(SETTLE_AFTER_FIRST_FRAME_MS)
            if (!open()) started = false // (the next [look] tries again)
        }
    }

    /** False: not now */
    private suspend fun open(): Boolean {
        if (!stillAllowed()) return false
        syncPlayerSnapshot()
        val env = withContext(Dispatchers.Default) { currentEnv(SeekPreviewRules.FULL_BUCKET) }
        SeekPreviewRules.envBlockReason(env)?.let { why ->
            if (why != saidWhyNot) Log.i(TAG, "not now: $why")
            saidWhyNot = why
            return false
        }
        val videoMs = exo?.duration?.takeIf { it != C.TIME_UNSET && it > 0L } ?: return false
        val copies = candidates ?: (fetchCandidates() ?: return false).also { candidates = it }
        if (copies.isEmpty()) {
            Log.i(TAG, "no small copy")
            return true
        }
        ensureWorker()
        workerHandler?.post { openFirstEligible(copies, videoMs) }
        return true
    }

    /** Null: the page didn't say */
    private suspend fun fetchCandidates(): List<SeekCandidateCopy>? {
        val app = VeraSaved.stremio ?: return null
        val what = JSONObject()
            .put("type", stream.optString("metaType"))
            .put("metaId", stream.optString("veraTitle"))
            .put("videoId", stream.optString("videoId"))
            .put("hash", stream.optString("hash"))
        val said = try {
            if (viewerId.isEmpty()) app.veraCall("phone.veraSeekPreviewCopies", what)
            else app.veraCallForViewer(viewerId, "phone.veraSeekPreviewCopies", what)
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            Log.w(TAG, "the copies weren't told: ${BorrowLog.words(e)}")
            null
        } as? JSONObject
        val raw = said?.optJSONArray("copies") ?: return null
        // (its mark can come after the video started)
        if (said.optBoolean("adult")) adult = true
        if (!stillAllowed()) return null
        val out = ArrayList<SeekCandidateCopy>(raw.length())
        for (i in 0 until raw.length()) {
            val obj = raw.optJSONObject(i) ?: continue
            val url = obj.optString("url")
            if (url.isEmpty() || url in blockedUrls) continue
            val hObj = obj.optJSONObject("headers")
            val headers = hObj?.keys()?.asSequence()?.associateWith(hObj::getString).orEmpty()
            out += SeekCandidateCopy(
                url = url,
                headers = headers,
                res = obj.optInt("res", 0),
                rateMbps = obj.optDouble("rate", 0.0),
                self = obj.optBoolean("self", false),
            )
        }
        return out
    }

    private fun ensureWorker() {
        if (worker != null) return
        val t = HandlerThread("VeraSeekDecode", Process.THREAD_PRIORITY_BACKGROUND)
        t.start()
        worker = t
        workerHandler = Handler(t.looper)
    }

    private fun makeLink(copy: SeekCandidateCopy): BorrowLink? {
        val agent = "dxbi-tv/${BuildConfigVersion.name(context)}"
        val place = copy.url.toHttpUrlOrNull() ?: return null
        val builder = VeraHttp.streamClientBuilder()
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(12, TimeUnit.SECONDS)
            .addNetworkInterceptor(VeraStreamHeaderInterceptor(place, copy.headers, agent))
        val guard = VeraMediaGuard(stream, ::stillAllowed)
        return BorrowLink(builder, copy.url, agent, guard, onBlocked = {
            blockedUrls += copy.url
            Log.i(TAG, "donor blocked by media guard")
        })
    }

    private fun openFirstEligible(candidates: List<SeekCandidateCopy>, videoMs: Long) {
        for (copy in candidates) {
            if (closed || !stillAllowed()) return
            if (copy.url in blockedUrls) continue
            val candidateLink = makeLink(copy) ?: continue
            val block = SeekPreviewRules.envBlockReason(currentEnv(candidateLink.left))
                ?: "low allowance".takeIf { !SeekPreviewRules.maySpendPace(SeekPreviewMode.IDLE, candidateLink.left) }
            if (block != null) return tryAgainLater(block)
            opening = candidateLink
            guardRead { opening?.close() }
            var kept = false
            try {
                kept = use(copy, candidateLink, SeekPreviewIndex.open(candidateLink), videoMs)
                if (kept) return
            } catch (e: BorrowStopped) {
                if (closed || !stillAllowed()) return
                return tryAgainLater("the film needs the line")
            } catch (e: IOException) {
                Log.i(TAG, "not this copy: ${BorrowLog.words(e)}")
            } catch (e: RuntimeException) { // (a damaged index: a number points outside it)
                Log.i(TAG, "not this copy: ${BorrowLog.words(e)}")
            } catch (e: OutOfMemoryError) { // (an index too large for this phone)
                Log.w(TAG, "not this copy: ${BorrowLog.words(e)}")
            } finally {
                opening = null
                reading++ // (nobody watches it any more)
                if (!kept) candidateLink.close()
            }
        }
        Log.i(TAG, "no small copy could be used")
    }

    private fun tryAgainLater(why: String) {
        Log.i(TAG, "opening waits: $why")
        main.post { started = false }
    }

    /** Whether pictures come from this copy from now on */
    private fun use(copy: SeekCandidateCopy, from: BorrowLink, parsed: SeekPreviewMedia, videoMs: Long): Boolean {
        if (!stillAllowed()) { revoke(); return false }
        if (!SeekPreviewRules.donorEligible(videoMs, facts(parsed))) {
            Log.i(TAG, "not this copy: ${parsed.durationMs} ms, the film has $videoMs")
            return false
        }
        val dec = SeekPreviewDecoder(parsed)
        if (!dec.open()) return false
        usedMs = now()
        link = from
        media = parsed
        decoder = dec
        durationMs = videoMs
        totalSlots = SeekPreviewRules.totalSlots(videoMs)
        cache = SeekPreviewCache(
            cacheRoot = SeekPreviewCache.rootDir(context.cacheDir),
            viewerId = viewerId,
            title = "${stream.optString("veraTitle")}|${stream.optString("videoId")}",
            copy = "${parsed.durationMs}|${parsed.fileSize}|${parsed.width}x${parsed.height}",
            diskEnabled = !adult,
            since = clearings,
        )
        main.post {
            if (!closed && stillAllowed()) {
                aspect = parsed.aspect
                available = true
                generation++
                wakeIdle()
            }
        }
        Log.i(
            TAG,
            "ready: ${if (parsed.isMp4) "mp4" else "mkv"} ${parsed.codec.mime} ${parsed.width}x${parsed.height} " +
                "${"%.2f".format(java.util.Locale.ROOT, parsed.actualRateMbps)} Mb/s, ${parsed.keyframes.size} keyframes, self=${copy.self}",
        )
        return true
    }

    /** What [SeekPreviewIndex.open] let through is 8-bit SDR in a codec it knows */
    private fun facts(m: SeekPreviewMedia) = SeekPreviewDonor(
        durationMs = m.durationMs, res = m.height, rateMbps = m.actualRateMbps, eightBitSdr = true, codecSupported = true, adultAllowed = stillAllowed(),
    )

    /** While the worker reads: [stop] as soon as the film, the network or the viewer says so */
    private fun guardRead(stop: () -> Unit) {
        reading++
        val mine = reading
        scope.launch {
            while (reading == mine && !closed) {
                syncPlayerSnapshot()
                if (!stillAllowed()) return@launch revoke()
                val why = withContext(Dispatchers.Default) { SeekPreviewRules.envBlockReason(currentEnv(SeekPreviewRules.FULL_BUCKET)) }
                if (why != null && reading == mine) return@launch stop()
                delay(WATCH_MS)
            }
        }
    }

    /** Goes up with each read, and when it's over */
    @Volatile private var reading = 0

    private fun requestDrag() {
        val h = workerHandler ?: return
        h.removeCallbacks(dragRun) // (only the finger's place now counts)
        h.post(dragRun)
    }

    private fun wakeIdle() {
        val h = workerHandler ?: return
        if (draggingSlot != null || !onScreen) return
        h.removeCallbacks(idleRun)
        h.post(idleRun)
    }

    /** The worker: a drag's request went out, or there is none any more */
    private fun tellComing(now: Boolean) {
        main.post {
            if (closed || coming == now || now && draggingSlot == null) return@post
            coming = now
            generation++
            if (now) main.postDelayed({ if (!closed) generation++ }, SeekPreviewRules.MOST_WAIT_MS + 20)
        }
    }

    private fun fetch(mode: SeekPreviewMode, targetSlot: Int) {
        try {
            fetchBatch(mode, targetSlot)
        } finally {
            readingAhead = false
            activeBatchCenter = null
            reading++
        }
        // (a finger that moved on has its own request waiting)
        if (mode != SeekPreviewMode.DRAG || draggingSlot != targetSlot) return
        tellComing(false)
        // Held back or stopped, and the finger rests there: again in a moment, since it won't ask itself
        if (!closed && available && targetSlot !in failed && cache?.ramSlots()?.contains(targetSlot) == false) workerHandler?.postDelayed(dragRun, DRAG_AGAIN_MS)
    }

    private fun fetchBatch(mode: SeekPreviewMode, targetSlot: Int) {
        val m = media ?: return
        val dec = decoder ?: return
        val c = cache ?: return
        val from = link ?: return
        if (closed || !available || !onScreen) return
        if (!stillAllowed()) return revoke()
        val drag = mode == SeekPreviewMode.DRAG

        // Those saved on the phone first: they cost no request, also while the film buffers
        val known = c.ramSlots() + failed
        var slots = if (drag) SeekPreviewRules.nextDragBatch(targetSlot, totalSlots, known) else SeekPreviewRules.nextIdleBatch(totalSlots, known + tried)
        slots = slots.filter { slot ->
            if (!drag) tried += slot
            val saved = c.get(slot) != null
            if (saved) showNew()
            !saved
        }
        if (drag && !SeekPreviewRules.worthAsking(targetSlot, slots)) return

        from.again() // (before the look at the film: a stop that comes after it counts)
        val env = currentEnv(from.left)
        if (!SeekPreviewRules.canFetch(mode, env, durationMs, facts(m))) {
            tried -= slots.toSet()
            sayHeldBack(mode, SeekPreviewRules.envBlockReason(env) ?: "${from.left / SeekPreviewRules.ONE_REQ} requests left, ${env.bufferedMs} ms of film")
            return
        }

        // One keyframe can be the nearest to several places. In the file's order, none over another.
        val wanted = LinkedHashMap<SeekKeyframe, MutableList<Int>>()
        for (slot in slots) {
            val kf = m.keyframeForSlot(slot)
            if (kf == null || kf.offset !in 0 until m.fileSize) failed += slot else wanted.getOrPut(kf) { ArrayList() } += slot
        }
        val window = SeekPreviewRules.adaptiveWindow(seenFrameSizes.toList(), m.is720p)
        fun length(kf: SeekKeyframe) = minOf((if (m.isMp4) kf.length else window).toLong(), m.roomAt(kf)).toInt()
        var sum = 0
        val now = wanted.keys.takeWhile { kf -> (sum == 0 || sum + length(kf) <= SeekPreviewRules.MOST_BATCH_BYTES).also { sum += length(kf) } }
        val pieces = ArrayList<BorrowPiece>()
        val asked = ArrayList<SeekKeyframe>()
        for (kf in now.sortedBy { it.offset }) {
            if (pieces.isNotEmpty() && kf.offset < pieces.last().end) continue
            pieces += BorrowPiece(kf.offset, length(kf))
            asked += kf
        }
        // (what isn't in this request comes in a later one)
        tried -= (wanted.keys - asked.toSet()).flatMap { wanted.getValue(it) }.toSet()
        if (pieces.isEmpty()) return

        if (drag) {
            activeBatchCenter = targetSlot
            tellComing(true)
        } else {
            readingAhead = true
            if (draggingSlot != null) { tried -= slots.toSet(); return }
        }
        guardRead { link?.hurry() }
        var savedAny = false
        val left = asked.toMutableSet()
        try {
            val blobs = from.read(pieces)
            readingAhead = false
            brokenReads = 0
            // The one under the finger first
            for (i in asked.indices.sortedBy { i -> if (drag) wanted.getValue(asked[i]).minOf { abs(it - targetSlot) } else i }) {
                if (closed || !onScreen) break
                if (!stillAllowed()) { revoke(); break }
                val finger = draggingSlot
                if (!drag && finger != null || drag && finger != null && abs(finger - targetSlot) > SeekPreviewRules.COARSE_STEP_SLOTS) break
                val places = wanted.getValue(asked[i])
                val sample = sampleOf(m, asked[i], blobs[i], from, mode)
                val bmp = sample?.let { SeekPreviewIndex.lengthPrefixedToAnnexB(it, m.nalLenSize, m.contentStripPrefix) }?.let(dec::decode)
                usedMs = now()
                left -= asked[i]
                if (!stillAllowed()) { revoke(); break }
                if (bmp == null) {
                    failed += places
                    if (decodeCount == 0 && ++unreadable >= SeekPreviewRules.MOST_FAILED) return giveUp("no picture could be read")
                    continue
                }
                decodeCount++
                totalDecodeMs += dec.lastDecodeMs
                maxDecodeMs = maxOf(maxDecodeMs, dec.lastDecodeMs)
                for (slot in places) c.put(slot, bmp)
                showNew()
                for (slot in places) c.save(slot, bmp, stillAllowed())
                savedAny = true
                if (!drag) Thread.sleep(IDLE_DECODE_YIELD_MS)
            }
        } catch (e: BorrowStopped) {
            // The film, or a finger that moved on, wanted it to stop
        } catch (e: BorrowRefused) {
            giveUp(BorrowLog.words(e))
        } catch (e: IOException) {
            Log.i(TAG, "pictures couldn't be read: ${BorrowLog.words(e)}")
            if (++brokenReads >= MOST_BROKEN_READS) giveUp("the link doesn't answer")
        } catch (e: OutOfMemoryError) {
            giveUp(BorrowLog.words(e))
        }
        // (those that weren't got to are asked for again)
        tried -= left.flatMap { wanted.getValue(it) }.toSet()
        if (savedAny) c.trimDisk()
    }

    private fun sayHeldBack(mode: SeekPreviewMode, why: String) {
        val now = "$mode: $why"
        if (now != saidWhyNot) Log.i(TAG, "not now: $now")
        saidWhyNot = now
    }

    private fun showNew() {
        main.post { if (!closed) generation++ }
    }

    /** The keyframe's bytes. An MKV doesn't say how long it is: when it's longer than was guessed, the rest is asked for. */
    private fun sampleOf(m: SeekPreviewMedia, kf: SeekKeyframe, blob: ByteArray, from: BorrowLink, mode: SeekPreviewMode): ByteArray? {
        if (m.isMp4) return blob
        var found = SeekPreviewIndex.extractMkvVideoFrame(blob, m.trackNumber)
        if (found is MkvFrameResult.NeedMore) {
            val more = minOf(found.neededBytes.toLong(), m.fileSize - kf.offset, SeekPreviewRules.MOST_FRAME_BYTES.toLong()).toInt() - blob.size
            if (more <= 0) return null
            if (!SeekPreviewRules.maySpendPace(mode, from.left)) throw BorrowStopped() // (later, when the host allows more)
            found = SeekPreviewIndex.extractMkvVideoFrame(blob + from.read(kf.offset + blob.size, more), m.trackNumber)
        }
        val payload = (found as? MkvFrameResult.Ready)?.payload ?: return null
        if (seenFrameSizes.size >= 64) seenFrameSizes.removeFirst()
        seenFrameSizes.addLast(payload.size)
        return payload
    }

    private fun logSummary(reqs: Int, bytes: Long) {
        val avgMs = if (decodeCount > 0) totalDecodeMs / decodeCount else 0L
        val diskBytes = cache?.diskBytesWritten ?: 0L
        val diskFrames = cache?.diskFramesWritten ?: 0
        Log.i(
            TAG,
            "summary: frames=$decodeCount avgMs=$avgMs maxMs=$maxDecodeMs reqs=$reqs bytes=$bytes diskFrames=$diskFrames diskBytes=$diskBytes",
        )
    }

    private companion object {
        const val TAG = "VeraSeekPreview"
        const val SETTLE_AFTER_FIRST_FRAME_MS = 400L
        const val IDLE_TICK_MS = 3_000L
        const val IDLE_DECODE_YIELD_MS = 10L
        const val STALL_THRESHOLD_MS = 2_000L
        const val MOST_BROKEN_READS = 3
        const val DRAG_AGAIN_MS = 500L
        /** How often a read looks whether it should stop */
        const val WATCH_MS = 250L
        /** A decoder nobody used for this long is given back */
        const val DECODER_REST_MS = 20_000L
    }
}
