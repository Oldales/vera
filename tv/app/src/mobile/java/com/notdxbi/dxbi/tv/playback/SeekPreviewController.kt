package com.notdxbi.dxbi.tv.playback

import android.app.ActivityManager
import android.content.Context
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
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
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
 * Coordinates zero-server seek previews (C2) for the phone player:
 * - Waits until first frame renders and checks all hard off-switches (Wi-Fi/Ethernet, unmetered, no VPN,
 *   >= 15 Mb/s if known, non-low-RAM, >= 256 MB heap, >= 4 cores, streaming non-local file, setting on).
 * - Fetches candidate 8-bit SDR <= 720p <= 5 Mb/s copies through `phone.veraSeekPreviewCopies` (live 18+
 *   verdict + viewer check + cached-only).
 * - Uses a dedicated low-priority `HandlerThread("VeraSeekDecode")` and a single persistent software
 *   `MediaCodec` decoder so hardware 4K playback never stalls or loses its decoder.
 * - Strictly yields to the film and Borrow Audio (`IDLE_FLOOR = 80`, `DRAG_FLOOR = 40`, pauses while
 *   buffering or while borrowed sound is busy).
 * - Never writes adult (18+) frames to disk; revoking 18+ wipes memory and stops previews immediately.
 * - Never seeks ExoPlayer.
 */
