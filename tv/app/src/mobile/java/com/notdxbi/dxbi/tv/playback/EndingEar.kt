package com.notdxbi.dxbi.tv.playback

import android.app.ActivityManager
import android.content.Context
import android.os.Debug
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/**
 * Vera: hears where an episode's credits start, by the music they share with the last episodes of the show ([EndingTune]). It takes the
 * last four minutes of sound as the player loads them, 10 s at a time, on a thread that gives way to the video; that's up to a minute
 * and a half before they play, so the answer is mostly there before the credits are. Nothing is asked of anyone. Each episode heard
 * to the end is kept for the next one ([EndingStore], on this phone only).
 *
 * Not for a film, for a title marked 18+, or on a phone with little memory. [start], [release] and [creditsMs]: main thread.
 * [online]: where the credits start by what was looked up, only to write down how far off this is. [own]: the sound the video has loaded.
 */
@OptIn(UnstableApi::class)
internal class EndingEar(private val context: Context, stream: JSONObject, saved: JSONObject?, private val online: () -> Long?, private val own: () -> VeraAudioTracks?) {
    // (a download's own name for it is metaId)
    private val show = stream.optString("veraTitle").ifEmpty { stream.optString("metaId") }
    private val episode = stream.optString("videoId")
    private val on = show.isNotEmpty() && episode.isNotEmpty() && episode != show && mayHear(stream, saved) &&
        context.getSystemService(ActivityManager::class.java)?.isLowRamDevice != true
    private val since = cleared
    private val logSince = BorrowSyncLog.cleared
    private val thread: ExecutorService? = if (!on) null else Executors.newSingleThreadExecutor { Thread(it, "vera-ending").apply { isDaemon = true; priority = Thread.MIN_PRIORITY } }
    private val main = Handler(Looper.getMainLooper())
    private var exo: ExoPlayer? = null
    private var take: EndingTake? = null
    private var busy = false
    private var done = false
    @Volatile private var stop = false
    @Volatile private var closed = false
    private var cpuMs = 0L

    /** Where the credits start; null: nobody can tell, or not yet */
    var creditsMs: Long? = null
        private set

    private val look = object : Runnable {
        override fun run() {
            if (done) return
            tick()
            if (!done) main.postDelayed(this, EVERY_MS)
        }
    }

    // (the video has to wait: everything is its own until it goes on)
    private val waits = object : Player.Listener {
        override fun onPlaybackStateChanged(state: Int) {
            if (state == Player.STATE_BUFFERING) stop = true
        }
    }

    fun start(exo: ExoPlayer) {
        if (thread == null) return
        this.exo = exo
        exo.addListener(waits)
        main.postDelayed(look, EVERY_MS)
    }

    fun release() {
        done = true
        closed = true
        stop = true
        exo?.removeListener(waits)
        exo = null
        main.removeCallbacks(look)
        thread?.shutdown()
    }

    private fun tick() {
        val exo = exo ?: return
        val long = exo.duration
        if (long == C.TIME_UNSET || long <= 0 || exo.isCurrentMediaItemLive) return
        if (busy || exo.playbackState != Player.STATE_READY) return
        // (a clip that stood in for the film was another length)
        val take = take?.takeIf { it.durationMs == long } ?: EndingTake(long).also { take = it; creditsMs = null }
        val sound = own() ?: return
        val piece = take.next(exo.currentPosition, exo.bufferedPosition) { fromUs, toUs ->
            sound.window(null, fromUs, toUs) { EndingDecoder.plays(it.sampleMimeType) }
        }
        if (piece != null) {
            busy = true
            stop = false
            thread?.execute { hear(take, piece) }
        } else if (take.toCompare) {
            // (someone who started near the end may still go back: then it's compared again, once enough is heard)
            busy = true
            stop = false
            val looked = online()
            thread?.execute { compare(take, looked) }
        }
    }

    // (on the thread)
    private fun hear(take: EndingTake, piece: EndingTake.Piece<Pair<Format, List<VeraAudioTracks.Sample>>>) {
        val began = Debug.threadCpuTimeNanos()
        var heard = false
        val (decoder, release) = try {
            EndingDecoder.of(piece.sound.first)
        } catch (e: Exception) { // (no decoder for it: none for the other pieces either, and FFmpeg's leaves a thread behind each time)
            Log.w(TAG, "the ending can't be heard: ${e.javaClass.simpleName}")
            main.post { done = true }
            return
        } catch (e: OutOfMemoryError) {
            Log.w(TAG, "no memory to hear the ending")
            main.post { done = true }
            return
        }
        try {
            val sound = BorrowSyncEar.hear(
                decoder, release, piece.sound.second.map { BorrowSample(it.timeUs, it.data) }, piece.fromUs, EndingTune.samples(piece.steps),
            ) { stop }
            if (sound != null) {
                EndingTune.listen(sound, take.print, piece.at)
                heard = true
            }
        } catch (e: Exception) { // (Media3's decoders throw kinds of their own; nothing hangs on this piece)
            Log.w(TAG, "a piece of the ending couldn't be heard: ${e.javaClass.simpleName}")
        } catch (e: OutOfMemoryError) {
            Log.w(TAG, "no memory to hear the ending")
        }
        val cpu = (Debug.threadCpuTimeNanos() - began) / 1_000_000
        main.post {
            busy = false
            cpuMs += cpu
            // (cut short because the video had to wait: once more)
            if (heard || !stop) take.took(piece, heard)
        }
    }

