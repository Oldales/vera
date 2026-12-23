package com.notdxbi.dxbi.tv.playback

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import java.io.IOException
import java.nio.ByteOrder

/** The phone's own AAC encoder, for the sound of a video being cast */
class CastAacEncoder(private val rate: Int) : CastEncoder {
    private val codec = made()
    private val info = MediaCodec.BufferInfo()
    private val done = ArrayDeque<ByteArray>()
    private var put = 0L

    init {
        try {
            codec.configure(
                MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, rate, 2).apply {
                    setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                    setInteger(MediaFormat.KEY_BIT_RATE, BITRATE)
                    setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, CastRelayPlan.FRAME_SAMPLES * 4)
                },
                null, null, MediaCodec.CONFIGURE_FLAG_ENCODE,
            )
            codec.start()
        } catch (e: Exception) {
            codec.release()
            throw e
        }
    }

    override val delay get() = DELAY

    override fun put(frame: ShortArray) {
        val until = System.nanoTime() + STUCK_NS
        while (true) {
            val free = codec.dequeueInputBuffer(2_000)
            if (free < 0) {
                if (System.nanoTime() > until) throw IOException("the sound encoder is stuck")
                drain(0)
                continue
            }
            codec.getInputBuffer(free)!!.order(ByteOrder.nativeOrder()).asShortBuffer().put(frame)
            codec.queueInputBuffer(free, 0, frame.size * 2, put++ * CastRelayPlan.FRAME_SAMPLES * 1_000_000 / rate, 0)
            return
        }
    }

    override fun take(waitMs: Long): ByteArray? {
        if (done.isEmpty()) drain(waitMs * 1000)
        return done.removeFirstOrNull()
    }

    private fun drain(waitUs: Long) {
        var wait = waitUs
        while (true) {
            val out = codec.dequeueOutputBuffer(info, wait)
            if (out == MediaCodec.INFO_TRY_AGAIN_LATER) return
            if (out < 0) continue
            if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                val bytes = ByteArray(info.size)
                codec.getOutputBuffer(out)!!.apply { position(info.offset) }.get(bytes)
                done += bytes
                wait = 0
            }
            codec.releaseOutputBuffer(out, false)
        }
    }

    override fun release() {
        runCatching { codec.stop() }
        codec.release()
    }

    companion object {
        const val BITRATE = 192_000
        /** Android's encoder gives a sound back two frames later than it took it */
        private const val DELAY = 2048
        private const val STUCK_NS = 5_000_000_000L

        /** Android's own is on every phone, and its delay is known. A phone maker's own can come first when only the type is asked for. */
        private fun made(): MediaCodec = listOf("c2.android.aac.encoder", "OMX.google.aac.encoder")
            .firstNotNullOfOrNull { runCatching { MediaCodec.createByCodecName(it) }.getOrNull() }
            ?: MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
    }
}
