package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.text.Cue
import androidx.media3.common.util.Consumer
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser
import com.notdxbi.dxbi.tv.playback.VeraSignLines
import com.notdxbi.dxbi.tv.playback.VeraSoundListener
import com.notdxbi.dxbi.tv.playback.VeraSoundTap
import com.notdxbi.dxbi.tv.playback.VeraSubtitleFile
import com.notdxbi.dxbi.tv.playback.VeraSubtitleLead
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** A subtitle file shown next to the video, and the sound that says when */
class VeraSubtitleLeadTest {
    private fun line(from: Long, to: Long, text: String) = CuesWithTiming(listOf(Cue.Builder().setText(text).build()), from, if (to < 0) C.TIME_UNSET else to - from)

    private fun VeraSubtitleFile.words(at: Long) = at(at).lines.map { it.cues.single().text.toString() }

    /** Whatever is asked, what shows is what a look at every line says, and it stays so just as long as told */
    private fun check(file: VeraSubtitleFile, lines: List<CuesWithTiming>, shows: (CuesWithTiming, Long) -> Boolean) {
        for (at in -2L..60L) {
            val now = file.at(at)
            fun by(t: Long) = lines.filter { shows(it, t) }.map { it.cues.single().text.toString() }.toSet()
            assertEquals("at $at", by(at), now.lines.map { it.cues.single().text.toString() }.toSet())
            for (t in maxOf(-2, now.fromUs)..minOf(60, now.untilUs - 1)) assertEquals("$at says the same at $t", by(at), by(t))
            assertEquals(true, at >= now.fromUs && at < now.untilUs)
        }
    }

    @Test
    fun linesThatOverlapAllShow() {
        val lines = listOf(line(10, 20, "b"), line(5, 50, "a"), line(15, 18, "c"), line(20, 25, "d"), line(52, 55, "e"), line(52, 54, "f"))
        val file = VeraSubtitleFile(lines, replaces = false)
        check(file, lines) { l, t -> t >= l.startTimeUs && t < l.endTimeUs }
        assertEquals(listOf("a", "b", "c"), file.words(16))
        assertEquals(listOf("e", "f"), file.words(53))
    }

    @Test
    fun orEachEndsTheOneBefore() {
        val lines = listOf(line(5, -1, "a"), line(10, 20, "b"), line(15, -1, "c"), line(30, 40, "d"))
        val until = mapOf("a" to 10L, "b" to 15L, "c" to 30L, "d" to 40L)
        check(VeraSubtitleFile(lines, replaces = true), lines) { l, t -> t >= l.startTimeUs && t < until.getValue(l.cues.single().text.toString()) }
    }

    @Test
    fun anEmptyFileShowsNothing() {
        assertEquals(emptyList<String>(), VeraSubtitleFile(emptyList(), false).words(5))
    }

    @Test
    fun whatsSaidIsKnownWithItsTimes() {
        // (a stand-in for Media3's own reader, which needs Android)
        val parsers = object : SubtitleParser.Factory {
            override fun supportsFormat(format: Format) = format.sampleMimeType == MimeTypes.APPLICATION_SUBRIP
            override fun getCueReplacementBehavior(format: Format) = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun create(format: Format) = object : SubtitleParser {
                override fun parse(data: ByteArray, offset: Int, length: Int, options: SubtitleParser.OutputOptions, output: Consumer<CuesWithTiming>) {
                    if (length == 0) throw IllegalArgumentException()
                    for ((i, text) in String(data, offset, length).split("\n").withIndex()) output.accept(line(i * 1_000_000L, i * 1_000_000L + 500_000, text))
                }
                override fun reset() = Unit
                override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            }
        }
        fun read(text: String, mime: String = MimeTypes.APPLICATION_SUBRIP) = VeraSubtitleFile.parse(text.toByteArray(), Format.Builder().setSampleMimeType(mime).build(), parsers)
        val file = read("Hello\n" + VeraSignLines.behind("there", "file"))
        assertEquals(listOf(Triple(0.0, 0.5, "Hello"), Triple(1.0, 1.5, "there")), file.spoken())
        assertEquals(true, file.signs != null)
        // Media3 cuts a line of an ASS file where a sign comes or goes
        fun part(from: Long, to: Long, vararg words: String) =
            CuesWithTiming(words.map { Cue.Builder().setText(it).build() }, from, to - from)
        val cut = VeraSubtitleFile(listOf(part(0, 400_000, "Hello"), part(400_000, 900_000, "Hello", "Hi"), part(900_000, 1_000_000, "Hi"), part(2_000_000, 3_000_000, "Hello")), false)
        assertEquals(listOf(Triple(0.0, 0.9, "Hello"), Triple(0.4, 1.0, "Hi"), Triple(2.0, 3.0, "Hello")), cut.spoken())
        assertEquals(null, read("Hello").signs)
        // a file that's broken, or something else
        assertThrows(java.io.IOException::class.java) { read("") }
        assertThrows(java.io.IOException::class.java) { read("a", "application/zip") }
    }

