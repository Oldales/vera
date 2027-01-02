package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.exoplayer.audio.AudioSink
import java.lang.reflect.Proxy
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Another copy's sound mixed into the video's own (`vera/proofs/BorrowMixSpec.lean`) */
class BorrowMixerTest {
    private val stereo = MixShape(48_000, 2)
    private val fade = stereo.fade

    // ---- The ring

    @Test fun `the ring keeps the last seconds by their place in the file`() {
        val ring = MixRing(MixShape(1000, 1), size = 100)
        assertTrue(ring.empty)
        assertEquals(0, ring.there(0))
        ring.restart(50)
        ring.add(ShortArray(80) { (50 + it).toShort() }, 0, 80)
        val into = ShortArray(200)
        assertEquals(80, ring.there(50))
        assertEquals(0, ring.there(49))
        assertEquals(30, ring.read(100, 60, into))
        assertEquals(100, into[0].toInt())
        assertEquals(129, into[29].toInt())
        ring.add(ShortArray(60) { (120 + it).toShort() }, 10, 50)
        assertEquals(80L, ring.from)
        assertEquals(180L, ring.to)
        assertEquals(100, ring.read(80, 200, into))
        for (i in 0 until 100) assertEquals(80 + i, into[i].toInt())
        ring.add(null, 0, 5)
        assertEquals(5, ring.read(180, 200, into))
        assertArrayEquals(ShortArray(5), into.copyOf(5))
    }

    @Test fun `it goes down softly before a hole`() {
        val ring = MixRing(MixShape(1000, 1), size = 100)
        ring.restart(0)
        ring.add(ShortArray(150) { 1000 }, 0, 150)
        ring.soften(10)
        val into = ShortArray(100)
        assertEquals(100, ring.read(50, 100, into))
        assertTrue(into.take(90).all { it.toInt() == 1000 })
        assertEquals((9 downTo 0).map { it * 100 }, into.drop(90).map { it.toInt() })
        val short = MixRing(MixShape(1000, 1), size = 100)
        short.soften(10)
        assertTrue("nothing to go down from", short.empty)
    }

    @Test fun `before a file's beginning there is silence`() {
        val ring = MixRing(MixShape(1000, 1), size = 100)
        ring.restart(0)
        ring.add(ShortArray(50) { 7 }, 0, 50)
        val into = ShortArray(60) { 9 }
        assertEquals(60, ring.there(-10))
        assertEquals(60, ring.read(-10, 60, into))
        assertTrue(into.take(10).all { it.toInt() == 0 } && into.drop(10).all { it.toInt() == 7 })
        assertEquals(20, ring.read(-20, 20, into))
        assertTrue(into.take(20).all { it.toInt() == 0 })
    }

    // ---- Another rate, other channels

    private fun changed(change: MixChange, samples: ShortArray, channels: Int, pieces: List<Int>): ShortArray {
        val out = ArrayList<Short>()
        var at = 0
        var i = 0
        while (at < samples.size) {
            val n = minOf(pieces[i++ % pieces.size] * channels, samples.size - at)
            out += change.put(samples.copyOfRange(at, at + n)).toList()
            at += n
        }
        return out.toShortArray()
    }

    @Test fun `another rate comes out in the same place, whatever the pieces`() {
        for ((from, to) in listOf(44_100 to 48_000, 48_000 to 44_100, 96_000 to 48_000, 32_000 to 48_000, 22_050 to 48_000)) {
            fun wave(rate: Int, frame: Int) = 10_000 * sin(2 * PI * 440 * frame / rate)
            val input = ShortArray(from / 2) { wave(from, it).toInt().toShort() }
            val out = changed(MixChange(from, 1, MixShape(to, 1)), input, 1, listOf(1152))
            assertTrue("$from to $to: ${out.size}", out.size in to / 2 - to / 200..to / 2)
            for (i in to / 100 until out.size) assertEquals("$from to $to, frame $i", wave(to, i), out[i].toDouble(), 60.0)
            assertArrayEquals(out, changed(MixChange(from, 1, MixShape(to, 1)), input, 1, listOf(1, 37, 1536, 5)))
        }
    }

    @Test fun `another speed comes out in the same place too`() {
        for ((from, num) in listOf(48_000 to 1001, 48_000 to 999, 44_100 to 1001, 44_100 to 999)) {
            fun wave(at: Double) = 10_000 * sin(2 * PI * 1_000 * at)
            val input = ShortArray(from * 3) { wave(it.toDouble() / from).toInt().toShort() }
            val out = changed(MixChange(from, 1, MixShape(48_000, 1), num, 1000), input, 1, listOf(1024))
            assertEquals("$from, $num", 3.0 * 1000 / num, out.size / 48_000.0, 0.002)
            for (i in 480 until out.size) assertEquals("$from, $num, frame $i", wave(i / 48_000.0 * num / 1000), out[i].toDouble(), 60.0)
        }
    }

    @Test fun `what is above the new rate's reach is taken out, not folded back`() {
        val input = ShortArray(48_000) { (20_000 * sin(2 * PI * 30_000 * it / 96_000)).toInt().toShort() }
        val out = MixChange(96_000, 1, MixShape(48_000, 1)).put(input)
        assertTrue(out.drop(200).maxOf { abs(it.toInt()) } < 200)
    }

    @Test fun `surround as stereo keeps the voices in the middle, and one channel is as loud in both`() {
        // left, right, centre, bass, back left, back right
        val out = MixChange(48_000, 6, stereo).put(shortArrayOf(1000, 2000, 4000, 9000, 100, 200))
        assertEquals(1000 + 0.707 * 4100, out[0].toDouble(), 1.0)
        assertEquals(2000 + 0.707 * 4200, out[1].toDouble(), 1.0)
        assertArrayEquals(shortArrayOf(500, 500), MixChange(48_000, 1, stereo).put(shortArrayOf(500)))
        assertArrayEquals("stereo in a surround film comes from the front", shortArrayOf(5, 6, 0, 0, 0, 0), MixChange(48_000, 2, MixShape(48_000, 6)).put(shortArrayOf(5, 6)))
        assertArrayEquals(shortArrayOf(0, 0, 8, 0, 0, 0), MixChange(48_000, 1, MixShape(48_000, 6)).put(shortArrayOf(8)))
        val loud = MixChange(48_000, 6, stereo).put(ShortArray(6) { 32_000 })
        assertTrue("rounded off, never past the loudest", loud.all { it in 30_000..32_767 })
        for (from in 1..8) for (to in 1..8) {
            val m = MixChange.matrix(from, to)
            for (c in 0 until from) if (!(c == 3 && from >= 6)) assertTrue("$from to $to: channel $c is heard", (0 until to).any { m[it * from + c] > 0 })
        }
    }

