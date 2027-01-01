package com.notdxbi.dxbi.tv.playback

import android.app.ActivityManager
import android.content.Context
import android.os.Debug
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.CastFfmpegDecoder
import androidx.media3.exoplayer.ExoPlayer
import java.io.File
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.roundToLong

/**
 * Measures whether a borrowed sound is in time with the video's own, and only writes it down ([BorrowSyncLog]): nothing reads that
 * to move or choose a sound. Once a minute it takes 20 s of both that are loaded anyway, so it makes no request, and compares them
 * ([BorrowSyncMatch]) on a thread that gives way to the video. It stops when the video has to wait. Not for a title marked 18+
 * ([adult]) nor on a phone with little memory. [tick], [over] and [close]: main thread.
 */
@OptIn(UnstableApi::class)
internal class BorrowSyncCheck(context: Context, adult: Boolean, private val own: () -> VeraAudioTracks?) : BorrowCheck {
    private val on = !adult && context.getSystemService(ActivityManager::class.java)?.isLowRamDevice != true
    private val file = if (on) BorrowSyncLog.file(context) else null
    private val since = BorrowSyncLog.cleared
    private val thread: ExecutorService? = if (file == null) null else Executors.newSingleThreadExecutor { Thread(it, "vera-sound-check").apply { isDaemon = true; priority = Thread.MIN_PRIORITY } }
    private val main = android.os.Handler(android.os.Looper.getMainLooper())

    private var track: BorrowTrack? = null
    private val lot = ArrayList<BorrowSyncMatch.Window>()
    private var take = BorrowSyncTake()
    private var busy = false
    private var closed = false
    @Volatile private var stop = false
    /** One of them is in a form this can't read */
    private var foreign = false
    private var cpuMs = 0L
    private var laterMs = 0L
    private var forms = ""

    override fun tick(exo: ExoPlayer, track: BorrowTrack, first: String?, laterMs: Long, tickMs: Long) {
        if (thread == null || closed) return
        if (track !== this.track) {
            over()
            this.track = track
        }
        this.laterMs = laterMs
        if (exo.playbackState == Player.STATE_BUFFERING && exo.playWhenReady) stop = true
        if (!exo.isPlaying || foreign) return
        take.played(tickMs)
        if (busy || !take.due) return
        val tracks = own() ?: return
        val copies = CastFfmpegDecoder.plays(track.format.sampleMimeType)
        if (!copies || tracks.formats().none { CastFfmpegDecoder.plays(it.sampleMimeType) }) {
            foreign = tracks.formats().isNotEmpty() || !copies
            return
        }
        val both = take.next(exo.currentPosition, { from -> lot.any { abs(it.placeMs - from) < LONG_MS } }, { from, to ->
            tracks.window(first, from, to) { CastFfmpegDecoder.plays(it.sampleMimeType) }?.let { (format, all) -> BorrowWindow(format, all.map { BorrowSample(it.timeUs, it.data) }) }
        }, track::window) ?: return
        forms = word(both.video.format.sampleMimeType) + "+" + word(both.copy.format.sampleMimeType)
        busy = true
        stop = false
        thread.execute { compare(track, both.fromMs, both.video, both.copy) }
    }

    /** That sound doesn't play any more: what was found is written down */
    override fun over() {
        stop = true
        if (track != null && (lot.isNotEmpty() || foreign || take.bare > 0)) write()
        track = null
        foreign = false
        take = BorrowSyncTake()
    }

    override fun close() {
        over()
        closed = true
        thread?.shutdown()
    }

    // (on the thread)
    private fun compare(track: BorrowTrack, from: Long, video: BorrowWindow, copy: BorrowWindow) {
        val began = Debug.threadCpuTimeNanos()
        var look: BorrowSyncMatch.Look? = null
        try {
            val margin = BorrowSyncMatch.MARGIN_S * 1000
            val a = hear(video, from, LONG_MS)
            val b = if (a == null) null else hear(copy, from - margin, LONG_MS + 2 * margin)
            if (a != null && b != null && !stop) look = BorrowSyncMatch.look(a, b)
        } catch (e: Exception) { // (Media3's decoders throw kinds of their own; nothing hangs on this window)
            Log.w(TAG, "a window couldn't be compared: ${e.javaClass.simpleName}")
        } catch (e: OutOfMemoryError) {
            Log.w(TAG, "no memory to compare a window")
        }
        val cpu = (Debug.threadCpuTimeNanos() - began) / 1_000_000
        main.post {
            busy = false
            if (track !== this.track) return@post
            // (cut short, or with a gap in it: it doesn't count)
            if (look == null) { take.bare++; return@post }
            cpuMs += cpu
            lot += BorrowSyncMatch.Window(from, look)
            if (lot.size == BorrowSyncMatch.LOT) write()
        }
    }

