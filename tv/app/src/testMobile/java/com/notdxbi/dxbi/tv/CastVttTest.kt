package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastCue
import com.notdxbi.dxbi.tv.playback.CastCuePlacement
import com.notdxbi.dxbi.tv.playback.CastTextSpan
import com.notdxbi.dxbi.tv.playback.CastTextStyle
import com.notdxbi.dxbi.tv.playback.CastVtt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

class CastVttTest {

    @Test
    fun positiveOffsetShiftsLaterMatchingDelayedTextAndOffsetZeroIsIdentity() {
        // DelayedText.render calls renderer.render(positionUs - delayUs()): a cue originally at
        // 10_000 ms with delayUs = +2_000 ms is rendered when video reaches 12_000 ms (later).
        val original = listOf(
            CastCue(startMs = 10_000L, endMs = 12_500L, text = "Hello"),
            CastCue(startMs = 15_000L, endMs = 18_000L, text = "World"),
        )

        assertEquals(original, CastVtt.shift(original, offsetMs = 0L))

        val later = CastVtt.shift(original, offsetMs = 2_000L)
        assertEquals(12_000L, later[0].startMs)
        assertEquals(14_500L, later[0].endMs)
        assertEquals(17_000L, later[1].startMs)
        assertEquals(20_000L, later[1].endMs)

        val earlier = CastVtt.shift(original, offsetMs = -2_500L)
        assertEquals(7_500L, earlier[0].startMs)
        assertEquals(10_000L, earlier[0].endMs)
        assertEquals(12_500L, earlier[1].startMs)
        assertEquals(15_500L, earlier[1].endMs)

        // Original cues were never mutated: re-shifting with 0 reproduces original times.
        assertEquals(original, CastVtt.shift(original, offsetMs = 0L))
    }

    @Test
    fun clampsStartsToZeroDropsCuesEndingAtOrBeforeZeroAndKeepsOrder() {
        val original = listOf(
            CastCue(startMs = 5_000L, endMs = 7_000L, text = "Later"),
            CastCue(startMs = 500L, endMs = 1_500L, text = "Dropped before zero"),
            CastCue(startMs = 1_000L, endMs = 2_000L, text = "Dropped at exact zero"),
            CastCue(startMs = 1_500L, endMs = 3_500L, text = "Clamped to zero"),
            CastCue(startMs = 4_000L, endMs = 4_000L, text = "Invalid zero-length"),
            CastCue(startMs = 6_000L, endMs = 5_500L, text = "Invalid reversed"),
        )

        val shifted = CastVtt.shift(original, offsetMs = -2_000L)
        assertEquals(2, shifted.size)

        assertEquals("Clamped to zero", shifted[0].text)
        assertEquals(0L, shifted[0].startMs)
        assertEquals(1_500L, shifted[0].endMs)

        assertEquals("Later", shifted[1].text)
        assertEquals(3_000L, shifted[1].startMs)
        assertEquals(5_000L, shifted[1].endMs)

        for (i in shifted.indices) {
            assertTrue(shifted[i].startMs >= 0L)
            assertTrue(shifted[i].startMs < shifted[i].endMs!!)
            if (i > 0) assertTrue(shifted[i].startMs >= shifted[i - 1].startMs)
        }

        assertEquals("WEBVTT\n", CastVtt.render(original, offsetMs = -100_000L))
    }

    @Test
    fun saturatesExtremeOffsetsWithoutOverflow() {
        val cue = listOf(CastCue(startMs = 1_000L, endMs = 2_000L, text = "Edge"))
        assertTrue(CastVtt.shift(cue, offsetMs = Long.MIN_VALUE).isEmpty())
        assertTrue(CastVtt.shift(cue, offsetMs = Long.MAX_VALUE).isEmpty())
        val nearMax = CastVtt.shift(cue, offsetMs = Long.MAX_VALUE - 5_000L)
        assertEquals(1, nearMax.size)
        assertTrue(nearMax[0].startMs < nearMax[0].endMs!!)
    }

