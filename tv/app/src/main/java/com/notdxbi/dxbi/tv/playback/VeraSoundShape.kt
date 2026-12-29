package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.ForwardingRenderer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.RendererConfiguration
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.SampleStream

/**
 * How many channels a piece of sound has, and at what rate, from its own first bytes. A file says it once, but the sound can change on the
 * way (stereo at a studio's logo, 5.1 after it). Media3's FFmpeg decoder sets itself up for the first sound it gets and never again: with
 * other channels later it reads from nowhere, which closes the app. So each shape gets a decoder of its own (`SoundShapeSpec.lean`).
 */
@OptIn(UnstableApi::class)
internal object VeraSoundShape {
    /** Kinds that say it in every sample. FLAC has it in the file's header alone. */
    fun tells(mime: String?): Boolean = when (mime) {
        MimeTypes.AUDIO_AC3, MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC, MimeTypes.AUDIO_MPEG, MimeTypes.AUDIO_MPEG_L1, MimeTypes.AUDIO_MPEG_L2,
        MimeTypes.AUDIO_DTS, MimeTypes.AUDIO_DTS_HD, MimeTypes.AUDIO_AAC -> true
        else -> false
    }

    /** Samples with the same number can go to one decoder; null: it can't be told. [at] gives a byte, 0 until 255. */
    fun of(mime: String?, size: Int, at: (Int) -> Int): Long? = when (mime) {
        MimeTypes.AUDIO_AC3, MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC -> dolby(size, at)
        MimeTypes.AUDIO_MPEG, MimeTypes.AUDIO_MPEG_L1, MimeTypes.AUDIO_MPEG_L2 -> mpeg(size, at)
        MimeTypes.AUDIO_DTS, MimeTypes.AUDIO_DTS_HD -> dts(size, at)
        MimeTypes.AUDIO_AAC -> aac(size, at)
        else -> null
    }

    fun of(mime: String?, data: ByteArray): Long? = of(mime, data.size) { data[it].toInt() and 255 }

    /** The channels of a [shape] of this kind; null: only the file knows */
    fun channels(mime: String?, shape: Long): Int? = when (mime) {
        MimeTypes.AUDIO_AC3, MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC ->
            if (shape shr FRAME != 0L) null else DOLBY[(shape shr 1).toInt() and 7] + (shape and 1).toInt()
        MimeTypes.AUDIO_MPEG, MimeTypes.AUDIO_MPEG_L1, MimeTypes.AUDIO_MPEG_L2 -> if (shape and 1 == 1L) 1 else 2
        else -> null
    }

    private fun bits(at: (Int) -> Int, from: Int, count: Int): Int {
        var n = 0
        for (i in from until from + count) n = n shl 1 or (at(i shr 3) shr (7 - (i and 7)) and 1)
        return n
    }

    /** Dolby Digital, and Plus with the frames that add channels to the first one's (7.1) */
    private fun dolby(size: Int, at: (Int) -> Int): Long? {
        if (size < 8 || at(0) != 0x0B || at(1) != 0x77) return null
        if (at(5) shr 3 <= 10) {
            val mode = bits(at, 48, 3)
            var next = 51
            if (mode and 1 != 0 && mode != 1) next += 2
            if (mode and 4 != 0) next += 2
            if (mode == 2) next += 2
            return KNOWN or (bits(at, 32, 2).toLong() shl 4) or (mode.toLong() shl 1) or bits(at, next, 1).toLong()
        }
        var shape = 0L
        var from = 0
        while (from + 12 <= size && at(from) == 0x0B && at(from + 1) == 0x77) {
            val bit = from * 8
            val adds = bits(at, bit + 16, 2) == 1
            if (from > 0 && !adds) break
            val mode = bits(at, bit + 36, 3)
            // (its rate; the two bits after it are half of one only when it says 3, else how long the frame is)
            val rate = bits(at, bit + 32, 2)
            var frame = ((if (rate == 3) bits(at, bit + 32, 4) else rate shl 2).toLong() shl 4) or (mode.toLong() shl 1) or bits(at, bit + 39, 1).toLong()
            if (from == 0) shape = KNOWN or frame
            else {
                // (after the version, how loud speech is and maybe how much to press it together: which speakers it's for)
                var next = bit + 50
                if (bits(at, next++, 1) == 1) next += 8
                if (mode == 0) { next += 5; if (bits(at, next++, 1) == 1) next += 8 }
                if (bits(at, next, 1) == 1) frame = frame or (bits(at, next + 1, 16).toLong() shl 8)
                shape = shape or ((frame or ADDS) shl FRAME)
                break
            }
            from += (bits(at, bit + 21, 11) + 1) * 2
        }
        return shape
    }

