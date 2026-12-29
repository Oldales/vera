package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Verifies TV weak-box caps, heap-room gating, web-TV gating, and runtime enforcement (`BorrowAudioSpec.lean`, section 9). */
class TvBorrowMemoryTest {
    private val mib = 1024L * 1024L

    private class FakeBytes(private val data: ByteArray) : BorrowBytes {
        override val size: Long get() = data.size.toLong()
        override fun read(pieces: List<BorrowPiece>): List<ByteArray> = pieces.map { p ->
            val from = p.at.toInt().coerceAtMost(data.size)
            val to = (p.at + p.length).toInt().coerceAtMost(data.size)
            data.copyOfRange(from, to)
        }
        override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
    }

    @Test
    fun phoneLimitsRemainUnchanged() {
        val limits = BorrowRules.limits(tv = false, lowRam = true, maxHeapBytes = 128L * mib)
        assertEquals(4, limits.maxParallelOpens)
        assertEquals(24L * mib, limits.maxMp4IndexBytes)
        assertEquals(16L * mib, limits.maxMkvPartBytes)
        assertEquals(Long.MAX_VALUE, limits.maxBehindBytes)
        assertTrue(limits.allowed)
    }

    @Test
    fun weakTvCapsOpensIndexesAndBehindBytes() {
        val limits = BorrowRules.limits(tv = true, lowRam = true, maxHeapBytes = 128L * mib)
        assertEquals(2, limits.maxParallelOpens)
        assertEquals(8L * mib, limits.maxMp4IndexBytes)
        assertEquals(8L * mib, limits.maxMkvPartBytes)
        assertEquals(4L * mib, limits.maxBehindBytes)
        assertTrue(limits.maxParallelOpens * maxOf(limits.maxMp4IndexBytes, limits.maxMkvPartBytes) <= 16L * mib)
        assertTrue(limits.allowed)
    }

    @Test
    fun normalTvCapsIndexesAndScalesOpensByHeap() {
        val smallHeap = BorrowRules.limits(tv = true, lowRam = false, maxHeapBytes = 192L * mib)
        assertEquals(2, smallHeap.maxParallelOpens)
        assertEquals(8L * mib, smallHeap.maxMp4IndexBytes)
        assertEquals(8L * mib, smallHeap.maxMkvPartBytes)
        assertEquals(12L * mib, smallHeap.maxBehindBytes)
        assertTrue(smallHeap.allowed)

        val largeHeap = BorrowRules.limits(tv = true, lowRam = false, maxHeapBytes = 512L * mib)
        assertEquals(4, largeHeap.maxParallelOpens)
        assertEquals(8L * mib, largeHeap.maxMp4IndexBytes)
        assertEquals(8L * mib, largeHeap.maxMkvPartBytes)
        assertEquals(12L * mib, largeHeap.maxBehindBytes)
        assertTrue(largeHeap.allowed)
    }

    @Test
    fun boxWithoutRoomDoesNotOfferBorrowing() {
        val tiny = BorrowRules.limits(tv = true, lowRam = true, maxHeapBytes = 64L * mib)
        assertFalse(tiny.allowed)
        assertFalse(BorrowRules.tvPossible(nativeTv = true, streaming = true, allowed = tiny.allowed))
    }

    @Test
    fun webTvNeverBorrowsEvenWithRoomAndStreaming() {
        assertFalse(BorrowRules.tvPossible(nativeTv = false, streaming = true, allowed = true))
        assertFalse(BorrowRules.tvPossible(nativeTv = true, streaming = false, allowed = true))
        assertTrue(BorrowRules.tvPossible(nativeTv = true, streaming = true, allowed = true))
    }

    @Test
    fun openParallelHonorsMaxCopiesTwo() = runBlocking {
        val started = AtomicInteger(0)
        val copies = (0 until 4).map { BorrowCopySpec("https://example.test/$it.mkv", emptyMap()) }
        BorrowPool.openParallel(
            copies = copies,
            videoHost = "video.test",
            stillAllowed = { true },
            maxCopies = 2,
            openOne = { _, _, _ ->
                started.incrementAndGet()
                null
            },
        )
        assertEquals(2, started.get())
    }