    // ---- The sum

    private val ownLevel = 10_000
    private fun dub(frame: Long): Int = if (frame < 0) 0 else -(1 + (frame % 9_000).toInt())

    private inner class Copy(override var laterUs: Long = 0, var level: ((Long) -> Int) = ::dub) : MixSource {
        override var window: BorrowWindowMs? = null
        override var ring: MixRing? = MixRing(stereo)
        override var ended = false
        override var aheadMs = Long.MAX_VALUE
        var asked = 0L
        var hurried = false
        override fun shape(shape: MixShape?) = Unit
        var hole = LongRange.EMPTY
        override fun lacks(from: Long, to: Long) = !hole.isEmpty() && hole.first < to && from <= hole.last
        override fun at(frame: Long, hurry: Boolean) { asked = frame; hurried = hurry }
        fun has(from: Long, to: Long) = apply {
            ring!!.restart(from)
            more(to)
        }
        fun more(to: Long) {
            val from = ring!!.to
            ring!!.add(ShortArray(((to - from) * 2).toInt()) { level(from + it / 2).toShort() }, 0, (to - from).toInt())
        }
    }

    private fun MixBlend.go(first: Long, frames: Int = 1024): IntArray {
        val input = ByteBuffer.allocate(frames * 4).order(ByteOrder.nativeOrder())
        repeat(frames * 2) { input.putShort(ownLevel.toShort()) }
        input.flip()
        val out = ByteBuffer.allocate(frames * 4).order(ByteOrder.nativeOrder())
        mix(input, first * 1_000_000 / 48_000, out)
        assertEquals("as much comes out as went in", frames * 4, out.position())
        assertEquals(0, input.remaining())
        out.flip()
        taken()
        return IntArray(frames) { val l = out.short; val r = out.short; assertEquals(l, r); l.toInt() }
    }

    private fun blend() = MixBlend().apply { shape(stereo) }

    @Test fun `until it's asked for the video's own goes through as it is`() {
        val b = blend()
        assertTrue(b.go(0).all { it == ownLevel })
        assertFalse(b.full)
    }

    @Test fun `a preview covers whole buffers only and never holds a seek`() {
        val b = blend()
        val copy = Copy().apply { window = BorrowWindowMs(100, 300) }
        b.play(copy)
        assertFalse(b.waits(150_000, 1024, 0))
        copy.has(0, 48_000)
        // 4,800 to 14,400 frames. One frame outside is enough to keep the video's own.
        assertTrue(b.go(0, 4801).all { it == ownLevel })
        assertEquals(dub(5824), b.go(4801).last())
        assertTrue(b.full)
        assertTrue(b.go(5825, 8576).all { it == ownLevel })
        assertFalse(b.full)
        assertEquals(0, b.falls)
        b.flush()
        assertTrue(b.go(20_000).all { it == ownLevel })
        b.flush()
        assertEquals(dub(4800), b.go(4800).first())
        b.forget(copy)
        assertTrue(b.go(5824).all { it == ownLevel })
    }

    @Test fun checkedDubContinuesAcrossTwoBoundaries() {
        val b = blend()
        val checked = BorrowWindowMs(0, 15_000)
        val copy = Copy().apply { window = checked }
        b.play(copy)
        // Keep the same voice throughout. Each buffer straddles the old end of the checked sound.
        for (endMs in listOf(15_000L, 20_000L)) {
            val edge = endMs * 48
            copy.has(edge - 4096, edge + 4096)
            assertEquals(dub(edge - 2049), b.go(edge - 4096, 2048).last())
            assertTrue(checked.extend(endMs, endMs - 43, true, 100L))
            b.go(edge - 2048, 4096).forEachIndexed { i, sample ->
                assertEquals(dub(edge - 2048 + i), sample)
            }
            assertTrue(b.full)
        }
        // Audio is loaded on both sides, but neither a stale match nor a shifted scene can extend it.
        val end = 25_000L * 48
        copy.has(end - 4096, end + 4096)
        assertEquals(dub(end - 2049), b.go(end - 4096, 2048).last())
        assertFalse(checked.extend(25_000L, 24_957L, false, 0L))
        assertFalse(checked.extend(25_000L, 24_957L, true, 101L))
        assertTrue(b.go(end - 2048, 4096).all { it == ownLevel })
        // The player clock is behind what the speaker has taken. Even an exact match is too late.
        assertFalse(checked.extend(25_000L, 24_600L, true, 0L))
        assertFalse(b.full)
        assertEquals(0, b.falls)
    }

    @Test fun aLateMatchCannotUndoAQueuedFade() {
        val b = blend()
        val checked = BorrowWindowMs(0, 15_000)
        val edge = 15_000L * 48
        val copy = Copy().apply { window = checked; has(edge - 4096, edge + 4096) }
        b.play(copy)
        assertEquals(dub(edge - 2049), b.go(edge - 4096, 2048).last())
        b.go(edge - 2048, 1792) // Ends inside the 20 ms fade, still before the boundary.
        assertTrue(checked.fading)
        assertFalse(checked.extend(15_000, 14_600, true, 0))
        assertTrue(b.go(edge - 256, 1024).all { it == ownLevel })
    }

    @Test fun `it fades in where it belongs, and back`() {
        val b = blend()
        val copy = Copy().has(0, 48_000)
        b.go(0)
        b.play(copy)
        val over = b.go(1024)
        assertTrue(b.full)
        assertEquals(1024L, copy.asked)
        for (i in 0 until fade) {
            val gain = i + 1
            assertEquals((ownLevel * (fade - gain) + dub(1024L + i) * gain).toFloat() / fade, over[i].toFloat(), 0.51f)
        }
        for (i in fade until 1024) assertEquals(dub(1024L + i), over[i])
        b.go(2048).forEachIndexed { i, v -> assertEquals(dub(2048L + i), v) }
        b.own()
        assertFalse(b.full)
        val back = b.go(3072)
        for (i in 0 until fade) assertEquals((ownLevel * (i + 1) + dub(3072L + i) * (fade - 1 - i)).toFloat() / fade, back[i].toFloat(), 0.51f)
        assertTrue(back.drop(fade).all { it == ownLevel })
        assertTrue(b.go(4096).all { it == ownLevel })
    }

