package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.text.Cue
import androidx.media3.common.util.Consumer
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser
import com.notdxbi.dxbi.tv.playback.CastCue
import com.notdxbi.dxbi.tv.playback.CastCuePlacement
import com.notdxbi.dxbi.tv.playback.CastSubtitleConverter
import com.notdxbi.dxbi.tv.playback.CastSubtitleResult
import com.notdxbi.dxbi.tv.playback.CastTextSpan
import com.notdxbi.dxbi.tv.playback.CastTextStyle
import com.notdxbi.dxbi.tv.playback.CastVtt
import com.notdxbi.dxbi.tv.playback.VeraSubtitleClean
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.charset.Charset

class CastSubtitleConverterTest {

    // Real small samples of all four subtitle formats
    private val sampleSrt = """
        1
        00:00:01,000 --> 00:00:03,500
        <i>Hello</i> from <b>SRT</b>!

        2
        00:00:02,500 --> 00:00:05,000
        Overlapping line & <escaped> --> safe
    """.trimIndent()

    private val sampleAss = """
        [Script Info]
        Title: Cast Test
        ScriptType: v4.00+
        PlayResX: 1280
        PlayResY: 720

        [V4+ Styles]
        Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
        Style: Default,Arial,40,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,20,20,20,1
        Style: Sign,Arial,36,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,8,20,20,20,1

        [Events]
        Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
        Dialogue: 0,0:00:01.00,0:00:05.00,Sign,,0,0,0,,{\an8\pos(640,40)\p1}m 0 0 l 420 0 420 50 0 50
        Dialogue: 0,0:00:01.00,0:00:05.00,Sign,,0,0,0,,{\an8\pos(640,40)}TOKYO STATION
        Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,We're finally here.
        Dialogue: 0,0:00:03.00,0:00:05.00,Default,,0,0,0,,{\p1}m 0 0 l 100 0 100 100{\p0}Let's go inside.
    """.trimIndent()

    private val sampleTtml = """
        <?xml version="1.0" encoding="UTF-8"?>
        <tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling">
          <head>
            <styling>
              <style xml:id="italic" tts:fontStyle="italic"/>
            </styling>
            <layout>
              <region xml:id="top" tts:origin="10% 5%" tts:extent="80% 15%"/>
              <region xml:id="bottom" tts:origin="10% 80%" tts:extent="80% 15%"/>
            </layout>
          </head>
          <body>
            <div>
              <p begin="00:00:01.000" end="00:00:03.500" region="top">Chapter 1</p>
              <p begin="00:00:02.000" end="00:00:04.500" region="bottom" style="italic">Hello from TTML</p>
            </div>
          </body>
        </tt>
    """.trimIndent()

    private val sampleVtt = """
        WEBVTT

        00:00:01.000 --> 00:00:03.500 line:5%
        <i>Top note</i>

        00:00:02.000 --> 00:00:05.000
        Normal <b>WebVTT</b> cue
    """.trimIndent()

    private data class RecordedCall(val mime: String?, val bytes: ByteArray)

    private fun recordingDelegate(
        recorded: MutableList<RecordedCall>,
        emit: List<CuesWithTiming> = emptyList(),
        behavior: Int = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE,
    ): SubtitleParser.Factory = object : SubtitleParser.Factory {
        override fun supportsFormat(format: Format): Boolean = format.sampleMimeType != VeraSubtitleClean.MIME_AUTO
        override fun getCueReplacementBehavior(format: Format): Int = behavior
        override fun create(format: Format): SubtitleParser = object : SubtitleParser {
            override fun getCueReplacementBehavior(): Int = behavior
            override fun parse(
                data: ByteArray,
                offset: Int,
                length: Int,
                outputOptions: SubtitleParser.OutputOptions,
                output: Consumer<CuesWithTiming>,
            ) {
                recorded += RecordedCall(format.sampleMimeType, data.copyOfRange(offset, offset + length))
                for (cwt in emit) output.accept(cwt)
            }
        }
    }

    private fun fixtureBytes(name: String): ByteArray {
        val dir = System.getProperty("vera.fixturesDir") ?: "../../vera/test/fixtures"
        val file = File(dir, "subtitles/$name")
        assertTrue("Missing subtitle fixture: ${file.absolutePath}", file.isFile)
        return file.readBytes()
    }