    @Test
    fun mp4RefusesIndexAboveTvCap() {
        // Minimal MP4 header: 16-byte ftyp + moov header claiming 9 MiB.
        val bytes = ByteBuffer.allocate(64)
        bytes.putInt(16).put("ftyp".toByteArray()).put("isom".toByteArray()).putInt(0)
        bytes.putInt(9 * mib.toInt()).put("moov".toByteArray()).putLong(0)
        val err = assertThrows(BorrowRefused::class.java) {
            BorrowFile.open(FakeBytes(bytes.array()), maxMp4IndexBytes = BorrowRules.TV_MAX_MP4_INDEX_BYTES)
        }
        assertEquals("its index is too large", err.message)
    }

    @Test
    fun mkvRefusesPartAboveTvCap() {
        // Minimal EBML header (12 bytes) + Segment (unknown size) + Info header claiming 9 MiB.
        val ebml = byteArrayOf(
            0x1A, 0x45, 0xDF.toByte(), 0xA3.toByte(), 0x87.toByte(),
            0x42, 0x82.toByte(), 0x84.toByte(), 'm'.code.toByte(), 'k'.code.toByte(), 'v'.code.toByte(), ' '.code.toByte(),
        )
        val segment = byteArrayOf(0x18, 0x53, 0x80.toByte(), 0x67, 0x01, -1, -1, -1, -1, -1, -1, -1)
        val infoSize = (9L * mib) or (1L shl 28)
        val info = byteArrayOf(
            0x15, 0x49, 0xA9.toByte(), 0x66,
            (infoSize shr 24).toByte(), (infoSize shr 16).toByte(), (infoSize shr 8).toByte(), infoSize.toByte(),
        )
        val all = ebml + segment + info + ByteArray(32)
        val err = assertThrows(BorrowRefused::class.java) {
            BorrowFile.open(FakeBytes(all), maxMkvPartBytes = BorrowRules.TV_MAX_MKV_PART_BYTES)
        }
        assertEquals("its index is too large", err.message)
    }

    @Test
    fun borrowTrackTrimsBehindSamplesToByteCapWithoutDroppingCurrent() {
        val reader = object : BorrowReader {
            override fun seek(timeUs: Long) = Unit
            override fun read(aheadMs: Long): List<BorrowSample>? = null
            override val ended: Boolean = false
        }
        val format = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AC3).setChannelCount(6).build()
        val track = BorrowTrack(reader, format, listener = null, link = null, maxBehindBytes = 300L) {}
        // Feed 8 samples of 100 bytes each (total 800 bytes), all within BEHIND_US (20 s).
        val first = (0 until 8).map { BorrowSample(it * 1_000_000L, ByteArray(100) { it.toByte() }) }
        track.take(first)
        // Advance the player cursor past the first 5 samples so 500 bytes sit behind `at` (and >= 2 s stay ahead).
        val stream = track.Stream()
        val holder = androidx.media3.exoplayer.FormatHolder()
        val buf = androidx.media3.decoder.DecoderInputBuffer(androidx.media3.decoder.DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        assertEquals(androidx.media3.common.C.RESULT_FORMAT_READ, stream.readData(holder, buf, 0))
        assertEquals(5, stream.skipData(5_000_000L))
        // Trigger trim via take() with one more sample (still leaving >= START_US ahead so serves() is true).
        track.take(listOf(BorrowSample(8_000_000L, ByteArray(100))))
        // Now at least 200 bytes behind `at` must have been trimmed to respect the 300-byte cap,
        // while the sample at 5_000_000 us remains readable.
        assertTrue("behind bytes=${track.retainedBehindBytes()}", track.retainedBehindBytes() <= 300L)
        assertEquals(androidx.media3.common.C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(5_000_000L, buf.timeUs)
    }
}
