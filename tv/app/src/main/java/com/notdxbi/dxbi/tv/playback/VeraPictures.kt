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

        private fun two(data: ByteArray, at: Int) = (data[at].toInt() and 0xFF shl 8) or (data[at + 1].toInt() and 0xFF)

        /** A part of a DVB packet: [at] is where it starts, what it says is from [from] to [to] */
        private class Segment(val kind: Int, val page: Int, val at: Int, val from: Int, val to: Int)

        /** Read as Media3's `DvbParser` does: it leaves out one that is cut off, and all after it */
        private fun segments(data: ByteArray): Sequence<Segment> = sequence {
            var at = 0
            while (at + 6 <= data.size && data[at].toInt() == 0x0F) {
                val to = at + 6 + two(data, at + 4)
                if (to > data.size) break
                yield(Segment(data[at + 1].toInt(), two(data, at + 2), at, at + 6, to))
                at = to
            }
        }

        /**
         * A DVB packet of the page [page] that starts it anew (its state is "acquisition point" or "mode change"). The others only
         * say what changes on the page.
         */
        fun freshDvb(data: ByteArray, page: Int): Boolean = segments(data).any {
            it.kind == DVB_PAGE && it.page == page && it.to - it.from >= 2 && data[it.from + 1].toInt() and 0x0C != 0
        }

        /**
         * What a DVB packet says that a new page leaves as it is, each packed ([pack]) under what it is about: the size of the
         * screen, and the colours and shapes of the page [ancillary]. `DvbParser` only forgets those when it's reset.
         */
        fun lastingDvb(data: ByteArray, page: Int, ancillary: Int): Map<Int, ByteArray> {
            val out = LinkedHashMap<Int, ByteArray>()
            for (it in segments(data)) {
                val length = it.to - it.from
                val shared = it.page == ancillary && ancillary != page
                val about = when {
                    it.kind == DVB_DISPLAY && it.page == page -> 0
                    it.kind == DVB_COLOURS && shared && length >= 1 -> data[it.from].toInt() and 0xFF
                    it.kind == DVB_OBJECT && shared && length >= 2 -> two(data, it.from)
                    else -> continue
                }
                out[it.kind shl 16 or about] = pack(data.copyOfRange(it.at, it.to))
            }
            return out
        }

        private const val DVB_PAGE = 0x10
        private const val DVB_COLOURS = 0x12
        private const val DVB_OBJECT = 0x13
        private const val DVB_DISPLAY = 0x14
    }
}

/** With Media3's own [parsers] */
@OptIn(UnstableApi::class)
internal class VeraMediaPictures(private val parsers: SubtitleParser.Factory, private val format: Format) : VeraPictures {
    // (made when the track is turned on)
    private val parser by lazy { parsers.create(format) }
    private val encoder by lazy { CueEncoder() }
    private val dvb = format.sampleMimeType == MimeTypes.APPLICATION_DVBSUBS
    private val page = pageId(0) ?: 0
    private val ancillary = pageId(2) ?: page

    private fun pageId(at: Int): Int? = format.initializationData.firstOrNull()?.takeIf { dvb && it.size >= at + 2 }
        ?.let { (it[at].toInt() and 0xFF shl 8) or (it[at + 1].toInt() and 0xFF) }

    /** [data], as it's in the file, unpacks without the ones before it (but for what they said that [lasts]) */
    fun fresh(data: ByteArray) = !dvb || VeraPictures.freshDvb(data, page)

    /** What [data] says that also goes for the fresh ones after it ([VeraPictures.lastingDvb]) */
    fun lasts(data: ByteArray): Map<Int, ByteArray> = if (dvb) VeraPictures.lastingDvb(data, page, ancillary) else emptyMap()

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
            leftOut(e)
        } catch (e: OutOfMemoryError) {
            // (a broken one can say it's 30000 wide. Media3's loader catches this too, but nothing does on this thread)
            leftOut(e)
        }
        return out
    }

    /** As Media3 does: a broken picture is left out, and the next one comes */
    private fun leftOut(e: Throwable) {
        Log.w("VeraPictures", "A picture subtitle couldn't be read", e)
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
