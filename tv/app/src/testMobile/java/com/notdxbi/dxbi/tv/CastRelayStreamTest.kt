package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastDecoder
import com.notdxbi.dxbi.tv.playback.CastEncoder
import com.notdxbi.dxbi.tv.playback.CastPcm
import com.notdxbi.dxbi.tv.playback.CastRelayInput
import com.notdxbi.dxbi.tv.playback.CastRelayPlan
import com.notdxbi.dxbi.tv.playback.CastRelaySamples
import com.notdxbi.dxbi.tv.playback.CastRelayStream
import java.io.IOException
import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The parts a cast device is given, from a made-up file whose every picture and sound can be told apart */
class CastRelayStreamTest {
    private val rate = 48_000
    private val later = 83_333L

    private sealed class Block { abstract val timeUs: Long }
    private class Picture(override val timeUs: Long, val key: Boolean) : Block()
    private class Sound(override val timeUs: Long) : Block()

    /** 24 pictures a second in the order they're decoded (I P B B…, a keyframe every [gop]), and 32 ms packets of sound [soundLate] behind */
    private class File(
        seconds: Int, gop: Int, soundLate: Long, silentFrom: Long = Long.MAX_VALUE, open: Boolean = false, override val soundBehind: Int = 0,
        begins: Int = 0,
    ) : CastRelayInput {
        fun at(n: Int) = n * 1_000_000L / 24
        val durationUs = seconds * 1_000_000L
        val keys = (begins * 24 until seconds * 24 step gop).map(::at)
        val blocks: List<Block>
        var from = 0
        var seeks = 0
        var breakAt = -1

        init {
            val pictures = ArrayList<Picture>()
            val count = seconds * 24
            for (start in begins * 24 until count step gop) {
                val end = minOf(start + gop, count)
                pictures += Picture(at(start), true)
                // (open: the two before a keyframe are stored after it, and shown before it)
                if (open && start > 0) { pictures += Picture(at(start - 2), false); pictures += Picture(at(start - 1), false) }
                var n = start + 1
                val last = if (open && end < count) end - 2 else end
                while (n < last) {
                    val p = minOf(n + 2, last - 1)
                    pictures += Picture(at(p), false)
                    for (b in n until p) pictures += Picture(at(b), false)
                    n = p + 1
                }
            }
            val sounds = (0 until (durationUs / 32_000).toInt()).map { Sound(it * 32_000L) }.filter { it.timeUs < silentFrom }.toMutableList()
            val all = ArrayList<Block>()
            for (p in pictures) {
                while (sounds.isNotEmpty() && sounds.first().timeUs + soundLate <= p.timeUs) all += sounds.removeAt(0)
                all += p
            }
            blocks = all + sounds
        }

        /** To the first thing stored from then on (pictures of the part before can still come first) */
        override fun seek(cutUs: Long) {
            seeks++
            from = blocks.indexOfFirst { if (it is Picture) it.key && it.timeUs >= cutUs else it.timeUs + 32_000 > cutUs }
        }

        override fun read(to: CastRelaySamples): Boolean {
            if (from == breakAt) { breakAt = -1; throw IOException("the link broke") }
            when (val b = blocks.getOrNull(from++)) {
                null -> return false
                is Picture -> to.picture(b.timeUs, b.key, ByteBuffer.allocate(20_000).putLong(b.timeUs).array())
                is Sound -> to.sound(b.timeUs, ByteArray(1))
            }
            return true
        }
    }

    /** What a sample of the made-up sound is, so it can be told where one came from */
    private fun tone(sample: Long): Short = (1 + sample % 20_000).toShort()

    private inner class Decoder : CastDecoder {
        private val out = ArrayDeque<CastPcm>()
        private val held = ArrayDeque<CastPcm>()
        override fun put(timeUs: Long, bytes: ByteArray) {
            val start = timeUs * rate / 1_000_000
            held += CastPcm(timeUs, rate, 2, ShortArray(1536 * 2) { tone(start + it / 2) })
            if (held.size > 2) out += held.removeFirst() // (it works two packets behind)
        }
        override fun take() = out.removeFirstOrNull()
        override fun finish() { while (held.isNotEmpty()) out += held.removeFirst() }
        override fun reset() { out.clear(); held.clear() }
    }

