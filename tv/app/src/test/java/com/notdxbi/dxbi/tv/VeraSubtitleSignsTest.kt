package com.notdxbi.dxbi.tv

import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.text.Cue
import androidx.media3.common.util.Consumer
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser
import com.notdxbi.dxbi.tv.playback.SignLook
import com.notdxbi.dxbi.tv.playback.SignMove
import com.notdxbi.dxbi.tv.playback.VeraSignLines
import com.notdxbi.dxbi.tv.playback.VeraSubtitleClean
import com.notdxbi.dxbi.tv.playback.VeraSubtitleSigns
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The look of an ASS file's signs, on lines as Jujutsu Kaisen's season 3, episode 3 has them */
class VeraSubtitleSignsTest {
    private val header = """
        [Script Info]
        PlayResX: 640
        PlayResY: 360

        [V4+ Styles]
        Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
        Style: Main,Trebuchet MS,24,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,18,1
        Style: Onscreen1,Times New Roman,16,&H00000000,&H000000FF,&H60FFFFFF,&H00000000,-1,0,0,0,100,100,0,0,1,3,0,2,10,10,10,1
        Style: Hidden,Cabin F,0,&HFFFFFFFF,&HFFFFFFFF,&HFFFFFFFF,&HFFFFFFFF,0,0,0,0,0,0,0,0,1,0,0,9,0,0,0,1

        [Events]
        Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
    """.trimIndent() + "\n"

    /** As Media3 says them for a line in a video file, whose head still has the file's own (above) */
    private val columns = "Format: Start, End, ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
    private val inVideo = VeraSubtitleSigns.of(header, columns)

    private fun line(style: String, words: String) = "Dialogue: 0:00:00:00,0:00:04:00,12,0,$style,,0,0,0,,$words"

    private fun words(marked: String) = marked.split(',', limit = 11).last()

    private fun look(style: String, words: String): SignLook? {
        val marked = words(inVideo.mark(line(style, words)))
        val (cue, look) = VeraSubtitleSigns.read(Cue.Builder().setText(marked).build())
        if (look != null) assertEquals("the words come back as they were", words, cue.text.toString())
        return look
    }

    @Test
    fun aSignKeepsItsOwnSizeAndColours() {
        val look = look("Onscreen1", "{\\pos(320,282)\\fad(800,825)\\fs12}The Evolution of Mankind Throughout All Japan")!!
        assertEquals(12f / 360, look.size, 1e-6f)
        assertEquals(0xFF000000.toInt(), look.color)
        // (&H60 see-through)
        assertEquals(0x9FFFFFFF.toInt(), look.outline)
        assertEquals(3f / 360, look.border, 1e-6f)
        assertTrue(look.bold)
        assertFalse(look.italic)
        assertFalse(look.box)
    }

    @Test
    fun aSignWithNoSizeOfItsOwnHasItsStyles() {
        assertEquals(16f / 360, look("Onscreen1", "{\\pos(320,138)}Kenjaku's Objective")!!.size, 1e-6f)
        assertEquals(16f / 360, look("onscreen1 ", "{\\move(320,2,320,40)}Tengen")!!.size, 1e-6f)
    }

    @Test
    fun coloursAreCountedBackwards() {
        // (blue, green, red)
        val look = look("Main", "{\\pos(182,60)\\fnTimes New Roman\\b1\\fs16\\bord0\\shad0\\c&H3A267C&\\3c&H0000FF&}Seriously?")!!
        assertEquals(0xFF7C263A.toInt(), look.color)
        assertEquals(0xFFFF0000.toInt(), look.outline)
        assertEquals(0f, look.border, 0f)
        assertTrue(look.bold)
    }

    @Test
    fun tagsThatStartAlikeAreNotMixedUp() {
        val look = look("Main", "{\\pos(1,2)\\fsp9\\blur4\\be15\\iclip(1,2,3,4)\\clip(0,0,5,5)\\shad3\\fscx50\\fscy200\\fs10\\i1}Sign")!!
        assertEquals(10f * 2 / 360, look.size, 1e-6f)
        assertEquals(.25f, look.stretch, 1e-6f)
        assertFalse(look.bold)
        assertTrue(look.italic)
        assertEquals(2f / 360, look.border, 1e-6f)
    }