    @Test
    fun formatsTimestampsAbove99HoursWithAsciiDigitsUnderNonLatinLocales() {
        assertEquals("00:00:00.000", CastVtt.formatTimestamp(0L))
        assertEquals("00:00:01.234", CastVtt.formatTimestamp(1_234L))
        assertEquals("01:02:03.004", CastVtt.formatTimestamp(3_723_004L))
        assertEquals("99:59:59.999", CastVtt.formatTimestamp((99L * 3600 + 59 * 60 + 59) * 1000L + 999L))
        assertEquals("100:00:05.007", CastVtt.formatTimestamp(100L * 3_600_000L + 5_007L))
        assertEquals("1234:56:07.089", CastVtt.formatTimestamp((1234L * 3600 + 56 * 60 + 7) * 1000L + 89L))

        val previous = Locale.getDefault()
        try {
            Locale.setDefault(Locale.forLanguageTag("ar-EG-u-nu-arab"))
            val vtt = CastVtt.render(
                listOf(
                    CastCue(
                        startMs = 100L * 3_600_000L + 12_345L,
                        endMs = 100L * 3_600_000L + 15_678L,
                        text = "Long stream",
                    ),
                ),
                verticalOffsetPercent = 5,
            )
            assertEquals(
                "WEBVTT\n\n100:00:12.345 --> 100:00:15.678 line:95%,end\nLong stream\n",
                vtt,
            )
            assertValidWebVtt(vtt)
        } finally {
            Locale.setDefault(previous)
        }
    }

    @Test
    fun escapesSpecialCharsEliminatesArrowsAndBlankLinesAndPreservesLineBreaks() {
        val cues = listOf(
            CastCue(
                startMs = 1_000L,
                endMs = 4_000L,
                text = "\r\n  First & <second> --> third\r\n\r\n   \t  \nFourth line\rFifth line\n\n",
            ),
            CastCue(startMs = 5_000L, endMs = 6_000L, text = "   \n\t\r\n  "),
            CastCue(startMs = 7_000L, endMs = 9_000L, text = "Plain & simple"),
        )

        val vtt = CastVtt.render(cues)
        assertEquals(
            "WEBVTT\n\n" +
                "00:00:01.000 --> 00:00:04.000\n" +
                "  First &amp; &lt;second&gt; --&gt; third\n" +
                "Fourth line\n" +
                "Fifth line\n\n" +
                "00:00:07.000 --> 00:00:09.000\n" +
                "Plain &amp; simple\n",
            vtt,
        )
        assertValidWebVtt(vtt)
    }

    @Test
    fun emitsProperlyNestedBoldItalicUnderlineTagsForOverlappingAndMultilineSpans() {
        val cues = listOf(
            CastCue(
                startMs = 1_000L,
                endMs = 3_000L,
                text = "abcdef",
                spans = listOf(
                    CastTextSpan(0, 4, CastTextStyle.BOLD),
                    CastTextSpan(2, 6, CastTextStyle.ITALIC),
                ),
            ),
            CastCue(
                startMs = 3_000L,
                endMs = 5_000L,
                text = "a<b>c --> d&e",
                spans = listOf(
                    CastTextSpan(0, 13, CastTextStyle.BOLD),
                    CastTextSpan(1, 5, CastTextStyle.BOLD),
                    CastTextSpan(1, 10, CastTextStyle.ITALIC),
                    CastTextSpan(4, 13, CastTextStyle.UNDERLINE),
                ),
            ),
            CastCue(
                startMs = 5_000L,
                endMs = 7_000L,
                text = "Line1\n   \nLine2",
                spans = listOf(
                    CastTextSpan(0, 5, CastTextStyle.BOLD),
                    CastTextSpan(5, 10, CastTextStyle.ITALIC),
                    CastTextSpan(10, 15, CastTextStyle.UNDERLINE),
                ),
            ),
            CastCue(
                startMs = 7_000L,
                endMs = 9_000L,
                text = "Top\nBottom",
                spans = listOf(
                    CastTextSpan(-5, 100, CastTextStyle.BOLD),
                    CastTextSpan(4, 4, CastTextStyle.ITALIC),
                    CastTextSpan(8, 2, CastTextStyle.UNDERLINE),
                ),
            ),
        )

        val vtt = CastVtt.render(cues)
        assertEquals(
            "WEBVTT\n\n" +
                "00:00:01.000 --> 00:00:03.000\n" +
                "<b>ab<i>cd</i></b><i>ef</i>\n\n" +
                "00:00:03.000 --> 00:00:05.000\n" +
                "<b>a<i>&lt;b&gt;<u>c --&gt; </u></i><u>d&amp;e</u></b>\n\n" +
                "00:00:05.000 --> 00:00:07.000\n" +
                "<b>Line1</b>\n" +
                "<u>Line2</u>\n\n" +
                "00:00:07.000 --> 00:00:09.000\n" +
                "<b>Top\nBottom</b>\n",
            vtt,
        )
        assertValidWebVtt(vtt)
    }