    @Test
    fun detectsFormatFromContentForExtensionlessAndWronglyLabelledFiles() {
        val srtBytes = sampleSrt.toByteArray(Charsets.UTF_8)
        val assBytes = sampleAss.toByteArray(Charsets.UTF_8)
        val ttmlBytes = sampleTtml.toByteArray(Charsets.UTF_8)
        val vttBytes = sampleVtt.toByteArray(Charsets.UTF_8)

        assertEquals(MimeTypes.APPLICATION_SUBRIP, CastSubtitleConverter.detectMimeType(srtBytes, urlHint = "https://addon.example/sub/1"))
        assertEquals(MimeTypes.TEXT_SSA, CastSubtitleConverter.detectMimeType(assBytes, urlHint = "https://addon.example/sub/2"))
        assertEquals(MimeTypes.APPLICATION_TTML, CastSubtitleConverter.detectMimeType(ttmlBytes, urlHint = "https://addon.example/sub/3"))
        assertEquals(MimeTypes.TEXT_VTT, CastSubtitleConverter.detectMimeType(vttBytes, urlHint = "https://addon.example/sub/4"))

        // Wrongly labelled URLs and MIME headers: content always wins
        assertEquals(
            MimeTypes.TEXT_SSA,
            CastSubtitleConverter.detectMimeType(assBytes, mimeHint = "application/x-subrip", urlHint = "https://cdn.example/movie.srt"),
        )
        assertEquals(
            MimeTypes.TEXT_VTT,
            CastSubtitleConverter.detectMimeType(vttBytes, mimeHint = "application/x-subrip", urlHint = "https://cdn.example/movie.srt"),
        )
        assertEquals(
            MimeTypes.APPLICATION_SUBRIP,
            CastSubtitleConverter.detectMimeType(srtBytes, mimeHint = "text/vtt; charset=utf-8", urlHint = "https://cdn.example/movie.vtt"),
        )
        assertEquals(
            MimeTypes.APPLICATION_TTML,
            CastSubtitleConverter.detectMimeType(ttmlBytes, mimeHint = "text/x-ssa", urlHint = "https://cdn.example/movie.ass"),
        )

        val prefixedTtml = "<?xml version=\"1.0\"?>\n<!-- header -->\n<tt:tt xmlns:tt=\"http://www.w3.org/ns/ttml\"/>".toByteArray(Charsets.UTF_8)
        assertEquals(MimeTypes.APPLICATION_TTML, CastSubtitleConverter.detectMimeType(prefixedTtml))

        val longSrt = "1\n100:00:01,000 --> 100:00:03,000\nStill going\n".toByteArray(Charsets.UTF_8)
        assertEquals(MimeTypes.APPLICATION_SUBRIP, CastSubtitleConverter.detectMimeType(longSrt))

        // HTML with <tt> tag is NOT misidentified as TTML even if labelled .ttml
        val htmlWithTt = "<!DOCTYPE html><html><body><tt>404 Not Found</tt></body></html>".toByteArray(Charsets.UTF_8)
        assertNull(CastSubtitleConverter.detectMimeType(htmlWithTt, mimeHint = "application/ttml+xml", urlHint = "https://cdn.example/sub.ttml"))
    }