    @Test
    fun onlyTheFirstWordsLookCountsAndNotWhatItTurnsInto() {
        val look = look("Onscreen1", "{\\pos(322,126)\\fs30\\t(23,981,1,\\fs14\\c&HFEE309&)}Tengen's {\\fs5\\c&H0000FF&}Evolution")!!
        assertEquals(30f / 360, look.size, 1e-6f)
        assertEquals(0xFF000000.toInt(), look.color)
        // (one that isn't closed, as that episode has them)
        assertEquals(16f / 360, look("Onscreen1", "{\\pos(302,165)\\t(23,981,1,\\fs40\\c&HFEE309&}Tengen")!!.size, 1e-6f)
    }

    @Test
    fun aResetGoesBackToAStyle() {
        assertEquals(16f / 360, look("Onscreen1", "{\\pos(3,4)\\fs30\\r}Sign")!!.size, 1e-6f)
        assertEquals(24f / 360, look("Onscreen1", "{\\pos(3,4)\\fs30\\rMain}Sign")!!.size, 1e-6f)
    }

    @Test
    fun aSizeCanBeSaidAsSoMuchMoreOrLess() {
        assertEquals(20f * .9f / 360, look("Main", "{\\pos(3,4)\\fs20\\fs-1}Sign")!!.size, 1e-6f)
        assertEquals(24f * 1.2f / 360, look("Main", "{\\pos(3,4)\\fs+2}Sign")!!.size, 1e-6f)
    }

    @Test
    fun dialogueIsLeftAsItIs() {
        for (words in listOf("So be it.", "{\\i1}So, be it.", "{\\an8}Now that I've evolved, my nature is closer to", "{\\fs40}So")) {
            val line = line("Main", words)
            assertEquals(line, inVideo.mark(line))
            assertNull(look("Main", words))
        }
    }

    @Test
    fun linesNobodyIsMeantToSeeLoseTheirWords() {
        for (line in listOf(line("Hidden", ">Ignite"), line("Hidden", "{\\pos(3,4)}>Ignite"), line("Main", "{\\alpha&HFF&}note"), line("Main", "{\\pos(3,4)\\fscx0}note"), line("Hidden", "{\\fs0\\alpha&H00&\\fscx100\\fscy100}note"))) {
            assertEquals("", words(inVideo.mark(line)))
        }
        assertEquals(line("Hidden", "") + "\r\n", inVideo.mark(line("Hidden", ">Ignite") + "\r\n"))
        // one that fades in does show, and one with only its outline
        assertNotNull(look("Main", "{\\pos(3,4)\\alpha&HFF&\\t(0,300,\\alpha&H00&)}Sign"))
        assertEquals(0x00FFFFFF, look("Main", "{\\pos(3,4)\\1a&HFF&}Sign")!!.color)
    }

    @Test
    fun aSignThatComesUpFromNothingHasTheLookItGetsTo() {
        // (pops in, a little too big first; and fades in, then out again)
        val pop = look("Main", "{\\pos(3,4)\\fscx0\\fscy0\\t(0,200,\\fscx120\\fscy120)\\t(200,300,\\fscx100\\fscy100)}Title")!!
        assertEquals(24f / 360, pop.size, 1e-6f)
        assertEquals(1f, pop.stretch, 1e-6f)
        val fade = look("Main", "{\\pos(3,4)\\alpha&HFF&\\t(0,300,\\alpha&H40&)\\t(900,999,\\alpha&HFF&)\\fs12}Title")!!
        assertEquals(0xBFFFFFFF.toInt(), fade.color)
        assertEquals(12f / 360, fade.size, 1e-6f)
        // one that's half see-through and fades out stays half see-through
        assertEquals(0x7FFFFFFF, look("Main", "{\\pos(3,4)\\alpha&H80&\\t(500,1000,\\alpha&HFF&)}Sign")!!.color)
    }

