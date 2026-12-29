package com.notdxbi.dxbi.tv.playback

import android.media.MediaCodecInfo.CodecProfileLevel
import androidx.media3.common.C
import androidx.media3.common.ColorInfo
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.extractor.DefaultExtractorInput
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.mkv.MatroskaExtractor
import androidx.media3.extractor.mp4.Mp4Extractor
import androidx.media3.extractor.text.SubtitleParser
import java.io.EOFException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Dolby Vision's Profile 7 as the HDR10 picture under it, on real (drawn, half a second, 128 × 96) files: `PickerSpec.lean`, Section 10.
 * In them, as in a Blu-ray's, a second HEVC picture and Dolby Vision's own data come after each picture, as NAL units 62 and 63.
 */
class VeraDolbyVisionTest {
    private class Track(val type: Int) : TrackOutput {
        val formats = ArrayList<Format>()
        var bytes = 0
        val samples = ArrayList<List<Long>>()
        override fun format(format: Format) { formats += format }
        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int =
            input.read(ByteArray(length), 0, length).also { if (it > 0) bytes += it }
        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) { data.skipBytes(length); bytes += length }
        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
            samples += listOf(timeUs, flags.toLong(), size.toLong())
        }
    }

    /** All that [readers] make of a file */
    private fun read(name: String, readers: Array<Extractor>): List<Track> {
        val all = javaClass.getResourceAsStream("/dolby/$name")!!.use { it.readBytes() }
        fun from(position: Long): DefaultExtractorInput {
            var at = position.toInt()
            return DefaultExtractorInput({ buffer, offset, length ->
                if (at >= all.size) C.RESULT_END_OF_INPUT
                else minOf(length, all.size - at).also { all.copyInto(buffer, offset, at, at + it); at += it }
            }, position, all.size.toLong())
        }
        val reader = readers.first { r -> from(0).let { try { r.sniff(it) } catch (_: EOFException) { false } } }
        val tracks = LinkedHashMap<Int, Track>()
        reader.init(object : ExtractorOutput {
            override fun track(id: Int, type: Int): TrackOutput = tracks.getOrPut(id) { Track(type) }
            override fun endTracks() {}
            override fun seekMap(seekMap: SeekMap) {}
        })
        var input = from(0)
        val to = PositionHolder()
        while (true) when (reader.read(input, to)) {
            Extractor.RESULT_END_OF_INPUT -> return tracks.values.toList()
            Extractor.RESULT_SEEK -> input = from(to.position)
        }
    }

    private fun readers(shows7: Boolean, fonts: ArrayList<String>? = null) = VeraExtractors(fonts?.let { all -> { name, _ -> all += name } }) { shows7 }.apply {
        setSubtitleParserFactory(SubtitleParser.Factory.UNSUPPORTED)
        // (DefaultExtractorsFactory makes these two the same way, but asks Android about an address first)
    }.ours { arrayOf(MatroskaExtractor(SubtitleParser.Factory.UNSUPPORTED), Mp4Extractor(SubtitleParser.Factory.UNSUPPORTED)) }

    private fun List<Track>.video() = single { it.type == C.TRACK_TYPE_VIDEO }

    @Test
    fun `a device that can't show Profile 7 gets the HDR10 picture under it, from MKV and MP4`() {
        for (name in listOf("profile7.mkv", "profile7.mp4")) {
            val theirs = read(name, readers(shows7 = true))
            val was = theirs.video().formats.single()
            assertEquals(name, MimeTypes.VIDEO_DOLBY_VISION to "dvhe.07.06", was.sampleMimeType to was.codecs)
            assertFalse(VeraDolbyVision.isPlainPicture(was))

            val ours = read(name, readers(shows7 = false))
            val plain = ours.video().formats.single()
            assertEquals(name, MimeTypes.VIDEO_H265, plain.sampleMimeType)
            // (Main 10, level 1: what the file's own SPS says, for decoders to be chosen by)
            assertTrue("$name ${plain.codecs}", plain.codecs!!.startsWith("hvc1.2.4.L30."))
            assertTrue(VeraDolbyVision.isPlainPicture(plain))
            assertEquals(name, C.COLOR_TRANSFER_ST2084 to C.COLOR_SPACE_BT2020, plain.colorInfo!!.colorTransfer to plain.colorInfo!!.colorSpace)
            assertEquals("all else as it was", was, plain.buildUpon().setSampleMimeType(was.sampleMimeType).setCodecs(was.codecs).setCustomData(null).build())

            // every picture, and the other tracks
            assertEquals(name, 12, ours.video().samples.size)
            assertEquals(name, theirs.map { listOf(it.type, it.samples, it.bytes) }, ours.map { listOf(it.type, it.samples, it.bytes) })
            assertEquals(name, theirs.filter { it !== theirs.video() }.map { it.formats }, ours.filter { it !== ours.video() }.map { it.formats })
        }
    }

    @Test
    fun `an MKV's fonts and subtitles come along`() {
        val fonts = ArrayList<String>()
        val tracks = read("profile7.mkv", readers(shows7 = false, fonts))
        assertEquals(listOf("drawn.ttf"), fonts)
        assertEquals(MimeTypes.VIDEO_H265, tracks.video().formats.single().sampleMimeType)
        assertEquals(MimeTypes.APPLICATION_SUBRIP, tracks.single { it.type == C.TRACK_TYPE_TEXT }.formats.single().sampleMimeType)
    }

    @Test
    fun `the other profiles stay Media3's`() {
        for ((name, codecs) in listOf("profile5.mkv" to "dvhe.05.06", "profile8.mkv" to "dvhe.08.06")) {
            val format = read(name, readers(shows7 = false)).video().formats.single()
            assertEquals(MimeTypes.VIDEO_DOLBY_VISION to codecs, format.sampleMimeType to format.codecs)
        }
    }

    private val p7 by lazy { read("profile7.mkv", readers(shows7 = true)).video().formats.single() }

    @Test
    fun `both ways to write Profile 7 count`() {
        for (codecs in listOf("dvhe.07.06", "dvh1.07.06")) {
            val plain = VeraDolbyVision.orPlain(p7.buildUpon().setCodecs(codecs).build()) { false }
            assertEquals(codecs, MimeTypes.VIDEO_H265, plain.sampleMimeType)
        }
    }

    @Test
    fun `what isn't an HDR10 picture, or can't be told, is left alone`() {
        fun left(format: Format) = assertSame(format, VeraDolbyVision.orPlain(format) { error("not asked") })
        for (codecs in listOf("dvhe.04.06", "dvhe.05.06", "dvhe.08.06", "dvav.09.02", "dav1.10.06", null)) left(p7.buildUpon().setCodecs(codecs).build())
        for (transfer in listOf(C.COLOR_TRANSFER_ST2084, Format.NO_VALUE)) {
            left(p7.buildUpon().setColorInfo(ColorInfo.Builder().setColorRange(C.COLOR_RANGE_FULL).setColorTransfer(transfer).build()).build())
        }
        // (without the picture's own profile every decoder would do)
        left(p7.buildUpon().setInitializationData(emptyList()).build())
        left(p7.buildUpon().setSampleMimeType(MimeTypes.VIDEO_H265).build())
        // (an MKV that doesn't say its colours still has the picture)
        assertEquals(MimeTypes.VIDEO_H265, VeraDolbyVision.orPlain(p7.buildUpon().setColorInfo(null).build()) { false }.sampleMimeType)
    }

    @Test
    fun `an MP4 with the two pictures apart keeps its second one for Dolby Vision`() {
        val given = ArrayList<Track>()
        val reader = object : Extractor {
            override fun sniff(input: androidx.media3.extractor.ExtractorInput) = true
            override fun init(output: ExtractorOutput) {
                output.track(0, C.TRACK_TYPE_VIDEO).format(p7.buildUpon().setSampleMimeType(MimeTypes.VIDEO_H265).setCodecs("hvc1.2.4.L153.B0").build())
                output.track(1, C.TRACK_TYPE_VIDEO).format(p7)
            }
            override fun read(input: androidx.media3.extractor.ExtractorInput, seekPosition: PositionHolder) = Extractor.RESULT_END_OF_INPUT
            override fun seek(position: Long, timeUs: Long) {}
            override fun release() {}
        }
        VeraDolbyVisionTap(reader) { false }.init(object : ExtractorOutput {
            override fun track(id: Int, type: Int): TrackOutput = Track(type).also { given += it }
            override fun endTracks() {}
            override fun seekMap(seekMap: SeekMap) {}
        })
        assertEquals(listOf(MimeTypes.VIDEO_H265, MimeTypes.VIDEO_DOLBY_VISION), given.map { it.formats.single().sampleMimeType })
    }

    /** PickerSpec.lean's leftAsDv: no_p7_decoder_falls_back, p7_decoder_kept */
    @Test
    fun `a Profile 7 decoder is given up only for a display known to show no Dolby Vision`() {
        for (display in listOf(true, false, null)) for (hevc in listOf(true, false)) {
            fun left(decodes: Boolean?) = VeraDolbyVision.leftAsDv(decodes, { display }, { hevc })
            assertFalse(left(false))
            assertTrue("a device that doesn't tell plays it as before", left(null))
            assertEquals("$display $hevc", !(display == false && hevc), left(true))
        }
    }

    @Test
    fun `the picker is told the profiles, or nothing when the device doesn't tell`() {
        fun report(vararg decoders: List<Int>) = VeraDolbyVision.report(VeraDolbyVision.told(decoders.toList()))
        val p5 = CodecProfileLevel.DolbyVisionProfileDvheStn
        val p7 = CodecProfileLevel.DolbyVisionProfileDvheDtb
        val p8 = CodecProfileLevel.DolbyVisionProfileDvheSt
        assertEquals("no Dolby Vision at all", mapOf("dv5" to false, "dv7" to false, "dv8" to false), report())
        assertEquals(mapOf("dv5" to true, "dv7" to false, "dv8" to true), report(listOf(p5, p5), listOf(p8), emptyList()))
        assertEquals(mapOf("dv5" to false, "dv7" to true, "dv8" to false), report(listOf(p7)))
        assertEquals("a decoder that names none", emptyMap<String, Boolean>(), report(emptyList()))
        assertEquals(emptyMap<String, Boolean>(), VeraDolbyVision.report(null))
        assertNotNull(VeraDolbyVision.told(emptyList()))
    }
}
