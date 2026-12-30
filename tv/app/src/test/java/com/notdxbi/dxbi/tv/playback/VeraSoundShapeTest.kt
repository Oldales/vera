package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.source.SampleStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** Sound that changes its channels on the way (`SoundShapeSpec.lean`). The frames' first bytes are FFmpeg's own. */
class VeraSoundShapeTest {
    private fun hex(s: String, size: Int = 64) = ByteArray(size).also { b -> for (i in 0 until s.length / 2) b[i] = s.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
    private val ac3 = mapOf(
        "mono" to hex("0b7732b514402f842bc1c77aaf5e1be7"), "stereo" to hex("0b77fe95144043e106f46370c0c0c218"), "3.0" to hex("0b7744b514406be103beccff0f084041"),
        "5.0" to hex("0b77ebcf1440eaf8403efe007f0f0f08"), "5.1" to hex("0b7751591440ebf8403efe007f0f0f08"),
    )
    private val eac3 = mapOf("mono" to hex("0b77017f3287c0002107c060e3bd57af"), "stereo" to hex("0b77017f3487c0002084210838008c06"), "5.1" to hex("0b77017f3f87c00020f8200002004000"))

    @Test
    fun dolbySaysItsChannelsInEverySample() {
        for ((mime, kinds) in listOf(MimeTypes.AUDIO_AC3 to ac3, MimeTypes.AUDIO_E_AC3 to eac3, MimeTypes.AUDIO_E_AC3_JOC to eac3)) {
            val shapes = kinds.mapValues { VeraSoundShape.of(mime, it.value)!! }
            assertEquals(kinds.size, shapes.values.toSet().size)
            for ((name, channels) in mapOf("mono" to 1, "stereo" to 2, "3.0" to 3, "5.0" to 5, "5.1" to 6)) shapes[name]?.let { assertEquals(name, channels, VeraSoundShape.channels(mime, it)) }
        }
        // (what's in the frame changes nothing: another size and other sound, the same shape)
        assertEquals(VeraSoundShape.of(MimeTypes.AUDIO_AC3, ac3["5.1"]!!), VeraSoundShape.of(MimeTypes.AUDIO_AC3, hex("0b7700001440ebf8ffffffffffffffff")))
    }

    @Test
    fun aShorterFrameIsTheSameShape() {
        val six = eac3["5.1"]!!
        val short = six.copyOf().also { it[4] = 0x0F } // (one block instead of six: bits 34 and 35)
        assertEquals(VeraSoundShape.of(MimeTypes.AUDIO_E_AC3, six), VeraSoundShape.of(MimeTypes.AUDIO_E_AC3, short))
    }

    @Test
    fun framesThatAddChannelsCount() {
        // 5.1 in a frame of 32 bytes, then one that adds speakers to it (type 1, channel map 0x0200)
        val first = hex("0b77000f3f87c00020f8200002004000", 32)
        fun adds(map: Int) = ByteArray(32).also { b ->
            hex("0b77400f3e80", 32).copyInto(b)
            fun bit(at: Int) { b[at shr 3] = (b[at shr 3].toInt() or (128 shr (at and 7))).toByte() }
            bit(51) // (no word on loudness, then: a map follows)
            for (i in 0 until 16) if (map shr (15 - i) and 1 == 1) bit(52 + i)
        }
        val plain = VeraSoundShape.of(MimeTypes.AUDIO_E_AC3, first)!!
        val more = VeraSoundShape.of(MimeTypes.AUDIO_E_AC3, first + adds(0x0200))!!
        val others = VeraSoundShape.of(MimeTypes.AUDIO_E_AC3, first + adds(0x0100))!!
        assertEquals(3, setOf(plain, more, others).size)
        assertNull("only the file knows how many", VeraSoundShape.channels(MimeTypes.AUDIO_E_AC3, more))
        assertEquals("a second whole frame isn't one", plain, VeraSoundShape.of(MimeTypes.AUDIO_E_AC3, first + first))
    }

    @Test
    fun mp3AndDts() {
        val mono = VeraSoundShape.of(MimeTypes.AUDIO_MPEG, hex("fffb94c400001208"))!!
        val stereo = VeraSoundShape.of(MimeTypes.AUDIO_MPEG, hex("fffb9464000001ee"))!!
        assertEquals(1, VeraSoundShape.channels(MimeTypes.AUDIO_MPEG, mono))
        assertEquals(2, VeraSoundShape.channels(MimeTypes.AUDIO_MPEG, stereo))
        assertEquals("joint stereo is stereo", stereo, VeraSoundShape.of(MimeTypes.AUDIO_MPEG, hex("fffb9444000001ee")))
        val two = hex("7ffe8001fc3c3ff0b5e001380003ef7f", 1024)
        val six = hex("7ffe8001fc3c3ff275e005380009ef7b", 1024)
        val shapes = listOf(two, six).map { VeraSoundShape.of(MimeTypes.AUDIO_DTS, it)!! }
        assertNotEquals(shapes[0], shapes[1])
        // (FSIZE says 1024 bytes; the better part comes after them)
        val hd = VeraSoundShape.of(MimeTypes.AUDIO_DTS_HD, six + hex("64582025", 32))!!
        assertNotEquals(shapes[1], hd)
        assertEquals(shapes[1], VeraSoundShape.of(MimeTypes.AUDIO_DTS_HD, six + ByteArray(32)))
    }

    @Test
    fun aacIsOneChannelOrAPair() {
        val one = VeraSoundShape.of(MimeTypes.AUDIO_AAC, byteArrayOf(0x01, 0x40))!!
        val pair = VeraSoundShape.of(MimeTypes.AUDIO_AAC, byteArrayOf(0x21, 0x1A))!!
        assertNotEquals(one, pair)
        assertEquals("what comes after it changes nothing", pair, VeraSoundShape.of(MimeTypes.AUDIO_AAC, byteArrayOf(0x3F, 0x00)))
        assertNull("filling first", VeraSoundShape.of(MimeTypes.AUDIO_AAC, byteArrayOf(0xDE.toByte(), 0x02)))
        assertNull(VeraSoundShape.channels(MimeTypes.AUDIO_AAC, pair))
    }

    @Test
    fun whatCantBeToldIsNothing() {
        for (mime in listOf(MimeTypes.AUDIO_AC3, MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_MPEG, MimeTypes.AUDIO_DTS)) {
            for (size in 0..40) assertNull(VeraSoundShape.of(mime, ByteArray(size)))
        }
        for (cut in 0..15) for (all in listOf(ac3, eac3)) for (b in all.values) VeraSoundShape.of(MimeTypes.AUDIO_E_AC3, b.copyOf(cut))
        assertNull(VeraSoundShape.of(MimeTypes.AUDIO_FLAC, ac3["5.1"]!!))
    }

    /** A stream as Media3's: a look doesn't take a sample, going past one leaves the buffer as it is */
    private class Film(val format: Format, val samples: List<ByteArray>) : SampleStream {
        var at = -1
        override fun isReady() = true
        override fun maybeThrowError() = Unit
        override fun skipData(positionUs: Long) = 0
        override fun readData(holder: FormatHolder, buffer: DecoderInputBuffer, flags: Int): Int {
            if (at < 0 || flags and SampleStream.FLAG_REQUIRE_FORMAT != 0) { holder.format = format; at = maxOf(at, 0); return C.RESULT_FORMAT_READ }
            if (at == samples.size) { buffer.setFlags(C.BUFFER_FLAG_END_OF_STREAM); return C.RESULT_BUFFER_READ }
            buffer.timeUs = at * 32_000L
            if (flags and SampleStream.FLAG_OMIT_SAMPLE_DATA == 0) { buffer.ensureSpaceForWrite(samples[at].size); buffer.data!!.put(samples[at]) }
            if (flags and SampleStream.FLAG_PEEK == 0) at++
            return C.RESULT_BUFFER_READ
        }
    }

    /** What each decoder gets: its channels, then its samples' times */
    private fun play(film: Film, seekAfter: Int = -1, to: Int = 0): List<Pair<Int, List<Long>>> {
        val stream = VeraShapedStream(film)
        val out = ArrayList<Pair<Int, ArrayList<Long>>>()
        val holder = FormatHolder()
        val buffer = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_DIRECT)
        var read = 0
        while (true) {
            holder.clear()
            when (stream.readData(holder, buffer, 0)) {
                C.RESULT_FORMAT_READ -> {
                    assertEquals("nothing is left in the buffer", 0, buffer.data?.position() ?: 0)
                    assertNotNull(holder.format)
                    out += holder.format!!.channelCount to ArrayList()
                }
                C.RESULT_BUFFER_READ -> {
                    if (buffer.isEndOfStream) return out
                    val sample = film.samples[(buffer.timeUs / 32_000).toInt()]
                    buffer.flip()
                    assertEquals("the whole sample, once", sample.toList(), ByteArray(buffer.data!!.remaining()).also { buffer.data!!.get(it) }.toList())
                    out.last().second += buffer.timeUs / 32_000
                    buffer.clear()
                    if (read++ == seekAfter) film.at = to
                }
                else -> error("nothing")
            }
        }
    }