    @Test
    fun aTagThatSaysNothingGoesBackToTheStyle() {
        for (words in listOf("{\\alpha&HFF&}note{\\alpha}Hello", "{\\alpha&HFF&\\t(0,300,\\alpha)}Title", "{\\fs0}Hello", "{\\fscx0}note{\\fscx}Hello")) {
            assertEquals(words.replace("note", ""), words(inVideo.mark(line("Main", words))))
        }
        val main = look("Main", "{\\pos(3,4)}Sign")
        assertEquals(main, look("Main", "{\\pos(3,4)\\fs9\\fscx20\\fscy30\\bord7\\b1\\i1\\c&HFF&\\3c&HFF&\\1a&H50&\\3a&H50&\\fs\\fscx\\fscy\\bord\\b\\i\\c\\3c\\1a\\3a}Sign"))
        assertEquals(main, look("Main", "{\\pos(3,4)\\fs0}Sign"))
        // (others that start alike say nothing about it, and the &H may be left out)
        val red = look("Main", "{\\pos(3,4)\\b1\\i1\\c0000FF\\clip(1,2,3,4)\\iclip(1,2,3,4)\\blur2\\be1\\bord}Sign")!!
        assertEquals(main!!.copy(color = 0xFFFF0000.toInt(), bold = true, italic = true), red)
    }

    @Test
    fun aLineOnlyPartlyHiddenStays() {
        for (words in listOf("{\\alpha&HFF&}First {\\alpha&H00&}second", "{\\fscx0\\fscy0\\t(0,200,\\fscx100\\fscy100)}Said", "{\\alpha&HFF&}First {\\r}two")) {
            assertEquals(words.replace("First ", ""), words(inVideo.mark(line("Main", words))))
        }
        assertEquals(0xFF0000FF.toInt(), look("Main", "{\\pos(3,4)\\alpha&HFF&}First {\\alpha&H00&\\c&HFF0000&}second")!!.color)
        // (hidden words, then only a line break)
        assertEquals("", words(inVideo.mark(line("Main", "{\\alpha&HFF&}note{\\alpha&H00&}\\N"))))
    }

    private fun spot(words: String): Pair<Float, Float>? {
        val (cue, look) = VeraSubtitleSigns.read(Cue.Builder().setText(words(inVideo.mark(line("Main", words)))).build())
        return if (look == null) null else cue.position * 640 to cue.line * 360
    }

    private fun assertSpot(x: Float, y: Float, words: String) {
        val (atX, atY) = spot(words)!!
        assertEquals(words, x, atX, .01f)
        assertEquals(words, y, atY, .01f)
    }

    @Test
    fun aSignIsOnTheFilesSpotAlsoWhenMedia3WouldNotTakeIt() {
        assertSpot(320f, 138f, "{\\pos(320,138)}Sign")
        assertSpot(-12.5f, 40f, "{\\pos (-12.5, 40)}Sign")
        // (where it starts: a chart that scrolls out of the picture, credits that aren't in it yet)
        assertSpot(320f, 2f, "{\\an8}{\\fs12\\move(320,2,320,40,0,500)}Sign")
        assertSpot(-200f, 100f, "{\\move(-200,100,320,100)}Sign")
        assertSpot(324f, 16f, "{\\fs12\\3a&H00&\\move(324,16,324,-188)}Kenjaku's Objective (Road Map)")
        assertSpot(320f, 400f, "{\\move(320,400,320,-40)}Credits")
        // (one that isn't closed, as that episode has it at 13:44)
        assertSpot(322f, 383f, "{\\c&H140A9E&\\move(322,383,322,290\\fs14)\\clip(0,44,640,316)}The Evolution of Mankind Throughout All Japan")
        for (words in listOf("{\\pos(3)}Said", "{\\pos(a,b)}Said", "{\\pos(NaN,2)}Said", "{\\move(1,2,3)}Said")) {
            assertEquals(words, words(inVideo.mark(line("Main", words))))
        }
    }

    /** A line of 4 s that starts [startMs] into the video */
    private fun move(words: String, startMs: Long = 0): SignMove? {
        val marked = words(inVideo.mark(line("Main", words)))
        return VeraSubtitleSigns.read(Cue.Builder().setText(VeraSubtitleSigns.timed(marked, startMs) ?: marked).build()).second!!.move
    }

    private fun assertMove(x: Float, y: Float, from: Long, to: Long, move: SignMove?) {
        assertEquals(x, move!!.x * 640, .01f)
        assertEquals(y, move.y * 360, .01f)
        assertEquals(from to to, move.from to move.to)
    }

