package com.notdxbi.dxbi.tv.playback

import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.CastFfmpegDecoder
import java.io.IOException
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import kotlin.math.roundToLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext

/**
 * Reads a few seconds of both files at the places [BorrowFitRules] names and compares them ([BorrowSyncMatch]). The video's come
 * from its file too: the player only has what's around the viewer. Nothing of it is kept.
 */
@OptIn(UnstableApi::class)
internal class BorrowProver(
    private val decoder: (Format) -> MixDecoder = ::Ffmpeg,
    private val own: () -> VeraAudioTracks? = { null },
    private val plays: (String?) -> Boolean = CastFfmpegDecoder::plays,
) : BorrowProof {
    override fun hears(format: Format) = plays(format.sampleMimeType)

    /** BorrowTrack.window has already applied the initial shift. The matcher should now
     *  find zero. Never add this residual to the next measurement or to the viewer's nudge. */
    override suspend fun buffered(check: BorrowBufferCheck): BorrowFitRules.Look? {
        val video = own() ?: return NOTHING
        val startMs = check.startMs
        val margin = BorrowFitRules.NARROW_MS
        val from = startMs - BorrowSoundEdges.LEAD_MS
        return withContext(Dispatchers.Default) {
            fun compare(): BorrowFitRules.Look? {
                val length = if (check.needsContext) 2 * BorrowWindowMs.STEP_MS else BorrowWindowMs.STEP_MS
                val to = startMs + length + BorrowSoundEdges.TAIL_MS
                val copy = check.track.window((from - margin) * 1000, (to + margin) * 1000) ?: return null
                val (format, samples) = video.window(check.first, from * 1000, to * 1000, ::hears) ?: return null
                val a = hear(format, samples.map { BorrowSample(it.timeUs, it.data) }, startMs, length) { !isActive }
                    ?: return NOTHING
                val b = hear(copy.format, copy.samples, startMs - margin, length + 2 * margin) { !isActive }
                    ?: return NOTHING
                // A longer read can select another retained track. Check its first five seconds
                // again from this decode, excluding the copy's search margins.
                val pad = (b.size - a.size) / 2
                val section = if (check.needsContext) a.copyOf(a.size / 2) else a
                val filmQuiet = !BorrowSyncMatch.speaks(section)
                val copyQuiet = !BorrowSyncMatch.speaks(b.copyOfRange(pad, pad + section.size))
                if (filmQuiet != copyQuiet) return NOTHING
                if (filmQuiet && !check.needsContext) {
                    check.needsContext = true
                    return compare()
                }
                return BorrowFitRules.Look(BorrowSyncMatch.look(a, b, margin, margin).hit?.offMs?.roundToLong())
            }
            try {
                compare()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(BorrowLog.TAG, "buffered check failed: ${e.javaClass.simpleName}")
                NOTHING
            } catch (e: OutOfMemoryError) {
                Log.w(BorrowLog.TAG, "no memory for buffered check")
                NOTHING
            }
        }
    }

    override fun check(film: BorrowEnd, copy: BorrowEnd, both: Boolean, stop: () -> Boolean, hits: MutableMap<Long, Long>, preview: BorrowPreview?, found: (Long) -> Unit): BorrowFit {
        val piece = BorrowFitRules.pieceMs(both)
        val mine = Reading(film)
        val theirs = Reading(copy)
        var told = false
        // A sequential host may need to read the picture too. Keep its budget for the required checks.
        val local = preview?.takeUnless { film.sequential || copy.sequential }
        fun nearby(place: Long, off: Long): Long? = try {
            ask(film, copy, stop).look(place, BorrowFitRules.DUB_MS, BorrowFitRules.NARROW_MS, off).offMs
        } catch (e: IOException) {
            // A failed optional read says nothing about the fixed samples. Never retry a refusal or cancellation.
            if (e is BorrowRefused || e is BorrowStopped || stop()) throw e
            Log.i(BorrowLog.TAG, "local check unavailable: ${BorrowLog.words(e)}")
            null
        }
        return BorrowFitRules.check(film.file.durationMs, copy.file.durationMs, both, hits, local, ::nearby) { place, reach, around ->
            val (a, b) = both(film.heard, place to piece, { mine.hear(place, piece, stop) }) { theirs.hear(place + around - reach, piece + 2 * reach, stop) }
                ?: return@check NOTHING
            val look = BorrowSyncMatch.look(a, b, reach, reach)
            val off = look.hit?.let { around + it.offMs.roundToLong() }
            if (off != null && !told) { told = true; found(off) }
            BorrowFitRules.Look(off)
        }
    }

    override fun ask(film: BorrowEnd, copy: BorrowEnd, stop: () -> Boolean): BorrowAsk = object : BorrowAsk {
        private val mine = Reading(film)
        private val theirs = Reading(copy)
        /** The place looked at last: a wide look often follows a narrow one. Only that one, as there can be dozens. */
        private var last = HashMap<Pair<Long, Long>, FloatArray?>()

        override fun look(placeMs: Long, longMs: Long, reachMs: Long, aroundMs: Long): BorrowFitRules.Look {
            // (a wide look near the beginning or the end of the copy goes as far as that)
            val from = maxOf(0, placeMs + aroundMs - reachMs)
            val to = minOf(copy.file.durationMs, placeMs + aroundMs + reachMs + longMs)
            val before = placeMs + aroundMs - from
            val reach = minOf(before, to - longMs - placeMs - aroundMs)
            if (reach < BorrowFitRules.LEAST_MS) return NOTHING
            val key = placeMs to longMs
            if (key !in last) last = HashMap<Pair<Long, Long>, FloatArray?>().also { if (key in film.heard) it[key] = film.heard[key] }
            val (a, b) = both(last, key, { mine.hear(placeMs, longMs, stop) }) { theirs.hear(placeMs + aroundMs - reach, longMs + 2 * reach, stop) } ?: return NOTHING
            return BorrowFitRules.Look(BorrowSyncMatch.look(a, b, reach, reach).hit?.let { aroundMs + it.offMs.roundToLong() })
        }

        override fun cut(fromMs: Long, toMs: Long, leftMs: Long, rightMs: Long): LongRange? {
            val side = BorrowSyncMatch.SIDE_MS
            val from = fromMs + minOf(leftMs, rightMs) - side
            // (both are in one stretch of the copy)
            val (a, b) = atOnce({ mine.hear(fromMs, toMs - fromMs, stop) }) { theirs.hear(from, toMs + maxOf(leftMs, rightMs) + side - from, stop) }
            if (a == null || b == null) return null
            fun part(off: Long): FloatArray {
                val at = ((fromMs + off - side - from) * BorrowSyncMatch.RATE / 1000).toInt()
                return b.copyOfRange(at, at + a.size + 2 * side * BorrowSyncMatch.RATE / 1000)
            }
            return BorrowSyncMatch.cut(a, part(leftMs), part(rightMs), maxOf(0, leftMs - rightMs))?.let { fromMs + it.first..fromMs + it.last }
        }
    }

    /** A place of the video and the copy's part for it, read at once; null: one of them says nothing there. The video's is kept in [heard]: once that says nothing
     *  the copy isn't asked for it. */
    private fun both(heard: HashMap<Pair<Long, Long>, FloatArray?>, key: Pair<Long, Long>, mine: () -> FloatArray?, theirs: () -> FloatArray?): Pair<FloatArray, FloatArray>? {
        fun says(a: FloatArray?) = a?.takeIf(BorrowSyncMatch::speaks)
        if (key in heard) return says(heard[key])?.let { a -> says(theirs())?.let { a to it } }
        val (a, b) = atOnce({ mine().also { heard[key] = it } }, theirs)
        return says(a)?.let { one -> says(b)?.let { one to it } }
    }

    /** Both files take their time to answer. Neither is still being read when this is through. */
    private fun atOnce(first: () -> FloatArray?, second: () -> FloatArray?): Pair<FloatArray?, FloatArray?> {
        val other = FutureTask(first)
        val thread = Thread(other, "vera-borrowed-compare").apply { isDaemon = true; start() }
        val mine = try { second() } finally { thread.join() }
        return try { other.get() to mine } catch (e: ExecutionException) { throw e.cause ?: e }
    }

    private inner class Reading(private val of: BorrowEnd) {
        /** Only its sound, a piece here and a piece there. An MP4 says where they all are. */
        private val pieces by lazy { of.file.reader(of.track, of.bytes) }
        /** All of the file from a place on. Only an MKV's. */
        private val whole by lazy { of.file.sequentialReader(of.track, of.bytes) }

        private fun reader(longMs: Long): BorrowReader {
            val inOneGo = of.inOneGo(of.bytes.size.coerceAtLeast(0) / of.file.durationMs.coerceAtLeast(1) * (longMs + BorrowSoundEdges.LEAD_MS + BorrowSoundEdges.TAIL_MS))
            if (of.sequential && !inOneGo) throw IOException("too much to read for a piece")
            return (if (inOneGo) whole else null) ?: if (of.sequential) throw IOException("it can't be read in order") else pieces
        }

        /** null: it begins later, ends sooner, or has a gap there */
        fun hear(fromMs: Long, longMs: Long, stop: () -> Boolean): FloatArray? {
            if (fromMs < 0 || fromMs + longMs > of.file.durationMs) return null
            return hear(of.file.sounds[of.track], of.sound(reader(longMs), fromMs, longMs, stop), fromMs, longMs, stop)
        }
    }

    private fun hear(format: Format, samples: List<BorrowSample>, fromMs: Long, longMs: Long, stop: () -> Boolean): FloatArray? =
        try {
            decoder(format).let { BorrowSyncEar.hear(it, it::release, samples, fromMs, longMs, stop) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: IOException) {
            throw e
        } catch (e: Exception) { // (Media3's decoders throw kinds of their own; it's this piece that can't be told)
            Log.w(BorrowLog.TAG, "a piece couldn't be heard: ${e.javaClass.simpleName}")
            null
        }

    private companion object { val NOTHING = BorrowFitRules.Look(null, heard = false) }

    private class Ffmpeg(format: Format, private val of: CastFfmpegDecoder = CastFfmpegDecoder(format)) : MixDecoder, CastDecoder by of {
        override fun release() = of.release()
    }
}
