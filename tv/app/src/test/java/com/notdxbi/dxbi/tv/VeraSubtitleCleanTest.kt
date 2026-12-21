package com.notdxbi.dxbi.tv

import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.playback.VeraSubtitleClean
import com.notdxbi.dxbi.tv.playback.VeraSubtitles

class VeraSubtitleCleanTest {

    @Test
    fun stripAssDrawingsRemovesVectorSpansAndPreservesDialogue() {
        assertEquals(
            "Dialogue: 0,0:00:01.00,0:00:05.00,Sign,,0,0,0,,{\\an7\\pos(0,0)}",
            VeraSubtitleClean.stripAssDrawings(
                "Dialogue: 0,0:00:01.00,0:00:05.00,Sign,,0,0,0,,{\\an7\\pos(0,0)\\p1}m 0 0 l 420 0 420 50 0 50",
            ),
        )
        assertEquals(
            "Hello world",
            VeraSubtitleClean.stripAssDrawings("{\\p1}m 0 0 l 100 0 100 100{\\p0}Hello world"),
        )
        assertEquals(
            "Hello {\\i1}world",
            VeraSubtitleClean.stripAssDrawings("Hello {\\p2}m 0 0 b 1 2 3 4 5 6{\\p0\\i1}world"),
        )
        assertEquals(
            "{\\pos(320,240)\\pbo10}Line with 123 456 numbers",
            VeraSubtitleClean.stripAssDrawings("{\\pos(320,240)\\pbo10}Line with 123 456 numbers"),
        )
    }

    @Test
    fun matroskaDialoguePreservesPositionAroundDrawing() {
        val packet = "15,0,Default,,0,0,0,,{\\pos(320,240)\\p1}m 0 0 l 10 10{\\p0}Hello"
        assertEquals(
            "15,0,Default,,0,0,0,,{\\pos(320,240)}Hello",
            VeraSubtitleClean.stripAssDrawings(packet),
        )
        assertEquals(
            "First\n\nLast",
            VeraSubtitleClean.cleanCueText("n 0 0 l 10 10\nFirst\n\nLast"),
        )
    }

    @Test
    fun stripAssDrawingsResetsDrawingModeAtNewline() {
        val input = "Dialogue: 0,0:00:01.00,0:00:02.00,Sign,,0,0,0,,{\\p1}m 0 0 l 100 0 100 100\n" +
            "Dialogue: 0,0:00:02.00,0:00:04.00,Default,,0,0,0,,Normal dialogue line"
        val expected = "Dialogue: 0,0:00:01.00,0:00:02.00,Sign,,0,0,0,,\n" +
            "Dialogue: 0,0:00:02.00,0:00:04.00,Default,,0,0,0,,Normal dialogue line"
        assertEquals(expected, VeraSubtitleClean.stripAssDrawings(input))
    }

    @Test
    fun isAssDrawingLineDetectsPathsWithoutFalsePositives() {
        assertTrue(VeraSubtitleClean.isAssDrawingLine("m 0 0 l 420 0 420 50 0 50"))
        assertTrue(VeraSubtitleClean.isAssDrawingLine("  m 12.5 -4.2 b 10 20 30 40 50 60 c "))
        assertTrue(VeraSubtitleClean.isAssDrawingLine("M 0 0 L 50 0 50 50"))
        assertTrue(VeraSubtitleClean.isAssDrawingLine("m 0 0 l 100 0 100 100 0 100 m 10 10 l 90 10 90 90 10 90"))

        assertFalse(VeraSubtitleClean.isAssDrawingLine("Call 911 right now"))
        assertFalse(VeraSubtitleClean.isAssDrawingLine("10 9 8 7 6 5 4 3 2 1"))
        assertFalse(VeraSubtitleClean.isAssDrawingLine("Room 402, floor 3"))
        assertFalse(VeraSubtitleClean.isAssDrawingLine("I'm 20 years old"))
        assertFalse(VeraSubtitleClean.isAssDrawingLine("m 1 2 3 4"))
        assertFalse(VeraSubtitleClean.isAssDrawingLine(""))
    }

    @Test
    fun cleanCueTextAndCueGroupStripDrawingLinesOnly() {
        assertNull(VeraSubtitleClean.cleanCueText("m 0 0 l 420 0 420 50 0 50"))
        assertEquals(
            "Actual subtitle line",
            VeraSubtitleClean.cleanCueText("m 0 0 l 420 0 420 50 0 50\nActual subtitle line"),
        )
        val untouched = "Chapter 12: 400 days later"
        assertSame(untouched, VeraSubtitleClean.cleanCueText(untouched))

        val group = CueGroup(
            listOf(
                Cue.Builder().setText("m 0 0 l 100 0 100 50 0 50").build(),
                Cue.Builder().setText("Real dialogue").build(),
            ),
            42_000L,
        )
        val cleaned = VeraSubtitleClean.cleanCueGroup(group)
        assertEquals(42_000L, cleaned.presentationTimeUs)
        assertEquals(1, cleaned.cues.size)
        assertEquals("Real dialogue", cleaned.cues[0].text.toString())

        val allDrawing = CueGroup(listOf(Cue.Builder().setText("m 0 0 l 10 0 10 10").build()), 99_000L)
        val cleared = VeraSubtitleClean.cleanCueGroup(allDrawing)
        assertEquals(99_000L, cleared.presentationTimeUs)
        assertTrue(cleared.cues.isEmpty())
    }