    @Test
    fun aSignGoesItsWayWhileItsLineShows() {
        // without times it takes as long as the line
        assertMove(324f, -188f, 0, 4000, move("{\\move(324,16,324,-188)}Kenjaku's Objective (Road Map)"))
        assertMove(324f, -188f, 1170100, 1174100, move("{\\move(324,16,324,-188)}Kenjaku's Objective (Road Map)", 1170100))
        assertMove(179f, 224f, 60100, 60500, move("{\\move(326,224,179,224,100,500)}Sign", 60000))
        // (times the wrong way round)
        assertMove(179f, 224f, 100, 500, move("{\\move(326,224,179,224,500,100)}Sign"))
        // only as far as it gets in time: half of it here, and nowhere at all
        assertMove(200f, 50f, 2000, 4000, move("{\\move(100,50,300,50,2000,6000)}Sign"))
        assertNull(move("{\\move(326,224,179,224,5988,8906)}Sign"))
        assertNull(move("{\\move(320,40,320,40)}Sign"))
        assertNull(move("{\\pos(320,40)}Sign"))
        // the first one counts
        assertNull(move("{\\pos(320,40)\\move(1,2,3,4)}Sign"))
    }

    @Test
    fun aSignOnItsWayIsWhereTheProofSays() {
        val move = SignMove(1f, 1f, 1000, 3000)
        assertEquals(listOf(0f, 0f, .25f, .5f, 1f, 1f), listOf(0L, 1000, 1500, 2000, 3000, 9000).map(move::part))
        // there at once
        assertEquals(listOf(0f, 1f), listOf(1000L, 1001).map(SignMove(1f, 1f, 1000, 1000)::part))
    }

    @Test
    fun aFileOfItsOwnKnowsWhenItsLinesStart() {
        val words = "{\\move(10,20,30,40)}Sign"
        val file = header + "Dialogue: 0,0:01:01.50,1:00:02.00,Main,,0,0,0,,$words\n"
        val marked = VeraSubtitleSigns.of(file).mark(file).lines().let { it[it.size - 2] }.split(',', limit = 10).last()
        assertNull(VeraSubtitleSigns.timed(marked, 5000))
        val (cue, look) = VeraSubtitleSigns.read(Cue.Builder().setText(marked).build())
        assertEquals(words, cue.text.toString())
        assertMove(30f, 40f, 61500, 3602000, look!!.move)
    }

    @Test
    fun onlyAMovingSignInAVideoGetsItsTimesLater() {
        for (words in listOf("Said", "{\\pos(1,2)}Sign", "")) assertNull(VeraSubtitleSigns.timed(words(inVideo.mark(line("Main", words))), 5000))
        val once = VeraSubtitleSigns.timed(words(inVideo.mark(line("Main", "{\\move(1,2,3,4)}Sign"))), 5000)!!
        assertNull(VeraSubtitleSigns.timed(once, 5000))
        for (text in listOf("\uE7A0", "\uE7A0;+\uE7A1a", "\uE7A01;1;1;1;1;true;true;true;1;1;true;2;1;1;a;b;+\uE7A1c")) assertNull(VeraSubtitleSigns.timed(text, 1))
    }

    @Test
    fun hiddenWordsOfALineDoNotShow() {
        // what people say loses them, line ending kept
        val line = line("Main", "{\\alpha&HFF&}note{\\alpha}Hello")
        assertEquals(line.replace("note", "") + "\r\n", inVideo.mark(line + "\r\n"))
        assertEquals("One {\\alpha&HFF&}", words(inVideo.mark(line("Main", "One {\\alpha&HFF&}two"))))
        assertEquals("One {\\alpha&HFF&}\nx", words(inVideo.mark(line("Main", "One {\\alpha&HFF&}two\nx"))))
        // words that come up later do show
        val later = "One {\\alpha&HFF&\\t(500,500,\\alpha&H00&)}two"
        assertEquals(later, words(inVideo.mark(line("Main", later))))
        // a sign keeps their room, but not that of words with no size
        fun sign(words: String) = VeraSubtitleSigns.read(Cue.Builder().setText(words(inVideo.mark(line("Main", words))).replace(Regex("\\{[^}]*\\}"), "")).build())
        val (cue, look) = sign("{\\pos(3,4)\\alpha&HFF&}Hid{\\alpha}seen{\\alpha&HFF&} no{\\fscx0}ne")
        assertEquals("Hidseen no", cue.text.toString())
        assertEquals(listOf(0..2, 7..9), look!!.hidden)
        assertEquals(0xFFFFFFFF.toInt(), look.color)
    }