    @Test
    fun aMomentOfTheVideoIsAPlaceInTheFile() {
        val file = VeraSubtitleFile(emptyList(), false)
        assertEquals(12_500_000, VeraSubtitleLead("t", "f", file, 1.0, 2.5).at(10_000_000))
        assertEquals(26_000_000, VeraSubtitleLead("t", "f", file, 1.04, -5.0).at(30_000_000))
    }

    // ---- The sound

    private class Out : TrackOutput {
        val bytes = java.io.ByteArrayOutputStream()
        val ends = ArrayList<List<Long>>()
        override fun format(format: Format) = Unit
        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
            val part = ByteArray(length)
            return input.read(part, 0, length).also { if (it > 0) bytes.write(part, 0, it) }
        }
        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
            bytes.write(data.data, data.position, length)
            data.skipBytes(length)
        }
        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) { ends += listOf(timeUs, size.toLong(), offset.toLong()) }
    }

    @Test
    fun soundIsHeardAndStillGetsToThePlayer() {
        var on = true
        val heard = ArrayList<Pair<Long, String>>()
        val out = Out()
        val tap = VeraSoundTap.Tap(out, object : VeraSoundListener {
            override fun wants(id: String) = on && id == "2"
            override fun sound(id: String, format: Format, timeUs: Long, data: ByteArray) { heard += timeUs to String(data) }
            override fun jumped() = Unit
        })
        tap.format(Format.Builder().setId("2").setSampleMimeType(MimeTypes.AUDIO_AAC).build())
        val source = "aabbbcccc".byteInputStream()
        val input = DataReader { buffer, offset, length -> source.read(buffer, offset, minOf(length, 2)).let { if (it < 0) C.RESULT_END_OF_INPUT else it } }
        fun write(count: Int) { var left = count; while (left > 0) left -= tap.sampleData(input, left, false) }
        write(2)
        tap.sampleMetadata(10, C.BUFFER_FLAG_KEY_FRAME, 2, 0, null)
        // (three of the next, and one of the one after it already)
        write(4)
        tap.sampleMetadata(20, C.BUFFER_FLAG_KEY_FRAME, 3, 1, null)
        write(3)
        tap.sampleMetadata(30, C.BUFFER_FLAG_KEY_FRAME, 4, 0, null)
        assertEquals(C.RESULT_END_OF_INPUT, tap.sampleData(input, 5, true))
        assertThrows(java.io.EOFException::class.java) { tap.sampleData(input, 5, false) }
        val more = ParsableByteArray("ddee".toByteArray())
        tap.sampleData(more, 2)
        tap.sampleMetadata(40, C.BUFFER_FLAG_KEY_FRAME, 2, 0, null)
        // turned off: the player goes on
        on = false
        tap.sampleData(more, 2)
        tap.sampleMetadata(50, C.BUFFER_FLAG_KEY_FRAME, 2, 0, null)
        assertEquals(listOf(10L to "aa", 20L to "bbb", 30L to "cccc", 40L to "dd"), heard)
        assertEquals("aabbbccccddee", out.bytes.toString())
        assertEquals(listOf(10L, 20L, 30L, 40L, 50L), out.ends.map { it[0] })
    }
}
