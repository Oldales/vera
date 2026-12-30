package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.text.Cue
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.extractor.text.CueEncoder
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser
import java.util.Locale
import java.util.TreeMap

/**
 * Vera: a text subtitle track extracted alongside Borrow Audio from the same borrowed copy
 * (`BorrowAudioSpec.lean` section 10). Raw subtitle blocks from [BorrowMkv] / [BorrowMp4] are
 * parsed into Media3 encoded cues and served through a standby text slot (`VeraStandbySlots.BORROW_TEXT_IDS`)
 * via [VeraTextLines] so switching and timing shifts need no reload.
 *
 * Each open [Stream] keeps an O(1) `unread` queue (mirroring `VeraTextTracks`) updated as blocks arrive,
 * [beginSeek] clears stale cues and resets `ended` whenever [BorrowTrack] initiates an asynchronous
 * seek so backward seeks never latch EOF or emit stale future cues ahead of newly arriving lines,
 * and [shift] keeps lines aligned whenever the viewer shifts the borrowed sound earlier or later.
 */
@OptIn(UnstableApi::class)
class BorrowSpokenText(
    private val rawFormat: Format,
    private val parsers: SubtitleParser.Factory = VeraSubtitleClean.parserFactory(signs = true),
    private val encode: (List<Cue>, Long) -> ByteArray = CueEncoder()::encode,
    fallbackLanguage: String? = null,
    /** Copy URL and MKV track number for hiding the duplicate *From another copy* row while this slot is active. */
    val sourceUrl: String = "",
    val sourceTrackNumber: Long = -1L,
) {
    /** Display format exposed to [ExoTrackPlayerAdapter] and [DelayedText] when its standby slot is active. */
    val format: Format = rawFormat.buildUpon()
        .setId(VeraStandbySlots.BORROWED_SUBTITLE_ID)
        .setSampleMimeType(MimeTypes.APPLICATION_MEDIA3_CUES)
        .setCodecs(rawFormat.sampleMimeType)
        .apply {
            if (VeraSubtitleStart.spoken(rawFormat.language).isEmpty() && !fallbackLanguage.isNullOrEmpty()) {
                setLanguage(fallbackLanguage)
            }
        }
        .setSelectionFlags(rawFormat.selectionFlags and C.SELECTION_FLAG_DEFAULT.inv())
        .build()

    private val lock = Object()
    private val cues = TreeMap<Long, ArrayList<VeraSubtitleFile.EncodedCue>>()
    private val streams = ArrayList<Stream>(1)
    private var totalBytes = 0
    private var ended = false
    private var closed = false
    private var seekEpoch = 0L
    private var awaitingSeek = false
    /** Borrowed audio timing shift in microseconds (positive = later); shared with [BorrowTrack.laterUs]. */
    private var shiftUs = 0L
    private val parser: SubtitleParser? by lazy {
        if (parsers.supportsFormat(rawFormat)) parsers.create(rawFormat) else null
    }

    /** Moves cues by [laterUs] alongside borrowed audio (`BorrowAudioSpec.lean` section 10). */
    fun shift(laterUs: Long) = synchronized(lock) {
        shiftUs = laterUs
    }

    val laterUs: Long get() = synchronized(lock) { shiftUs }

    /** Called when [BorrowTrack] starts an asynchronous seek: drops stale cues, resets EOF, and ignores in-flight pre-seek blocks until [seekReady]. */
    fun beginSeek(): Long = synchronized(lock) {
        if (closed) return seekEpoch
        seekEpoch++
        awaitingSeek = true
        cues.clear()
        totalBytes = 0
        ended = false
        for (stream in streams) stream.clearUnreadLocked()
        seekEpoch
    }

    /** Called on [BorrowTrack]'s loader thread immediately after `reader.seek` finishes for [epoch]. */
    fun seekReady(epoch: Long) = synchronized(lock) {
        if (!closed && epoch == seekEpoch) awaitingSeek = false
    }

    /** Called on [BorrowTrack]'s background loader thread as blocks arrive from the borrowed file. */
    fun add(sample: BorrowSubSample) {
        val epoch = synchronized(lock) {
            if (closed || awaitingSeek) return
            seekEpoch
        }
        val encoded = parseSample(sample)
        if (encoded.isEmpty()) return
        synchronized(lock) {
            if (closed || awaitingSeek || epoch != seekEpoch) return
            for (cue in encoded) {
                val bucket = cues.getOrPut(cue.startUs) { ArrayList(1) }
                if (bucket.any { it.endUs == cue.endUs && it.data.contentEquals(cue.data) }) continue
                bucket += cue
                totalBytes += cue.data.size
                for (stream in streams) stream.offerLocked(cue)
            }
            while (totalBytes > MAX_BYTES && cues.size > 1) {
                val firstKey = cues.firstKey()
                val removed = cues.remove(firstKey) ?: break
                totalBytes -= removed.sumOf { it.data.size }
            }
        }
    }

    fun markEnded(epoch: Long = seekEpoch) = synchronized(lock) {
        if (!closed && !awaitingSeek && epoch == seekEpoch) ended = true
    }

    fun close() = synchronized(lock) {
        closed = true
        cues.clear()
        totalBytes = 0
        for (stream in streams) stream.clearUnreadLocked()
        streams.clear()
    }

    val over: Boolean get() = synchronized(lock) { closed }

    /** Snapshot count for tests. */
    internal fun cueCount(): Int = synchronized(lock) { cues.values.sumOf { it.size } }

    private fun parseSample(sample: BorrowSubSample): List<VeraSubtitleFile.EncodedCue> {
        val p = parser ?: return emptyList()
        val mime = rawFormat.sampleMimeType ?: return emptyList()
        if (sample.data.isEmpty()) return emptyList()
        val durUs = if (sample.durationUs > 0 && sample.durationUs != C.TIME_UNSET) sample.durationUs else DEFAULT_DURATION_US
        val parsed = ArrayList<CuesWithTiming>(2)
        try {
            when (mime) {
                MimeTypes.APPLICATION_SUBRIP -> {
                    val text = decodeCueText(sample.data) ?: return emptyList()
                    val wrapped = "1\n00:00:00,000 --> 00:00:01,000\n$text\n\n".toByteArray(Charsets.UTF_8)
                    p.parse(wrapped, 0, wrapped.size, SubtitleParser.OutputOptions.allCues()) { cwt ->
                        if (cwt.cues.isNotEmpty()) parsed += CuesWithTiming(cwt.cues, sample.timeUs, durUs)
                    }
                }
                MimeTypes.TEXT_VTT -> {
                    val text = decodeCueText(sample.data) ?: return emptyList()
                    val wrapped = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n$text\n\n".toByteArray(Charsets.UTF_8)
                    p.parse(wrapped, 0, wrapped.size, SubtitleParser.OutputOptions.allCues()) { cwt ->
                        if (cwt.cues.isNotEmpty()) parsed += CuesWithTiming(cwt.cues, sample.timeUs, durUs)
                    }
                }
                MimeTypes.TEXT_SSA -> {
                    val text = decodeText(sample.data) ?: return emptyList()
                    val line = if (text.startsWith("Dialogue:", ignoreCase = true)) text
                    else "Dialogue: ${ssaTime(sample.timeUs)},${ssaTime(sample.timeUs + durUs)},$text"
                    val bytes = line.toByteArray(Charsets.UTF_8)
                    p.parse(bytes, 0, bytes.size, SubtitleParser.OutputOptions.allCues()) { cwt ->
                        if (cwt.cues.isNotEmpty()) {
                            val start = if (cwt.startTimeUs != C.TIME_UNSET) cwt.startTimeUs else sample.timeUs
                            val dur = if (cwt.durationUs > 0 && cwt.durationUs != C.TIME_UNSET) cwt.durationUs else durUs
                            parsed += CuesWithTiming(cwt.cues, start, dur)
                        }
                    }
                }
                MimeTypes.APPLICATION_TX3G -> {
                    // (a 2-byte empty sample clears the previous tx3g cue; durationUs already ends it)
                    if (sample.data.size <= 2) return emptyList()
                    p.parse(sample.data, 0, sample.data.size, SubtitleParser.OutputOptions.allCues()) { cwt ->
                        if (cwt.cues.isNotEmpty()) parsed += CuesWithTiming(cwt.cues, sample.timeUs, durUs)
                    }
                }
                MimeTypes.APPLICATION_MP4VTT, MimeTypes.APPLICATION_TTML -> {
                    p.parse(sample.data, 0, sample.data.size, SubtitleParser.OutputOptions.allCues()) { cwt ->
                        if (cwt.cues.isNotEmpty()) {
                            val start = if (cwt.startTimeUs != C.TIME_UNSET) cwt.startTimeUs else sample.timeUs
                            val dur = if (cwt.durationUs > 0 && cwt.durationUs != C.TIME_UNSET) cwt.durationUs else durUs
                            parsed += CuesWithTiming(cwt.cues, start, dur)
                        }
                    }
                }
                else -> return emptyList()
            }
        } catch (_: RuntimeException) {
            return emptyList()
        }
        return parsed.map { cwt ->
            val dur = if (cwt.durationUs > 0 && cwt.durationUs != C.TIME_UNSET) cwt.durationUs else durUs
            VeraSubtitleFile.EncodedCue(cwt.startTimeUs, cwt.startTimeUs + dur, encode(cwt.cues, dur))
        }
    }

    private fun decodeText(data: ByteArray): String? {
        var len = data.size
        while (len > 0 && data[len - 1] == 0.toByte()) len--
        if (len <= 0) return null
        val enc = VeraSubtitleClean.detectEncoding(data, 0, len, format.language)
        return String(data, enc.bomLen, len - enc.bomLen, enc.charset).trim().ifEmpty { null }
    }

    /** Decodes raw MKV SRT/VTT block text and collapses blank lines so single-cue wrapping never truncates text. */
    private fun decodeCueText(data: ByteArray): String? =
        decodeText(data)?.replace(BLANK_LINE_RE, "\n")

    /** SampleStream served by [BorrowSource.Period] for the active borrowed subtitle slot. */
    inner class Stream(fromUs: Long, delayUs: Long) : VeraTextLines {
        private var told = false
        private var sinceUs = fromUs - PICTURE_US
        private var toldDelayUs = delayUs
        private var streamShiftUs = 0L
        private val unread = ArrayDeque<VeraSubtitleFile.EncodedCue>()

        /** Returns [Long.MIN_VALUE] whenever [shiftUs] changed since this stream was last positioned so [DelayedText]
         *  immediately calls [move] and resets the text renderer to re-emit cues at their new timestamps. */
        override val delayUs: Long
            get() = synchronized(lock) { if (streamShiftUs == shiftUs) toldDelayUs else Long.MIN_VALUE }

        override val file get() = format.id

        init {
            synchronized(lock) {
                streamShiftUs = shiftUs
                if (!closed) {
                    streams.clear()
                    streams += this
                    refillLocked()
                }
            }
        }

        internal fun clearUnreadLocked() {
            unread.clear()
        }

        /** Detaches this stream when deselected or when the period leaves so evicted cues aren't retained. */
        fun detach() = synchronized(lock) {
            unread.clear()
            streams.remove(this)
        }

        internal fun offerLocked(cue: VeraSubtitleFile.EncodedCue) {
            if (cue.endUs + streamShiftUs <= sinceUs) return
            val at = unread.indexOfLast { it.startUs <= cue.startUs } + 1
            unread.add(at, cue)
        }

        private fun refillLocked() {
            unread.clear()
            val from = (sinceUs - streamShiftUs - MAX_CUE_SPAN_US).coerceAtLeast(Long.MIN_VALUE)
            for (bucket in cues.tailMap(from, true).values) {
                for (cue in bucket) {
                    if (cue.endUs + streamShiftUs > sinceUs) unread.addLast(cue)
                }
            }
        }

        override fun move(toUs: Long, delayUs: Long) {
            synchronized(lock) {
                streamShiftUs = shiftUs
                toldDelayUs = delayUs
                sinceUs = toUs - PICTURE_US
                refillLocked()
            }
        }

        override fun isReady(): Boolean = true

        override fun maybeThrowError() = Unit

        override fun readData(formatHolder: FormatHolder, buffer: DecoderInputBuffer, readFlags: Int): Int {
            if (!told || readFlags and SampleStream.FLAG_REQUIRE_FORMAT != 0) {
                formatHolder.format = format
                told = true
                return C.RESULT_FORMAT_READ
            }
            synchronized(lock) {
                if (closed) {
                    buffer.setFlags(C.BUFFER_FLAG_END_OF_STREAM)
                    return C.RESULT_BUFFER_READ
                }
                val peek = readFlags and SampleStream.FLAG_PEEK != 0
                val next = if (peek) unread.firstOrNull() else unread.removeFirstOrNull()
                if (next == null) {
                    if (ended) {
                        buffer.setFlags(C.BUFFER_FLAG_END_OF_STREAM)
                        return C.RESULT_BUFFER_READ
                    }
                    return C.RESULT_NOTHING_READ
                }
                buffer.setFlags(C.BUFFER_FLAG_KEY_FRAME)
                buffer.timeUs = next.startUs + streamShiftUs
                if (readFlags and SampleStream.FLAG_OMIT_SAMPLE_DATA == 0) {
                    buffer.ensureSpaceForWrite(next.data.size)
                    buffer.data!!.put(next.data)
                }
                return C.RESULT_BUFFER_READ
            }
        }

        override fun skipData(positionUs: Long): Int = 0
    }

    companion object {
        const val ID = VeraStandbySlots.BORROWED_SUBTITLE_ID
        private const val PICTURE_US = 250_000L
        private const val MAX_CUE_SPAN_US = 60_000_000L
        private const val DEFAULT_DURATION_US = 5_000_000L
        private const val MAX_BYTES = 4 shl 20
        private val BLANK_LINE_RE = Regex("""\r?\n[ \t]*(\r?\n)+""")

        private val SUPPORTED_MIMES = setOf(
            MimeTypes.APPLICATION_SUBRIP,
            MimeTypes.TEXT_SSA,
            MimeTypes.TEXT_VTT,
            MimeTypes.APPLICATION_TX3G,
            MimeTypes.APPLICATION_MP4VTT,
            MimeTypes.APPLICATION_TTML,
        )

        fun supports(mimeType: String?): Boolean = mimeType in SUPPORTED_MIMES

        internal fun ssaTime(timeUs: Long): String {
            val cs = timeUs.coerceAtLeast(0L) / 10_000L
            val h = cs / 360_000L
            val m = (cs / 6_000L) % 60L
            val s = (cs / 100L) % 60L
            val c = cs % 100L
            return "%d:%02d:%02d.%02d".format(Locale.ROOT, h, m, s, c)
        }
    }
}