    private fun mpeg(size: Int, at: (Int) -> Int): Long? {
        if (size < 4 || at(0) != 0xFF || at(1) and 0xE0 != 0xE0) return null
        return KNOWN or (((at(1) shr 1) and 15).toLong() shl 4) or (((at(2) shr 2) and 3).toLong() shl 1) or (if (at(3) shr 6 == 3) 1L else 0L)
    }

    /**
     * What an AAC sample starts with: one channel, or two that belong together. In a file marked as stereo or mono FFmpeg goes by that, not by
     * the mark; with more channels the first one is always the same. Anything else in front of them (filling, data) says nothing.
     */
    private fun aac(size: Int, at: (Int) -> Int): Long? = if (size < 2) null else (at(0) shr 5).takeIf { it < 2 }?.let { KNOWN or it.toLong() }

    /** With DTS-HD, FFmpeg makes other channels and larger numbers of it than of the plain part alone */
    private fun dts(size: Int, at: (Int) -> Int): Long? {
        if (size < 12 || bits(at, 0, 16) != 0x7FFE || bits(at, 16, 16) != 0x8001) return null
        val plain = (bits(at, 46, 14) + 4) / 4 * 4
        val more = plain + 4 <= size && bits(at, plain * 8, 16) == 0x6458 && bits(at, plain * 8 + 16, 16) == 0x2025
        val extra = if (bits(at, 83, 1) == 1) bits(at, 80, 3) + 1 else 0
        return KNOWN or (if (more) 1L shl 20 else 0L) or (extra.toLong() shl 12) or (bits(at, 66, 4).toLong() shl 8) or (bits(at, 60, 6).toLong() shl 1) or
            (if (bits(at, 85, 2) != 0) 1L else 0L)
    }

    /** Never 0, so that a shape of nothing but zeros is one too */
    private const val KNOWN = 1L shl 24
    private const val ADDS = 1L shl 25
    private const val FRAME = 32
    private val DOLBY = intArrayOf(2, 1, 2, 3, 3, 4, 4, 5)
}

/** [inner]'s sound, with a format of its own before the first sample of another shape: Media3 then goes on with a new decoder */
@OptIn(UnstableApi::class)
internal class VeraShapedStream(val inner: SampleStream) : SampleStream {
    private var format: Format? = null
    /** What the decoder there is was set up for */
    private var shape: Long? = null

    override fun isReady() = inner.isReady()
    override fun maybeThrowError() = inner.maybeThrowError()
    override fun skipData(positionUs: Long) = inner.skipData(positionUs)

    override fun readData(holder: FormatHolder, buffer: DecoderInputBuffer, flags: Int): Int {
        val mime = format?.sampleMimeType
        val looks = flags == 0 && VeraSoundShape.tells(mime)
        val result = inner.readData(holder, buffer, if (looks) SampleStream.FLAG_PEEK else flags)
        if (result == C.RESULT_FORMAT_READ) {
            format = holder.format
            shape = null
        }
        if (!looks || result != C.RESULT_BUFFER_READ) return result
        val data = buffer.data
        val now = if (buffer.isEndOfStream || data == null) null else VeraSoundShape.of(mime, data.position()) { data.get(it).toInt() and 255 }
        val was = shape
        if (now != null) shape = now
        if (now != null && was != null && now != was) {
            // (that sample stays for the next time)
            buffer.clear()
            holder.format = format!!.let { f -> VeraSoundShape.channels(mime, now)?.let { f.buildUpon().setChannelCount(it).build() } ?: f }
            return C.RESULT_FORMAT_READ
        }
        // (it's in the buffer already: this only goes on to the next one)
        if (buffer.isEndOfStream) return result
        return inner.readData(holder, buffer, SampleStream.FLAG_OMIT_SAMPLE_DATA).also { if (it != C.RESULT_BUFFER_READ) buffer.clear() }
    }
}

/** Media3's FFmpeg renderer, fed by [VeraShapedStream] */
@OptIn(UnstableApi::class)
internal class VeraShapedRenderer(renderer: Renderer) : ForwardingRenderer(renderer) {
    private var stream: SampleStream? = null

    override fun enable(configuration: RendererConfiguration, formats: Array<Format>, stream: SampleStream, positionUs: Long, joining: Boolean,
        mayRenderStartOfStream: Boolean, startPositionUs: Long, offsetUs: Long, mediaPeriodId: MediaSource.MediaPeriodId) {
        this.stream = stream
        super.enable(configuration, formats, VeraShapedStream(stream), positionUs, joining, mayRenderStartOfStream, startPositionUs, offsetUs, mediaPeriodId)
    }

    override fun replaceStream(formats: Array<Format>, stream: SampleStream, startPositionUs: Long, offsetUs: Long, mediaPeriodId: MediaSource.MediaPeriodId) {
        this.stream = stream
        super.replaceStream(formats, VeraShapedStream(stream), startPositionUs, offsetUs, mediaPeriodId)
    }

    /** The player asks for the one it gave */
    override fun getStream(): SampleStream? = if (super.getStream() == null) null else stream
}