    /** Gives the sound back as it is, two frames late, as Android's encoder does */
    private class Encoder : CastEncoder {
        override val delay = 2048
        private val line = ArrayDeque<Short>().apply { repeat(delay) { add(0) } }
        private val out = ArrayDeque<ByteArray>()
        override fun put(frame: ShortArray) {
            for (i in frame.indices step 2) line += frame[i]
            val made = ByteBuffer.allocate(2048)
            repeat(1024) { made.putShort(line.removeFirst()) }
            out += made.array()
        }
        override fun take(waitMs: Long) = out.removeFirstOrNull()
        override fun release() {}
    }

    private class Got(val pictures: List<Triple<Long, Long, Boolean>>, val ends: Long, val frames: Map<Long, ByteArray>, val pieces: Int)

    private fun stream(file: File, plan: CastRelayPlan) = CastRelayStream(plan, file, Decoder(), { Encoder() }, rate, later, nals = false)

    private fun CastRelayStream.part(n: Int): Got {
        begin(n)
        return read(generateSequence { piece() }.toList())
    }

    /** Pictures as (file's time, decoded, key) and sound by frame number, as a TV reads them */
    private fun read(pieces: List<ByteArray>): Got {
        val pictures = ArrayList<Triple<Long, Long, Boolean>>()
        val frames = LinkedHashMap<Long, ByteArray>()
        var ends = 0L
        for (piece in pieces) {
            val all = ByteBuffer.wrap(piece)
            boxes(all, 0, piece.size).filter { it.first == "moof" }.forEach { (_, moof, moofEnd) ->
                for ((_, traf, trafEnd) in boxes(all, moof, moofEnd).filter { it.first == "traf" }) {
                    val inside = boxes(all, traf, trafEnd).associate { it.first to it.second }
                    val track = all.getInt(inside.getValue("tfhd") + 4)
                    var time = all.getLong(inside.getValue("tfdt") + 4)
                    var run = inside.getValue("trun") + 4
                    val count = all.getInt(run)
                    var data = moof - 8 + all.getInt(run + 4)
                    run += 8
                    repeat(count) {
                        if (track == 1) {
                            val lasts = all.getInt(run)
                            assertTrue("a picture never lasts less than nothing", lasts >= 0)
                            val shownAfter = all.getInt(run + 12)
                            assertTrue("decoded before it's shown", shownAfter >= 0)
                            val fileTime = all.getLong(data)
                            assertEquals("shown when the file says", (fileTime + later) * 9 / 100.0, (time + shownAfter).toDouble(), 1.0)
                            pictures += Triple(fileTime, time, all.getInt(run + 8) == 0x02000000)
                            time += lasts
                            ends = time
                            data += all.getInt(run + 4)
                            run += 16
                        } else {
                            val at = time - later * rate / 1_000_000
                            assertEquals("sound is on the grid", 0, at % 1024)
                            frames[at / 1024] = piece.copyOfRange(data, data + 2048)
                            time += 1024
                            data += all.getInt(run)
                            run += 4
                        }
                    }
                }
            }
        }
        return Got(pictures, ends, frames, pieces.size)
    }

    private fun boxes(all: ByteBuffer, from: Int, to: Int): List<Triple<String, Int, Int>> = buildList {
        var at = from
        while (at < to) {
            val size = all.getInt(at)
            add(Triple(String(all.array(), at + 4, 4, Charsets.US_ASCII), at + 8, at + size))
            at += size
        }
        assertEquals(to, at)
    }

    private fun heard(frames: Map<Long, ByteArray>, from: Long, to: Long) {
        for (k in from until to) {
            val frame = ByteBuffer.wrap(frames.getValue(k))
            for (i in 0 until 1024) assertEquals("sound frame $k, sample $i", tone(k * 1024 + i), frame.getShort(i * 2))
        }
    }