    private fun compare(take: EndingTake, online: Long?) {
        val began = Debug.threadCpuTimeNanos()
        val store = EndingStore(folder(context))
        val old = store.others(show, episode)
        val step = EndingTune.creditsFrom(take.print, old) { stop }
        // (the video had to wait: once more when it plays again)
        if (stop && !closed) {
            main.post { busy = false }
            return
        }
        val at = step?.let { EndingTune.stepUs(take.durationMs, take.print.steps, it) / 1000 }
        main.post {
            busy = false
            take.compared = true
            if (take === this.take) {
                done = done || take.worthKeeping
                // (also when it's nothing: with more of it heard, that's the better answer)
                creditsMs = at
            }
        }
        // (cleared meanwhile: what this playback heard goes too)
        if (take.worthKeeping) {
            try {
                synchronized(EndingEar) { if (since == cleared) store.keep(show, episode, take.print) }
            } catch (e: IOException) {
                Log.w(TAG, "the ending can't be kept: ${e.javaClass.simpleName}")
            }
        }
        val cpu = cpuMs + (Debug.threadCpuTimeNanos() - began) / 1_000_000
        // (no title and no places, as in BorrowSyncLog: only how far off it was)
        val line = "{\"compared\":${old.size},\"found\":${at != null},\"offS\":${if (at != null && online != null) ((at - online) / 1000.0).roundToInt() else null}," +
            "\"heardPercent\":${take.heardPercent},\"cpuMs\":$cpu}"
        Log.i(TAG, line)
        log(context)?.let { synchronized(EndingEar) { if (since == cleared) BorrowSyncLog.add(it, line, logSince) } }
    }

    companion object {
        private const val TAG = "VeraEnding"
        private const val EVERY_MS = 2000L

        /** Only a title known not to be 18+; what plays from a download ([saved]: how that was stored) has to be known by both */
        fun mayHear(stream: JSONObject, saved: JSONObject?): Boolean = BorrowSyncLog.mayWrite(stream) && (saved == null || BorrowSyncLog.mayWrite(saved))

        private fun folder(context: Context) = File(context.noBackupFilesDir, "endings")
        private fun log(context: Context): File? = context.getExternalFilesDir(null)?.let { File(it, "endings.jsonl") }

        /** Counts the times it was cleared: what a playback from before that heard isn't kept any more */
        @Volatile private var cleared = 0

        /** With sign-out, "Delete my data", "Delete all history" and a deleted profile: it's of the whole phone, and made again by watching */
        @Synchronized
        fun clear(context: Context) {
            cleared++
            EndingStore(folder(context)).clear()
            log(context)?.delete()
        }
    }
}

/** Which piece of the ending is heard next, and what was heard. A piece is taken once it's loaded and before it's gone again. */
internal class EndingTake(val durationMs: Long) {
    class Piece<S>(val at: Int, val steps: Int, val fromUs: Long, val sound: S)

    val print = EndingPrint(EndingTune.steps(durationMs))
    private val pieces = (print.steps + STEPS - 1) / STEPS
    private val tried = IntArray(pieces)
    private val had = BooleanArray(pieces)

    /** The last piece is in, or can't be heard: that was all */
    val whole: Boolean get() = pieces > 0 && (had[pieces - 1] || tried[pieces - 1] >= TRIES)

    val heardPercent: Int get() = if (print.steps == 0) 0 else print.state.count { it != EndingPrint.UNHEARD } * 100 / print.steps

    /** Most of it, and all of the last minute and a half */
    val worthKeeping: Boolean get() = heardPercent >= 75 && (maxOf(0, pieces - LAST) until pieces).all { had[it] }

    var compared = false

    /** Once with what there is, and once more when enough of it was heard after all */
    val toCompare: Boolean get() = whole && (!compared || worthKeeping)

    /** [sound]: what's loaded between two places (in microseconds), null when some of it isn't */
    fun <S : Any> next(positionMs: Long, bufferedMs: Long, sound: (Long, Long) -> S?): Piece<S>? {
        for (i in 0 until pieces) {
            if (had[i] || tried[i] >= TRIES) continue
            val at = i * STEPS
            // (a step more before it, which the first is compared with)
            val from = EndingTune.stepUs(durationMs, print.steps, at - 1)
            if (from / 1000 > bufferedMs) return null
            if (from / 1000 < positionMs - GONE_MS) continue
            var steps = minOf(STEPS, print.steps - at)
            while (steps > 0) {
                val to = from + EndingTune.samples(steps) * 1_000_000L / EndingTune.RATE
                sound(maxOf(0, from - BorrowSoundEdges.LEAD_MS * 1000), to + 1000 * if (i < pieces - 1) BorrowSoundEdges.TAIL_MS else SHORT_MS)?.let { return Piece(at, steps, from, it) }
                // (all of it is loaded: a video's sound often stops a little before it does)
                if (i < pieces - 1 || bufferedMs < durationMs - END_MS) break
                steps -= EndingTune.PER_S / 4
            }
        }
        return null
    }

    fun took(piece: Piece<*>, heard: Boolean) {
        val i = piece.at / STEPS
        if (heard) had[i] = true else tried[i]++
    }

    private companion object {
        /** 10 s */
        const val STEPS = 10 * EndingTune.PER_S
        const val LAST = 9
        const val TRIES = 3
        const val GONE_MS = 2_000L
        const val END_MS = 500L
        /** A decoder gives a little less than the sound says: Opus 6.5 ms */
        const val SHORT_MS = 50L
    }
}