    @Test
    fun aTickerRunsOnPastTheEdge() {
        assertTrue(look("Main", "{\\move(640,340,-900,340)}Ticker")!!.wraps)
        assertFalse(look("Main", "{\\q2\\move(640,340,-900,340)}Ticker")!!.wraps)
        // the last one counts, and one that says nothing means the file's own
        assertTrue(look("Main", "{\\q2\\pos(1,2)}Tick{\\q0}er")!!.wraps)
        assertTrue(look("Main", "{\\q2\\pos(1,2)\\q}Ticker")!!.wraps)
        val file = VeraSubtitleSigns.of(header.replace("PlayResX", "WrapStyle: 2\nPlayResX"), columns)
        fun wraps(words: String) = VeraSubtitleSigns.read(Cue.Builder().setText(words(file.mark(line("Main", words)))).build()).second!!.wraps
        assertEquals(listOf(false, true, false), listOf("{\\pos(1,2)}a", "{\\q1\\pos(1,2)}a", "{\\q1\\pos(1,2)\\q}a").map(::wraps))
    }

    @Test
    fun aSignOfAStyleMedia3DoesNotKnowIsAtItsStylesSide() {
        fun cue(signs: VeraSubtitleSigns, build: Cue.Builder.() -> Unit = {}) =
            VeraSubtitleSigns.read(Cue.Builder().setText(words(signs.mark(line("*Main", "{\\pos(3,4)}Sign")))).apply(build).build()).first
        fun sides(cue: Cue) = cue.positionAnchor to cue.lineAnchor
        assertEquals(Cue.ANCHOR_TYPE_MIDDLE to Cue.ANCHOR_TYPE_END, sides(cue(inVideo)))
        // what Media3 does know stays
        assertEquals(
            Cue.ANCHOR_TYPE_END to Cue.ANCHOR_TYPE_START,
            sides(cue(inVideo) { setPositionAnchor(Cue.ANCHOR_TYPE_END).setLineAnchor(Cue.ANCHOR_TYPE_START) }),
        )
        fun file(align: Int, section: String) = VeraSubtitleSigns.of(header.replace("0,0,1,2,1,2,10,10,18,1", "0,0,1,2,1,$align,10,10,18,1").replace("[V4+ Styles]", section), columns)
        assertEquals(Cue.ANCHOR_TYPE_START to Cue.ANCHOR_TYPE_START, sides(cue(file(7, "[V4+ Styles]"))))
        assertEquals(Cue.ANCHOR_TYPE_END to Cue.ANCHOR_TYPE_MIDDLE, sides(cue(file(6, "[V4+ Styles]"))))
        // (the older files count another way)
        assertEquals(Cue.ANCHOR_TYPE_MIDDLE to Cue.ANCHOR_TYPE_START, sides(cue(file(6, "[V4 Styles]"))))
        assertEquals(Cue.ANCHOR_TYPE_START to Cue.ANCHOR_TYPE_MIDDLE, sides(cue(file(9, "[V4 Styles]"))))
    }

    @Test
    fun aColourWithoutDigitsIsNoneAndNotTheStyles() {
        assertEquals(0xFF000000.toInt(), look("Main", "{\\pos(3,4)\\c&H&}Sign")!!.color)
        assertEquals(0xFFFFFFFF.toInt(), look("Onscreen1", "{\\pos(3,4)\\3a&H&}Sign")!!.outline)
        assertEquals(0x9FFFFFFF.toInt(), look("Onscreen1", "{\\pos(3,4)\\3a&HFF&\\3a}Sign")!!.outline)
    }

    @Test
    fun wordsOfOnlyAShadowShow() {
        val shadow = look("Main", "{\\pos(320,60)\\bord2\\1a&HFF&\\3a&HFF&\\shad3\\4c&H0000FF&}Text")!!
        assertEquals(0xFFFF0000.toInt(), shadow.color)
        for (words in listOf("\\shad0", "\\bord0", "\\4a&HFF&", "\\alpha&HFF&")) {
            assertEquals("", words(inVideo.mark(line("Main", "{\\pos(320,60)\\bord2\\shad3\\1a&HFF&\\3a&HFF&$words}Text"))))
        }
    }