    private fun film(vararg kinds: String, mime: String = MimeTypes.AUDIO_AC3) =
        Film(Format.Builder().setSampleMimeType(mime).setChannelCount(6).setSampleRate(48_000).build(), kinds.map { ac3[it] ?: ByteArray(9) })

    @Test
    fun eachShapeGetsADecoderOfItsOwn() {
        assertEquals(listOf(6 to listOf(0L, 1L), 2 to listOf(2L, 3L), 6 to listOf(4L)), play(film("5.1", "5.1", "stereo", "stereo", "5.1")))
        assertEquals("a file that says something else", listOf(6 to listOf(0L), 1 to listOf(1L)), play(film("stereo", "mono")))
        assertEquals("a damaged one changes nothing", listOf(6 to listOf(0L, 1L, 2L)), play(film("5.1", "damaged", "5.1")))
    }

    @Test
    fun aJumpToAnotherShapeToo() =
        assertEquals(listOf(6 to listOf(0L), 2 to listOf(2L, 3L)), play(film("5.1", "5.1", "stereo", "stereo"), seekAfter = 0, to = 2))

    @Test
    fun otherSoundGoesStraightThrough() {
        assertEquals(listOf(6 to listOf(0L, 1L)), play(film("5.1", "stereo", mime = MimeTypes.AUDIO_FLAC)))
    }
}
