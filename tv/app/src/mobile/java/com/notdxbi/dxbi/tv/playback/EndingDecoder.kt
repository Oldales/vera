package com.notdxbi.dxbi.tv.playback

import android.media.MediaCodec
import android.media.MediaFormat
import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.MediaFormatUtil
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.CastFfmpegDecoder
import java.io.IOException
import java.nio.ByteOrder

/**
 * What [EndingEar] hears with. Vera's FFmpeg has no Opus or Vorbis, which small files and anime often have: those go to the
 * phone's own decoder, which every Android has.
 */
@OptIn(UnstableApi::class)
internal object EndingDecoder {
    private fun own(mime: String?) = mime == MimeTypes.AUDIO_OPUS || mime == MimeTypes.AUDIO_VORBIS

    fun plays(mime: String?): Boolean = own(mime) || CastFfmpegDecoder.plays(mime)

    /** A decoder and how it's let go */
    fun of(format: Format): Pair<CastDecoder, () -> Unit> =
        if (own(format.sampleMimeType)) PhoneSoundDecoder(format).let { it to it::release } else CastFfmpegDecoder(format).let { it to it::release }
}

/** The phone's own decoder, on the thread that asks */
@OptIn(UnstableApi::class)
private class PhoneSoundDecoder(format: Format) : CastDecoder {
    private val codec = MediaCodec.createDecoderByType(format.sampleMimeType!!)
    private val info = MediaCodec.BufferInfo()
    private val done = ArrayDeque<CastPcm>()
    private var rate = format.sampleRate
    private var channels = format.channelCount

    init {
        try {
            codec.configure(MediaFormatUtil.createMediaFormatFromFormat(format), null, null, 0)
            codec.start()
        } catch (e: Exception) { // (it holds a codec of the phone: never left behind)
            codec.release()
            throw e
        }
    }

    override fun put(timeUs: Long, bytes: ByteArray) = queue(timeUs, bytes, 0)

    override fun finish() {
        queue(0, ByteArray(0), MediaCodec.BUFFER_FLAG_END_OF_STREAM)
        val until = System.nanoTime() + STUCK_NS
        while (!drain(WAIT_US)) if (System.nanoTime() > until) throw IOException("the phone's sound decoder is stuck")
    }

    override fun take(): CastPcm? {
        if (done.isEmpty()) drain(0)
        return done.removeFirstOrNull()
    }

    override fun reset() {
        done.clear()
        codec.flush()
    }

    fun release() = codec.release()

    private fun queue(timeUs: Long, bytes: ByteArray, flags: Int) {
        val until = System.nanoTime() + STUCK_NS
        while (true) {
            val i = codec.dequeueInputBuffer(WAIT_US)
            if (i >= 0) {
                val buffer = codec.getInputBuffer(i)!!
                buffer.clear()
                if (bytes.size > buffer.remaining()) throw IOException("a bit of sound is too big")
                buffer.put(bytes)
                codec.queueInputBuffer(i, 0, bytes.size, timeUs, flags)
                return
            }
            drain(0)
            if (System.nanoTime() > until) throw IOException("the phone's sound decoder is stuck")
        }
    }

    /** Takes what's decoded; true at the end */
    private fun drain(waitUs: Long): Boolean {
        while (true) {
            val i = codec.dequeueOutputBuffer(info, waitUs)
            if (i == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                rate = codec.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                channels = codec.outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            }
            if (i == MediaCodec.INFO_TRY_AGAIN_LATER) return false
            if (i < 0) continue
            if (info.size > 0) {
                val data = codec.getOutputBuffer(i)!!
                data.position(info.offset).limit(info.offset + info.size)
                val samples = ShortArray(info.size / 2)
                data.slice().order(ByteOrder.nativeOrder()).asShortBuffer().get(samples)
                done += CastPcm(info.presentationTimeUs, rate, channels, samples)
            }
            codec.releaseOutputBuffer(i, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return true
        }
    }

    private companion object {
        const val WAIT_US = 10_000L
        const val STUCK_NS = 5_000_000_000L
    }
}