    @Test
    fun keepsOverlappingCuesAndResolvesUnknownEndTimes() {
        val cues = listOf(
            CastCue(startMs = 1_000L, endMs = null, text = "Open simultaneous", placement = CastCuePlacement.TOP),
            CastCue(startMs = 1_000L, endMs = 3_000L, text = "Dialogue A"),
            CastCue(startMs = 2_000L, endMs = 5_000L, text = "Dialogue B overlaps A"),
            CastCue(startMs = 4_000L, endMs = null, text = "Last open cue"),
        )

        val resolved = CastVtt.shift(cues, offsetMs = 0L)
        assertEquals(4, resolved.size)
        assertEquals(1_000L, resolved[0].startMs)
        assertEquals(2_000L, resolved[0].endMs)
        assertEquals(1_000L, resolved[1].startMs)
        assertEquals(3_000L, resolved[1].endMs)
        assertEquals(2_000L, resolved[2].startMs)
        assertEquals(5_000L, resolved[2].endMs)
        assertEquals(4_000L, resolved[3].startMs)
        assertEquals(4_000L + CastVtt.DEFAULT_UNKNOWN_END_DURATION_MS, resolved[3].endMs)

        // Unknown end resolved from original cues BEFORE shifting: cue 0 (1000..2000) shifted by -2000 ends at 0 -> dropped.
        val shiftedBack = CastVtt.shift(cues, offsetMs = -2_000L)
        assertEquals(3, shiftedBack.size)
        assertEquals("Dialogue A", shiftedBack[0].text)
        assertEquals(0L, shiftedBack[0].startMs)
        assertEquals(1_000L, shiftedBack[0].endMs)

        assertValidWebVtt(CastVtt.render(cues))
    }

    @Test
    fun mapsVerticalOffsetToBottomEndAlignedLinesOnlyAndKeepsTopSignsAtTop() {
        assertEquals(100, CastVtt.bottomLinePercent(-10))
        assertEquals(100, CastVtt.bottomLinePercent(0))
        assertEquals(95, CastVtt.bottomLinePercent(5))
        assertEquals(80, CastVtt.bottomLinePercent(20))
        assertEquals(60, CastVtt.bottomLinePercent(40))
        assertEquals(60, CastVtt.bottomLinePercent(99))

        val cues = listOf(
            CastCue(startMs = 1_000L, endMs = 4_000L, text = "TOKYO STATION", placement = CastCuePlacement.TOP),
            CastCue(startMs = 1_000L, endMs = 4_000L, text = "Line one\nLine two", placement = CastCuePlacement.BOTTOM),
        )

        val defaultPos = CastVtt.render(cues, verticalOffsetPercent = null)
        assertEquals(
            "WEBVTT\n\n" +
                "00:00:01.000 --> 00:00:04.000 line:5%\n" +
                "TOKYO STATION\n\n" +
                "00:00:01.000 --> 00:00:04.000\n" +
                "Line one\nLine two\n",
            defaultPos,
        )
        assertValidWebVtt(defaultPos)

        val defaultOffset = CastVtt.render(cues, verticalOffsetPercent = 5)
        assertEquals(
            "WEBVTT\n\n" +
                "00:00:01.000 --> 00:00:04.000 line:5%\n" +
                "TOKYO STATION\n\n" +
                "00:00:01.000 --> 00:00:04.000 line:95%,end\n" +
                "Line one\nLine two\n",
            defaultOffset,
        )
        assertValidWebVtt(defaultOffset)

        val lifted = CastVtt.render(cues, verticalOffsetPercent = 20)
        assertEquals(
            "WEBVTT\n\n" +
                "00:00:01.000 --> 00:00:04.000 line:5%\n" +
                "TOKYO STATION\n\n" +
                "00:00:01.000 --> 00:00:04.000 line:80%,end\n" +
                "Line one\nLine two\n",
            lifted,
        )
        assertValidWebVtt(lifted)
    }