    @Test
    fun twoHalvesOfASignAreNotCopies() {
        val left = plain.copy(hidden = listOf(2..3))
        val right = plain.copy(hidden = listOf(0..1))
        assertEquals(listOf(left, right), VeraSubtitleSigns.layers(listOf(copy(0, left), copy(0, right))).map { it.second })
        val going = plain.copy(move = SignMove(1f, 1f, 0, 9))
        assertEquals(listOf(plain, going), VeraSubtitleSigns.layers(listOf(copy(0, plain), copy(0, going))).map { it.second })
        assertEquals(1, VeraSubtitleSigns.layers(listOf(copy(0, going), copy(1, going))).size)
    }

    @Test
    fun wordsThatOnlyLookMarkedAreLeftAlone() {
        for (text in listOf("\uE7A0", "\uE7A0 a \uE7A1 b", "\uE7A0;;;;;;;;;;;\uE7A1b", "\uE7A01;1;x;1;1;true;true;true;1;1;true;2\uE7A1b", "\uE7A0NaN;1;1;1;1;true;true;true;1;1;true;2\uE7A1b", "\uE7A01;1;1;1;1;true;true;true;1;1;true;0\uE7A1b")) {
            val cue = Cue.Builder().setText(text).build()
            val (read, look) = VeraSubtitleSigns.read(cue)
            assertEquals(cue, read)
            assertNull(look)
        }
    }

    private val plain = SignLook(.05f, 1f, 0xFF112233.toInt(), 0, 0f, box = false, bold = false, italic = false)
    private fun copy(layer: Int, look: SignLook, text: String = "Sign", line: Float = .5f) =
        Cue.Builder().setText(text).setPosition(.5f).setLine(line, Cue.LINE_TYPE_FRACTION).setZIndex(layer).build() to look

    @Test
    fun copiesOfASignBecomeItsTopOneWithTheOutlineFromUnderIt() {
        val glow = plain.copy(color = 0xFF445566.toInt(), outline = 0xFFFFFFFF.toInt(), border = .01f)
        val both = plain.copy(outline = glow.outline, border = glow.border)
        // whichever the file has first
        assertEquals(listOf(both), VeraSubtitleSigns.layers(listOf(copy(0, glow), copy(1, plain))).map { it.second })
        assertEquals(listOf(both), VeraSubtitleSigns.layers(listOf(copy(1, plain), copy(0, glow))).map { it.second })
        // the top one's own outline wins, and one of only an outline is filled from under it
        val own = plain.copy(outline = 0xFF000000.toInt(), border = .02f)
        assertEquals(listOf(own), VeraSubtitleSigns.layers(listOf(copy(0, glow), copy(0, own))).map { it.second })
        assertEquals(listOf(own.copy(color = glow.color)), VeraSubtitleSigns.layers(listOf(copy(0, glow), copy(0, own.copy(color = 0x00112233)))).map { it.second })
        // a box under it stays a box
        val box = plain.copy(outline = 0xFF000000.toInt(), border = .02f, box = true)
        assertEquals(listOf(box.copy(color = plain.color)), VeraSubtitleSigns.layers(listOf(copy(0, box.copy(color = glow.color)), copy(1, plain))).map { it.second })
        // other words or another spot: another sign, the lowest layer first
        val signs = VeraSubtitleSigns.layers(listOf(copy(2, plain), copy(1, glow, "Other"), copy(0, glow, line = .6f)))
        assertEquals(listOf(0, 1, 2), signs.map { it.first.zIndex })
        assertEquals(listOf(glow, glow, plain), signs.map { it.second })
    }

    @Test
    fun anEmptyLineStaysEmpty() {
        val line = line("Onscreen1", "{\\pos(3,4)} \\N")
        assertEquals(line, inVideo.mark(line))
    }

    @Test
    fun aFileOfItsOwnSaysItsColumnsItself() {
        val file = header +
            "Comment: 0,0:00:01.00,0:00:02.00,Onscreen1,,0,0,0,,{\\pos(1,2)}Not shown\n" +
            "Dialogue: 0,0:00:01.00,0:00:02.00,Onscreen1,,0,0,0,,{\\pos(1,2)}Kenjaku, and his objective\n" +
            "Dialogue: 0,0:00:01.00,0:00:02.00,Main,,0,0,0,,Now, then\n"
        val marked = VeraSubtitleSigns.of(file).mark(file)
        val lines = marked.lines()
        val (cue, look) = VeraSubtitleSigns.read(Cue.Builder().setText(lines[lines.size - 3].split(',', limit = 10).last()).build())
        assertEquals("{\\pos(1,2)}Kenjaku, and his objective", cue.text.toString())
        assertEquals(16f / 360, look!!.size, 1e-6f)
        assertEquals(file.lines().filterIndexed { i, _ -> i != lines.size - 3 }, lines.filterIndexed { i, _ -> i != lines.size - 3 })
    }

