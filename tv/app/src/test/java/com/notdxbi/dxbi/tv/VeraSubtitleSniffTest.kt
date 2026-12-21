package com.notdxbi.dxbi.tv

import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.DefaultSubtitleParserFactory
import androidx.media3.extractor.text.SubtitleParser
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import com.notdxbi.dxbi.tv.playback.VeraSubtitleClean

class VeraSubtitleSniffTest {

    private fun fixtureBytes(name: String): ByteArray {
        val dir = System.getProperty("vera.fixturesDir") ?: "../../vera/test/fixtures"
        val file = File(dir, "subtitles/$name")
        assertTrue("Missing subtitle fixture: ${file.absolutePath}", file.isFile)
        return file.readBytes()
    }

    private data class RecordedParse(val mime: String?, val bytes: ByteArray)

    private fun recordingDelegate(recorded: MutableList<RecordedParse>): SubtitleParser.Factory =
        object : SubtitleParser.Factory {
            override fun supportsFormat(format: Format): Boolean = format.sampleMimeType != VeraSubtitleClean.MIME_AUTO
            override fun getCueReplacementBehavior(format: Format): Int = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun create(format: Format): SubtitleParser = object : SubtitleParser {
                override fun getCueReplacementBehavior(): Int = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
                override fun parse(
                    data: ByteArray,
                    offset: Int,
                    length: Int,
                    outputOptions: SubtitleParser.OutputOptions,
                    output: androidx.media3.common.util.Consumer<CuesWithTiming>,
                ) {
                    recorded += RecordedParse(format.sampleMimeType, data.copyOfRange(offset, offset + length))
                }
            }
        }

    @Test
    fun subtitleMimeClassifiesKnownExtensionsAndReturnsAutoSentinelForUnknown() {
        assertEquals(MimeTypes.TEXT_VTT, VeraSubtitleClean.subtitleMime("https://subs.example/en.vtt"))
        assertEquals(MimeTypes.TEXT_VTT, VeraSubtitleClean.subtitleMime("https://subs.example/en.VTT?token=1#top"))
        assertEquals(MimeTypes.TEXT_SSA, VeraSubtitleClean.subtitleMime("https://subs.example/anime.ass?sig=abc"))
        assertEquals(MimeTypes.TEXT_SSA, VeraSubtitleClean.subtitleMime("https://subs.example/anime.ssa"))
        assertEquals(MimeTypes.APPLICATION_TTML, VeraSubtitleClean.subtitleMime("https://subs.example/sub.ttml"))
        assertEquals(MimeTypes.APPLICATION_TTML, VeraSubtitleClean.subtitleMime("https://subs.example/sub.dfxp"))
        assertEquals(MimeTypes.APPLICATION_SUBRIP, VeraSubtitleClean.subtitleMime("https://subs.example/movie.srt"))
        assertEquals(VeraSubtitleClean.MIME_AUTO, VeraSubtitleClean.subtitleMime("https://addon.example/subtitles/987654"))
        assertEquals(VeraSubtitleClean.MIME_AUTO, VeraSubtitleClean.subtitleMime("https://addon.example/download.php?id=42"))
    }

    @Test
    fun defaultFactoryUsesMergeBehaviorForAllFourTextFormats() {
        val defaultFactory = DefaultSubtitleParserFactory()
        val wrapped = VeraSubtitleClean.parserFactory(defaultFactory)
        val autoFormat = Format.Builder().setSampleMimeType(VeraSubtitleClean.MIME_AUTO).build()
        assertTrue(wrapped.supportsFormat(autoFormat))
        assertEquals(Format.CUE_REPLACEMENT_BEHAVIOR_MERGE, wrapped.getCueReplacementBehavior(autoFormat))
        for (mime in listOf(MimeTypes.TEXT_VTT, MimeTypes.TEXT_SSA, MimeTypes.APPLICATION_TTML, MimeTypes.APPLICATION_SUBRIP)) {
            val fmt = Format.Builder().setSampleMimeType(mime).build()
            assertEquals(Format.CUE_REPLACEMENT_BEHAVIOR_MERGE, defaultFactory.getCueReplacementBehavior(fmt))
        }
    }

