package androidx.media3.decoder.ffmpeg

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import com.notdxbi.dxbi.tv.playback.CastDecoder
import com.notdxbi.dxbi.tv.playback.CastPcm
import com.notdxbi.dxbi.tv.playback.VeraFfmpeg
import com.notdxbi.dxbi.tv.playback.VeraSoundShape
import java.io.IOException
import java.nio.ByteOrder

/**
 * Vera: the player's FFmpeg sound decoder on its own, for casting (CastRelay.kt). It's here because Media3 keeps its
 * decoder to this package.
 */
@OptIn(UnstableApi::class)
class CastFfmpegDecoder(private val format: Format) : CastDecoder {
    private var decoder = make()
    private val done = ArrayDeque<CastPcm>()
    private var broken = 0

    private fun make(): FfmpegAudioDecoder {
        VeraFfmpeg.ready
        return FfmpegAudioDecoder(format, BUFFERS, BUFFERS, if (format.maxInputSize > 0) format.maxInputSize else 5760, false)
    }

    /** What [decoder] was set up for */
    private var shape: Long? = null

    override fun put(timeUs: Long, bytes: ByteArray) {
        val now = VeraSoundShape.of(format.sampleMimeType, bytes)
        if (now != null && shape != null && now != shape) {
            finish()
            decoder.release()
            decoder = make()
        }
        if (now != null) shape = now
        guarded { queue(timeUs, bytes) }
    }

    private fun queue(timeUs: Long, bytes: ByteArray) {
        val buffer = free()
        buffer.timeUs = timeUs
        buffer.ensureSpaceForWrite(bytes.size)
        buffer.data!!.put(bytes)
        buffer.flip()
        decoder.queueInputBuffer(buffer)
    }

    override fun finish() = guarded {
        val buffer = free()
        buffer.addFlag(C.BUFFER_FLAG_END_OF_STREAM)
        decoder.queueInputBuffer(buffer)
        val until = System.nanoTime() + 3_000_000_000
        while (!drain() && System.nanoTime() < until) Thread.sleep(1)
    }

    override fun take(): CastPcm? {
        if (done.isEmpty()) guarded { drain() }
        return done.removeFirstOrNull()
    }

    override fun reset() {
        done.clear()
        guarded { decoder.flush() }
    }

    fun release() = decoder.release()

    private fun free(): androidx.media3.decoder.DecoderInputBuffer {
        val until = System.nanoTime() + 5_000_000_000
        while (true) {
            decoder.dequeueInputBuffer()?.let { return it }
            if (System.nanoTime() > until) throw IOException("the sound decoder is stuck")
            drain()
            Thread.sleep(1)
        }
    }

    /** Takes what's decoded; true at the end */
    private fun drain(): Boolean {
        while (true) {
            val out = decoder.dequeueOutputBuffer() ?: return false
            val end = out.isEndOfStream
            if (!end) out.data?.let { data ->
                val samples = ShortArray(data.remaining() / 2)
                data.order(ByteOrder.nativeOrder()).asShortBuffer().get(samples)
                done += CastPcm(out.timeUs, decoder.sampleRate, decoder.channelCount, samples)
            }
            out.release()
            if (end) return true
        }
    }

    /** A decoder that failed is replaced: a damaged bit of sound is a moment of silence, not the end of the cast */
    private inline fun guarded(use: () -> Unit) {
        try {
            use()
        } catch (e: FfmpegDecoderException) {
            if (++broken > 50) throw IOException(e)
            decoder.release()
            decoder = make()
        }
    }

    companion object {
        private const val BUFFERS = 16
        fun plays(mime: String?): Boolean = mime != null && FfmpegLibrary.supportsFormat(mime)
    }
}
