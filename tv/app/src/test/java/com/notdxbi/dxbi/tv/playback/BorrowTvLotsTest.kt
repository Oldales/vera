package com.notdxbi.dxbi.tv.playback

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What a TV holds of borrowed sound while it plays (`playing` in `BorrowAudioSpec.lean`, section 9), and that reading less in one go
 * doesn't ask a host for more than it may be asked.
 */
class BorrowTvLotsTest {
    private val weak = BorrowRules.tvLimits(weak = true, heap = 192L shl 20, held = 0)
    private val normal = BorrowRules.tvLimits(weak = false, heap = 512L shl 20, held = 0)

    /** An MKV of [seconds] with 25 pictures and 31 sounds a second, a cluster and a place in its index every [every] seconds */
    private class Film(val seconds: Int, sound: Int, every: Int, picture: Int = 1500) {
        val bytes: ByteArray
        private fun big(v: Long) = ByteBuffer.allocate(8).putLong(v).array()
        private fun part(id: Long, body: ByteArray) = big(id).dropWhile { it == 0.toByte() }.toByteArray() + big((1L shl 56) or body.size.toLong()) + body
        private fun number(id: Long, v: Long) = part(id, big(v))
        private fun text(id: Long, v: String) = part(id, v.toByteArray())

        init {
            val info = part(0x1549A966, number(0x2AD7B1, 1_000_000) + part(0x4489, big(java.lang.Double.doubleToLongBits(seconds * 1000.0))))
            val tracks = part(0x1654AE6B,
                part(0xAE, number(0xD7, 1) + number(0x73C5, 1) + number(0x83, 1) + text(0x86, "V_VP9") + part(0xE0, number(0xB0, 640) + number(0xBA, 360))) +
                    part(0xAE, number(0xD7, 2) + number(0x73C5, 2) + number(0x83, 2) + text(0x86, "A_AC3") + text(0x22B59C, "spa") +
                        part(0xE1, part(0xB5, big(java.lang.Double.doubleToLongBits(48_000.0))) + number(0x9F, 6))))
            val image = ByteArray(picture)
            val noise = ByteArray(sound)
            val clusters = ByteArrayOutputStream()
            val places = ArrayList<Pair<Long, Long>>()
            for (from in 0 until seconds step every) {
                val body = ByteArrayOutputStream()
                body.write(number(0xE7, from * 1000L))
                val times = (0 until every * 25).map { it * 40 to 1 } + (0 until every * 125 / 4).map { it * 32 to 2 }
                for ((ms, track) in times.sortedBy { it.first }) {
                    val data = if (track == 1) image else noise
                    body.write(byteArrayOf(0xA3.toByte()) + big((1L shl 56) or (data.size + 4L)) + byteArrayOf((0x80 or track).toByte(), (ms shr 8).toByte(), ms.toByte(), 0x80.toByte()))
                    body.write(data)
                }
                places += from * 1000L to clusters.size().toLong()
                clusters.write(part(0x1F43B675, body.toByteArray()))
            }
            fun cues(first: Long) = ByteArrayOutputStream().also { o ->
                for ((ms, at) in places) o.write(part(0xBB, number(0xB3, ms) + part(0xB7, number(0xF7, 1) + number(0xF1, first + at))))
            }.let { part(0x1C53BB6B, it.toByteArray()) }
            bytes = part(0x1A45DFA3, text(0x4282, "matroska")) +
                part(0x18538067, info + tracks + cues((info.size + tracks.size + cues(0).size).toLong()) + clusters.toByteArray())
        }
    }

    private class Bytes(private val all: ByteArray) : BorrowBytes {
        var asked = 0
        var most = 0L
        override val size get() = all.size.toLong()
        override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
            asked++
            most = maxOf(most, pieces.sumOf { it.length.toLong() })
            return pieces.map { all.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
        }
        override fun stream(at: Long): BorrowStream = object : BorrowStream {
            override var at = at
            override fun read() = all.copyOfRange(this.at.toInt(), minOf(this.at + 65_536, size).toInt()).also { this.at += it.size }
            override fun close() {}
        }
    }

    private class Played(val mostAhead: Long, val asksPerSec: Double)