    @Test
    fun withNoSizeToCountInASpotMeansNothing() {
        // (Media3 leaves such a line at the bottom, so it's dialogue)
        val line = line("Main", "{\\pos(3,4)}Words")
        assertEquals(line, VeraSubtitleSigns.of(header.replace("PlayResX: 640\n", ""), columns).mark(line))
    }

    private fun parsed(signs: Boolean, format: Format, text: String): String {
        var seen = ""
        val delegate = object : SubtitleParser.Factory {
            override fun supportsFormat(format: Format) = true
            override fun getCueReplacementBehavior(format: Format) = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun create(format: Format) = object : SubtitleParser {
                override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
                override fun parse(data: ByteArray, offset: Int, length: Int, o: SubtitleParser.OutputOptions, output: Consumer<CuesWithTiming>) {
                    seen = String(data, offset, length, Charsets.UTF_8)
                }
            }
        }
        val bytes = text.toByteArray()
        VeraSubtitleClean.parserFactory(delegate, signs).create(format)
            .parse(bytes, 0, bytes.size, SubtitleParser.OutputOptions.allCues()) {}
        return seen
    }

    @Test
    fun onlyThePlayerGetsTheLooks() {
        val inVideo = Format.Builder().setSampleMimeType(MimeTypes.TEXT_SSA)
            .setInitializationData(listOf(columns.toByteArray(), header.toByteArray())).build()
        val sign = line("Onscreen1", "{\\pos(320,138)}Kenjaku's Objective")
        assertEquals(this.inVideo.mark(sign), parsed(true, inVideo, sign))
        // (a TV gets the words alone: CastSubtitleConverter)
        assertEquals(sign, parsed(false, inVideo, sign))
        val file = header +
            "Dialogue: 0,0:00:01.00,0:00:02.00,Onscreen1,,0,0,0,,{\\pos(1,2)}Kenjaku\n"
        for (mime in listOf(MimeTypes.TEXT_SSA, VeraSubtitleClean.MIME_AUTO)) {
            val format = Format.Builder().setSampleMimeType(mime).build()
            assertEquals(VeraSubtitleSigns.of(file).mark(file), parsed(true, format, file))
            assertEquals(file, parsed(false, format, file))
        }
    }

    // ---- what goes to libass ----

    private fun drawn(style: String, words: String) = inVideo.drawn(line(style, words))?.let { String(it) }

    @Test
    fun signsAndShapesGoToLibassAndSpeechDoesnt() {
        assertNull(drawn("Main", "{\\i1}Hello{\\i0}, there"))
        assertNull(drawn("Main", "{\\an8}Up there"))
        // (words beside a shape stay the viewer's)
        assertNull(drawn("Main", "{\\p1}m 0 0 l 1 1{\\p0}Hello"))
        assertEquals("12,0,Main,,0,0,0,,{\\pos(1,2)}Shop, open", drawn("Main", "{\\pos(1,2)}Shop, open"))
        assertEquals("12,0,Main,,0,0,0,,{\\p1}m 0 0 l 1 1", drawn("Main", "{\\p1}m 0 0 l 1 1"))
        assertEquals(4000, inVideo.length(line("Main", "")))
    }

    @Test
    fun aThickOutlineGetsThinAndALittleSoft() {
        // 3 around text of 12: a blob. A tenth of the text is 1.2.
        assertEquals("12,0,Onscreen1,,0,0,0,,{\\bord1.20\\blur0.36}{\\pos(1,2)\\fs12}Shop", drawn("Onscreen1", "{\\pos(1,2)\\fs12}Shop"))
        assertEquals(
            "12,0,Onscreen1,,0,0,0,,{\\bord1.60\\blur0.48}{\\pos(1,2)\\bord1.60}A{\\bord1.00}B{\\r\\bord1.60\\blur0.48}C",
            drawn("Onscreen1", "{\\pos(1,2)\\bord5}A{\\bord1}B{\\r}C"),
        )
    }

