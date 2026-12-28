package com.notdxbi.dxbi.tv.playback

import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.text.CueEncoder
import androidx.media3.extractor.text.SubtitleParser
import java.io.ByteArrayInputStream
import java.io.EOFException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.zip.Deflater
import java.util.zip.InflaterInputStream

/**
 * Vera: unpacks the pictures of one subtitle track (PGS, VobSub, DVB), on one thread at a time.
 *
 * By itself Media3 1.9.5 does that for every track as the file loads (`SubtitleTranscodingTrackOutput`): it draws each picture
 * and packs it again as a PNG (`CueEncoder`), also for the tracks that are off. Here they stay as they are in the file until
 * their track is on ([VeraTextTracks]; rules and proofs: vera/proofs/SubtitleKeptSpec.lean).
 *
 * What the file has is about twice the size of those PNGs for PGS, so it's kept deflated ([pack]), at half their size.
 */
internal interface VeraPictures {
    /** What comes next doesn't follow what came before */
    fun reset()

    /** The lines the player shows for [data] as it's kept ([pack]), which the file has at [start]; none with [show] off, for one
     *  that only comes before */
    fun unpack(data: ByteArray, start: Long, show: Boolean): List<VeraTextTracks.Line>

    @OptIn(UnstableApi::class)
    companion object {
        private val KINDS = setOf(MimeTypes.APPLICATION_PGS, MimeTypes.APPLICATION_VOBSUB, MimeTypes.APPLICATION_DVBSUBS)

        /** One thread, gone when it has had nothing to do for a while */
        val worker: ThreadPoolExecutor by lazy {
            ThreadPoolExecutor(1, 1, 10, TimeUnit.SECONDS, LinkedBlockingQueue()) { Thread(it, "VeraPictures").apply { isDaemon = true } }
                .apply { allowCoreThreadTimeOut(true) }
        }

        fun takes(format: Format, parsers: SubtitleParser.Factory) = format.sampleMimeType in KINDS && parsers.supportsFormat(format)

        /** [parsers] for a file's reader: with a kind it doesn't know, Media3 hands on what is in the file */
        fun packed(parsers: SubtitleParser.Factory): SubtitleParser.Factory = object : SubtitleParser.Factory by parsers {
            override fun supportsFormat(format: Format) = format.sampleMimeType !in KINDS && parsers.supportsFormat(format)
        }

        /** What the player is told of a track: the same as Media3 says when it unpacks the pictures itself */
        fun unpackedFormat(format: Format, parsers: SubtitleParser.Factory): Format = format.buildUpon()
            .setSampleMimeType(MimeTypes.APPLICATION_MEDIA3_CUES)
            .setCodecs(format.sampleMimeType)
            .setSubsampleOffsetUs(Format.OFFSET_SAMPLE_RELATIVE)
            .setCueReplacementBehavior(parsers.getCueReplacementBehavior(format))
            .build()

        /** [data] as it's kept. A file can have it deflated already: then it stays as it is. */
        fun pack(data: ByteArray): ByteArray {
            val out = ByteArray(data.size + 1)
            // (a higher level takes twice as long for a tenth less)
            val deflater = Deflater(3)
            try {
                deflater.setInput(data)
                deflater.finish()
                val length = deflater.deflate(out, 1, data.size)
                if (deflater.finished()) {
                    out[0] = DEFLATED
                    return out.copyOf(length + 1)
                }
            } finally {
                deflater.end()
            }
            data.copyInto(out, 1)
            out[0] = AS_IT_IS
            return out
        }

        fun unpacked(kept: ByteArray): ByteArray =
            if (kept[0] == AS_IT_IS) kept.copyOfRange(1, kept.size)
            else InflaterInputStream(ByteArrayInputStream(kept, 1, kept.size - 1)).use { it.readBytes() }

        private const val AS_IT_IS: Byte = 0
        private const val DEFLATED: Byte = 1

        /**
         * A DVB packet of the page [page] that starts anew (its state is "acquisition point" or "mode change"). The others only say
         * what changes on the page. Read as Media3's `DvbParser` does.
         */
        fun freshDvb(data: ByteArray, page: Int): Boolean {
            fun two(at: Int) = (data[at].toInt() and 0xFF shl 8) or (data[at + 1].toInt() and 0xFF)
            var at = 0
            while (at + 6 <= data.size && data[at].toInt() == 0x0F) {
                val length = two(at + 4)
                val pageStarts = data[at + 1].toInt() == 0x10 && two(at + 2) == page && length >= 2
                if (pageStarts && at + 8 <= data.size && data[at + 7].toInt() and 0x0C != 0) return true
                at += 6 + length
            }
            return false
        }
    }
}

/** With Media3's own [parsers] */
@OptIn(UnstableApi::class)
internal class VeraMediaPictures(private val parsers: SubtitleParser.Factory, private val format: Format) : VeraPictures {
    // (made when the track is turned on)
    private val parser by lazy { parsers.create(format) }
    private val encoder by lazy { CueEncoder() }
    private val dvb = format.sampleMimeType == MimeTypes.APPLICATION_DVBSUBS
    private val page = format.initializationData.firstOrNull()?.takeIf { dvb && it.size >= 2 }
        ?.let { (it[0].toInt() and 0xFF shl 8) or (it[1].toInt() and 0xFF) } ?: 0

    /** [data], as it's in the file, unpacks without the ones before it */
    fun fresh(data: ByteArray) = !dvb || VeraPictures.freshDvb(data, page)

    override fun reset() = parser.reset()

    override fun unpack(data: ByteArray, start: Long, show: Boolean): List<VeraTextTracks.Line> {
        val out = ArrayList<VeraTextTracks.Line>(1)
        try {
            val whole = VeraPictures.unpacked(data)
            parser.parse(whole, 0, whole.size, SubtitleParser.OutputOptions.allCues()) {
                if (show) {
                    val at = if (it.startTimeUs == C.TIME_UNSET) start else start + it.startTimeUs
                    out += VeraTextTracks.Line(at, C.TIME_UNSET, encoder.encode(it.cues, it.durationUs))
                }
            }
        } catch (e: RuntimeException) {
            // (as Media3 does: a broken picture is left out, and the next one comes)
            Log.w("VeraPictures", "A picture subtitle couldn't be read", e)
        }
        return out
    }
}

/** The bytes of a track on their way out of a file: they come in parts, and what is already of the next one can be behind them */
@OptIn(UnstableApi::class)
internal class VeraPacked {
    private var data = ByteArray(0)
    private var end = 0

    fun add(from: ParsableByteArray, length: Int) {
        room(length)
        from.readBytes(data, end, length)
        end += length
    }

    fun add(from: DataReader, length: Int, allowEndOfInput: Boolean): Int {
        room(length)
        val read = from.read(data, end, length)
        if (read == C.RESULT_END_OF_INPUT) return if (allowEndOfInput) read else throw EOFException()
        end += read
        return read
    }

    /** The one of [size] bytes with [behind] more after it */
    fun take(size: Int, behind: Int): ByteArray {
        val to = end - behind
        val one = data.copyOfRange(to - size, to)
        data.copyInto(data, 0, to, end)
        end = behind
        return one
    }

    private fun room(length: Int) {
        if (data.size - end < length) data = data.copyOf(maxOf(end + length, end * 2))
    }
}