    /** Plays it as the loader does: asks whenever the reader wants something, else lets half a second go by. [settled]: the asks are counted from there. */
    private fun play(bytes: Bytes, reader: BorrowReader, seconds: Int, settled: Int): Played {
        val held = ArrayDeque<BorrowSample>()
        var ahead = 0L
        var most = 0L
        var nowMs = 0L
        var asksThen = 0
        reader.seek(0)
        while (!reader.ended && nowMs < seconds * 1000L) {
            if (nowMs <= settled * 1000L) asksThen = bytes.asked
            while (held.isNotEmpty() && held.first().timeUs < nowMs * 1000) ahead -= held.removeFirst().data.size
            val aheadMs = held.lastOrNull()?.let { it.timeUs / 1000 - nowMs } ?: 0
            val got = reader.read(aheadMs)
            if (got == null) { nowMs += 500; continue }
            held += got
            ahead += got.sumOf { it.data.size.toLong() }
            most = maxOf(most, ahead)
        }
        return Played(most, (bytes.asked - asksThen) * 1000.0 / (nowMs - settled * 1000L).coerceAtLeast(1))
    }

    private fun most(limits: BorrowLimits) = limits.lotBytes!!.let { it + it / 2 + (1L shl 20) } // (`tvAhead` in the spec)

    @Test fun anMkvStaysInItsLotsAndUnderARequestASecond() {
        val film = Film(1000, sound = 1536, every = 5) // (384 kb/s)
        for ((limits, most) in listOf(weak to 13L, normal to 25L)) {
            assertEquals(most shl 20, most(limits))
            val bytes = Bytes(film.bytes)
            val file = BorrowFile.open(bytes, limits)
            val played = play(bytes, file.reader(0, bytes, limits.lotBytes), 900, 200)
            assertTrue("${played.mostAhead} ahead", played.mostAhead in (limits.lotBytes!! / 2)..most(limits))
            assertTrue("${bytes.most} in one go", bytes.most <= limits.lotBytes!! / 4)
            assertTrue("${played.asksPerSec} a second", played.asksPerSec < BorrowRules.MAX_REQ_PER_SEC)
            assertTrue(BorrowRules.underCap(true, file.cost(0, limits.lotBytes)))
        }
        // (the phone's reader takes more, as before)
        val bytes = Bytes(film.bytes)
        assertTrue(play(bytes, BorrowFile.open(bytes).reader(0), 900, 200).mostAhead > most(normal))
    }

    /** An index with few places makes a small lot dear. The choice between copies has to know, or it takes this one for a cheap one. */
    @Test fun aFileWithFewPlacesIsDearForASmallLot() {
        val film = Film(600, sound = 1536, every = 10)
        val bytes = Bytes(film.bytes)
        val file = BorrowFile.open(bytes, weak)
        val played = play(bytes, file.reader(0, bytes, weak.lotBytes), 500, 200)
        assertTrue("${played.asksPerSec} a second", played.asksPerSec > BorrowRules.MAX_REQ_PER_SEC)
        assertFalse(BorrowRules.underCap(true, file.cost(0, weak.lotBytes)))
        assertTrue("on the phone it is a cheap one", BorrowRules.underCap(true, file.cost(0)))
    }

    /** Uncompressed or lossless sound: far more bytes a second than anything the lots were made for, and still 20 s of it */
    @Test fun anMp4StaysInItsLots() {
        val each = 8_000
        val table = BorrowMp4.Table(LongArray(20_000) { it * 20_000L }, IntArray(20_000) { each }, LongArray(20_000) { it * 32_000L })
        val nothing = object : BorrowBytes {
            var asked = 0
            override val size = 400_000_000L
            override fun read(pieces: List<BorrowPiece>): List<ByteArray> { asked++; return pieces.map { ByteArray(it.length) } }
            override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
        }
        val counted = Bytes(ByteArray(0))
        val phone = play(counted, BorrowMp4.Reader(nothing, table), 500, 0)
        assertTrue("${phone.mostAhead} on the phone", phone.mostAhead > most(weak))
        val got = play(counted, BorrowMp4.Reader(nothing, table, weak.lotBytes), 500, 0)
        assertTrue("${got.mostAhead} ahead", got.mostAhead in (4L shl 20)..most(weak))
    }

    /** A small MKV read whole, with sound that takes much */
    @Test fun aFileReadWholeStaysInItsLot() {
        val film = Film(60, sound = 24_000, every = 5, picture = 200) // (30 s of it are 22 MiB)
        val bytes = Bytes(film.bytes)
        val file = BorrowFile.open(bytes, weak)
        val phone = play(bytes, file.sequentialReader(0, bytes)!!, 50, 0)
        assertTrue("${phone.mostAhead} on the phone", phone.mostAhead > most(weak))
        val got = play(bytes, file.sequentialReader(0, bytes, weak.lotBytes)!!, 50, 0)
        assertTrue("${got.mostAhead} ahead", got.mostAhead in (7L shl 20)..most(weak))
    }
}
