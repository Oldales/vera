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

/**
 * Reads a few seconds of both files at the places [BorrowFitRules] names and compares them ([BorrowSyncMatch]). The video's come
 * from its file too: the player only has what's around the viewer. Nothing of it is kept.
 */
@OptIn(UnstableApi::class)
internal class BorrowProver(private val decoder: (Format) -> MixDecoder = ::Ffmpeg, private val plays: (String?) -> Boolean = CastFfmpegDecoder::plays) : BorrowProof {
    override fun hears(format: Format) = plays(format.sampleMimeType)

    override fun check(film: BorrowEnd, copy: BorrowEnd, both: Boolean, stop: () -> Boolean, hits: MutableMap<Long, Long>, found: (Long) -> Unit): BorrowFit {
        val piece = BorrowFitRules.pieceMs(both)
        val mine = Reading(film)
        val theirs = Reading(copy)
        var told = false
        return BorrowFitRules.check(film.file.durationMs, copy.file.durationMs, both, hits) { place, reach, around ->
            val a = film.heard.getOrPut(place to piece) { mine.hear(place, piece, stop) }
            // (nothing to compare: the copy isn't asked for it)
            if (a == null || !BorrowSyncMatch.speaks(a)) return@check BorrowFitRules.Look(null, heard = false)
            val b = theirs.hear(place + around - reach, piece + 2 * reach, stop)
            if (b == null || !BorrowSyncMatch.speaks(b)) return@check BorrowFitRules.Look(null, heard = false)
            val look = BorrowSyncMatch.look(a, b, reach, reach)
            val off = look.hit?.let { around + it.offMs.roundToLong() }
            if (off != null && !told) { told = true; found(off) }
            BorrowFitRules.Look(off)
        }
    }

    override fun ask(film: BorrowEnd, copy: BorrowEnd, stop: () -> Boolean): BorrowAsk = object : BorrowAsk {
        private val mine = Reading(film)
        private val theirs = Reading(copy)

        override fun look(placeMs: Long, longMs: Long, reachMs: Long, aroundMs: Long): BorrowFitRules.Look {
            // (a wide look near the beginning or the end of the copy goes as far as that)
            val from = maxOf(0, placeMs + aroundMs - reachMs)
            val to = minOf(copy.file.durationMs, placeMs + aroundMs + reachMs + longMs)
            val before = placeMs + aroundMs - from
            val reach = minOf(before, to - longMs - placeMs - aroundMs)
            if (reach < BorrowFitRules.LEAST_MS) return NOTHING
            val (a, b) = atOnce({ mine.hear(placeMs, longMs, stop) }) { theirs.hear(placeMs + aroundMs - reach, longMs + 2 * reach, stop) }
            if (a == null || b == null || !BorrowSyncMatch.speaks(a) || !BorrowSyncMatch.speaks(b)) return NOTHING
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
            return heard(of, of.sound(reader(longMs), fromMs, longMs, stop), fromMs, longMs, stop)
        }
    }

    private fun heard(of: BorrowEnd, samples: List<BorrowSample>, fromMs: Long, longMs: Long, stop: () -> Boolean): FloatArray? =
        try {
            decoder(of.file.sounds[of.track]).let { BorrowSyncEar.hear(it, it::release, samples, fromMs, longMs, stop) }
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