    @Test
    fun sniffsExtensionlessVttAssAndSrtFixturesAndCleansAssDrawings() {
        val recorded = mutableListOf<RecordedParse>()
        val factory = VeraSubtitleClean.parserFactory(recordingDelegate(recorded))
        val autoFormat = Format.Builder().setSampleMimeType(VeraSubtitleClean.MIME_AUTO).build()

        // VTT with no extension
        val vtt = fixtureBytes("sample_vtt")
        factory.create(autoFormat).parse(vtt, 0, vtt.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.TEXT_VTT, recorded.last().mime)
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Hello from extensionless WebVTT"))

        // ASS with no extension: sniffed as TEXT_SSA AND vector drawing stripped dynamically
        val ass = fixtureBytes("sample_ass")
        factory.create(autoFormat).parse(ass, 0, ass.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.TEXT_SSA, recorded.last().mime)
        val assText = String(recorded.last().bytes, Charsets.UTF_8)
        assertTrue(assText.contains("Hello from extensionless ASS"))
        assertFalse(assText.contains("m 0 0 l 100 0 100 100"))

        // SRT with no extension
        val srt = fixtureBytes("sample_srt_utf8")
        factory.create(autoFormat).parse(srt, 0, srt.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.APPLICATION_SUBRIP, recorded.last().mime)
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Hello from UTF-8 SRT"))

        // TTML with no extension
        val ttml = """<?xml version="1.0" encoding="UTF-8"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1s" end="3s">Hi TTML</p></div></body></tt>""".toByteArray(Charsets.UTF_8)
        factory.create(autoFormat).parse(ttml, 0, ttml.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.APPLICATION_TTML, recorded.last().mime)

        // Non-UTF-8 TTML rewrites XML prolog encoding attribute to UTF-8 after transcoding
        val latin1Ttml = """<?xml version="1.0" encoding="ISO-8859-1"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1s" end="3s">Café</p></div></body></tt>"""
            .toByteArray(Charsets.ISO_8859_1)
        factory.create(autoFormat).parse(latin1Ttml, 0, latin1Ttml.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.APPLICATION_TTML, recorded.last().mime)
        val decodedTtml = String(recorded.last().bytes, Charsets.UTF_8)
        assertTrue(decodedTtml.contains("""encoding="UTF-8""""))
        assertTrue(decodedTtml.contains("Café"))

        // Shift_JIS TTML honors declared XML encoding instead of guessing 1252/1251
        val shiftJis = java.nio.charset.Charset.forName("Shift_JIS")
        val sjisTtml = """<?xml version="1.0" encoding="Shift_JIS"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1s" end="3s">こんにちは</p></div></body></tt>"""
            .toByteArray(shiftJis)
        factory.create(autoFormat).parse(sjisTtml, 0, sjisTtml.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.APPLICATION_TTML, recorded.last().mime)
        val decodedSjis = String(recorded.last().bytes, Charsets.UTF_8)
        assertTrue(decodedSjis.contains("""encoding="UTF-8""""))
        assertTrue(decodedSjis.contains("こんにちは"))
    }

    @Test
    fun embeddedTracksPassStraightThroughWithoutSniffing() {
        val recorded = mutableListOf<RecordedParse>()
        val factory = VeraSubtitleClean.parserFactory(recordingDelegate(recorded))

        // Embedded MKV ASS single-cue packet has no [Script Info] header
        val embeddedAss = Format.Builder()
            .setSampleMimeType(MimeTypes.TEXT_SSA)
            .setInitializationData(listOf("Format: Layer, Start, End, Text".toByteArray()))
            .build()
        val packet = "1,0,Default,,0,0,0,,Normal MKV line".toByteArray(Charsets.UTF_8)
        factory.create(embeddedAss).parse(packet, 0, packet.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.TEXT_SSA, recorded.last().mime)
        assertArrayEquals(packet, recorded.last().bytes)

        // Embedded binary PGS track passes untouched (no UTF-8/legacy transcoding)
        val pgsFormat = Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_PGS).build()
        val binaryPgs = byteArrayOf(0x16, 0x00, 0xFF.toByte(), 0xFE.toByte(), 0x80.toByte(), 0xC1.toByte())
        factory.create(pgsFormat).parse(binaryPgs, 0, binaryPgs.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.APPLICATION_PGS, recorded.last().mime)
        assertArrayEquals(binaryPgs, recorded.last().bytes)
    }

    @Test
    fun decodesAllSrtEncodingsToValidUtf8() {
        val recorded = mutableListOf<RecordedParse>()
        val factory = VeraSubtitleClean.parserFactory(recordingDelegate(recorded))
        val srtFormat = Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_SUBRIP).build()
        val autoFormat = Format.Builder().setSampleMimeType(VeraSubtitleClean.MIME_AUTO).build()

        // UTF-8 without BOM
        val utf8 = fixtureBytes("sample_srt_utf8")
        factory.create(srtFormat).parse(utf8, 0, utf8.size, SubtitleParser.OutputOptions.allCues()) {}
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Hello from UTF-8 SRT — naïve café"))

        // UTF-8 with BOM
        val utf8Bom = fixtureBytes("sample_srt_utf8_bom")
        factory.create(autoFormat).parse(utf8Bom, 0, utf8Bom.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.APPLICATION_SUBRIP, recorded.last().mime)
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Hello from UTF-8 SRT — naïve café"))

        // UTF-16LE with BOM
        val utf16Bom = fixtureBytes("sample_srt_utf16le_bom")
        factory.create(srtFormat).parse(utf16Bom, 0, utf16Bom.size, SubtitleParser.OutputOptions.allCues()) {}
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Hello from UTF-8 SRT — naïve café"))

        // UTF-16LE without BOM
        val utf16NoBom = fixtureBytes("sample_srt_utf16le_nobom")
        factory.create(srtFormat).parse(utf16NoBom, 0, utf16NoBom.size, SubtitleParser.OutputOptions.allCues()) {}
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Hello from UTF-8 SRT — naïve café"))
        factory.create(autoFormat).parse(utf16NoBom, 0, utf16NoBom.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.APPLICATION_SUBRIP, recorded.last().mime)
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Hello from UTF-8 SRT — naïve café"))

        // Windows-1252 (French accents) — no language hint needed
        val win1252 = fixtureBytes("sample_srt_win1252")
        factory.create(srtFormat).parse(win1252, 0, win1252.size, SubtitleParser.OutputOptions.allCues()) {}
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Café crème, déjà vu — c'est très été !"))
        factory.create(autoFormat).parse(win1252, 0, win1252.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.APPLICATION_SUBRIP, recorded.last().mime)
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Café crème, déjà vu — c'est très été !"))

        // Windows-1251 (Cyrillic) — no language hint needed
        val win1251 = fixtureBytes("sample_srt_win1251")
        factory.create(srtFormat).parse(win1251, 0, win1251.size, SubtitleParser.OutputOptions.allCues()) {}
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Привет, мир! Как твои дела?"))
        factory.create(autoFormat).parse(win1251, 0, win1251.size, SubtitleParser.OutputOptions.allCues()) {}
        assertEquals(MimeTypes.APPLICATION_SUBRIP, recorded.last().mime)
        assertTrue(String(recorded.last().bytes, Charsets.UTF_8).contains("Привет, мир! Как твои дела?"))
    }
}
