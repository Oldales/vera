package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.extractor.DefaultExtractorInput
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.text.SubtitleParser
import com.notdxbi.dxbi.tv.playback.VeraChapter
import com.notdxbi.dxbi.tv.playback.VeraChapters
import com.notdxbi.dxbi.tv.playback.VeraExtractors
import com.notdxbi.dxbi.tv.playback.VeraMkv
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

class VeraChaptersTest {

    private data class ParseResult(
        val chapters: List<VeraChapter>,
        val fonts: List<Pair<String, ByteArray>>,
        val seeks: List<Long>,
        val endedCleanly: Boolean,
        val error: Throwable? = null,
        val samples: Int = 0,
    )

    private fun fixtureBytes(name: String): ByteArray =
        requireNotNull(javaClass.classLoader?.getResourceAsStream("chapters/$name")) { "missing fixture $name" }
            .use { it.readBytes() }

    private fun runMkv(
        name: String,
        withFonts: Boolean = false,
        locale: Locale = Locale.ENGLISH,
        damage: (ByteArray) -> Unit = {},
    ): ParseResult {
        val prev = Locale.getDefault()
        Locale.setDefault(locale)
        try {
            val bytes = fixtureBytes(name).also(damage)
            var samples = 0
            val fonts = ArrayList<Pair<String, ByteArray>>()
            val chapters = ArrayList<VeraChapter>()
            val seeks = ArrayList<Long>()
            val extractor = VeraMkv(
                parsers = SubtitleParser.Factory.UNSUPPORTED,
                onFont = if (withFonts) { f, d -> fonts += f to d } else null,
                onChapters = { found -> chapters.addAll(found) },
            )
            val track = object : TrackOutput {
                override fun format(format: Format) {}
                override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
                    val buf = ByteArray(minOf(length, 4096))
                    return input.read(buf, 0, buf.size)
                }
                override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
                    data.skipBytes(length)
                }
                override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) { samples++ }
            }
            val out = object : ExtractorOutput {
                override fun track(id: Int, type: Int): TrackOutput = track
                override fun endTracks() {}
                override fun seekMap(seekMap: SeekMap) {}
            }
            extractor.init(out)

            var at = 0
            val reader = DataReader { b, o, n ->
                if (at >= bytes.size) C.RESULT_END_OF_INPUT
                else minOf(n, bytes.size - at).also { bytes.copyInto(b, o, at, at + it); at += it }
            }
            var input = DefaultExtractorInput(reader, 0L, bytes.size.toLong())
            val pos = PositionHolder()
            var steps = 0
            try {
                while (steps++ < 10_000) {
                    when (extractor.read(input, pos)) {
                        Extractor.RESULT_SEEK -> {
                            seeks += pos.position
                            at = pos.position.toInt().coerceIn(0, bytes.size)
                            input = DefaultExtractorInput(reader, pos.position, bytes.size.toLong())
                        }
                        Extractor.RESULT_END_OF_INPUT -> return ParseResult(chapters, fonts, seeks, endedCleanly = true, samples = samples)
                    }
                }
                return ParseResult(chapters, fonts, seeks, endedCleanly = true, samples = samples)
            } catch (e: Throwable) {
                return ParseResult(chapters, fonts, seeks, endedCleanly = false, error = e)
            }
        } finally {
            Locale.setDefault(prev)
        }
    }

    @Test
    fun readsBasicMkvChaptersWithoutFontsCallback() {
        val res = runMkv("chapters_basic.mkv", withFonts = false)
        assertTrue(res.endedCleanly)
        assertEquals(
            listOf(
                VeraChapter(0L, 30_000L, "Prologue"),
                VeraChapter(30_000L, 90_000L, "Intro"),
                VeraChapter(90_000L, 150_000L, "Chapter 02"),
                VeraChapter(150_000L, 180_000L, "Credits"),
            ),
            res.chapters,
        )
        assertTrue(res.fonts.isEmpty())
        val segs = VeraChapters.toSegments(res.chapters, 180_000L)
        assertEquals(
            listOf(
                Segment("intro", 30.0, 90.0),
                Segment("credits", 150.0, 180.0),
            ),
            segs,
        )
    }

    @Test
    fun attachmentBeforeChaptersSkipsFontBytesWithoutLibassAndKeepsThemWithLibass() {
        val noLibass = runMkv("chapters_attachment_before.mkv", withFonts = false)
        assertTrue(noLibass.endedCleanly)
        assertTrue("fonts must not be retained when onFont is null", noLibass.fonts.isEmpty())
        assertEquals(listOf("Cold Open", "Opening", "Main Story", "Ending"), noLibass.chapters.map { it.title })

        val withLibass = runMkv("chapters_attachment_before.mkv", withFonts = true)
        assertTrue(withLibass.endedCleanly)
        assertEquals(1, withLibass.fonts.size)
        assertEquals("TestFont.ttf", withLibass.fonts[0].first)
        assertEquals(4104, withLibass.fonts[0].second.size)
        assertEquals(listOf("Cold Open", "Opening", "Main Story", "Ending"), withLibass.chapters.map { it.title })
    }

    @Test
    fun picksDefaultEditionDropsHiddenAndDisabledAndPrefersLocaleDisplay() {
        val en = runMkv("chapters_editions_hidden.mkv", locale = Locale.ENGLISH)
        assertTrue(en.endedCleanly)
        assertEquals(
            listOf(
                VeraChapter(0L, 20_000L, "Recap"),
                VeraChapter(20_000L, 140_000L, "Act One"),
                VeraChapter(140_000L, 180_000L, "Ending"),
            ),
            en.chapters,
        )

        val fr = runMkv("chapters_editions_hidden.mkv", locale = Locale.FRENCH)
        assertTrue(fr.endedCleanly)
        assertEquals("Acte Un", fr.chapters[1].title)
    }

    @Test
    fun ignoresChaptersAfterFirstCluster() {
        val res = runMkv("chapters_after_cluster.mkv")
        assertTrue(res.endedCleanly)
        assertTrue("chapters after Cluster #1 must never be read or emitted", res.chapters.isEmpty())
    }

    @Test
    fun emptyAndSingleWholeFileChaptersHideAllUi() {
        val none = runMkv("chapters_none.mkv")
        assertTrue(none.endedCleanly)
        assertTrue(none.chapters.isEmpty())
        assertTrue(VeraChapters.forUi(none.chapters, 180_000L).isEmpty())

        val single = runMkv("chapters_single_whole.mkv")
        assertTrue(single.endedCleanly)
        assertEquals(1, single.chapters.size)
        assertTrue(VeraChapters.forUi(single.chapters, 180_000L).isEmpty())
        assertEquals(0, VeraChapters.cutFractions(single.chapters, 180_000L).size)
    }

    @Test
    fun damagedValuesAndLongTitlesAreCleanedAndTruncatedSafely() {
        val res = runMkv("chapters_damaged_values.mkv")
        assertTrue(res.endedCleanly)
        assertEquals(2, res.chapters.size)
        assertEquals(10_000L, res.chapters[0].startMs)
        assertEquals(60_000L, res.chapters[0].endMs)
        assertEquals(VeraChapters.MAX_TITLE_CHARS, res.chapters[0].title.length)
        assertTrue(res.chapters[0].title.startsWith("Long Title X"))
        assertTrue(res.chapters[0].title.endsWith("…"))
        assertFalse(res.chapters[0].title.contains('\n'))
        assertFalse(res.chapters[0].title.contains('\t'))
        assertEquals(VeraChapter(60_000L, 180_000L, "Second"), res.chapters[1])
    }

    @Test
    fun truncatedInsideChaptersNeverEmitsChaptersOrCorruptsState() {
        val res = runMkv("chapters_truncated.mkv")
        assertTrue("truncated file must not emit partial chapters", res.chapters.isEmpty())
        // EOF or ParserException is expected on a truncated stream, never NPE/OOM/index bugs.
        res.error?.let { err ->
            assertFalse("unexpected crash type: ${err.javaClass.name}", err is NullPointerException || err is IndexOutOfBoundsException || err is OutOfMemoryError)
        }
    }

    /** Media3 skips a part it doesn't know by its length: whatever is wrong inside one, the video plays as it did before */
    @Test
    fun damageInsideTheChaptersCostsTheChaptersNeverTheVideo() {
        val whole = runMkv("chapters_basic.mkv")
        assertTrue(whole.samples > 10)
        val wrong = ArrayList<String>()
        fun damaged(what: String, at: Int, vararg bytes: Int) {
            val res = runMkv("chapters_basic.mkv") { file -> bytes.forEachIndexed { i, b -> file[at + i] = b.toByte() } }
            if (!res.endedCleanly || res.samples != whole.samples || res.chapters.isNotEmpty())
                wrong += "$what: ${res.samples} of ${whole.samples} samples, ${res.chapters.size} chapters, ${res.error}"
        }
        damaged("a time of nine bytes", 486, 0x89)
        damaged("a name that runs on into the video", 611, 0x44, 0x00)
        damaged("a name of 256 MB", 611, 0x1F, 0xFF, 0xFF, 0xFE)
        damaged("an id that is none", 479, 0x00)
        assertEquals("", wrong.joinToString("\n"))
    }

    /** "Opening" is also what discs call a film's first scene */
    @Test
    fun aLongOpeningIsTheFilmAndNoIntro() {
        val film = listOf(VeraChapter(0L, 540_000L, "Opening"), VeraChapter(540_000L, 7_200_000L, "The Rest"))
        assertTrue(VeraChapters.toSegments(film, 7_200_000L).isEmpty())
    }

    @Test
    fun resetChaptersDropsInFlightEmissionFromPreviousLoad() {
        val bytes = fixtureBytes("chapters_basic.mkv")
        val seen = ArrayList<List<VeraChapter>>()
        val factory = VeraExtractors(onFont = null, onChapters = { seen += it }).apply {
            setSubtitleParserFactory(SubtitleParser.Factory.UNSUPPORTED)
        }
        val oldEmitter = factory.chaptersEmitter()
        val oldExtractor = VeraMkv(SubtitleParser.Factory.UNSUPPORTED, onFont = null, onChapters = oldEmitter)
        factory.resetChapters()
        val newEmitter = factory.chaptersEmitter()
        val newExtractor = VeraMkv(SubtitleParser.Factory.UNSUPPORTED, onFont = null, onChapters = newEmitter)

        fun drain(ex: Extractor) {
            val track = object : TrackOutput {
                override fun format(format: Format) {}
                override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
                    val buf = ByteArray(minOf(length, 4096))
                    return input.read(buf, 0, buf.size)
                }
                override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) = data.skipBytes(length)
                override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {}
            }
            ex.init(object : ExtractorOutput {
                override fun track(id: Int, type: Int): TrackOutput = track
                override fun endTracks() {}
                override fun seekMap(seekMap: SeekMap) {}
            })
            var at = 0
            val reader = DataReader { b, o, n ->
                if (at >= bytes.size) C.RESULT_END_OF_INPUT
                else minOf(n, bytes.size - at).also { bytes.copyInto(b, o, at, at + it); at += it }
            }
            var input = DefaultExtractorInput(reader, 0L, bytes.size.toLong())
            val pos = PositionHolder()
            while (true) when (ex.read(input, pos)) {
                Extractor.RESULT_SEEK -> { at = pos.position.toInt(); input = DefaultExtractorInput(reader, pos.position, bytes.size.toLong()) }
                Extractor.RESULT_END_OF_INPUT -> return
            }
        }

        drain(oldExtractor)
        assertTrue("stale extractor from before reload must not emit", seen.isEmpty())
        drain(newExtractor)
        assertEquals(1, seen.size)
        assertEquals(4, seen[0].size)
    }

    @Test
    fun classifyIsStrictAndRejectsAmbiguousNames() {
        for (bad in listOf("", "Chapter 01", "Chapter 02", "Prologue", "Epilogue", "Cold Open", "Teaser", "Post-credits", "Part 1", "Scene 1", "Preview", "Next episode preview")) {
            assertNull("expected null for '$bad'", VeraChapters.classify(bad))
        }
        assertEquals("intro", VeraChapters.classify("  Intro  "))
        assertEquals("intro", VeraChapters.classify("OPENING"))
        assertEquals("intro", VeraChapters.classify("OP 1"))
        assertEquals("intro", VeraChapters.classify("Opening Theme"))
        assertEquals("recap", VeraChapters.classify("Recap"))
        assertEquals("recap", VeraChapters.classify("Previously On"))
        assertEquals("credits", VeraChapters.classify("Credits"))
        assertEquals("credits", VeraChapters.classify("End Credits"))
        assertEquals("credits", VeraChapters.classify("ED"))
        assertEquals("credits", VeraChapters.classify("Ending Theme"))
        assertEquals("credits", VeraChapters.classify("Outro"))
    }

    @Test
    fun toSegmentsRejectsBogusDurationAndComputesMissingEnds() {
        val bogus = listOf(
            VeraChapter(0L, 120_000L, "Intro"),    // 66% of 180s -> rejected (> 40%)
            VeraChapter(20_000L, 40_000L, "Credits"), // first half -> rejected
        )
        assertTrue(VeraChapters.toSegments(bogus, 180_000L).isEmpty())

        val openEnd = listOf(
            VeraChapter(30_000L, -1L, "Intro"),
            VeraChapter(90_000L, -1L, "Main"),
            VeraChapter(150_000L, -1L, "Credits"),
        )
        assertEquals(
            listOf(Segment("intro", 30.0, 90.0), Segment("credits", 150.0, -1.0)),
            VeraChapters.toSegments(openEnd, 180_000L),
        )
        assertTrue(VeraChapters.toSegments(openEnd, 0L).isEmpty())
    }

    @Test
    fun cutFractionsAndIndexAtMatchChapterBoundaries() {
        val list = listOf(
            VeraChapter(0L, 30_000L, "One"),
            VeraChapter(30_000L, 90_000L, "Two"),
            VeraChapter(90_000L, 180_000L, "Three"),
        )
        val cuts = VeraChapters.cutFractions(list, 180_000L)
        assertEquals(2, cuts.size)
        assertEquals(30_000f / 180_000f, cuts[0], 0.0001f)
        assertEquals(90_000f / 180_000f, cuts[1], 0.0001f)
        assertEquals(0, VeraChapters.indexAt(list, 0L))
        assertEquals(0, VeraChapters.indexAt(list, 29_999L))
        assertEquals(1, VeraChapters.indexAt(list, 30_000L))
        assertEquals(2, VeraChapters.indexAt(list, 179_999L))
        assertEquals(-1, VeraChapters.indexAt(list, 180_000L))
    }
}
