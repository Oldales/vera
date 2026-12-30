package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorInput
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.mkv.MatroskaExtractor
import androidx.media3.extractor.text.DefaultSubtitleParserFactory
import com.notdxbi.dxbi.tv.playback.VeraExtractors
import com.notdxbi.dxbi.tv.playback.VeraMkv
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream

/** VeraExtractors reads an MKV's DefaultDuration once per video track, ignores audio, and still delivers fonts. */
class VeraMkvFrameTimeTest {
    private val fontBytes = byteArrayOf(0, 1, 0, 0, 10, 20, 30, 40)

    private fun buildMkv(): ByteArray {
        val ebml = elem(
            0x1A45DFA3,
            elem(0x4286, uint(1)) +
                elem(0x42F7, uint(1)) +
                elem(0x42F2, uint(4)) +
                elem(0x42F3, uint(8)) +
                elem(0x4282, "matroska".toByteArray()) +
                elem(0x4287, uint(4)) +
                elem(0x4285, uint(2)),
        )
        // Video track: DefaultDuration BEFORE TrackType and TrackNumber to check element-order independence
        val videoTrack = elem(
            0xAE,
            elem(0x23E383, uint(41_708_333L)) +
                elem(0x83, uint(1)) +
                elem(0xD7, uint(1)) +
                elem(0x73C5, uint(1)) +
                elem(0x86, "V_VP8".toByteArray()) +
                elem(0xE0, elem(0xB0, uint(1920)) + elem(0xBA, uint(1080))),
        )
        // Audio track with its own DefaultDuration (must NOT be reported)
        val audioTrack = elem(
            0xAE,
            elem(0xD7, uint(2)) +
                elem(0x73C5, uint(2)) +
                elem(0x83, uint(2)) +
                elem(0x23E383, uint(21_333_333L)) +
                elem(0x86, "A_PCM/INT/LIT".toByteArray()) +
                elem(0xE1, elem(0xB5, float32(48000f)) + elem(0x9F, uint(2)) + elem(0x6264, uint(16))),
        )
        val info = elem(0x1549A966, elem(0x2AD7B1, uint(1_000_000L)))
        val tracks = elem(0x1654AE6B, videoTrack + audioTrack)
        val attachments = elem(
            0x1941A469,
            elem(
                0x61A7,
                elem(0x466E, "test.ttf".toByteArray()) +
                    elem(0x4660, "font/ttf".toByteArray()) +
                    elem(0x465C, fontBytes),
            ),
        )
        val cluster = elem(0x1F43B675, elem(0xE7, uint(0)))
        val segment = elem(0x18538067, info + tracks + attachments + cluster)
        return ebml + segment
    }

    @Test fun `tells video track frame time once, ignores audio, and still hands over fonts`() {
        val frameTimes = mutableListOf<Pair<Int, Long>>()
        val fonts = mutableListOf<Pair<String, ByteArray>>()
        val extractor = VeraMkv(
            parsers = DefaultSubtitleParserFactory(),
            onFont = { name, data -> fonts += name to data },
            onChapters = null,
            onFrameTime = { track, ns -> frameTimes += track to ns },
        )
        runMkv(extractor, buildMkv())
        assertEquals(listOf(1 to 41_708_333L), frameTimes)
        assertEquals(1, fonts.size)
        assertEquals("test.ttf", fonts[0].first)
        assertArrayEquals(fontBytes, fonts[0].second)
    }

    @Test fun `reads video frame time and skips attachments when onFont is null`() {
        val frameTimes = mutableListOf<Pair<Int, Long>>()
        val extractor = VeraMkv(
            parsers = DefaultSubtitleParserFactory(),
            onFont = null,
            onChapters = null,
            onFrameTime = { track, ns -> frameTimes += track to ns },
        )
        runMkv(extractor, buildMkv())
        assertEquals(listOf(1 to 41_708_333L), frameTimes)
    }

    @Test fun `the player's readers tell the frame time with no fonts and no chapters wanted, and stay Media3's own without`() {
        val frameTimes = mutableListOf<Pair<Int, Long>>()
        fun reader(onFrameTime: ((Int, Long) -> Unit)?) = VeraExtractors(onFont = null, onFrameTime = onFrameTime)
            .apply { setSubtitleParserFactory(DefaultSubtitleParserFactory()) }
            .ours { arrayOf(MatroskaExtractor(DefaultSubtitleParserFactory())) }.single()
        runMkv(reader { track, ns -> frameTimes += track to ns }, buildMkv())
        assertEquals(listOf(1 to 41_708_333L), frameTimes)
        assertEquals(MatroskaExtractor::class.java, reader(null).underlyingImplementation.javaClass)
    }

    private fun runMkv(extractor: Extractor, bytes: ByteArray) {
        val input = BytesInput(bytes)
        assertTrue("Expected VeraMkv to sniff the synthetic MKV", extractor.sniff(input))
        input.resetPeekPosition()
        extractor.init(NoOpOutput)
        val holder = PositionHolder()
        var steps = 0
        while (steps++ < 200) {
            val res = extractor.read(input, holder)
            if (res == Extractor.RESULT_END_OF_INPUT) break
            if (res == Extractor.RESULT_SEEK) {
                input.seek(holder.position.toInt())
            }
        }
    }

