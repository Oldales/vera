package com.notdxbi.dxbi.tv.playback

import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.CastFfmpegDecoder
import java.io.IOException
import kotlin.math.roundToLong

/**
 * Reads a few seconds of both files at the places [BorrowFitRules] names and compares them ([BorrowSyncMatch]). The video's come
 * from its file too: the player only has what's around the viewer. Nothing of it is kept.
 */
@OptIn(UnstableApi::class)
internal class BorrowProver(private val decoder: (Format) -> MixDecoder = ::Ffmpeg, private val plays: (String?) -> Boolean = CastFfmpegDecoder::plays) : BorrowProof {
    override fun hears(format: Format) = plays(format.sampleMimeType)

    override fun check(film: BorrowEnd, copy: BorrowEnd, both: Boolean, stop: () -> Boolean, found: (Long) -> Unit): BorrowFit {
        val piece = BorrowFitRules.pieceMs(both)
        val mine = Reading(film)
        val theirs = Reading(copy)
        var told = false
        return BorrowFitRules.check(film.file.durationMs, copy.file.durationMs, both) { place, reach, around ->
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

    private class Ffmpeg(format: Format, private val of: CastFfmpegDecoder = CastFfmpegDecoder(format)) : MixDecoder, CastDecoder by of {
        override fun release() = of.release()
    }
}
