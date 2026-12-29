package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** C4: size-based behind-buffer (12 MiB / 3 MiB low-RAM) with real heap overhead accounting. */
class BorrowBehindBufferTest {

    private class FakeReader(private val all: List<BorrowSample>) : BorrowReader {
        private var idx = 0
        val seeks = AtomicInteger(0)
        override val ended get() = idx >= all.size
        override fun seek(timeUs: Long) {
            seeks.incrementAndGet()
            idx = all.indexOfFirst { it.timeUs >= timeUs }.let { if (it < 0) all.size else it }
        }
        override fun read(aheadMs: Long): List<BorrowSample>? {
            if (idx >= all.size) return null
            val to = minOf(idx + 50, all.size)
            return all.subList(idx, to).toList().also { idx = to }
        }
    }

    private fun waitUntil(timeoutMs: Long = 5000, cond: () -> Boolean) {
        val until = System.nanoTime() + timeoutMs * 1_000_000L
        while (!cond() && System.nanoTime() < until) Thread.sleep(10)
        assertTrue("timed out waiting for buffer", cond())
    }

    private fun readOne(stream: BorrowTrack.Stream, holder: FormatHolder, buf: DecoderInputBuffer): BorrowSample {
        buf.clear()
        var what = stream.readData(holder, buf, 0)
        if (what == C.RESULT_FORMAT_READ) {
            buf.clear()
            what = stream.readData(holder, buf, 0)
        }
        assertEquals(C.RESULT_BUFFER_READ, what)
        buf.flip()
        val out = ByteArray(buf.data!!.remaining())
        buf.data!!.get(out)
        return BorrowSample(buf.timeUs, out)
    }

    @Test
    fun `overhead accounting covers small Opus frames without heap bloat`() {
        assertEquals(160L + 64L, BorrowTrack.sampleBytes(160))
        assertEquals(768L + 64L, BorrowTrack.sampleBytes(768))
        assertEquals(12L shl 20, BorrowTrack.behindBudgetBytes(lowRam = false, heap = 512L shl 20))
        assertEquals(3L shl 20, BorrowTrack.behindBudgetBytes(lowRam = true, heap = 512L shl 20))
        assertEquals("a phone with little memory for one app", 3L shl 20, BorrowTrack.behindBudgetBytes(lowRam = false, heap = 256L shl 20))
        // 192 kb/s AC-3 (32 ms frames, 768 B payload + 64 B overhead = 832 B): ~8.1 min in 12 MiB
        val ac3Frames = (12L shl 20) / BorrowTrack.sampleBytes(768)
        val ac3Sec = ac3Frames * 0.032
        assertTrue("expected > 450 s of AC-3 in 12 MiB, got $ac3Sec", ac3Sec > 450.0)
        // 3 Mb/s DTS-HD (10.67 ms frames, 4000 B payload + 64 B overhead): ~33 s in 12 MiB
        val dtshdFrames = (12L shl 20) / BorrowTrack.sampleBytes(4000)
        val dtshdSec = dtshdFrames * (512.0 / 48_000.0)
        assertTrue("expected > 30 s of DTS-HD in 12 MiB, got $dtshdSec", dtshdSec > 30.0)
    }

    @Test
    fun `3 MiB low-RAM cap trims promptly and skipData keeps behindBytes exact`() {
        val frameSize = 4000
        val count = 1200 // ~4.8 MiB payload (> 3 MiB cap)
        val all = List(count) { i -> BorrowSample(i * 10_000L, ByteArray(frameSize) { (i and 0x7F).toByte() }) }
        val reader = FakeReader(all)
        val fmt = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AC3).build()
        val cap = BorrowTrack.LOW_RAM_BEHIND_BYTES
        val track = BorrowTrack(reader, fmt, null, null, maxBehindBytes = cap, lost = {})
        track.start()
        try {
            track.prime(0)
            waitUntil { track.aheadUs(0) > 10_000_000L }
            val stream = track.Stream()
            val holder = FormatHolder()
            val buf = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)