    private object NoOpOutput : ExtractorOutput {
        private val noopTrack = object : TrackOutput {
            override fun format(format: Format) = Unit
            override fun sampleData(input: androidx.media3.common.DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
                val buf = ByteArray(minOf(length, 4096))
                return input.read(buf, 0, buf.size)
            }
            override fun sampleData(data: androidx.media3.common.util.ParsableByteArray, length: Int, sampleDataPart: Int) {
                data.skipBytes(length)
            }
            override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) = Unit
        }
        override fun track(id: Int, type: Int): TrackOutput = noopTrack
        override fun endTracks() = Unit
        override fun seekMap(seekMap: SeekMap) = Unit
    }

    private class BytesInput(private val data: ByteArray) : ExtractorInput {
        private var pos = 0
        private var peek = 0
        fun seek(to: Int) { pos = to.coerceIn(0, data.size); peek = pos }
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (pos >= data.size) return C.RESULT_END_OF_INPUT
            val n = minOf(length, data.size - pos)
            System.arraycopy(data, pos, buffer, offset, n)
            pos += n; peek = pos
            return n
        }
        override fun readFully(target: ByteArray, offset: Int, length: Int, allowEndOfInput: Boolean): Boolean {
            if (pos + length > data.size) return if (allowEndOfInput && pos == data.size) false else throw java.io.EOFException()
            System.arraycopy(data, pos, target, offset, length)
            pos += length; peek = pos
            return true
        }
        override fun readFully(target: ByteArray, offset: Int, length: Int) { readFully(target, offset, length, false) }
        override fun skip(length: Int): Int {
            if (pos >= data.size) return C.RESULT_END_OF_INPUT
            val n = minOf(length, data.size - pos)
            pos += n; peek = pos
            return n
        }
        override fun skipFully(length: Int, allowEndOfInput: Boolean): Boolean {
            if (pos + length > data.size) return if (allowEndOfInput && pos == data.size) false else throw java.io.EOFException()
            pos += length; peek = pos
            return true
        }
        override fun skipFully(length: Int) { skipFully(length, false) }
        override fun peek(target: ByteArray, offset: Int, length: Int): Int {
            if (peek >= data.size) return C.RESULT_END_OF_INPUT
            val n = minOf(length, data.size - peek)
            System.arraycopy(data, peek, target, offset, n)
            peek += n
            return n
        }
        override fun peekFully(target: ByteArray, offset: Int, length: Int, allowEndOfInput: Boolean): Boolean {
            if (peek + length > data.size) return if (allowEndOfInput && peek == data.size) false else throw java.io.EOFException()
            System.arraycopy(data, peek, target, offset, length)
            peek += length
            return true
        }
        override fun peekFully(target: ByteArray, offset: Int, length: Int) { peekFully(target, offset, length, false) }
        override fun advancePeekPosition(length: Int, allowEndOfInput: Boolean): Boolean {
            if (peek + length > data.size) return if (allowEndOfInput) false else throw java.io.EOFException()
            peek += length
            return true
        }
        override fun advancePeekPosition(length: Int) { advancePeekPosition(length, false) }
        override fun resetPeekPosition() { peek = pos }
        override fun getPeekPosition(): Long = peek.toLong()
        override fun getPosition(): Long = pos.toLong()
        override fun getLength(): Long = data.size.toLong()
        override fun <E : Throwable?> setRetryPosition(position: Long, e: E) { pos = position.toInt(); peek = pos; if (e != null) throw e }
    }

    private fun idBytes(id: Int): ByteArray = when {
        id <= 0xFF -> byteArrayOf(id.toByte())
        id <= 0xFFFF -> byteArrayOf((id ushr 8).toByte(), id.toByte())
        id <= 0xFFFFFF -> byteArrayOf((id ushr 16).toByte(), (id ushr 8).toByte(), id.toByte())
        else -> byteArrayOf((id ushr 24).toByte(), (id ushr 16).toByte(), (id ushr 8).toByte(), id.toByte())
    }

    private fun vintSize(size: Int): ByteArray = when {
        size < 0x7E -> byteArrayOf((0x80 or size).toByte())
        size < 0x3FFE -> byteArrayOf((0x40 or (size ushr 8)).toByte(), size.toByte())
        else -> byteArrayOf((0x20 or (size ushr 16)).toByte(), (size ushr 8).toByte(), size.toByte())
    }

    private fun elem(id: Int, payload: ByteArray): ByteArray = ByteArrayOutputStream().apply {
        write(idBytes(id))
        write(vintSize(payload.size))
        write(payload)
    }.toByteArray()

    private fun uint(value: Long): ByteArray {
        val out = ByteArrayOutputStream()
        var shift = 56
        var started = false
        while (shift >= 0) {
            val b = ((value ushr shift) and 0xFF).toInt()
            if (b != 0 || started || shift == 0) {
                out.write(b)
                started = true
            }
            shift -= 8
        }
        return out.toByteArray()
    }

    private fun float32(value: Float): ByteArray {
        val bits = java.lang.Float.floatToRawIntBits(value)
        return byteArrayOf((bits ushr 24).toByte(), (bits ushr 16).toByte(), (bits ushr 8).toByte(), bits.toByte())
    }
}
