package com.notdxbi.dxbi.tv

import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.text.Cue
import androidx.media3.common.util.Consumer
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser
import com.notdxbi.dxbi.tv.playback.SignLook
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
        for (line in listOf(line("Hidden", ">Ignite"), line("Hidden", "{\\pos(3,4)}>Ignite"), line("Main", "{\\alpha&HFF&}note"), line("Main", "{\\pos(3,4)\\fs0}note"))) {
            assertEquals("", words(inVideo.mark(line)))
        }
        assertEquals(line("Hidden", "") + "\r\n", inVideo.mark(line("Hidden", ">Ignite") + "\r\n"))
        // one that fades in does show, and one with only its outline
        assertNotNull(look("Main", "{\\pos(3,4)\\alpha&HFF&\\t(0,300,\\alpha&H00&)}Sign"))
        assertEquals(0x00FFFFFF, look("Main", "{\\pos(3,4)\\1a&HFF&}Sign")!!.color)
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
}