            // Read first 100 samples, then skip ahead to sample 1000.
            repeat(100) { readOne(stream, holder, buf) }
            val skipped = stream.skipData(1000 * 10_000L)
            assertTrue("expected skip ahead", skipped > 500)
            val behind = track.behindBytesForTest()
            assertTrue(
                "behindBytes ($behind) must stay within cap + slack (${cap + BorrowTrack.TRIM_SLACK_BYTES})",
                behind <= cap + BorrowTrack.TRIM_SLACK_BYTES,
            )
            assertTrue("behindBytes must still hold substantial history, got $behind", behind > cap / 2)
        } finally {
            track.close()
        }
        assertEquals(0L, track.behindBytesForTest())
    }

    @Test
    fun `jumping back and forward in buffer drops no frames, repeats no frames, and sends zero seeks`() {
        val count = 400
        val frameSize = 160 // Opus-sized small frame
        val all = List(count) { i -> BorrowSample(i * 20_000L, ByteArray(frameSize) { (i and 0xFF).toByte() }) }
        val reader = FakeReader(all)
        val fmt = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_OPUS).build()
        val track = BorrowTrack(reader, fmt, null, null, maxBehindBytes = BorrowTrack.DEFAULT_BEHIND_BYTES, lost = {})
        track.start()
        try {
            track.prime(0)
            waitUntil { track.aheadUs(0) > 5_000_000L }
            val seeksAfterPrime = reader.seeks.get()
            val stream = track.Stream()
            val holder = FormatHolder()
            val buf = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)

            // Read frames 0..199
            for (i in 0 until 200) {
                val s = readOne(stream, holder, buf)
                assertEquals(all[i].timeUs, s.timeUs)
                assertArrayEquals(all[i].data, s.data)
            }
            assertEquals(200L * BorrowTrack.sampleBytes(frameSize), track.behindBytesForTest())

            // Jump back to frame 50 (in buffer -> zero reader seeks!)
            track.go(50 * 20_000L)
            assertEquals(seeksAfterPrime, reader.seeks.get())
            assertEquals(50L * BorrowTrack.sampleBytes(frameSize), track.behindBytesForTest())

            for (i in 50 until 150) {
                val s = readOne(stream, holder, buf)
                assertEquals("frame time at $i", all[i].timeUs, s.timeUs)
                assertArrayEquals("frame data at $i", all[i].data, s.data)
            }
            assertEquals(150L * BorrowTrack.sampleBytes(frameSize), track.behindBytesForTest())

            // Jump forward to frame 190 (in buffer -> zero reader seeks!)
            track.go(190 * 20_000L)
            assertEquals(seeksAfterPrime, reader.seeks.get())
            assertEquals(190L * BorrowTrack.sampleBytes(frameSize), track.behindBytesForTest())
            val s190 = readOne(stream, holder, buf)
            assertEquals(all[190].timeUs, s190.timeUs)
            assertArrayEquals(all[190].data, s190.data)
        } finally {
            track.close()
        }

        // Separate non-ended reader so out-of-buffer go() clears samples and resets behindBytes to 0.
        val longReader = object : BorrowReader {
            private var idx = 0
            override val ended = false
            override fun seek(timeUs: Long) { idx = (timeUs / 20_000L).toInt() }
            override fun read(aheadMs: Long): List<BorrowSample>? {
                if (idx >= 200) return null
                val out = all.subList(idx, 200).toList()
                idx = 200
                return out
            }
        }
        val longTrack = BorrowTrack(longReader, fmt, null, null, maxBehindBytes = BorrowTrack.DEFAULT_BEHIND_BYTES, lost = {})
        longTrack.start()
        try {
            longTrack.prime(0)
            waitUntil { longTrack.aheadUs(0) > 2_000_000L }
            val stream = longTrack.Stream()
            val holder = FormatHolder()
            val buf = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
            repeat(50) { readOne(stream, holder, buf) }
            assertEquals(50L * BorrowTrack.sampleBytes(frameSize), longTrack.behindBytesForTest())
            longTrack.go(50_000_000L)
            assertEquals(0L, longTrack.behindBytesForTest())
        } finally {
            longTrack.close()
        }
    }

    /** Two hundred jumps, reads and skips by chance: every sound follows the one before, and what's counted is what's there */
    @Test
    fun `jumps by chance never lose or repeat a sound, and the count stays right`() {
        val all = List(6_000) { i -> BorrowSample(i * 20_000L, ByteArray(60) { (i + it).toByte() }) }
        val reader = FakeReader(all)
        val each = BorrowTrack.sampleBytes(60)
        val cap = 400 * each
        val track = BorrowTrack(reader, Format.Builder().setSampleMimeType(MimeTypes.AUDIO_OPUS).build(), null, null, maxBehindBytes = cap, lost = {})
        track.start()
        try {
            track.prime(0)
            waitUntil { track.aheadUs(0) > 24 * 3_600_000_000L - 1 }
            val seeks = reader.seeks.get()
            val stream = track.Stream()
            val holder = FormatHolder()
            val buf = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
            val chance = java.util.Random(4)
            var at = 0
            repeat(200) {
                when (chance.nextInt(3)) {
                    0 -> repeat(chance.nextInt(60)) {
                        val s = readOne(stream, holder, buf)
                        assertEquals(all[at].timeUs, s.timeUs)
                        assertArrayEquals(all[at].data, s.data)
                        at++
                    }
                    1 -> {
                        // (back as far as the count says there's sound)
                        val kept = (track.behindBytesForTest() / each).toInt()
                        assertEquals(0L, track.behindBytesForTest() % each)
                        assertTrue("$kept kept", kept <= at && kept <= 500)
                        at -= chance.nextInt(minOf(kept, 30) + 1)
                        track.go(at * 20_000L)
                    }
                    else -> at += stream.skipData((at + chance.nextInt(40)) * 20_000L)
                }
            }
            assertTrue("it got somewhere: $at", at > 1_000)
            val kept = (track.behindBytesForTest() / each).toInt()
            track.go((at - kept) * 20_000L)
            assertEquals("the first one that's kept", 0L, track.behindBytesForTest())
            assertEquals("all of it was there", seeks, reader.seeks.get())
        } finally { track.close() }
    }
}