    @Test fun `where it lacks sound the video's own is back before that, without a jump`() {
        val b = blend()
        val copy = Copy(level = { -ownLevel }).has(0, 5000)
        b.play(copy)
        val all = ArrayList<Int>()
        for (k in 0 until 8) all += b.go(k * 1024L).toList()
        assertTrue("after a jump it's there at once", all[0] == -ownLevel)
        assertTrue(copy.hurried)
        assertEquals(ownLevel, all[5000])
        assertTrue(all.drop(5000).all { it == ownLevel })
        val most = 2 * ownLevel / fade + 2
        for (i in 1 until all.size) assertTrue("at $i: ${all[i - 1]} to ${all[i]}", abs(all[i] - all[i - 1]) <= most)
        // more of it came: it returns by itself
        copy.more(20_000)
        val again = b.go(8 * 1024L).toList()
        assertEquals(-ownLevel, again.last())
        for (i in 1 until again.size) assertTrue(abs(again[i] - again[i - 1]) <= most)
    }

    @Test fun `once it ran out it's heard again with eight seconds loaded, the second time with twelve`() {
        val b = blend()
        val copy = Copy().has(0, 5_000)
        copy.aheadMs = 0
        b.play(copy)
        for (k in 0 until 6) b.go(k * 1024L)
        assertTrue(b.out)
        assertEquals(1, b.falls)
        copy.more(48_000L * 3)
        for ((k, ahead) in listOf(2_000L, 0L, 5_000L, 7_999L).withIndex()) {
            copy.aheadMs = ahead
            assertTrue("$ahead ms loaded", b.go((6 + k) * 1024L).all { it == ownLevel })
        }
        copy.aheadMs = 8_000
        assertEquals(dub(11 * 1024L - 1), b.go(10 * 1024L).last())
        assertTrue(b.full && !b.out)
        copy.aheadMs = 100
        assertEquals("from then on it's heard as long as it's there", dub(12 * 1024L - 1), b.go(11 * 1024L).last())
        // again, within a minute
        for (k in 12..141) b.go(k * 1024L)
        assertTrue(b.out)
        assertEquals(2, b.falls)
        copy.more(48_000L * 6)
        copy.aheadMs = 11_999
        assertEquals(ownLevel, b.go(142 * 1024L).last())
        copy.aheadMs = 12_000
        assertEquals(dub(144 * 1024L - 1), b.go(143 * 1024L).last())
        // a jump, or another one, begins anew
        b.flush()
        assertEquals(0, b.falls)
        assertFalse(b.out)
    }

    @Test fun `a time it ran out is forgotten after a minute`() {
        val b = blend()
        val copy = Copy().has(0, 5_000)
        b.play(copy)
        for (k in 0 until 6) b.go(k * 1024L)
        assertEquals(1, b.falls)
        copy.has(48_000L * 50, 48_000L * 53)
        b.go(48_000L * 50)
        assertEquals(1, b.falls)
        copy.has(48_000L * 62, 48_000L * 65)
        b.go(48_000L * 62)
        assertEquals(0, b.falls)
        val other = Copy()
        for (k in 0..4) b.go(48_000L * 65 - 2_000 + k * 1024)
        assertTrue(b.out)
        b.play(other)
        assertFalse("that was the last one", b.out)
        assertEquals(0, b.falls)
    }

    @Test fun `its end is no shortage, and neither is going back to the video's own`() {
        val b = blend()
        val copy = Copy().has(0, 48_000)
        b.play(copy)
        b.go(0)
        b.own()
        b.go(1024)
        copy.ring!!.restart(90_000)
        b.play(copy)
        b.go(2048)
        assertFalse(b.out)
        copy.has(3072, 6_000)
        b.go(3072)
        copy.ended = true
        for (k in 4..8) b.go(k * 1024L)
        assertFalse(b.out)
        assertEquals(0, b.falls)
    }

    @Test fun `another language takes over from the last, and never below both`() {
        val b = blend()
        val first = Copy(level = { 4_000 }).has(0, 48_000)
        val second = Copy(level = { 6_000 }).has(0, 48_000)
        b.play(first)
        assertTrue(b.go(0).all { it == 4_000 })
        b.play(second)
        val over = b.go(1024)
        for (i in 1 until over.size) assertTrue("the video's own isn't heard in between: ${over[i]}", over[i] in over[i - 1]..6_000)
        assertEquals(6_000, over.last())
        // and one that isn't there yet leaves the last one on
        val third = Copy(level = { 9_000 })
        b.play(third)
        assertTrue(b.go(2048).all { it == 6_000 })
        assertFalse("not the one that was asked for", b.full)
        third.has(3072, 20_000)
        assertEquals(9_000, b.go(3072).last())
        assertTrue(b.full)
    }

    @Test fun `later or earlier moves the other copy only`() {
        val b = blend()
        val copy = Copy(laterUs = 500_000).has(0, 48_000)
        b.play(copy)
        val start = b.go(0)
        assertTrue("before its beginning it's silent", start.all { it == 0 })
        b.go(30_000).forEachIndexed { i, v -> assertEquals(dub(6_000L + i), v) }
        copy.laterUs = 400_000
        val moved = b.go(31_024)
        for (i in fade until 1024) assertEquals(dub(31_024L - 19_200 + i), moved[i])
        copy.laterUs = 500_000
        copy.laterUs = 400_000
        b.go(32_048).forEachIndexed { i, v -> assertEquals(dub(32_048L - 19_200 + i), v) }
    }

    @Test fun `times that are rounded don't move it, a real gap does`() {
        val b = blend()
        val copy = Copy().has(0, 48_000 * 3)
        b.play(copy)
        b.go(0, 1000)
        // (told 9 frames late, as a file that counts in milliseconds does)
        b.go(1009, 1000).forEachIndexed { i, v -> assertEquals(dub(1000L + i), v) }
        b.go(30_000, 1000).forEachIndexed { i, v -> assertEquals(dub(30_000L + i), v) }
        b.torn()
        b.go(31_040, 1000).forEachIndexed { i, v -> assertEquals(dub(31_040L + i), v) }
    }