    @Test
    fun handlesEncodingsViaVeraSubtitleCleanAndStripsAssDrawingsBeforeParser() {
        val recorded = mutableListOf<RecordedCall>()

        val vttBomBytes = byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + ("\n\n" + sampleVtt).toByteArray(Charsets.UTF_8)
        val vttRes = CastSubtitleConverter.parseWithDelegate(
            bytes = vttBomBytes,
            urlHint = "https://cdn.example/wrong.srt",
            delegate = recordingDelegate(
                recorded,
                emit = listOf(CuesWithTiming(listOf(Cue.Builder().setText("Normal WebVTT cue").build()), 2_000_000L, 3_000_000L)),
            ),
        ) as CastSubtitleResult.Parsed
        assertNull(vttRes.error)
        assertEquals(MimeTypes.TEXT_VTT, vttRes.mimeType)
        assertEquals(MimeTypes.TEXT_VTT, recorded.last().mime)
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).startsWith("WEBVTT"))

        val assRes = CastSubtitleConverter.parseWithDelegate(
            bytes = sampleAss.toByteArray(Charsets.UTF_8),
            urlHint = "https://cdn.example/wrong.srt",
            delegate = recordingDelegate(
                recorded,
                emit = listOf(
                    CuesWithTiming(
                        listOf(
                            Cue.Builder().setText("m 0 0 l 420 0 420 50 0 50").build(),
                            Cue.Builder().setText("TOKYO STATION").setLine(0.05f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_START).build(),
                            Cue.Builder().setText("We're finally here.").setLine(0.95f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_END).build(),
                        ),
                        1_000_000L,
                        2_000_000L,
                    ),
                ),
            ),
        ) as CastSubtitleResult.Parsed
        assertNull(assRes.error)
        val assCleanedInput = String(recorded.last().bytes, Charsets.UTF_8)
        assertEquals(MimeTypes.TEXT_SSA, recorded.last().mime)
        assertFalse(assCleanedInput.contains("m 0 0 l 420 0 420 50 0 50"))
        assertFalse(assCleanedInput.contains("m 0 0 l 100 0 100 100"))
        assertTrue(assCleanedInput.contains("TOKYO STATION"))
        assertTrue(assCleanedInput.contains("Let's go inside."))
        assertEquals(2, assRes.cues.size)
        assertEquals(CastCuePlacement.TOP, assRes.cues[0].placement)
        assertEquals(CastCuePlacement.BOTTOM, assRes.cues[1].placement)

        val utf16BeBom = byteArrayOf(0xFE.toByte(), 0xFF.toByte()) + sampleSrt.toByteArray(Charsets.UTF_16BE)
        val utf16BeNoBom = sampleSrt.toByteArray(Charsets.UTF_16BE)
        for (bytes in listOf(
            fixtureBytes("sample_srt_utf8_bom"),
            fixtureBytes("sample_srt_utf16le_bom"),
            fixtureBytes("sample_srt_utf16le_nobom"),
            utf16BeBom,
            utf16BeNoBom,
            fixtureBytes("sample_srt_win1252"),
            fixtureBytes("sample_srt_win1251"),
        )) {
            CastSubtitleConverter.parseWithDelegate(bytes, delegate = recordingDelegate(recorded))
            assertEquals(MimeTypes.APPLICATION_SUBRIP, recorded.last().mime)
            assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("-->"))
        }

        CastSubtitleConverter.parseWithDelegate(fixtureBytes("sample_srt_win1251"), delegate = recordingDelegate(recorded))
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Привет, мир!"))

        CastSubtitleConverter.parseWithDelegate(fixtureBytes("sample_srt_win1252"), delegate = recordingDelegate(recorded))
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Café crème, déjà vu"))

        val polishSrt = "1\n00:00:01,000 --> 00:00:03,000\nZażółć gęślą jaźń\n".toByteArray(Charset.forName("windows-1250"))
        CastSubtitleConverter.parseWithDelegate(polishSrt, language = "pl", delegate = recordingDelegate(recorded))
        assertEquals(MimeTypes.APPLICATION_SUBRIP, recorded.last().mime)
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Zażółć gęślą jaźń"))

        val sjisTtml = """<?xml version="1.0" encoding="Shift_JIS"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1s" end="3s">こんにちは</p></div></body></tt>"""
            .toByteArray(Charset.forName("Shift_JIS"))
        CastSubtitleConverter.parseWithDelegate(sjisTtml, delegate = recordingDelegate(recorded))
        assertEquals(MimeTypes.APPLICATION_TTML, recorded.last().mime)
        val decodedSjis = String(recorded.last().bytes, Charsets.UTF_8)
        assertTrue(decodedSjis.contains("""encoding="UTF-8""""))
        assertTrue(decodedSjis.contains("こんにちは"))

        val utf16Ass = byteArrayOf(0xFF.toByte(), 0xFE.toByte()) + sampleAss.toByteArray(Charsets.UTF_16LE)
        CastSubtitleConverter.parseWithDelegate(utf16Ass, delegate = recordingDelegate(recorded))
        assertEquals(MimeTypes.TEXT_SSA, recorded.last().mime)
        val assOutBytes = recorded.last().bytes
        assertEquals(0xFF.toByte(), assOutBytes[0])
        assertEquals(0xFE.toByte(), assOutBytes[1])
        val assOutText = String(assOutBytes, 2, assOutBytes.size - 2, Charsets.UTF_16LE)
        assertFalse(assOutText.contains("m 0 0 l 420 0 420 50 0 50"))
        assertTrue(assOutText.contains("TOKYO STATION"))
    }

    @Test
    fun rendersValidWebVttForAllFourFormatSamplesFromCues() {
        val srtVtt = CastVtt.render(
            listOf(
                CastCue(
                    startMs = 1_000L,
                    endMs = 3_500L,
                    text = "Hello from SRT!",
                    spans = listOf(CastTextSpan(0, 5, CastTextStyle.ITALIC), CastTextSpan(11, 14, CastTextStyle.BOLD)),
                ),
                CastCue(startMs = 2_500L, endMs = 5_000L, text = "Overlapping line & <escaped> --> safe"),
            ),
            offsetMs = 500L,
            verticalOffsetPercent = 5,
        )
        CastVttTest.assertValidWebVtt(srtVtt)
        assertEquals(
            "WEBVTT\n\n" +
                "00:00:01.500 --> 00:00:04.000 line:95%,end\n" +
                "<i>Hello</i> from <b>SRT</b>!\n\n" +
                "00:00:03.000 --> 00:00:05.500 line:95%,end\n" +
                "Overlapping line &amp; &lt;escaped&gt; --&gt; safe\n",
            srtVtt,
        )

        val assVtt = CastVtt.render(
            listOf(
                CastCue(
                    startMs = 1_000L,
                    endMs = 5_000L,
                    text = "TOKYO STATION",
                    spans = listOf(CastTextSpan(0, 13, CastTextStyle.BOLD)),
                    placement = CastCuePlacement.TOP,
                ),
                CastCue(startMs = 1_000L, endMs = 3_000L, text = "We're finally here.", placement = CastCuePlacement.BOTTOM),
                CastCue(startMs = 3_000L, endMs = 5_000L, text = "Let's go inside.", placement = CastCuePlacement.BOTTOM),
            ),
            offsetMs = 500L,
            verticalOffsetPercent = 5,
        )
        CastVttTest.assertValidWebVtt(assVtt)
        assertEquals(
            "WEBVTT\n\n" +
                "00:00:01.500 --> 00:00:05.500 line:5%\n" +
                "<b>TOKYO STATION</b>\n\n" +
                "00:00:01.500 --> 00:00:03.500 line:95%,end\n" +
                "We're finally here.\n\n" +
                "00:00:03.500 --> 00:00:05.500 line:95%,end\n" +
                "Let's go inside.\n",
            assVtt,
        )

        val ttmlVtt = CastVtt.render(
            listOf(
                CastCue(startMs = 1_000L, endMs = 3_500L, text = "Chapter 1", placement = CastCuePlacement.TOP),
                CastCue(
                    startMs = 2_000L,
                    endMs = 4_500L,
                    text = "Hello from TTML",
                    spans = listOf(CastTextSpan(0, 15, CastTextStyle.ITALIC)),
                    placement = CastCuePlacement.BOTTOM,
                ),
            ),
            offsetMs = 500L,
            verticalOffsetPercent = 5,
        )
        CastVttTest.assertValidWebVtt(ttmlVtt)
        assertEquals(
            "WEBVTT\n\n" +
                "00:00:01.500 --> 00:00:04.000 line:5%\n" +
                "Chapter 1\n\n" +
                "00:00:02.500 --> 00:00:05.000 line:95%,end\n" +
                "<i>Hello from TTML</i>\n",
            ttmlVtt,
        )

        val vttOut = CastVtt.render(
            listOf(
                CastCue(
                    startMs = 1_000L,
                    endMs = 3_500L,
                    text = "Top note",
                    spans = listOf(CastTextSpan(0, 8, CastTextStyle.ITALIC)),
                    placement = CastCuePlacement.TOP,
                ),
                CastCue(
                    startMs = 2_000L,
                    endMs = 5_000L,
                    text = "Normal WebVTT cue",
                    spans = listOf(CastTextSpan(7, 13, CastTextStyle.BOLD)),
                    placement = CastCuePlacement.BOTTOM,
                ),
            ),
            offsetMs = 500L,
            verticalOffsetPercent = 5,
        )
        CastVttTest.assertValidWebVtt(vttOut)
        assertEquals(
            "WEBVTT\n\n" +
                "00:00:01.500 --> 00:00:04.000 line:5%\n" +
                "<i>Top note</i>\n\n" +
                "00:00:02.500 --> 00:00:05.500 line:95%,end\n" +
                "Normal <b>WebVTT</b> cue\n",
            vttOut,
        )
    }

    @Test
    fun mapsMedia3CueVerticalAlignmentAndIgnoresExactXY() {
        val ssaTop = Cue.Builder().setText("Top sign").setPosition(0.15f).setPositionAnchor(Cue.ANCHOR_TYPE_START)
            .setLine(0.05f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_START).build()
        val ssaPosTop = Cue.Builder().setText("Positioned sign near top").setPosition(0.75f)
            .setLine(0.10f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_END).build()
        val ssaBottom = Cue.Builder().setText("Normal ASS dialogue").setPosition(0.5f)
            .setLine(0.95f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_END).build()

        // WebvttSubtitle sets line=-1f, LINE_TYPE_NUMBER, ANCHOR_TYPE_START on plain bottom cues
        val vttPlain = Cue.Builder().setText("Plain WebVTT").setLine(-1f, Cue.LINE_TYPE_NUMBER).setLineAnchor(Cue.ANCHOR_TYPE_START).build()
        val vttTopLineNumber = Cue.Builder().setText("Top line:0 VTT").setLine(0f, Cue.LINE_TYPE_NUMBER).setLineAnchor(Cue.ANCHOR_TYPE_START).build()
        val vttLowLineNumber = Cue.Builder().setText("Bottom line:13 VTT").setLine(13f, Cue.LINE_TYPE_NUMBER).setLineAnchor(Cue.ANCHOR_TYPE_START).build()
        val vttBottomPct = Cue.Builder().setText("Bottom line:85% VTT").setLine(0.85f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_START).build()
        val vttTopPct = Cue.Builder().setText("Top line:5% VTT").setLine(0.05f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_START).build()

        val srtPlain = Cue.Builder().setText("Plain SRT").build()
        val srtTop = Cue.Builder().setText("Top SRT").setLine(0.08f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_START).build()
        val srtBottom = Cue.Builder().setText("Bottom SRT").setLine(0.92f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_END).build()

        assertEquals(CastCuePlacement.TOP, CastSubtitleConverter.verticalPlacementOf(ssaTop))
        assertEquals(CastCuePlacement.TOP, CastSubtitleConverter.verticalPlacementOf(ssaPosTop))
        assertEquals(CastCuePlacement.BOTTOM, CastSubtitleConverter.verticalPlacementOf(ssaBottom))
        assertEquals(CastCuePlacement.BOTTOM, CastSubtitleConverter.verticalPlacementOf(vttPlain))
        assertEquals(CastCuePlacement.TOP, CastSubtitleConverter.verticalPlacementOf(vttTopLineNumber))
        assertEquals(CastCuePlacement.BOTTOM, CastSubtitleConverter.verticalPlacementOf(vttLowLineNumber))
        assertEquals(CastCuePlacement.BOTTOM, CastSubtitleConverter.verticalPlacementOf(vttBottomPct))
        assertEquals(CastCuePlacement.TOP, CastSubtitleConverter.verticalPlacementOf(vttTopPct))
        assertEquals(CastCuePlacement.BOTTOM, CastSubtitleConverter.verticalPlacementOf(srtPlain))
        assertEquals(CastCuePlacement.TOP, CastSubtitleConverter.verticalPlacementOf(srtTop))
        assertEquals(CastCuePlacement.BOTTOM, CastSubtitleConverter.verticalPlacementOf(srtBottom))
    }

    @Test
    fun aLineDrawnTwiceAtOnceIsShownOnce() {
        val line = Cue.Builder().setText("Border and fill").build()
        val collected = CastSubtitleConverter.collectCues(
            listOf(
                CuesWithTiming(listOf(line, line), 1_000_000L, 1_000_000L),
                CuesWithTiming(listOf(line, line), 2_000_000L, 1_000_000L),
                CuesWithTiming(listOf(line), 5_000_000L, 1_000_000L),
            ),
        )
        assertEquals(listOf(1_000L to 3_000L, 5_000L to 6_000L), collected.map { it.startMs to it.endMs })
    }

    @Test
    fun coalescesTimeSliceSplitsAndHandlesOpenEndedMedia3Cues() {
        val topSign = Cue.Builder().setText("TOKYO STATION").setLine(0.05f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_START).build()
        val dialogue1 = Cue.Builder().setText("We're finally here.").setLine(0.95f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_END).build()
        val dialogue2 = Cue.Builder().setText("Let's go inside.").setLine(0.95f, Cue.LINE_TYPE_FRACTION).setLineAnchor(Cue.ANCHOR_TYPE_END).build()
        val openMid = Cue.Builder().setText("Open ended until clear").build()
        val openLast = Cue.Builder().setText("Open ended final cue").build()

        val collected = CastSubtitleConverter.collectCues(
            listOf(
                CuesWithTiming(listOf(topSign, dialogue1), 1_000_000L, 2_000_000L),
                CuesWithTiming(listOf(topSign, dialogue2), 3_000_000L, 2_000_000L),
                CuesWithTiming(listOf(openMid), 6_000_000L, C.TIME_UNSET),
                CuesWithTiming(emptyList(), 9_000_000L, 0L),
                CuesWithTiming(listOf(openLast), 12_000_000L, C.TIME_UNSET),
            ),
        )

        assertEquals(5, collected.size)
        assertEquals("TOKYO STATION", collected[0].text)
        assertEquals(1_000L, collected[0].startMs)
        assertEquals(5_000L, collected[0].endMs)
        assertEquals(CastCuePlacement.TOP, collected[0].placement)
        assertEquals(1_000L, collected[1].startMs)
        assertEquals(3_000L, collected[1].endMs)
        assertEquals(3_000L, collected[2].startMs)
        assertEquals(5_000L, collected[2].endMs)
        assertEquals(6_000L, collected[3].startMs)
        assertEquals(9_000L, collected[3].endMs)
        assertEquals(12_000L, collected[4].startMs)
        assertEquals(12_000L + CastVtt.DEFAULT_UNKNOWN_END_DURATION_MS, collected[4].endMs)

        val vtt = CastVtt.render(collected, offsetMs = 500L, verticalOffsetPercent = 5)
        CastVttTest.assertValidWebVtt(vtt)
        assertTrue(vtt.contains("00:00:01.500 --> 00:00:05.500 line:5%\nTOKYO STATION"))
        assertTrue(vtt.contains("00:00:01.500 --> 00:00:03.500 line:95%,end\nWe're finally here."))
    }

    @Test
    fun brokenAndEmptyInputsNeverThrowAndReportParserFailuresInResult() {
        val dummyDelegate = recordingDelegate(mutableListOf())

        // Clean empty / whitespace inputs -> NoCues with error = null
        assertEquals(CastSubtitleResult.NoCues(null, error = null), CastSubtitleConverter.parse(ByteArray(0)))
        assertEquals(
            CastSubtitleResult.NoCues(MimeTypes.APPLICATION_SUBRIP, error = null),
            CastSubtitleConverter.parse(ByteArray(0), urlHint = "https://cdn.example/en.srt"),
        )
        val blankUtf8Bom = byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + "  \r\n\t  ".toByteArray(Charsets.UTF_8)
        assertEquals(
            CastSubtitleResult.NoCues(MimeTypes.TEXT_VTT, error = null),
            CastSubtitleConverter.parse(blankUtf8Bom, mimeHint = "text/vtt; charset=utf-8"),
        )

        // Unrecognized payloads -> UnknownFormat, never throws
        val pngBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D)
        for (bad in listOf(
            "<html><body>404 Not Found</body></html>".toByteArray(Charsets.UTF_8),
            """{"error":"rate limited"}""".toByteArray(Charsets.UTF_8),
            pngBytes,
            "Just a plain sentence with no subtitle timestamps.".toByteArray(Charsets.UTF_8),
            "{100}{200}MicroDVD line".toByteArray(Charsets.UTF_8),
            "<SAMI><BODY><SYNC Start=1000><P>Hi</P></SYNC></BODY></SAMI>".toByteArray(Charsets.UTF_8),
        )) {
            val res = CastSubtitleConverter.parse(bad, mimeHint = "application/x-subrip", urlHint = "https://cdn.example/sub.srt")
            assertTrue("Expected UnknownFormat, got $res", res is CastSubtitleResult.UnknownFormat)
        }

        // Valid empty files (and drawing-only ASS) -> NoCues with error = null
        val emptyVtt = CastSubtitleConverter.parseWithDelegate("WEBVTT\n\n".toByteArray(Charsets.UTF_8), delegate = dummyDelegate) as CastSubtitleResult.NoCues
        assertEquals(MimeTypes.TEXT_VTT, emptyVtt.mimeType)
        assertNull(emptyVtt.error)

        val emptyTtml = CastSubtitleConverter.parseWithDelegate("<tt xmlns=\"http://www.w3.org/ns/ttml\"><body></body></tt>".toByteArray(Charsets.UTF_8), delegate = dummyDelegate) as CastSubtitleResult.NoCues
        assertEquals(MimeTypes.APPLICATION_TTML, emptyTtml.mimeType)
        assertNull(emptyTtml.error)

        val drawingOnlyAss = sampleAss.substringBefore("Dialogue:") +
            "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\p1}m 0 0 l 100 0 100 100"
        val drawingOnlyRes = CastSubtitleConverter.parseWithDelegate(
            drawingOnlyAss.toByteArray(Charsets.UTF_8),
            delegate = recordingDelegate(
                mutableListOf(),
                emit = listOf(CuesWithTiming(listOf(Cue.Builder().setText("m 0 0 l 100 0 100 100").build()), 1_000_000L, 2_000_000L)),
            ),
        ) as CastSubtitleResult.NoCues
        assertEquals(MimeTypes.TEXT_SSA, drawingOnlyRes.mimeType)
        assertNull(drawingOnlyRes.error)

        // Parser failure before any cues -> NoCues carrying the exception (distinct from empty file)
        val xmlCrash = IllegalArgumentException("Malformed truncated XML")
        val crashingEmptyDelegate = object : SubtitleParser.Factory {
            override fun supportsFormat(format: Format) = true
            override fun getCueReplacementBehavior(format: Format) = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun create(format: Format) = object : SubtitleParser {
                override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
                override fun parse(data: ByteArray, offset: Int, length: Int, outputOptions: SubtitleParser.OutputOptions, output: Consumer<CuesWithTiming>) {
                    throw xmlCrash
                }
            }
        }
        val failedEmpty = CastSubtitleConverter.parseWithDelegate(sampleTtml.toByteArray(Charsets.UTF_8), delegate = crashingEmptyDelegate) as CastSubtitleResult.NoCues
        assertEquals(MimeTypes.APPLICATION_TTML, failedEmpty.mimeType)
        assertSame(xmlCrash, failedEmpty.error)

        // Parser failure after emitting cues (cut-off file) -> Parsed retaining partial cues AND carrying the exception
        val tailCrash = IllegalStateException("Truncated tail")
        val partialCrashDelegate = object : SubtitleParser.Factory {
            override fun supportsFormat(format: Format) = true
            override fun getCueReplacementBehavior(format: Format) = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun create(format: Format) = object : SubtitleParser {
                override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
                override fun parse(data: ByteArray, offset: Int, length: Int, outputOptions: SubtitleParser.OutputOptions, output: Consumer<CuesWithTiming>) {
                    output.accept(CuesWithTiming(listOf(Cue.Builder().setText("Survived before crash").build()), 1_000_000L, 2_000_000L))
                    throw tailCrash
                }
            }
        }
        val partialRes = CastSubtitleConverter.parseWithDelegate(sampleSrt.toByteArray(Charsets.UTF_8), delegate = partialCrashDelegate) as CastSubtitleResult.Parsed
        assertEquals(MimeTypes.APPLICATION_SUBRIP, partialRes.mimeType)
        assertEquals(1, partialRes.cues.size)
        assertEquals("Survived before crash", partialRes.cues[0].text)
        assertSame(tailCrash, partialRes.error)
    }

    @Test
    fun convertsTwoMegabytePayloadWithoutQuadraticWork() {
        class CountingCharSequence(private val s: String, private val counter: CastVttTest.ReadCounter) : CharSequence {
            override val length: Int get() = s.length
            override fun get(index: Int): Char {
                counter.reads++
                return s[index]
            }
            override fun subSequence(startIndex: Int, endIndex: Int): CharSequence = s.subSequence(startIndex, endIndex)
            override fun toString(): String {
                counter.reads += s.length
                return s
            }
        }

        fun buildSrtBytes(cueCount: Int): ByteArray = buildString(cueCount * 96) {
            for (i in 0 until cueCount) {
                append(i + 1).append('\n')
                append(CastVtt.formatTimestamp(i * 1_000L).replace('.', ','))
                append(" --> ")
                append(CastVtt.formatTimestamp((i + 1) * 1_000L).replace('.', ','))
                append("\nLine ").append(i).append(": verifying linear conversion on large subtitle files.\n\n")
            }
        }.toByteArray(Charsets.UTF_8)

        fun linearDelegate(cueCount: Int, textCounter: CastVttTest.ReadCounter): SubtitleParser.Factory = object : SubtitleParser.Factory {
            override fun supportsFormat(format: Format) = true
            override fun getCueReplacementBehavior(format: Format) = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun create(format: Format) = object : SubtitleParser {
                override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
                override fun parse(data: ByteArray, offset: Int, length: Int, outputOptions: SubtitleParser.OutputOptions, output: Consumer<CuesWithTiming>) {
                    for (i in 0 until cueCount) {
                        val text = CountingCharSequence("Line $i: verifying linear conversion on large subtitle files.", textCounter)
                        output.accept(CuesWithTiming(listOf(Cue.Builder().setText(text).build()), i * 1_000_000L, 900_000L))
                    }
                }
            }
        }

        val smallCount = 2_500
        val largeCount = 25_000
        val smallBytes = buildSrtBytes(smallCount)
        val largeBytes = buildSrtBytes(largeCount)
        assertTrue("Expected > 2 MB input file, got ${largeBytes.size} bytes", largeBytes.size > 2 * 1024 * 1024)

        val smallTextCounter = CastVttTest.ReadCounter()
        val smallParsed = CastSubtitleConverter.parseWithDelegate(smallBytes, delegate = linearDelegate(smallCount, smallTextCounter)) as CastSubtitleResult.Parsed
        val smallCountingCues = CastVttTest.CountingList(smallParsed.cues, CastVttTest.ReadCounter())
        val smallVtt = CastVtt.render(smallCountingCues, offsetMs = 500L, verticalOffsetPercent = 5)

        val largeTextCounter = CastVttTest.ReadCounter()
        val largeParsed = CastSubtitleConverter.parseWithDelegate(largeBytes, delegate = linearDelegate(largeCount, largeTextCounter)) as CastSubtitleResult.Parsed
        val largeCountingCues = CastVttTest.CountingList(largeParsed.cues, CastVttTest.ReadCounter())
        val largeVtt = CastVtt.render(largeCountingCues, offsetMs = 500L, verticalOffsetPercent = 5)

        assertEquals(smallCount, smallParsed.cues.size)
        assertEquals(largeCount, largeParsed.cues.size)
        assertTrue("Expected > 2 MB output VTT", largeVtt.toByteArray(Charsets.UTF_8).size > 2 * 1024 * 1024)
        assertTrue(smallVtt.startsWith("WEBVTT\n"))

        val textRatio = largeTextCounter.reads.toDouble() / smallTextCounter.reads.toDouble()
        val cueRatio = largeCountingCues.counter.reads.toDouble() / smallCountingCues.counter.reads.toDouble()
        assertTrue("Expected linear text reads (ratio < 15.0 for 10x input), got $textRatio", textRatio < 15.0)
        assertTrue("Expected linear cue reads (ratio < 15.0 for 10x input), got $cueRatio", cueRatio < 15.0)
    }
}