    @Test
    fun aFileThatSoftensOrThinsItsOwnOutlineIsLeftAlone() {
        for (words in listOf("{\\pos(1,2)\\blur0.6}Shop", "{\\pos(1,2)\\be1}Shop", "{\\pos(1,2)\\bord1}Shop", "{\\pos(1,2)\\p1}m 0 0 l 1 1"))
            assertEquals("12,0,Onscreen1,,0,0,0,,$words", drawn("Onscreen1", words))
    }

    @Test
    fun ofAWholeFileOnlyTheSignsGo() {
        val speech = "Dialogue: 0,0:00:01.00,0:00:02.00,Main,,0,0,0,,Hello\n"
        val sign = "Dialogue: 0,0:00:01.00,0:00:02.00,Main,,0,0,0,,{\\pos(1,2)}Shop\n"
        val signs = VeraSubtitleSigns.of(header + speech + sign)
        assertEquals((header + sign).trimEnd(), String(signs.drawnOnly(header + speech + sign)!!).trimEnd())
        assertNull(signs.drawnOnly(header + speech))
    }

    /** As Media3's own does it: a subtitle for each line, without its tags */
    private val reader = object : SubtitleParser.Factory {
        override fun supportsFormat(format: Format) = true
        override fun getCueReplacementBehavior(format: Format) = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
        override fun create(format: Format) = object : SubtitleParser {
            override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun parse(data: ByteArray, offset: Int, length: Int, o: SubtitleParser.OutputOptions, output: Consumer<CuesWithTiming>) {
                for (line in String(data, offset, length).lines().filter { it.startsWith("Dialogue:") }) {
                    val text = line.split(',', limit = if (format.initializationData.isEmpty()) 10 else 11).last().replace(Regex("""\{[^}]*\}"""), "")
                    output.accept(CuesWithTiming(listOf(Cue.Builder().setText(text).build()), 0, 4_000_000))
                }
            }
        }
    }

    /** What the player gets, and what libass gets from that */
    private fun played(format: Format, text: String): Pair<List<String>, List<String>> {
        val lines = VeraSignLines()
        val sink = VeraSignLinesTest.Sink()
        val words = ArrayList<String>()
        val bytes = text.toByteArray()
        VeraSubtitleClean.parserFactory(reader, signs = true, lines = lines).create(format)
            .parse(bytes, 0, bytes.size, SubtitleParser.OutputOptions.allCues()) { cwt ->
                for (cue in cwt.cues) {
                    val taken = VeraSignLines.take(cue.text!!, maxOf(0, cwt.startTimeUs / 1000), cwt.durationUs / 1000, sink)
                    words += VeraSubtitleSigns.read(cue.buildUpon().setText(taken ?: cue.text!!).build()).first.text.toString()
                }
            }
        return words to sink.told.map { if (it.startsWith("line")) "$it ${String(sink.last)}" else it.substringBefore(' ') }
    }

    @Test
    fun aVideosSignsTravelBehindTheirWords() {
        val inVideo = Format.Builder().setSampleMimeType(MimeTypes.TEXT_SSA)
            .setInitializationData(listOf(columns.toByteArray(), header.toByteArray())).build()
        assertEquals(listOf("Hello") to emptyList<String>(), played(inVideo, line("Main", "Hello")))
        assertEquals(listOf("Shop") to listOf("line 0 4000 12,0,Main,,0,0,0,,{\\pos(1,2)}Shop"), played(inVideo, line("Main", "{\\pos(1,2)}Shop")))
        val shape = "{\\pos(1,2)\\p1}m 0 0 l 1 1"
        assertEquals(listOf("") to listOf("line 0 4000 12,0,Main,,0,0,0,,$shape"), played(inVideo, line("Main", shape)))
    }

    @Test
    fun aFilesSignsGoAsOne() {
        val file = header + "Dialogue: 0,0:00:01.00,0:00:02.00,Main,,0,0,0,,Hello\nDialogue: 0,0:00:03.00,0:00:04.00,Main,,0,0,0,,{\\pos(1,2)}Shop\n"
        for (mime in listOf(MimeTypes.TEXT_SSA, VeraSubtitleClean.MIME_AUTO))
            assertEquals(listOf("Hello", "Shop") to listOf("file", "file"), played(Format.Builder().setSampleMimeType(mime).build(), file))
    }
}