    @Test
    fun rendersOverTwoMegabytesWithLinearWorkAndNoQuadraticScaling() {
        fun buildLargeCueList(count: Int, spanCounter: ReadCounter): CountingList<CastCue> {
            val items = List(count) { i ->
                val start = i * 1_000L
                val end = if (i % 10 == 0) null else start + 900L
                val text = "Subtitle line #$i: testing linear WebVTT rendering with <b> & escaping --> ok\nSecond line for cue $i"
                val spans: List<CastTextSpan> = if (i % 2 == 0) {
                    CountingList(
                        listOf(
                            CastTextSpan(0, 15, CastTextStyle.BOLD),
                            CastTextSpan(10, 30, CastTextStyle.ITALIC),
                        ),
                        spanCounter,
                    )
                } else {
                    emptyList()
                }
                val placement = if (i % 25 == 0) CastCuePlacement.TOP else CastCuePlacement.BOTTOM
                CastCue(start, end, text, spans, placement)
            }
            return CountingList(items, ReadCounter())
        }

        val smallSpanCounter = ReadCounter()
        val smallCues = buildLargeCueList(2_000, smallSpanCounter)
        val smallVtt = CastVtt.render(smallCues, offsetMs = 250L, verticalOffsetPercent = 5)

        val largeSpanCounter = ReadCounter()
        val largeCues = buildLargeCueList(20_000, largeSpanCounter)
        val largeVtt = CastVtt.render(largeCues, offsetMs = 250L, verticalOffsetPercent = 5)

        val largeBytes = largeVtt.toByteArray(Charsets.UTF_8).size
        assertTrue("Expected > 2 MB rendered VTT, got $largeBytes bytes", largeBytes > 2 * 1024 * 1024)
        assertTrue("Expected > 200 KB small VTT", smallVtt.toByteArray(Charsets.UTF_8).size > 200 * 1024)

        // Timing-free complexity check from the test side (no production hooks): 10x input -> ~10x reads.
        val cueRatio = largeCues.counter.reads.toDouble() / smallCues.counter.reads.toDouble()
        val spanRatio = largeSpanCounter.reads.toDouble() / smallSpanCounter.reads.toDouble()
        assertTrue("Expected linear cue reads (ratio < 15.0 for 10x input), got $cueRatio", cueRatio < 15.0)
        assertTrue("Expected linear span reads (ratio < 15.0 for 10x input), got $spanRatio", spanRatio < 15.0)
        assertTrue("Expected O(N) cue reads, got ${largeCues.counter.reads}", largeCues.counter.reads <= 6L * 20_000)

        // Worst-case simultaneous open-ended cues (naive inner lookahead would do N^2/2 = 50,000,000 reads).
        val simultaneousCount = 10_000
        val simultaneous = CountingList(
            List(simultaneousCount) { i -> CastCue(startMs = 1_000L, endMs = null, text = "Cue $i") },
            ReadCounter(),
        )
        val resolved = CastVtt.shift(simultaneous, offsetMs = 0L)
        assertEquals(simultaneousCount, resolved.size)
        assertTrue(
            "Simultaneous open-ended cue resolution must be O(N), got ${simultaneous.counter.reads} reads",
            simultaneous.counter.reads <= 6L * simultaneousCount,
        )
    }

    internal class ReadCounter(var reads: Long = 0L)

    internal class CountingList<T>(
        private val delegate: List<T>,
        val counter: ReadCounter,
    ) : AbstractList<T>() {
        override val size: Int get() = delegate.size
        override fun get(index: Int): T {
            counter.reads++
            return delegate[index]
        }
    }