    @Test
    fun parserFactoryStripsAssDrawingsFromUtf8AndUtf16AndFiltersEmittedCues() {
        val ass =
            "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an7\\pos(10,10)\\p1}m 0 0 l 420 0 420 50 0 50\n" +
                "Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,{\\pos(320,240)}Hello from dialogue\n" +
                "Dialogue: 0,0:00:07.00,0:00:09.00,Default,,0,0,0,,{\\p1}m 0 0 l 10 10{\\p0}Mixed line"
        val expectedCleaned =
            "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an7\\pos(10,10)}\n" +
                "Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,{\\pos(320,240)}Hello from dialogue\n" +
                "Dialogue: 0,0:00:07.00,0:00:09.00,Default,,0,0,0,,Mixed line"

        val seenBytes = mutableListOf<ByteArray>()
        fun fakeFactory(behavior: Int, emit: List<CuesWithTiming>) = object : SubtitleParser.Factory {
            override fun supportsFormat(format: Format) = true
            override fun getCueReplacementBehavior(format: Format) = behavior
            override fun create(format: Format) = object : SubtitleParser {
                override fun getCueReplacementBehavior() = behavior
                override fun parse(
                    data: ByteArray,
                    offset: Int,
                    length: Int,
                    outputOptions: SubtitleParser.OutputOptions,
                    output: androidx.media3.common.util.Consumer<CuesWithTiming>,
                ) {
                    seenBytes += data.copyOfRange(offset, offset + length)
                    emit.forEach { output.accept(it) }
                }
            }
        }

        val ssaFormat = Format.Builder().setSampleMimeType(MimeTypes.TEXT_SSA).build()
        val mergeEvents = listOf(
            CuesWithTiming(listOf(Cue.Builder().setText("m 0 0 l 420 0 420 50 0 50").build()), 1_000L, 2_000L),
            CuesWithTiming(listOf(Cue.Builder().setText("Hello from dialogue").build()), 4_000L, 2_000L),
            CuesWithTiming(emptyList(), 6_000L, 0L),
        )
        val mergeFactory = VeraSubtitleClean.parserFactory(
            fakeFactory(Format.CUE_REPLACEMENT_BEHAVIOR_MERGE, mergeEvents),
        )

        // UTF-8 with non-zero offset slice
        val utf8Raw = ("PREFIX" + ass + "SUFFIX").toByteArray(Charsets.UTF_8)
        val utf8Out = mutableListOf<CuesWithTiming>()
        mergeFactory.create(ssaFormat).parse(utf8Raw, 6, ass.toByteArray(Charsets.UTF_8).size, SubtitleParser.OutputOptions.allCues()) { utf8Out += it }
        assertEquals(expectedCleaned, String(seenBytes.removeAt(0), Charsets.UTF_8))
        assertEquals(2, utf8Out.size)
        assertEquals("Hello from dialogue", utf8Out[0].cues[0].text.toString())
        assertTrue(utf8Out[1].cues.isEmpty())

        // UTF-16LE with BOM
        val utf16WithBom = byteArrayOf(0xFF.toByte(), 0xFE.toByte()) + ass.toByteArray(Charsets.UTF_16LE)
        mergeFactory.create(ssaFormat).parse(utf16WithBom, 0, utf16WithBom.size, SubtitleParser.OutputOptions.allCues()) {}
        val gotUtf16 = seenBytes.removeAt(0)
        assertEquals(0xFF.toByte(), gotUtf16[0])
        assertEquals(0xFE.toByte(), gotUtf16[1])
        assertEquals(expectedCleaned, String(gotUtf16, 2, gotUtf16.size - 2, Charsets.UTF_16LE))

        // REPLACE mode: pure-drawing cue emits empty CuesWithTiming to clear previous subtitle
        val replaceFactory = VeraSubtitleClean.parserFactory(
            fakeFactory(
                Format.CUE_REPLACEMENT_BEHAVIOR_REPLACE,
                listOf(CuesWithTiming(listOf(Cue.Builder().setText("m 0 0 l 10 0 10 10").build()), 5_000L, 1_000L)),
            ),
        )
        val replaceOut = mutableListOf<CuesWithTiming>()
        replaceFactory.create(Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_SUBRIP).build())
            .parse(ByteArray(0), 0, 0, SubtitleParser.OutputOptions.allCues()) { replaceOut += it }
        assertEquals(1, replaceOut.size)
        assertTrue(replaceOut[0].cues.isEmpty())
    }

    @Test
    fun subtitleLiftPxOnlyLiftsWhenControlsOverlapVideo() {
        // Portrait 1080x2400 with 16:9 Fit video at y=896..1504: 896px below video > 270px bar -> 0 lift
        assertEquals(0f, VeraSubtitles.liftPx(2400, 1504, 270f), 0.01f)
        // Portrait Fill/Zoom: video reaches bottom -> full 270px lift
        assertEquals(-270f, VeraSubtitles.liftPx(2400, 2400, 270f), 0.01f)
        // Landscape 2400x1080 16:9 Fit -> full 270px lift
        assertEquals(-270f, VeraSubtitles.liftPx(1080, 1080, 270f), 0.01f)
        // Landscape 2.39:1 letterboxed (90px below video) -> lifts only 180px
        assertEquals(-180f, VeraSubtitles.liftPx(1080, 990, 270f), 0.01f)
        // Unlaid-out view -> 0 lift
        assertEquals(0f, VeraSubtitles.liftPx(2400, 0, 270f), 0.01f)
    }
}