@OptIn(UnstableApi::class)
class SeekPreviewController(
    private val context: Context,
    private val stream: JSONObject,
    private val isStreaming: Boolean,
    private val isLocal: Boolean,
    private val borrowBusy: () -> Boolean,
) {
    /** True once an eligible, same-length 8-bit SDR donor copy is indexed and ready. */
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
    private val isAdultTitle = stream.optBoolean("veraAdultAllowed")
    private val viewerId = stream.optString("viewer")
    private val blockedUrls = Collections.synchronizedSet(HashSet<String>())
    private val inFlightSlots = Collections.synchronizedSet(HashSet<Int>())
    private val seenFrameSizes = ArrayDeque<Int>(64)

    private var exo: ExoPlayer? = null
    private var worker: HandlerThread? = null
    private var workerHandler: Handler? = null
    private var link: BorrowLink? = null
    private var media: SeekPreviewMedia? = null
    private var decoder: SeekPreviewDecoder? = null
    private var cache: SeekPreviewCache? = null
    private var durationMs = 0L
    private var totalSlots = 0
    private var firstFrameSeen = false
    private var started = false
    private var closed = false
    private var revoked = false
    private var hadBandwidthStall = false
    private var bufferSinceMs = -1L
    private var recentSeek = false
    @Volatile private var snapBuffering = false
    @Volatile private var snapBufferedMs = 0L
    @Volatile private var snapBorrowBusy = false
    private var draggingSlot: Int? = null
    private var activeBatchCenter: Int? = null
    private var lastDiskScanMs = 0L
    private var diskKnownSlots: Set<Int> = emptySet()

    // Telemetry (local logcat only, no URLs or titles)
    private var decodeCount = 0
    private var totalDecodeMs = 0L
    private var maxDecodeMs = 0L

    private val playerListener = object : Player.Listener {
        override fun onRenderedFirstFrame() {
            if (!firstFrameSeen && !closed) {
                firstFrameSeen = true
                scheduleStart()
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
                        bufferSinceMs = System.nanoTime() / 1_000_000L
                    }
                    // Interrupt any background batch while the film buffers
                    link?.hurry()
                }
                Player.STATE_READY -> {
                    if (bufferSinceMs >= 0L) {
                        val waitedMs = System.nanoTime() / 1_000_000L - bufferSinceMs
                        if (waitedMs >= STALL_THRESHOLD_MS && !recentSeek) hadBandwidthStall = true
                    }
                    bufferSinceMs = -1L
                    recentSeek = false
                    link?.again()
                    if (!started && firstFrameSeen && !closed && !revoked) scheduleStart()
                    else wakeIdle()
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
        if (closed) return
        exo = player
        syncPlayerSnapshot()
        player.addListener(playerListener)
        scope.launch {
            while (!closed) {
                delay(IDLE_TICK_MS)
                syncPlayerSnapshot()
                if (!stillAllowed()) {
                    revoke()
                    break
                }
                if (!started && firstFrameSeen && !closed && !revoked) scheduleStart()
                else if (available && draggingSlot == null) wakeIdle()
            }
        }
    }

    fun onDragStart(targetMs: Long) {
        if (closed || !available) return
        if (!stillAllowed()) return revoke()
        syncPlayerSnapshot()
        val slot = SeekPreviewRules.slotOfMs(targetMs, totalSlots)
        draggingSlot = slot
        requestDrag(slot)
    }

    fun onDragMove(targetMs: Long) {
        if (closed || !available) return
        if (!stillAllowed()) return revoke()
        syncPlayerSnapshot()
        val slot = SeekPreviewRules.slotOfMs(targetMs, totalSlots)
        if (draggingSlot == slot) return
        draggingSlot = slot
        val center = activeBatchCenter
        if (center != null && abs(slot - center) > SeekPreviewRules.COARSE_STEP_SLOTS) {
            link?.hurry()
        }
        requestDrag(slot)
    }

    fun onDragEnd() {
        draggingSlot = null
        activeBatchCenter = null
        wakeIdle()
    }

    /** UI-thread RAM-only lookup. Never blocks on disk I/O or network. */
    fun frameAt(targetMs: Long): SeekPreviewFrame {
        if (closed || !available || totalSlots <= 0) return SeekPreviewFrame.None
        if (!stillAllowed()) {
            revoke()
            return SeekPreviewFrame.None
        }
        val c = cache ?: return SeekPreviewFrame.None
        val slot = SeekPreviewRules.slotOfMs(targetMs, totalSlots)
        c.get(slot, allowDisk = false)?.let { return SeekPreviewFrame.Exact(it) }
        val near = SeekPreviewRules.nearestCached(slot, ramCachedSlots())
        if (near != null) {
            c.get(near, allowDisk = false)?.let { return SeekPreviewFrame.Nearest(it) }
        }
        return SeekPreviewFrame.Loading
    }

    private fun ramCachedSlots(): Set<Int> = cache?.ramSlots().orEmpty()

    fun onTrimMemory() {
        cache?.clearRam()
        main.post { generation++ }
    }

    fun release() {
        if (closed) return
        closed = true
        available = false
        scope.cancel()
        main.removeCallbacksAndMessages(null)
        exo?.removeListener(playerListener)
        exo = null
        val oldLink = link
        link = null
        val finalReqs = oldLink?.requestCount ?: 0
        val finalBytes = oldLink?.byteCount ?: 0L
        oldLink?.close()
        val h = workerHandler
        val t = worker
        workerHandler = null
        worker = null
        if (h != null) {
            h.post {
                decoder?.release()
                decoder = null
                if (isAdultTitle || revoked) cache?.clearRam()
                logSummary(finalReqs, finalBytes)
                t?.quitSafely()
            }
        } else {
            if (isAdultTitle || revoked) cache?.clearRam()
            t?.quitSafely()
        }
    }

    private fun viewerMatches(): Boolean =
        viewerId.isEmpty() || VeraSaved.stremio?.viewer?.value?.id == viewerId

    private fun stillAllowed(): Boolean {
        if (closed || revoked) return false
        if (!viewerMatches()) return false
        if (isAdultTitle && VeraSaved.stremio?.veraAdultOn(viewerId) != true) return false
        return true
    }

    private fun revoke() {
        if (revoked) return
        revoked = true
        available = false
        cache?.clearRam()
        link?.close()
        link = null
        main.post { generation++ }
        Log.i(TAG, "revoked: cleared preview state and RAM cache")
    }

    private fun currentEnv(paceLeft: Long): SeekPreviewEnv {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val (bucket, _) = VeraNetSpeed.currentNetwork(context)
        val metered = cm?.isActiveNetworkMetered ?: true
        val speedMbps = VeraNetSpeed.peek(context)?.mbps
        val am = context.getSystemService(ActivityManager::class.java)
        return SeekPreviewEnv(
            enabled = SeekPreviewPrefs.on(context),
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
            if (closed || !stillAllowed()) return@launch
            syncPlayerSnapshot()
            val block = SeekPreviewRules.envBlockReason(currentEnv(SeekPreviewRules.FULL_BUCKET))
            if (block != null) {
                if (block == "video buffering" || block == "borrow busy") {
                    started = false
                }
                Log.i(TAG, "disabled: $block")
                return@launch
            }
            val candidates = fetchCandidates()
            if (candidates.isEmpty() || closed || !stillAllowed()) {
                Log.i(TAG, "no eligible small copy found")
                return@launch
            }
            val videoMs = exo?.duration?.takeIf { it != C.TIME_UNSET && it > 0L } ?: 0L
            ensureWorker()
            workerHandler?.post { openFirstEligible(candidates, videoMs) }
        }
    }

    private suspend fun fetchCandidates(): List<SeekCandidateCopy> {
        val app = VeraSaved.stremio ?: run { Log.i(TAG, "bridge not ready"); return emptyList() }
        val what = JSONObject()
            .put("type", stream.optString("metaType"))
            .put("metaId", stream.optString("veraTitle"))
            .put("videoId", stream.optString("videoId"))
            .put("hash", stream.optString("hash"))
        val raw = try {
            if (viewerId.isEmpty()) app.veraCall("phone.veraSeekPreviewCopies", what)
            else app.veraCallForViewer(viewerId, "phone.veraSeekPreviewCopies", what)
        } catch (e: Exception) {
            Log.w(TAG, "veraSeekPreviewCopies failed: ${e.message}")
            return emptyList()
        } as? JSONArray ?: run {
            Log.i(TAG, "veraSeekPreviewCopies returned non-array")
            return emptyList()
        }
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
        if (closed || !stillAllowed()) return
        for (copy in candidates) {
            if (closed || !stillAllowed()) return
            if (copy.url in blockedUrls) continue
            val candidateLink = makeLink(copy) ?: continue
            try {
                val block = SeekPreviewRules.envBlockReason(currentEnv(candidateLink.left))
                if (block != null) {
                    Log.i(TAG, "open paused: $block")
                    candidateLink.close()
                    if (block == "video buffering" || block == "borrow busy") started = false
                    return
                }
                val parsed = SeekPreviewIndex.open(candidateLink)
                if (!stillAllowed()) {
                    candidateLink.close()
                    revoke()
                    return
                }
                val lenOk = videoMs <= 0L || copy.self || BorrowRules.sameLength(videoMs, parsed.durationMs)
                if (!lenOk) {
                    Log.i(TAG, "skipping donor with mismatched duration (${parsed.durationMs} vs $videoMs)")
                    candidateLink.close()
                    continue
                }
                val donor = SeekPreviewDonor(
                    durationMs = parsed.durationMs,
                    hasCopyMap = false,
                    res = parsed.height,
                    rateMbps = parsed.actualRateMbps,
                    eightBitSdr = true,
                    codecSupported = true,
                    ready = true,
                    adultAllowed = stillAllowed(),
                )
                val targetDur = if (videoMs > 0L) videoMs else parsed.durationMs
                if (!SeekPreviewRules.donorEligible(targetDur, donor)) {
                    candidateLink.close()
                    continue
                }
                val dec = SeekPreviewDecoder(parsed)
                if (!dec.open()) {
                    dec.release()
                    candidateLink.close()
                    continue
                }
                val filmKey = "${stream.optString("veraTitle")}|${stream.optString("videoId")}|${parsed.durationMs}|${parsed.fileSize}|${parsed.width}x${parsed.height}"
                val thumbCache = SeekPreviewCache(
                    cacheRoot = SeekPreviewCache.rootDir(context.cacheDir),
                    viewerId = viewerId,
                    filmKey = filmKey,
                    diskEnabled = !isAdultTitle,
                )
                link = candidateLink
                media = parsed
                decoder = dec
                cache = thumbCache
                durationMs = targetDur
                totalSlots = SeekPreviewRules.totalSlots(targetDur)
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
                return
            } catch (e: BorrowRefused) {
                Log.i(TAG, "donor refused: ${e.message}")
                candidateLink.close()
            } catch (e: BorrowStopped) {
                candidateLink.close()
                if (closed || !stillAllowed()) return
            } catch (e: IOException) {
                Log.i(TAG, "donor open failed: ${e.message}")
                candidateLink.close()
            } catch (e: RuntimeException) {
                Log.w(TAG, "donor open error", e)
                candidateLink.close()
            }
        }
        Log.i(TAG, "no candidate opened cleanly")
    }

    private fun requestDrag(slot: Int) {
        val h = workerHandler ?: return
        h.post {
            link?.again()
            processBatch(SeekPreviewMode.DRAG, slot)
        }
    }

    private fun wakeIdle() {
        val h = workerHandler ?: return
        if (draggingSlot != null || !available || closed) return
        h.post {
            if (draggingSlot == null && available && !closed) {
                processBatch(SeekPreviewMode.IDLE, targetSlot = -1)
            }
        }
    }

    private fun cachedSlotsForBatch(): Set<Int> {
        val c = cache ?: return emptySet()
        val now = System.nanoTime() / 1_000_000L
        if (now - lastDiskScanMs > 5_000L) {
            diskKnownSlots = c.cachedSlots()
            lastDiskScanMs = now
        }
        return HashSet<Int>(diskKnownSlots).apply { addAll(inFlightSlots) }
    }

    private fun processBatch(mode: SeekPreviewMode, targetSlot: Int) {
        val m = media ?: return
        val dec = decoder ?: return
        val c = cache ?: return
        val activeLink = link ?: return
        if (closed || !available) return
        if (!stillAllowed()) return revoke()

        val env = currentEnv(activeLink.left)
        val donor = SeekPreviewDonor(
            durationMs = m.durationMs,
            res = m.height,
            rateMbps = m.actualRateMbps,
            eightBitSdr = true,
            codecSupported = true,
            ready = true,
            adultAllowed = stillAllowed(),
        )
        if (!SeekPreviewRules.canFetch(mode, env, durationMs, donor)) return

        val known = cachedSlotsForBatch()
        val slots = if (mode == SeekPreviewMode.DRAG) {
            SeekPreviewRules.nextDragBatch(targetSlot, totalSlots, known)
        } else {
            SeekPreviewRules.nextIdleBatch(totalSlots, known)
        }
        if (slots.isEmpty()) return

        // Warm any requested slots already on disk into RAM first (zero network)
        val needNetwork = ArrayList<Pair<Int, SeekKeyframe>>()
        var warmedAny = false
        for (slot in slots) {
            if (closed || !stillAllowed()) return
            if (c.has(slot)) continue
            val fromDisk = c.get(slot, allowDisk = !isAdultTitle)
            if (fromDisk != null) {
                warmedAny = true
                continue
            }
            val kf = m.keyframeForSlot(slot) ?: continue
            needNetwork += slot to kf
        }
        if (warmedAny) main.post { if (!closed && stillAllowed()) generation++ }
        if (needNetwork.isEmpty()) return

        // If user dragged far while preparing, let the newer batch run
        if (mode == SeekPreviewMode.DRAG && draggingSlot != null && abs(draggingSlot!! - targetSlot) > SeekPreviewRules.COARSE_STEP_SLOTS) {
            return
        }
        if (mode == SeekPreviewMode.DRAG) activeBatchCenter = targetSlot

        // BorrowBytes.read expects pieces in file order, non-overlapping.
        val sorted = needNetwork.sortedBy { it.second.offset }
        val mkvWindow = SeekPreviewRules.adaptiveWindow(seenFrameSizes.toList(), m.is720p)
        val pieces = ArrayList<BorrowPiece>(sorted.size)
        val slotForPiece = ArrayList<Pair<Int, SeekKeyframe>>(sorted.size)
        var lastEnd = -1L
        for (item in sorted) {
            val kf = item.second
            val start = kf.offset
            if (start < lastEnd || start >= activeLink.size && activeLink.size > 0) continue
            val len = if (m.isMp4 && kf.length > 0) kf.length else mkvWindow
            val clampedLen = if (activeLink.size > 0) minOf(len.toLong(), activeLink.size - start).toInt() else len
            if (clampedLen <= 0) continue
            pieces += BorrowPiece(start, clampedLen)
            slotForPiece += item
            lastEnd = start + clampedLen
            inFlightSlots += item.first
        }
        if (pieces.isEmpty()) return

        try {
            if (!stillAllowed()) return revoke()
            val blobs = activeLink.read(pieces)
            if (!stillAllowed()) return revoke()
            for (i in blobs.indices) {
                if (closed || !stillAllowed()) return
                if (mode == SeekPreviewMode.IDLE && draggingSlot != null) break
                val (slot, kf) = slotForPiece[i]
                val rawSample = if (m.isMp4) {
                    blobs[i]
                } else {
                    when (val res = SeekPreviewIndex.extractMkvVideoFrame(blobs[i], m.trackNumber)) {
                        is MkvFrameResult.Ready -> res.payload
                        is MkvFrameResult.NeedMore -> {
                            val totalNeed = res.neededBytes.coerceAtMost(SeekPreviewRules.MOST_FRAME_BYTES)
                            if (totalNeed <= blobs[i].size) continue
                            if (!stillAllowed()) return revoke()
                            if (!SeekPreviewRules.maySpendPace(mode, activeLink.left)) continue
                            val extra = activeLink.read(kf.offset + blobs[i].size, totalNeed - blobs[i].size)
                            when (val retry = SeekPreviewIndex.extractMkvVideoFrame(blobs[i] + extra, m.trackNumber)) {
                                is MkvFrameResult.Ready -> retry.payload
                                else -> continue
                            }
                        }
                        MkvFrameResult.Missing -> continue
                    }
                }
                if (rawSample.isEmpty()) continue
                if (!m.isMp4) {
                    if (seenFrameSizes.size >= 64) seenFrameSizes.removeFirst()
                    seenFrameSizes.addLast(rawSample.size)
                }
                val annexB = SeekPreviewIndex.lengthPrefixedToAnnexB(rawSample, m.nalLenSize, m.contentStripPrefix) ?: continue
                if (!stillAllowed()) return revoke()
                val bmp = dec.decode(annexB) ?: continue
                val ms = dec.lastDecodeMs
                decodeCount++
                totalDecodeMs += ms
                if (ms > maxDecodeMs) maxDecodeMs = ms
                if (!stillAllowed()) {
                    bmp.recycle()
                    return revoke()
                }
                c.put(slot, bmp, isAdultTitle = isAdultTitle, stillAllowed = stillAllowed())
                diskKnownSlots = diskKnownSlots + slot
                main.post { if (!closed && stillAllowed()) generation++ }
                if (mode == SeekPreviewMode.IDLE) {
                    try { Thread.sleep(IDLE_DECODE_YIELD_MS) } catch (_: InterruptedException) { break }
                }
            }
        } catch (_: BorrowStopped) {
            // Cancelled cleanly by a faster drag or buffering event
        } catch (e: BorrowRefused) {
            Log.i(TAG, "preview stopped: ${e.message}")
            c.clearRam()
            main.post { available = false; generation++ }
        } catch (e: IOException) {
            Log.i(TAG, "preview read failed: ${e.message}")
        } finally {
            for ((slot, _) in slotForPiece) inFlightSlots -= slot
            if (mode == SeekPreviewMode.DRAG && activeBatchCenter == targetSlot) activeBatchCenter = null
        }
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
    }
}
