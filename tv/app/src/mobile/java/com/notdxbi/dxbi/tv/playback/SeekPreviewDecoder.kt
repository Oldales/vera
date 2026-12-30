package com.notdxbi.dxbi.tv.playback

import android.graphics.Bitmap
import android.media.Image
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.util.Log
import java.nio.ByteBuffer

/**
 * Single persistent **software-only** `MediaCodec` keyframe decoder for C2 seek previews.
 * Never touches hardware decoders so the active 4K/1080p playback decoder is never evicted or starved.
 * Call only from the dedicated background `VeraSeekDecode` thread.
 */
class SeekPreviewDecoder(
    private val media: SeekPreviewMedia,
) {
    private var codec: MediaCodec? = null
    private var failed = false
    private var broke = 0
    private val info = MediaCodec.BufferInfo()
    @Volatile var lastDecodeMs: Long = 0L
        private set

    fun open(): Boolean {
        if (failed) return false
        if (codec != null) return true
        val codecName = findSoftwareCodec(media.codec.mime)
        if (codecName == null) {
            Log.i(TAG, "no software decoder for ${media.codec.mime}")
            failed = true
            return false
        }
        var c: MediaCodec? = null
        return try {
            c = MediaCodec.createByCodecName(codecName)
            val format = MediaFormat.createVideoFormat(media.codec.mime, media.width, media.height).apply {
                setByteBuffer("csd-0", ByteBuffer.wrap(media.csd0))
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
                setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, SeekPreviewRules.MOST_FRAME_BYTES + 128 * 1024)
            }
            c.configure(format, null, null, 0)
            c.start()
            codec = c
            Log.i(TAG, "opened software decoder $codecName (${media.width}x${media.height})")
            true
        } catch (e: Exception) { // (IOException, and MediaCodec's own)
            Log.w(TAG, "software decoder init failed: ${BorrowLog.words(e)}")
            c?.release()
            failed = true
            false
        }
    }

    /** One keyframe (Annex B), as a picture 320 wide at most. Null when it can't be shown. */
    fun decode(annexB: ByteArray): Bitmap? {
        if (!open()) return null
        val c = codec ?: return null
        val startedNs = System.nanoTime()
        try {
            // (its parameters come with every picture: a flush before the first one came out would lose those given at the start)
            val sample = media.csd0 + annexB
            val inIdx = c.dequeueInputBuffer(INPUT_TIMEOUT_US)
            if (inIdx < 0) throw IllegalStateException("no input buffer")
            val inBuf = c.getInputBuffer(inIdx) ?: throw IllegalStateException("no input buffer")
            inBuf.clear()
            if (sample.size > inBuf.remaining()) { // (the buffer is ours until it's handed back)
                c.flush()
                return null
            }
            inBuf.put(sample)
            c.queueInputBuffer(inIdx, 0, sample.size, 0L, MediaCodec.BUFFER_FLAG_KEY_FRAME)

            // The end of the stream right behind it: the decoder holds pictures back otherwise, to put them in order.
            val eosIdx = c.dequeueInputBuffer(INPUT_TIMEOUT_US)
            if (eosIdx >= 0) c.queueInputBuffer(eosIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)

            var bitmap: Bitmap? = null
            val deadlineNs = startedNs + DECODE_TIMEOUT_MS * 1_000_000L
            while (System.nanoTime() < deadlineNs) {
                val outIdx = c.dequeueOutputBuffer(info, POLL_TIMEOUT_US)
                if (outIdx < 0) continue
                val isEos = (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0
                if (info.size > 0) c.getOutputImage(outIdx)?.use { bitmap = toRgb565(it, media.aspect) }
                c.releaseOutputBuffer(outIdx, false)
                if (bitmap != null || isEos) break
            }
            lastDecodeMs = (System.nanoTime() - startedNs) / 1_000_000L
            c.flush()
            return bitmap
        } catch (e: RuntimeException) { // (IllegalStateException and MediaCodec.CodecException)
            // After an error a decoder stays unusable: the next picture gets a new one, a few times.
            Log.w(TAG, "a picture couldn't be decoded: ${BorrowLog.words(e)}")
            release()
            if (++broke >= MOST_BROKE) failed = true
            return null
        }
    }

    /** Gives the decoder back. The next picture opens a new one. */
    fun release() {
        val c = codec ?: return
        codec = null
        c.release()
    }

    companion object {
        private const val TAG = "VeraSeekPreview"
        private const val INPUT_TIMEOUT_US = 100_000L
        private const val POLL_TIMEOUT_US = 15_000L
        private const val DECODE_TIMEOUT_MS = 500L
        private const val MOST_BROKE = 3

        fun findSoftwareCodec(mime: String): String? {
            val list = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            val matches = list.filter { info ->
                if (info.isEncoder) return@filter false
                val supports = info.supportedTypes.any { it.equals(mime, ignoreCase = true) }
                if (!supports) return@filter false
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    info.isSoftwareOnly
                } else {
                    SeekPreviewRules.isSoftwareCodecName(info.name)
                }
            }
            val preferred = if (mime.equals("video/hevc", ignoreCase = true)) "c2.android.hevc.decoder" else "c2.android.avc.decoder"
            return matches.firstOrNull { it.name.equals(preferred, ignoreCase = true) }?.name
                ?: matches.firstOrNull { it.name.lowercase(java.util.Locale.ROOT).startsWith("c2.android.") }?.name
                ?: matches.firstOrNull()?.name
        }

        /** Its picture at the shape it's shown in, 320 wide or high at most. HD video has other colour numbers than SD. */
        private fun toRgb565(image: Image, aspect: Float): Bitmap {
            val crop = image.cropRect
            val srcW = crop.width().coerceAtLeast(1)
            val srcH = crop.height().coerceAtLeast(1)
            val (outW, outH) = SeekPreviewRules.pictureSize(aspect)
            val hd = srcH > 576 || srcW > 1024
            val rv = if (hd) 1836 else 1634
            val gv = if (hd) 546 else 833
            val gu = if (hd) 218 else 400
            val bu = if (hd) 2163 else 2066
            val rgb565 = ShortArray(outW * outH)

            val yPlane = image.planes[0]
            val uPlane = image.planes[1]
            val vPlane = image.planes[2]
            val yBuf = yPlane.buffer
            val uBuf = uPlane.buffer
            val vBuf = vPlane.buffer
            val yRowStride = yPlane.rowStride
            val yPixStride = yPlane.pixelStride
            val uRowStride = uPlane.rowStride
            val uPixStride = uPlane.pixelStride
            val vRowStride = vPlane.rowStride
            val vPixStride = vPlane.pixelStride
            val yLim = yBuf.limit()
            val uLim = uBuf.limit()
            val vLim = vBuf.limit()

            for (oy in 0 until outH) {
                val sy = (crop.top + (oy.toLong() * srcH / outH).toInt()).coerceIn(0, image.height - 1)
                val cy = sy ushr 1
                val yRowOff = sy * yRowStride
                val uRowOff = cy * uRowStride
                val vRowOff = cy * vRowStride
                val rowIdx = oy * outW
                for (ox in 0 until outW) {
                    val sx = (crop.left + (ox.toLong() * srcW / outW).toInt()).coerceIn(0, image.width - 1)
                    val cx = sx ushr 1
                    val yi = (yRowOff + sx * yPixStride).coerceIn(0, yLim - 1)
                    val ui = (uRowOff + cx * uPixStride).coerceIn(0, uLim - 1)
                    val vi = (vRowOff + cx * vPixStride).coerceIn(0, vLim - 1)
                    val y = (yBuf.get(yi).toInt() and 0xFF) - 16
                    val u = (uBuf.get(ui).toInt() and 0xFF) - 128
                    val v = (vBuf.get(vi).toInt() and 0xFF) - 128
                    val y1192 = 1192 * (if (y < 0) 0 else y)
                    var r = (y1192 + rv * v) shr 10
                    var g = (y1192 - gv * v - gu * u) shr 10
                    var b = (y1192 + bu * u) shr 10
                    if (r < 0) r = 0 else if (r > 255) r = 255
                    if (g < 0) g = 0 else if (g > 255) g = 255
                    if (b < 0) b = 0 else if (b > 255) b = 255
                    rgb565[rowIdx + ox] = (((r shr 3) shl 11) or ((g shr 2) shl 5) or (b shr 3)).toShort()
                }
            }
            val bitmap = Bitmap.createBitmap(outW, outH, Bitmap.Config.RGB_565)
            bitmap.copyPixelsFromBuffer(java.nio.ShortBuffer.wrap(rgb565))
            return bitmap
        }
    }
}