    /** From [fromMs] on, for [longMs]; null when it was stopped or there's a gap */
    private fun hear(of: BorrowWindow, fromMs: Long, longMs: Long): FloatArray? =
        CastFfmpegDecoder(of.format).let { BorrowSyncEar.hear(it, it::release, of.samples, fromMs, longMs) { stop } }

    private fun write() {
        val v = BorrowSyncMatch.verdict(lot)
        val why = when {
            v.why == null -> ""
            foreign -> "form"
            lot.isEmpty() -> "notloaded"
            // (the viewer had to move it further than it's looked for)
            abs(laterMs) > BorrowSyncMatch.SEARCH_MS && v.why != "few" && v.why != "quiet" -> "outside"
            else -> v.why
        }
        val line = BorrowSyncLog.line(lot.size, take.bare, v, why, laterMs, if (lot.isEmpty()) 0 else cpuMs / lot.size, forms)
        lot.clear()
        take.bare = 0
        cpuMs = 0
        val file = file ?: return
        thread?.execute { BorrowSyncLog.add(file, line, since) }
    }

    private companion object {
        const val TAG = "VeraBorrow"
        const val LONG_MS = BorrowSyncTake.LONG_MS

        fun word(mime: String?) = mime.orEmpty().substringAfter('/').filter { it.isLetterOrDigit() }.take(12)
    }
}

/**
 * When a window is taken, and of what. The video's own sound goes first: it's loaded far ahead, but only kept for 2 s once it has
 * played. The copy's is loaded 15 to 20 s ahead and kept for 20 s after, so the same place of it is there a few seconds later. What's
 * held meanwhile is 20 s of packed sound. Times in milliseconds.
 */
internal class BorrowSyncTake {
    class Both(val fromMs: Long, val video: BorrowWindow, val copy: BorrowWindow)

    /** Times there wasn't enough loaded, or the video had to wait meanwhile */
    var bare = 0
    private var playedMs = 0L
    private var nextMs = FIRST_MS
    private var video: BorrowWindow? = null
    private var fromMs = 0L
    private var tillMs = 0L

    fun played(ms: Long) { playedMs += ms }

    val due: Boolean get() = playedMs >= nextMs

    /** The video is at [atMs]. [had]: near a place there was a window already. [ofVideo] and [ofCopy]: the sound between two places, in microseconds. */
    fun next(atMs: Long, had: (Long) -> Boolean, ofVideo: (Long, Long) -> BorrowWindow?, ofCopy: (Long, Long) -> BorrowWindow?): Both? {
        if (!due) return null
        if (video == null) {
            val from = atMs - BEHIND_MS
            // (the same scene again says nothing new)
            if (from < MARGIN_MS + LEAD_MS || had(from)) return null
            video = ofVideo((from - LEAD_MS) * 1000, (from + LONG_MS + TAIL_MS) * 1000)
            if (video == null) return later()
            fromMs = from
            tillMs = playedMs + WAIT_MS
        }
        val copy = ofCopy((fromMs - MARGIN_MS - LEAD_MS) * 1000, (fromMs + LONG_MS + MARGIN_MS + TAIL_MS) * 1000)
        if (copy == null) return if (playedMs > tillMs) later() else null
        val both = Both(fromMs, video!!, copy)
        video = null
        nextMs = playedMs + EVERY_MS
        return both
    }

    private fun later(): Both? {
        video = null
        bare++
        nextMs = playedMs + AGAIN_MS
        return null
    }

    companion object {
        const val LONG_MS = BorrowSyncMatch.WINDOW_S * 1000L
        private const val MARGIN_MS = BorrowSyncMatch.MARGIN_S * 1000L
        private const val BEHIND_MS = 1500L
        private const val LEAD_MS = BorrowSoundEdges.LEAD_MS
        private const val TAIL_MS = BorrowSoundEdges.TAIL_MS
        private const val FIRST_MS = 10_000L
        private const val EVERY_MS = 60_000L
        private const val AGAIN_MS = 10_000L
        private const val WAIT_MS = 12_000L
    }
}

/** The sound from [fromUs] on, in one ear at the matcher's rate, [size] samples of it */
class BorrowSyncEar(private val fromUs: Long, size: Int) {
    private val out = FloatArray(size)
    private var mix: SyncEar.Mono? = null
    private var at = 0
    private var nextUs = 0.0
    private var torn = false