    companion object {
        private val TIMING_LINE_RE = Regex(
            """^\d{2,}:\d{2}:\d{2}\.\d{3} --> \d{2,}:\d{2}:\d{2}\.\d{3}(?: line:(?:5%|\d{2,3}%,end))?$""",
        )
        private val TAG_RE = Regex("""<(/?)([a-zA-Z]+)>""")

        /** Strict structural validator for generated WebVTT text. */
        fun assertValidWebVtt(vtt: String) {
            assertFalse("WebVTT must not contain CR", vtt.contains('\r'))
            assertTrue("WebVTT must start with WEBVTT header", vtt.startsWith("WEBVTT\n"))
            if (vtt == "WEBVTT\n") return
            assertTrue("WebVTT must end with trailing newline", vtt.endsWith("\n"))
            val body = vtt.removePrefix("WEBVTT\n")
            assertTrue("WebVTT must have a blank line after header", body.startsWith("\n"))

            val blocks = body.removePrefix("\n").removeSuffix("\n").split("\n\n")
            var prevStartMs = -1L
            for (block in blocks) {
                assertFalse("No empty blocks (double blank lines)", block.isEmpty())
                val lines = block.split("\n")
                assertTrue("Each cue needs a timing line and at least one payload line: $block", lines.size >= 2)
                assertTrue("Invalid timing line: ${lines[0]}", TIMING_LINE_RE.matches(lines[0]))

                val times = lines[0].substringBefore(" line:").split(" --> ")
                val startMs = parseVttTimestamp(times[0])
                val endMs = parseVttTimestamp(times[1])
                assertTrue("Cue start must be < end: ${lines[0]}", startMs < endMs)
                assertTrue("Cues must be ordered by startMs", startMs >= prevStartMs)
                prevStartMs = startMs

                val payloadLines = lines.subList(1, lines.size)
                for (p in payloadLines) {
                    assertTrue("No blank line inside cue payload: $block", p.isNotBlank())
                    assertFalse("No '-->' allowed inside cue payload: $p", p.contains("-->"))
                }
                assertWellNestedTagsAndEscaping(payloadLines.joinToString("\n"))
            }
        }

        private fun assertWellNestedTagsAndEscaping(payload: String) {
            val stack = ArrayDeque<String>()
            var i = 0
            while (i < payload.length) {
                when (payload[i]) {
                    '<' -> {
                        val close = payload.indexOf('>', i + 1)
                        assertTrue("Unescaped '<' in cue payload: $payload", close > i)
                        val token = payload.substring(i, close + 1)
                        val m = TAG_RE.matchEntire(token)
                        assertTrue("Only <b>/<i>/<u> tags may appear unescaped, found $token in $payload", m != null)
                        val isClosing = m!!.groupValues[1] == "/"
                        val name = m.groupValues[2]
                        assertTrue("Unsupported tag <$name>", name in setOf("b", "i", "u"))
                        if (isClosing) {
                            assertTrue("Unexpected </$name> with empty stack in $payload", stack.isNotEmpty())
                            assertEquals("Improperly nested </$name> in $payload", stack.removeLast(), name)
                        } else {
                            stack.addLast(name)
                        }
                        i = close + 1
                    }
                    '>' -> throw AssertionError("Unescaped '>' in cue payload: $payload")
                    '&' -> {
                        val validEntity = payload.startsWith("&amp;", i) ||
                            payload.startsWith("&lt;", i) ||
                            payload.startsWith("&gt;", i)
                        assertTrue("Unescaped '&' in cue payload at $i: $payload", validEntity)
                        i++
                    }
                    else -> i++
                }
            }
            assertTrue("Unclosed tags $stack in cue payload: $payload", stack.isEmpty())
        }

        private fun parseVttTimestamp(ts: String): Long {
            val parts = ts.split(":", ".")
            assertEquals(4, parts.size)
            val h = parts[0].toLong()
            val m = parts[1].toLong()
            val s = parts[2].toLong()
            val ms = parts[3].toLong()
            return ((h * 60L + m) * 60L + s) * 1000L + ms
        }
    }
}
