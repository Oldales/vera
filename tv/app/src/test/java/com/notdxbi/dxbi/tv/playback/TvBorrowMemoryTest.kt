package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.Format
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** What borrowed sound may take of a TV's memory (`BorrowAudioSpec.lean`, section 9) */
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

    /** Android's own word for a small box, ours, and the memory its app gets, with the pictures' share the screens take of it */
    private fun box(lowRam: Boolean, weak: Boolean, heapMib: Long): BorrowLimits {
        val heap = heapMib * mib
        val pictures = if (weak) minOf(40 * mib, heap / 8) else minOf(80 * mib, heap / 6)
        return BorrowRules.tvLimits(weak, heap, BorrowRules.tvHeld(lowRam, heap, pictures))
    }

    @Test
    fun thePhoneHasWhatItHad() {
        val phone = BorrowLimits()
        assertEquals(4, phone.copiesAtOnce)
        assertEquals(24L * mib, phone.mp4IndexBytes)
        assertEquals(16L * mib, phone.mkvPartBytes)
        assertEquals(2_000_000, phone.mp4Samples)
        assertEquals(BorrowTrack.DEFAULT_BEHIND_BYTES, phone.behindBytes)
        assertNull("its readers load as they did", phone.lotBytes)
        assertTrue(phone.room)
    }

    /** `tvCaps` in the spec */
    @Test
    fun aSmallBoxAndALargeOne() {
        val small = BorrowLimits(2, 8 * mib, 3 * mib, 450_000, 8 * mib, 3 * mib, room = true)
        assertEquals(small, box(lowRam = true, weak = true, heapMib = 192))
        assertEquals("a 2 GB box Android doesn't call small", small, box(lowRam = false, weak = true, heapMib = 192))
        assertEquals("much memory, little of it for one app", small, box(lowRam = false, weak = false, heapMib = 256))
        assertEquals(BorrowLimits(4, 8 * mib, 3 * mib, 1_000_000, 16 * mib, 12 * mib, room = true), box(lowRam = false, weak = false, heapMib = 512))
    }

    /** `weak_192`, `weak_128` and `large_always` in the spec */
    @Test
    fun withoutRoomBesideTheFilmNothingIsOffered() {
        for (low in listOf(true, false)) {
            assertFalse(box(low, weak = true, heapMib = 128).room)
            assertTrue(box(low, weak = true, heapMib = 192).room)
        }
        for (heap in 384L..1024L step 16) assertTrue("$heap", box(lowRam = false, weak = false, heapMib = heap).room)
    }

    private fun opened(copy: BorrowCopySpec) = BorrowOpened(
        copy, object : BorrowFile(60_000, emptyList(), true) { override fun reader(sound: Int, subtitle: Int, onSubtitle: ((BorrowSubSample) -> Unit)?): BorrowReader = throw UnsupportedOperationException() },
        0, Format.Builder().setChannelCount(6).build(), null, copy.url, null, emptyList(), 1, 1L, null,
    )

    /** On a small box two are held at a time, and a good third one isn't passed over for two that were no good */
    @Test
    fun badCopiesMakeRoomForTheNext() = runBlocking {
        val copies = (0 until 4).map { BorrowCopySpec("https://host$it.test/a.mkv", emptyMap()) }
        for ((good, tried) in listOf(setOf(0, 1, 2, 3) to 2, setOf(2, 3) to 4, setOf(3) to 4, emptySet<Int>() to 4)) {
            val started = AtomicInteger(0)
            val now = AtomicInteger(0)
            val most = AtomicInteger(0)
            val got = BorrowPool.openParallel(
                copies = copies, videoHost = "video.test", stillAllowed = { true }, atOnce = 2, settleMs = 300,
                openOne = { copy, _, _ ->
                    started.incrementAndGet()
                    most.accumulateAndGet(now.incrementAndGet(), ::maxOf)
                    delay(10)
                    if (copies.indexOf(copy) in good) opened(copy) else { now.decrementAndGet(); null }
                },
            )
            assertEquals("$good", tried, started.get())
            assertTrue("$good: ${most.get()} at once", most.get() <= 2)
            assertEquals("$good", minOf(2, good.size), got.openedCount)
            assertEquals("$good", good.isNotEmpty(), got.winner != null)
        }
    }

    /** What an MP4's index takes is by how many samples it has, not how long it is in the file: the one that plays, and no other */
    @Test
    fun ofAnMp4OnlyTheChosenSoundsIndexIsKept() {
        val all = javaClass.getResourceAsStream("/borrow/two.mp4")!!.use { it.readBytes() }
        val limits = box(lowRam = false, weak = true, heapMib = 192)
        val whole = BorrowFile.open(FakeBytes(all))
        assertEquals(2, whole.sounds.size)
        val file = BorrowFile.open(FakeBytes(all), limits) { 1 }
        assertEquals(whole.sounds, file.sounds)
        assertNull(file.cost(0))
        assertThrows(BorrowRefused::class.java) { file.reader(0) }
        val bytes = FakeBytes(all)
        fun first(f: BorrowFile) = f.reader(1, bytes).run { seek(0); read(0)!!.map { it.timeUs to it.data.size } }
        assertEquals(first(whole), first(file))
        // (one that isn't wanted has no index at all, and one with too many samples isn't there)
        assertNull(BorrowFile.open(FakeBytes(all), limits) { -1 }.cost(1))
        assertEquals(0, BorrowFile.open(FakeBytes(all), limits.copy(mp4Samples = 3)) { -1 }.sounds.size)
    }

    @Test
    fun mp4RefusesIndexAboveTvCap() {
        // Minimal MP4 header: 16-byte ftyp + moov header claiming 9 MiB.
        val bytes = ByteBuffer.allocate(64)
        bytes.putInt(16).put("ftyp".toByteArray()).put("isom".toByteArray()).putInt(0)
        bytes.putInt(9 * mib.toInt()).put("moov".toByteArray()).putLong(0)
        val err = assertThrows(BorrowRefused::class.java) {
            BorrowFile.open(FakeBytes(bytes.array()), box(lowRam = false, weak = false, heapMib = 512))
        }
        assertEquals("its index is too large", err.message)
    }

    /** `never_switches_to_one_thats_gone`: the film isn't stopped for a copy nobody serves */
    @Test
    fun aCopyNobodyServesIsGone() {
        assertTrue(BorrowRules.gone(java.net.ConnectException(), 0))
        assertTrue(BorrowRules.gone(java.net.UnknownHostException(), 0))
        assertTrue(BorrowRules.gone(java.net.NoRouteToHostException(), 0))
        for (code in listOf(401, 403, 404, 410)) assertTrue("$code", BorrowRules.gone(BorrowRefused("the link answered $code"), code))
        // (busy, slow, or read in a way it doesn't do: it can still play)
        for (code in listOf(408, 416, 429, 500, 503)) assertFalse("$code", BorrowRules.gone(java.io.IOException("the link answered $code"), code))
        assertFalse(BorrowRules.gone(java.net.SocketTimeoutException(), 0))
        assertFalse(BorrowRules.gone(BorrowSinglePiece("the link sends one piece at a time"), 200))
    }

    @Test
    fun mkvRefusesPartAboveTvCap() {
        // Minimal EBML header (12 bytes) + Segment (unknown size) + Info header claiming 4 MiB.
        val ebml = byteArrayOf(
            0x1A, 0x45, 0xDF.toByte(), 0xA3.toByte(), 0x87.toByte(),
            0x42, 0x82.toByte(), 0x84.toByte(), 'm'.code.toByte(), 'k'.code.toByte(), 'v'.code.toByte(), ' '.code.toByte(),
        )
        val segment = byteArrayOf(0x18, 0x53, 0x80.toByte(), 0x67, 0x01, -1, -1, -1, -1, -1, -1, -1)
        val infoSize = (4L * mib) or (1L shl 28)
        val info = byteArrayOf(
            0x15, 0x49, 0xA9.toByte(), 0x66,
            (infoSize shr 24).toByte(), (infoSize shr 16).toByte(), (infoSize shr 8).toByte(), infoSize.toByte(),
        )
        val all = ebml + segment + info + ByteArray(32)
        val err = assertThrows(BorrowRefused::class.java) {
            BorrowFile.open(FakeBytes(all), box(lowRam = false, weak = false, heapMib = 512))
        }
        assertEquals("its index is too large", err.message)
    }
}