    private fun play(file: File) {
        val plan = CastRelayPlan.of(file.keys.toLongArray(), file.durationUs, 0)!!
        assertTrue(plan.parts > 3)
        val stream = stream(file, plan)
        val pictures = ArrayList<Triple<Long, Long, Boolean>>()
        val frames = LinkedHashMap<Long, ByteArray>()
        for (n in 0 until plan.parts) {
            val got = stream.part(n)
            assertEquals("a part begins at its keyframe", Triple(plan.cuts[n], true, true), got.pictures.first().let { Triple(it.first, it.third, got.pieces > 1) })
            assertEquals((plan.firstFrame(rate, n) until plan.firstFrame(rate, n + 1)).toList(), got.frames.keys.toList())
            pictures += got.pictures
            frames += got.frames
        }
        assertEquals("one part follows another without asking the link again", 1, file.seeks)
        assertEquals("every picture once, as decoded", file.blocks.filterIsInstance<Picture>().map { it.timeUs }, pictures.map { it.first })
        assertEquals("decoded in order", pictures.map { it.second }.sorted(), pictures.map { it.second })
        val last = file.blocks.filterIsInstance<Sound>().last().timeUs * rate / 1_000_000 / 1024
        heard(frames, 0, last)
        // any part, asked for on its own, is the same one (its sound a frame in: the first is half made from what's before it)
        for (n in listOf(plan.parts - 1, 1, 2, 0)) {
            val alone = stream(file, plan).part(n)
            assertEquals(pictures.filter { p -> alone.pictures.any { it.first == p.first } }, alone.pictures)
            assertEquals(file.blocks.filterIsInstance<Picture>().size, pictures.size)
            val first = plan.firstFrame(rate, n)
            assertEquals((first until plan.firstFrame(rate, n + 1)).toList(), alone.frames.keys.toList())
            heard(alone.frames, first + 1, minOf(last, plan.firstFrame(rate, n + 1)))
        }
    }

    @Test fun everyPictureAndSoundOnce() = play(File(40, 48, soundLate = 0))
    @Test fun soundStoredLateIsWaitedFor() = play(File(40, 48, soundLate = 700_000))
    @Test fun soundStoredEarlyIsKept() = play(File(40, 60, soundLate = -900_000))
    @Test fun picturesShownBeforeTheirKeyframe() = play(File(40, 48, soundLate = 100_000, open = true))
    /** An MP4 whose sound is stored far from its picture: 20 kB a picture, so 3 seconds are 1.4 MB */
    @Test fun soundStoredFarBehind() = play(File(40, 48, soundLate = 3_000_000, soundBehind = 2_000_000))

    @Test fun soundBeforeTheFirstPictureIsKept() {
        val file = File(40, 48, 0, begins = 3)
        val plan = CastRelayPlan.of(file.keys.toLongArray(), file.durationUs, 0)!!
        val got = stream(file, plan).part(0)
        assertEquals(3_000_000L, got.pictures.first().first)
        assertEquals((0 until plan.firstFrame(rate, 1)).toList(), got.frames.keys.toList())
        heard(got.frames, 0, plan.firstFrame(rate, 1))
    }

    @Test fun keyframesFarApart() = play(File(60, 240, soundLate = 0))

    @Test fun aFileWithoutSoundFromSomewhereIsSilentThere() {
        val file = File(40, 48, 0, silentFrom = 9_000_000)
        val plan = CastRelayPlan.of(file.keys.toLongArray(), file.durationUs, 0)!!
        val stream = stream(file, plan)
        val frames = LinkedHashMap<Long, ByteArray>()
        for (n in 0 until plan.parts) frames += stream.part(n).frames
        assertEquals((0 until plan.firstFrame(rate, plan.parts)).toList(), frames.keys.toList())
        heard(frames, 0, 9_000_000L * rate / 1_000_000 / 1024 - 1)
        assertTrue(frames.getValue(plan.firstFrame(rate, plan.parts) - 1).all { it.toInt() == 0 })
    }

    @Test fun aPartCutOffBeginsAgain() {
        val file = File(40, 48, 0)
        val plan = CastRelayPlan.of(file.keys.toLongArray(), file.durationUs, 0)!!
        val whole = stream(file, plan).let { s -> s.part(0); s.part(1) }
        val stream = stream(file, plan)
        stream.part(0)
        file.breakAt = file.from + 60
        try { stream.part(1); fail("the link broke") } catch (_: IOException) { }
        assertEquals(whole.pictures, stream.part(1).pictures)
        // left half-way (the TV went elsewhere and came back)
        stream.begin(2)
        stream.piece()
        assertEquals(whole.pictures, stream.part(1).pictures)
    }

    @Test fun aFileShorterThanItSaysStillEnds() {
        val file = File(20, 48, 0)
        val plan = CastRelayPlan((0L until 8).map { it * 6_000_000 }.toLongArray(), 50_000_000)
        val stream = stream(file, plan)
        for (n in 0 until plan.parts) assertEquals((plan.firstFrame(rate, n) until plan.firstFrame(rate, n + 1)).count(), stream.part(n).frames.size)
    }
}