    fun put(pcm: CastPcm) {
        if (torn || pcm.channels < 1 || pcm.rate < BorrowSyncMatch.RATE || pcm.samples.isEmpty()) return
        val mix = mix ?: SyncEar.Mono(pcm.rate, pcm.channels, BorrowSyncMatch.RATE).also {
            mix = it
            nextUs = pcm.timeUs.toDouble()
            at = ((pcm.timeUs - fromUs) * BorrowSyncMatch.RATE / 1e6).roundToLong().toInt()
            torn = at > 0
        }
        if (mix.rate != pcm.rate || mix.channels != pcm.channels || abs(pcm.timeUs - nextUs) > GAP_US) torn = true
        if (torn) return
        nextUs += pcm.samples.size / pcm.channels * 1e6 / pcm.rate
        mix.mix(pcm.samples) { v ->
            if (at in out.indices) out[at] = v
            at++
        }
    }

    /** null: some of it is missing */
    val sound: FloatArray? get() = out.takeIf { !torn && mix != null && at >= out.size }

    companion object {
        private const val GAP_US = 50_000.0

        /** [samples] from [fromMs] on, for [longMs]; null when it was stopped or there's a gap. [decoder] is used up. */
        fun hear(decoder: CastDecoder, release: () -> Unit, samples: List<BorrowSample>, fromMs: Long, longMs: Long, stop: () -> Boolean): FloatArray? =
            hear(decoder, release, samples, fromMs * 1000, (longMs * BorrowSyncMatch.RATE / 1000).toInt(), stop)

        /** The same, [size] samples from [fromUs] on */
        fun hear(decoder: CastDecoder, release: () -> Unit, samples: List<BorrowSample>, fromUs: Long, size: Int, stop: () -> Boolean): FloatArray? {
            val ear = BorrowSyncEar(fromUs, size)
            try {
                for (s in samples) {
                    if (stop()) return null
                    decoder.put(s.timeUs, s.data)
                    while (true) ear.put(decoder.take() ?: break)
                }
                decoder.finish()
                while (true) ear.put(decoder.take() ?: break)
            } finally {
                release()
            }
            return ear.sound
        }
    }
}

/**
 * What [BorrowSyncCheck] found, on this phone only: numbers and a few fixed words, never a title, link, host, file or viewer, and
 * no lengths or places either, since those could tell which film it was. It goes with sign-out and "Delete my data". In the app's
 * own folder on the phone's storage, so that a cable can fetch it from any build (`tv/README.md`); that folder is in no backup.
 */
object BorrowSyncLog {
    private const val NAME = "borrow-sync.jsonl"
    const val MOST_LINES = 200
    const val MOST_BYTES = 64 * 1024

    /** Counts the times it was cleared: what a playback from before that found isn't written any more */
    @Volatile var cleared = 0
        private set

    fun file(context: Context): File? = context.getExternalFilesDir(null)?.let { File(it, NAME) }

    /** Only for a title the 18+ check found clean: not for one marked 18+, nor when that isn't known. (veraAdultTitle is any title's own name.) */
    fun mayWrite(stream: org.json.JSONObject): Boolean = stream.optString("veraAdult") == "clean" && stream.opt("veraAdultAllowed") != true

    /** [bare]: windows that weren't loaded or were cut short. [why]: empty when the windows agree. Times in milliseconds; [laterMs]: the viewer's own. */
    fun line(windows: Int, bare: Int, v: BorrowSyncMatch.Verdict, why: String, laterMs: Long, cpuMs: Long, forms: String): String {
        val off = if (why.isEmpty()) v.offMs else null
        fun n(of: Double) = String.format(Locale.ROOT, "%.1f", of)
        return "{\"measured\":1,\"windows\":$windows,\"agree\":${v.agree},\"skipped\":$bare,\"refused\":\"$why\"," +
            "\"copyLaterMs\":${off?.let(::n) ?: "null"},\"clear\":${n(v.clear)},\"spreadMs\":${n(v.spreadMs)},\"viewerMs\":$laterMs," +
            // (what's left between what the viewer hears and what was measured)
            "\"leftMs\":${off?.let { n(it + laterMs) } ?: "null"},\"forms\":\"$forms\",\"cpuMs\":$cpuMs}"
    }

    @Synchronized
    fun add(file: File, line: String, since: Int) {
        if (since != cleared) return
        try {
            val all = (if (file.exists()) file.readLines() else emptyList()) + line
            var kept = all.takeLast(MOST_LINES)
            while (kept.sumOf { it.length + 1 } > MOST_BYTES) kept = kept.drop(1)
            file.writeText(kept.joinToString("") { "$it\n" })
        } catch (e: java.io.IOException) {
            Log.w("VeraBorrow", "the check's log can't be written: ${e.javaClass.simpleName}")
        }
    }

    @Synchronized
    fun clear(file: File?) {
        cleared++
        file?.delete()
    }
}