    @Test fun `after a jump the video's own is held back a moment, once`() {
        val b = blend()
        val copy = Copy().has(0, 10_000)
        assertFalse("nobody asked for another", b.waits(0, 1024, 0))
        b.play(copy)
        assertFalse(b.waits(0, 1024, 0))
        b.go(0)
        b.flush()
        assertTrue(b.waits(2_000_000, 1024, 0))
        assertTrue(b.waits(2_000_000, 1024, BorrowMixRules.WAIT_MS - 1))
        assertEquals(96_000L, copy.asked)
        assertTrue(copy.hurried)
        copy.has(95_000, 100_000)
        assertFalse(b.waits(2_000_000, 1024, 300))
        b.go(96_000).forEachIndexed { i, v -> assertEquals("nothing of the video's own first", dub(96_000L + i), v) }
        // it never comes: the video goes on, and the next jump doesn't wait again
        b.flush()
        assertTrue(b.waits(5_000_000, 1024, 0))
        assertFalse(b.waits(5_000_000, 1024, BorrowMixRules.WAIT_MS))
        assertTrue(b.go(240_000).all { it == ownLevel })
        b.flush()
        assertFalse(b.waits(9_000_000, 1024, 0))
        // until it was heard again
        copy.has(430_000, 440_000)
        b.go(432_000)
        b.flush()
        assertTrue(b.waits(1_000_000, 1024, 0))
        copy.ended = true
        assertFalse("nothing more comes", b.waits(1_000_000, 1024, 0))
    }

    @Test fun `another one that is picked isn't heard by the last one's sound`() {
        val b = blend()
        val french = Copy().has(0, 48_000)
        b.play(french)
        b.go(0)
        assertTrue(b.full)
        val spanish = Copy()
        b.play(spanish)
        assertFalse("nothing of it came yet", b.full)
        b.go(1024)
        assertFalse(b.full)
        b.play(french)
        b.go(2048)
        assertTrue(b.full)
        b.shape(null)
        assertFalse("a receiver gets the video's own", b.full)
    }

    @Test fun `what its thread throws away in between isn't played from before`() {
        // (at each of the times the mixer looks at the ring within one piece)
        for (look in 1..3) {
            val b = blend()
            val copy = Copy().has(0, 48_000)
            var looks = -1_000
            val racing = object : MixSource by copy {
                override val ring: MixRing? get() { if (++looks == look) copy.ring!!.restart(200_000); return copy.ring }
            }
            b.play(racing)
            b.go(0)
            b.go(1024).forEachIndexed { i, v -> assertEquals(dub(1024L + i), v) }
            looks = 0
            val out = b.go(2048)
            assertTrue(looks >= look)
            val stale = out.withIndex().count { (i, v) -> v == dub(1024L + i) }
            assertEquals("look $look: the last piece once more", 0, stale)
            assertTrue("look $look: the video's own", out.all { it == ownLevel })
            assertTrue(b.go(3072).all { it == ownLevel })
        }
    }

    @Test fun `after a jump into a hole nobody waits`() {
        val b = blend()
        val copy = Copy().has(0, 48_000)
        b.play(copy)
        b.go(0)
        b.flush()
        assertTrue(b.waits(2_000_000, 1024, 0))
        copy.hole = 90_000L until 120_000L
        assertFalse(b.waits(2_000_000, 1024, 0))
        copy.hole = 96_000L + 1024 + fade - 1 until 120_000L
        assertFalse("there's never enough before it", b.waits(2_000_000, 1024, 0))
        copy.hole = 96_000L + 1024 + fade until 120_000L
        assertTrue(b.waits(2_000_000, 1024, 0))
    }

    @Test fun `another kind of output begins anew`() {
        val b = blend()
        val copy = Copy().has(0, 48_000)
        b.play(copy)
        b.go(0)
        b.shape(MixShape(44_100, 2))
        val input = ByteBuffer.allocate(4000).order(ByteOrder.nativeOrder())
        val out = ByteBuffer.allocate(4000).order(ByteOrder.nativeOrder())
        while (input.hasRemaining()) input.putShort(77)
        input.flip()
        b.mix(input, 0, out)
        out.flip()
        while (out.hasRemaining()) assertEquals("a ring of the old kind isn't used", 77, out.short.toInt())
    }

    // ---- Between the player and its output, with a real track

    /** Sound of [seconds], in pieces of 1536 frames; [holes]: nothing there, in frames */
    private class File(private val seconds: Int, private vararg val holes: LongRange) : BorrowReader {
        private var at = 0L
        override val ended get() = at >= seconds * 48_000L
        override fun seek(timeUs: Long) { at = timeUs * 48_000 / 1_000_000 / 1536 * 1536 }
        override fun read(aheadMs: Long): List<BorrowSample> = buildList {
            repeat(20) {
                if (ended) return@buildList
                if (holes.none { at in it }) add(BorrowSample(at * 1_000_000 / 48_000, ByteBuffer.allocate(8).putLong(at).array()))
                at += 1536
            }
        }
    }

    /** What it was given back, as [dub] by its place in the file */
    private class Plain(private val fails: Boolean = false, private val level: (Long) -> Int) : MixDecoder {
        private val out = ArrayDeque<CastPcm>()
        @Volatile var released = false
        override fun put(timeUs: Long, bytes: ByteArray) {
            if (fails) throw IllegalStateException("no")
            val at = ByteBuffer.wrap(bytes).long
            // (as an MKV rounds its times)
            out += CastPcm(timeUs / 1000 * 1000, 48_000, 2, ShortArray(1536 * 2) { level(at + it / 2).toShort() })
        }
        override fun take(): CastPcm? = out.removeFirstOrNull()
        override fun finish() = Unit
        override fun reset() = out.clear()
        override fun release() { released = true }
    }

    /** The phone's own output: takes [most] bytes at a time */
    private class Speaker(var most: Int = Int.MAX_VALUE) {
        val heard = ArrayList<Short>()
        val times = ArrayList<Long>()
        var last: ByteBuffer? = null
        val sink: AudioSink = Proxy.newProxyInstance(AudioSink::class.java.classLoader, arrayOf(AudioSink::class.java)) { _, m, args ->
            if (m.name == "handleBuffer") {
                val b = args[0] as ByteBuffer
                if (last !== b) { last?.let { assertFalse("another piece before the last was taken", it.hasRemaining()) }; last = b; times += args[1] as Long }
                val n = minOf(most, b.remaining())
                repeat(n / 2) { heard += b.short }
                (!b.hasRemaining()).also { if (it) last = null }
            } else when (m.returnType) {
                Boolean::class.javaPrimitiveType -> false
                Int::class.javaPrimitiveType -> 0
                Long::class.javaPrimitiveType -> 0L
                else -> null
            }
        } as AudioSink
        fun left() = heard.filterIndexed { i, _ -> i % 2 == 0 }.map { it.toInt() }
    }

    private val raw = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_RAW).setPcmEncoding(C.ENCODING_PCM_16BIT).setChannelCount(2).setSampleRate(48_000).build()
    private val kind = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AC3).build()
    private val open = ArrayList<() -> Unit>()
    @After fun close() = open.forEach { it() }

    private inner class Playing(val speaker: Speaker = Speaker(), private val fails: Boolean = false, private val level: (Long) -> Int = ::dub) {
        var decoder: Plain? = null
        val mixer = BorrowMixer({ Plain(fails, level).also { decoder = it } }, { it() }).also { m -> open += { m.close() } }
        val sink = mixer.sink(speaker.sink)
        var at = 0L
        init {
            sink.setOutputStreamOffsetUs(OFFSET)
            sink.configure(raw, 0, null)
            sink.play()
        }

        fun track(file: BorrowReader) = BorrowTrack(file, kind, null, null) { throw it }.also { t -> t.start(); t.prime(0); open += { t.close() } }

        /** One more piece of the video's own; how long that took in ms */
        fun piece(frames: Int = 1024): Long {
            val b = ByteBuffer.allocateDirect(frames * 4).order(ByteOrder.nativeOrder())
            repeat(frames * 2) { b.putShort(ownLevel.toShort()) }
            b.flip()
            val began = System.nanoTime()
            while (!sink.handleBuffer(b, OFFSET + at * 1_000_000 / 48_000, 1)) {
                assertTrue("not a bit of it's gone before all is", b.remaining() == frames * 4)
                assertTrue("stuck", System.nanoTime() - began < 3_000_000_000)
                Thread.sleep(1)
            }
            assertFalse(b.hasRemaining())
            at += frames
            return (System.nanoTime() - began) / 1_000_000
        }

        fun until(what: () -> Boolean) {
            val began = System.nanoTime()
            while (!what()) {
                assertTrue("it never came", System.nanoTime() - began < 20_000_000_000)
                piece()
                Thread.sleep(2)
            }
        }

        fun until0(what: () -> Boolean) {
            val began = System.nanoTime()
            while (!what()) { assertTrue("it never came", System.nanoTime() - began < 5_000_000_000); Thread.sleep(2) }
        }

        fun jump(track: BorrowTrack, frame: Long) {
            track.seek(frame * 1_000_000 / 48_000)
            sink.flush()
            speaker.last = null
            speaker.heard.clear()
            at = frame
        }
    }

    @Test fun `the player reads its own track on, and the other one is heard at its place`() = with(Playing()) {
        assertTrue(mixer.plain)
        piece()
        val track = track(File(60))
        mixer.play(track)
        assertFalse(mixer.heard)
        until { mixer.heard }
        val from = at
        repeat(40) { piece(); Thread.sleep(3) }
        assertTrue(mixer.heard)
        val out = speaker.left()
        assertEquals("not one frame more or less", at, out.size.toLong())
        for (i in from.toInt() until out.size) assertEquals("frame $i", dub(i.toLong()), out[i])
        mixer.own()
        assertFalse(mixer.heard)
        piece()
        piece()
        assertEquals(ownLevel, speaker.left().last())
        // and again: it's still there
        mixer.play(track)
        piece()
        assertTrue(mixer.heard)
    }

    @Test fun `a checked stretch plays before promotion and the same decoder continues beyond it`() = with(Playing()) {
        val track = track(File(60))
        mixer.preview(track, BorrowWindowMs(0, 15_000))
        until { mixer.heard }
        val before = decoder!!
        assertEquals(dub(at - 1), speaker.left().last())
        jump(track, 48_000L * 20)
        piece()
        assertTrue(speaker.left().all { it == ownLevel })
        mixer.play(track)
        until { mixer.heard }
        assertTrue(before === decoder)
        assertEquals(dub(at - 1), speaker.left().last())
    }

    @Test fun `withdrawing a preview also silences what the speaker has yet to take`() = with(Playing()) {
        val track = track(File(60))
        mixer.preview(track, BorrowWindowMs(0, 15_000))
        until { mixer.heard }
        val b = ByteBuffer.allocateDirect(4096).order(ByteOrder.nativeOrder())
        repeat(2048) { b.putShort(ownLevel.toShort()) }
        b.flip()
        val time = OFFSET + at * 1_000_000 / 48_000
        speaker.most = 512
        assertFalse(sink.handleBuffer(b, time, 1))
        assertEquals(dub(at + 127), speaker.left().last())
        mixer.rest(track)
        speaker.most = Int.MAX_VALUE
        assertTrue(sink.handleBuffer(b, time, 1))
        assertTrue(speaker.left().takeLast(896).all { it == ownLevel })
        assertFalse(mixer.heard)
    }

    @Test fun `after a jump it's the first that is heard`() = with(Playing()) {
        val track = track(File(600))
        mixer.play(track)
        until { mixer.heard }
        for (to in listOf(48_000L * 300, 48_000L * 20 + 77, 0L, 48_000L * 599)) {
            jump(track, to)
            val took = piece()
            assertTrue("$took ms", took < BorrowMixRules.WAIT_MS)
            repeat(20) { piece(); Thread.sleep(3) }
            speaker.left().forEachIndexed { i, v -> assertEquals("$to + $i", dub(to + i), v) }
        }
    }

    @Test fun `an output that takes a little at a time gets the same piece until it has it`() = with(Playing(Speaker(most = 500))) {
        val track = track(File(60))
        mixer.play(track)
        until { mixer.heard }
        repeat(10) { piece() }
        assertEquals(at, speaker.left().size.toLong())
        assertEquals(dub(at - 1), speaker.left().last())
        assertEquals("its times are the video's own", (0 until speaker.times.size).map { OFFSET + it * 1024L * 1_000_000 / 48_000 }, speaker.times)
    }

    @Test fun `where the other copy has nothing the video's own is heard`() = with(Playing()) {
        val track = track(File(60, 48_000L * 3..48_000L * 5))
        mixer.play(track)
        until { mixer.heard }
        until { at > 48_000L * 7 }
        val out = speaker.left()
        assertTrue(out.subList(48_000 * 3 + 3_000, 48_000 * 5 - 3_000).all { it == ownLevel })
        assertTrue(mixer.heard)
        assertEquals(dub(at - 1), out.last())
    }

    /** What is heard is the dub in its place, the video's own, or a fade between them; how much is the video's own alone */
    private fun ownIn(out: List<Int>, from: Int, to: Int): Int {
        for (i in from until to) {
            val dub = dub(i.toLong())
            assertTrue("frame $i: ${out[i]}, the dub is $dub", out[i] in minOf(dub, ownLevel)..maxOf(dub, ownLevel))
        }
        return out.subList(from, to).count { it == ownLevel }
    }

    @Test fun `in a longer hole the video's own is heard too, and nothing between two of them is lost`() = with(Playing()) {
        // a quarter of a second, and a tenth later an eighth
        val track = track(File(60, 48_000L * 3 until 48_000L * 3 + 12_000, 48_000L * 3 + 18_000 until 48_000L * 3 + 24_000))
        mixer.play(track)
        until { mixer.heard }
        val began = at.toInt()
        while (at < 48_000L * 8) { piece(); Thread.sleep(4) }
        val out = speaker.left()
        val all = ownIn(out, began, out.size)
        assertTrue("the video's own in both of them: $all", all in 12_000..30_000)
        assertEquals(2, mixer.holes)
        assertFalse("a hole is no shortage", mixer.out)
        assertEquals(0, mixer.falls)
        assertTrue("never silence", (began until out.size).none { out[it] == 0 && dub(it.toLong()) != 0 && abs(out[it] - out[it - 1]) > 2_000 })
        val between = (48_000 * 3 + 13_000 until 48_000 * 3 + 18_000).count { out[it] == dub(it.toLong()) }
        assertTrue("the sound between two holes is heard: $between", between > 500)
        assertTrue(out.subList(48_000 * 5, 48_000 * 8 - 1_024).withIndex().all { (i, v) -> v == dub(48_000L * 5 + i) })
    }

    /** A connection that brings the sound of [file] up to [upTo], in frames, and then nothing */
    private class Line(private val file: File, @Volatile var upTo: Long) : BorrowReader {
        private var at = 0L
        override val ended get() = file.ended
        override fun seek(timeUs: Long) { file.seek(timeUs); at = timeUs * 48_000 / 1_000_000 }
        override fun read(aheadMs: Long): List<BorrowSample> {
            if (at >= upTo) { Thread.sleep(1); return emptyList() }
            return file.read(aheadMs).also { at += 20 * 1536 }
        }
    }

    /** How often the language changed: from the dub alone to the video's own alone or back, whatever is between them */
    private fun changes(out: List<Int>, from: Int = 0): Int {
        var last: Boolean? = null
        var n = 0
        for (i in from until out.size) {
            val dubbed = if (out[i] == ownLevel) false else if (out[i] == dub(i.toLong())) true else continue
            if (last != null && last != dubbed) n++
            last = dubbed
        }
        return n
    }

    @Test fun `a line that stalls again and again changes the language once, not back and forth`() = with(Playing()) {
        val line = Line(File(600), 48_000L * 4)
        val track = track(line)
        mixer.play(track)
        until { mixer.heard }
        val began = at.toInt()
        // each time it has run out, a little over two seconds come
        repeat(5) {
            val from = at
            until { track.follow(at * 1_000_000 / 48_000); !mixer.heard || at > from + 48_000 * 6 }
            repeat(20) { piece(); Thread.sleep(2) }
            line.upTo = at + 48_000L * 5 / 2
            until0 { track.aheadUs(at * 1_000_000 / 48_000) > 2_100_000 }
            repeat(20) { piece(); Thread.sleep(4) }
        }
        assertEquals("the video's own came in and stayed", 1, changes(speaker.left(), began))
        assertFalse(mixer.heard)
        // the line is back
        line.upTo = Long.MAX_VALUE
        until { track.follow(at * 1_000_000 / 48_000); mixer.heard }
        until { track.follow(at * 1_000_000 / 48_000); at > 48_000L * 60 }
        assertEquals("and the dub came back once", 2, changes(speaker.left(), began))
    }

    @Test fun `a stall that ends while there's still sound decoded isn't heard at all`() = with(Playing()) {
        val line = Line(File(600), 48_000L * 6)
        val track = track(line)
        mixer.play(track)
        until { mixer.heard }
        val began = at.toInt()
        // less than two seconds at a time, and always just in time
        repeat(12) {
            until { at > line.upTo - 48_000 }
            line.upTo += 48_000
            repeat(3) { piece(); Thread.sleep(4) }
        }
        assertEquals("the dub all along", 0, changes(speaker.left(), began))
        assertTrue(mixer.heard)
    }

    @Test fun `a piece or two that got lost don't change the language`() = with(Playing()) {
        val track = track(File(60, 1536L * 100 until 1536L * 100 + 1, 1536L * 130 until 1536L * 131 + 1, 1536L * 160 until 1536L * 160 + 1))
        mixer.play(track)
        until { mixer.heard }
        val began = at.toInt()
        while (at < 1536L * 200) { piece(); Thread.sleep(4) }
        val out = speaker.left()
        assertEquals(0, changes(out, began))
        assertTrue("nothing of the video's own", (began until out.size).none { out[it] == ownLevel })
        for (lost in listOf(1536 * 100, 1536 * 130, 1536 * 160)) {
            assertEquals("silence meanwhile", 0, out[lost + 700])
            assertEquals("and it's where it belongs right after", dub(lost + 1536L * 2 + 300), out[lost + 1536 * 2 + 300])
        }
    }

    // ---- A copy in pieces

    private fun piece(from: Long?, to: Long?, laterMs: Long) = BorrowMap.Piece(from?.times(1000) ?: -BorrowMap.FAR, to?.times(1000) ?: BorrowMap.FAR, laterMs * 1000)

    /** Every frame from [from] on is the copy's from where [map] says, but for a moment at each of [cuts] (ms) */
    private fun follows(out: List<Int>, from: Int, map: BorrowMap, vararg cuts: Long) {
        for (i in from until out.size) {
            // (the video's own comes in a piece and a fade before it has to)
            if (cuts.any { abs(i - it * 48) < 2_100 }) continue
            val us = i * 1_000_000L / 48_000
            val want = if (map.known(us)) dub(i - map.laterAt(us) * 48 / 1000) else ownLevel
            assertEquals("frame $i, ${i / 48} ms", want, out[i])
        }
    }

    @Test fun `what the copy has more of is left out, and nothing is heard of that`() = with(Playing()) {
        for (more in listOf(2_500L, 90_000L)) {
            val map = BorrowMap.of(listOf(piece(null, 3_000, 0), piece(3_000, null, -more)))
            val track = track(File(200)).also { it.fit(map); it.prime(0) }
            sink.flush(); speaker.last = null; speaker.heard.clear(); at = 0
            mixer.play(track)
            until { mixer.heard }
            val began = at.toInt()
            while (at < 48_000L * 6) { piece(); Thread.sleep(4) }
            val out = speaker.left()
            follows(out, began, map, 3_000)
            assertTrue("the video's own isn't", (began until out.size).none { out[it] == ownLevel })
            assertEquals(0, mixer.falls + mixer.holes)
            mixer.rest(track)
        }
    }

    @Test fun `what the copy lacks is the video's own, and that's no shortage`() = with(Playing()) {
        val map = BorrowMap.of(listOf(piece(null, 3_000, 0), piece(5_000, null, 2_000)))
        val track = track(File(60)).also { it.fit(map); it.prime(0) }
        mixer.play(track)
        until { mixer.heard }
        val began = at.toInt()
        while (at < 48_000L * 8) { piece(); Thread.sleep(4) }
        follows(speaker.left(), began, map, 3_000, 5_000)
        assertEquals(1, mixer.holes)
        assertEquals(0, mixer.falls)
        assertTrue(mixer.heard)
    }

    @Test fun `what's found out while it plays is heard from there on, and never before`() = with(Playing()) {
        val little = BorrowMap.of(listOf(piece(null, 4_000, 0), piece(30_000, null, -1_000)))
        val more = BorrowMap.of(listOf(piece(null, 6_000, 0), piece(6_000, null, -1_000)))
        val track = track(File(120)).also { it.fit(little); it.prime(0) }
        mixer.play(track)
        until { mixer.heard }
        val began = at.toInt()
        // in time: nobody hears that it was unknown
        until { track.follow(at * 1_000_000 / 48_000); at > 48_000L * 3 / 2 }
        track.fit(more)
        until { track.follow(at * 1_000_000 / 48_000); at > 48_000L * 8 }
        follows(speaker.left(), began, more, 6_000)
        // where nothing is known the video's own is heard, until it is
        track.fit(BorrowMap.of(listOf(piece(null, 6_000, 0), piece(6_000, 10_000, -1_000), piece(90_000, null, -1_000))))
        until { track.follow(at * 1_000_000 / 48_000); at > 48_000L * 13 }
        assertFalse(mixer.heard)
        assertEquals(ownLevel, speaker.left().last())
        track.fit(more)
        until { mixer.heard }
        repeat(20) { piece(); Thread.sleep(3) }
        assertEquals(dub(at - 1 + 48_000), speaker.left().last())
        assertEquals(0, mixer.falls)
    }

    @Test fun `one that turns out to be off is put right`() = with(Playing()) {
        val track = track(File(60))
        mixer.play(track)
        until { mixer.heard }
        until { track.follow(at * 1_000_000 / 48_000); at > 48_000L * 2 }
        track.fit(700_000)
        until { track.follow(at * 1_000_000 / 48_000); at > 48_000L * 5 }
        assertEquals(dub(at - 1 - 33_600), speaker.left().last())
        assertTrue(mixer.heard)
    }

    @Test fun `after a jump to where nothing is known the video's own is heard at once`() = with(Playing()) {
        val map = BorrowMap.of(listOf(piece(null, 20_000, 0), piece(50_000, null, -1_000)))
        val track = track(File(120)).also { it.fit(map); it.prime(0) }
        mixer.play(track)
        until { mixer.heard }
        jump(track, 48_000L * 30)
        val took = piece()
        assertTrue("$took ms", took < BorrowMixRules.WAIT_MS / 2)
        assertEquals(ownLevel, speaker.left().last())
        jump(track, 48_000L * 49)
        while (at < 48_000L * 52) { piece(); Thread.sleep(3) }
        speaker.left().forEachIndexed { i, v -> val f = 48_000 * 49 + i; if (abs(f - 48_000 * 50) > 1_300) assertEquals("$f", if (f < 48_000 * 50) ownLevel else dub(f + 48_000L), v) }
        jump(track, 48_000L * 10)
        repeat(20) { piece(); Thread.sleep(3) }
        assertEquals(dub(at - 1), speaker.left().last())
    }

    private fun wave(frame: Double) = 8_000 * sin(2 * PI * frame / 480)

    @Test fun `a copy that runs slower is heard in time all along`() = with(Playing(level = { wave(it.toDouble()).toInt() })) {
        val track = track(File(600)).also { it.fit(BorrowMap.of(listOf(piece(null, null, 0)), 1001, 1000)); it.prime(0) }
        mixer.play(track)
        until { mixer.heard }
        for (to in listOf(48_000L * 2, 48_000L * 400)) {
            jump(track, to)
            // (only the pieces it's heard in: this plays 7 times faster than a player, and where a busy machine hasn't decoded the
            // other copy in time the video's own goes on, as it should. Then it goes on at a player's speed.)
            var pause = 3L
            val pieces = ArrayList<Int>()
            val began = System.nanoTime()
            while (pieces.size < 150) {
                assertTrue("heard in ${pieces.size} pieces", System.nanoTime() - began < 20_000_000_000)
                val first = (at - to).toInt()
                val before = mixer.heard
                piece()
                if (before && mixer.heard) pieces += first else if (!mixer.heard) pause = 21
                Thread.sleep(pause)
            }
            val out = speaker.left()
            for (first in pieces) for (i in first until first + 1024) if (i > 1_300) assertEquals("$to + $i", wave((to + i) * 1.001), out[i].toDouble(), 110.0)
        }
    }

    @Test fun `a slip that stays is found, times that are uneven aren't`() {
        var inRow = 0
        for (off in listOf(0L, 400, 1_000, 12_000, 12_000, 11_000, 900, 20_000, 20_000, 20_000, 0)) {
            inRow = BorrowMixRules.row(off, inRow)
            assertFalse(BorrowMixRules.torn(off, inRow))
        }
        repeat(BorrowMixRules.SLIP_PIECES - 1) { inRow = BorrowMixRules.row(21_333, inRow); assertFalse(BorrowMixRules.torn(21_333, inRow)) }
        assertTrue(BorrowMixRules.torn(21_333, BorrowMixRules.row(21_333, inRow)))
        assertTrue(BorrowMixRules.torn(40_001, 1))
    }

    @Test fun `once it's closed it takes nothing any more, wherever it was`() = with(Playing()) {
        val inside = java.util.concurrent.CountDownLatch(1)
        val on = java.util.concurrent.CountDownLatch(1)
        val track = track(File(60))
        until0 { track.aheadUs(0) > 3_000_000 }
        // (right before its first piece)
        val donor = BorrowDonor(track, {
            object : MixDecoder by Plain(level = ::dub) { override fun reset() { inside.countDown(); on.await() } }
        }) { }
        donor.shape = stereo
        donor.start()
        inside.await()
        donor.close()
        on.countDown()
        Thread.sleep(100)
        assertEquals("the first is still there for the player", 0L, track.take(track.turn, Long.MIN_VALUE)!!.timeUs)
    }

    @Test fun `what the output hasn't taken isn't heard yet`() = with(Playing()) {
        val track = track(File(60))
        piece()
        mixer.play(track)
        until0 { track.aheadUs(0) > 3_000_000 }
        until { mixer.heard }
        mixer.own()
        piece(); piece()
        speaker.most = 0
        mixer.play(track)
        val b = ByteBuffer.allocateDirect(4096).order(ByteOrder.nativeOrder())
        assertFalse(sink.handleBuffer(b, OFFSET + at * 1_000_000 / 48_000, 1))
        assertFalse(mixer.heard)
        speaker.most = Int.MAX_VALUE
        assertTrue(sink.handleBuffer(b, OFFSET + at * 1_000_000 / 48_000, 1))
        assertTrue(mixer.heard)
    }

    @Test fun `once it's closed the player may read the track itself, and it can begin again`() = with(Playing()) {
        val track = track(File(60))
        mixer.play(track)
        until { mixer.heard }
        sink.configure(kind, 0, null)
        mixer.close()
        assertFalse(mixer.heard)
        until0 { decoder!!.released }
        val turn = track.turn
        // (the player's output is samples again: nobody beside it wakes up)
        sink.configure(raw, 0, null)
        Thread.sleep(150)
        assertEquals("nobody else reads it", turn, track.turn)
        track.prime(at * 1_000_000 / 48_000 + 1)
        mixer.play(track)
        until { mixer.heard }
        repeat(5) { piece(); Thread.sleep(3) }
        assertEquals(dub(at - 1), speaker.left().last())
    }

    @Test fun `one that can't be decoded is told, and the video's own goes on`() = with(Playing(fails = true)) {
        var broken: BorrowTrack? = null
        mixer.onBroken = { broken = it }
        val track = track(File(60))
        mixer.play(track)
        until { broken != null }
        assertTrue(broken === track)
        assertFalse(mixer.heard)
        assertTrue(speaker.left().all { it == ownLevel })
        mixer.rest(track)
        until { decoder!!.released }
    }

    @Test fun `sound that a receiver decodes goes through untouched`() = with(Playing()) {
        sink.configure(kind, 0, null)
        assertFalse(mixer.plain)
        val b = ByteBuffer.allocateDirect(64)
        assertTrue(sink.handleBuffer(b, OFFSET, 1))
    }

    @Test fun `resting stops the decoder, and what it had fades out`() = with(Playing()) {
        val track = track(File(60))
        mixer.play(track)
        until { mixer.heard }
        val n = speaker.left().size
        mixer.own()
        mixer.rest(track)
        piece()
        val out = speaker.left()
        for (i in n until out.size) assertTrue(abs(out[i] - out[i - 1]) <= 2 * ownLevel / fade + 9_000 / fade + 5)
        assertEquals(ownLevel, out.last())
        until { decoder!!.released }
    }

    // ---- The rules

    @Test fun `the first of the viewer's languages that only another copy has`() {
        val spanish = BorrowLanguage("Spanish", "spa")
        val french = BorrowLanguage("French", "fra")
        assertEquals(french, BorrowMixRules.which(listOf("en", "fr", "es"), listOf(spanish, french)))
        assertEquals(spanish, BorrowMixRules.which(listOf("", "es"), listOf(spanish, french)))
        assertEquals(null, BorrowMixRules.which(listOf("en"), listOf(spanish, french)))
        assertEquals(null, BorrowMixRules.which(emptyList(), listOf(spanish)))
    }

    @Test fun `it's got ready only when the video doesn't need the connection`() {
        fun early(free: Boolean = true, low: Boolean = false, playing: Boolean = true, played: Long = 15_000, ahead: Long = 30_000, done: Boolean = false, busy: Boolean = false) =
            BorrowMixRules.early(mixer = true, free, low, playing, played, ahead, done, busy)
        assertTrue(early())
        assertFalse(early(free = false) || early(low = true) || early(playing = false) || early(played = 14_999) || early(ahead = 29_999) || early(done = true) || early(busy = true))
        assertTrue(BorrowMixRules.goesOn(free = true, asked = false) && BorrowMixRules.goesOn(free = false, asked = true))
        assertFalse("Wi-Fi went while it loaded", BorrowMixRules.goesOn(free = false, asked = false))
        fun works(free: Boolean = true, allowed: Boolean = true, asked: Boolean = false, spent: Boolean = false) = BorrowMixRules.worksOn(free, allowed, asked, spent)
        assertTrue("it listens on to one that couldn't be told", works())
        assertFalse(works(free = false) || works(allowed = false) || works(asked = true) || works(spent = true))
        assertTrue(BorrowMixRules.warm(true, 59_999) && !BorrowMixRules.warm(true, 60_000) && !BorrowMixRules.warm(false, 10_000))
    }

    private companion object { const val OFFSET = 1_000_000_000_000L }
}
