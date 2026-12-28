package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.Consumer
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser
import com.notdxbi.dxbi.tv.playback.VeraOwnText
import com.notdxbi.dxbi.tv.playback.VeraPacked
import com.notdxbi.dxbi.tv.playback.VeraPictures
import com.notdxbi.dxbi.tv.playback.VeraTextTap
import com.notdxbi.dxbi.tv.playback.VeraTextTracks
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy
import java.util.concurrent.Executor
import kotlin.random.Random

/** Picture subtitles stay as they are in the file until their track is on (vera/proofs/SubtitleKeptSpec.lean) */
class VeraPicturesTest {
    /** An unpacker that remembers what it was given since it last started anew, as DVB's does. "!" is fresh, "-" shows nothing. */
    private class Pages : VeraPictures {
        val done = ArrayList<String>()
        private var page = ""
        override fun reset() { page = "?" }
        override fun unpack(data: ByteArray, start: Long, show: Boolean): List<VeraTextTracks.Line> {
            val words = String(data).substringBefore(' ')
            page = if (words.startsWith('!')) words else page + words
            done += words
            return if (show && words != "-") listOf(VeraTextTracks.Line(start, C.TIME_UNSET, page.toByteArray())) else emptyList()
        }
    }

    private val pages = Pages()
    private val waiting = ArrayDeque<Runnable>()
    private var atOnce = true
    private val worker = Executor { if (atOnce) it.run() else waiting += it }
    private val tracks = VeraTextTracks(MOST, worker).apply { has("5", pages) }

    private fun add(start: Int, words: String, id: String = "5") = tracks.add(id, start * S, C.TIME_UNSET, words.toByteArray(), fresh = words.startsWith('!'))
    private fun read(id: String = "5") = generateSequence { tracks.next(id) }.map { String(it.data) }.toList()

    // ---- How much is kept

    @Test
    fun `thirty tracks of pictures of a 4K disc stay whole, and none is unpacked while it's off`() {
        val all = (1..30).map { "$it" to Pages() }
        for ((id, p) in all) tracks.has(id, p)
        // (one or two lines and the empty one after it, every 4 s: two and a half minutes behind and ahead. 7 KB is what such a
        // PGS picture of 24 KB takes here on average, and 13 KB what Media3's PNG of it does)
        val picture = "!p".padEnd(7 * 1024).toByteArray()
        var bytes = 0
        for (i in 0 until 38) for ((id, _) in all) {
            tracks.add(id, i * 4 * S, C.TIME_UNSET, picture)
            tracks.add(id, (i * 4 + 3) * S, C.TIME_UNSET, "! ".toByteArray())
            bytes += picture.size + 2
        }
        assertTrue("$bytes", bytes < MOST / 2)
        for ((id, p) in all) {
            assertEquals(emptyList<String>(), p.done)
            assertEquals("$id is whole", true, tracks.open(id, 60 * S))
            assertEquals("the one on screen, and 23 with their empty ones", 47, read(id).size)
            tracks.close(id)
        }
    }

    @Test
    fun `only a few are unpacked ahead of the player`() {
        for (i in 0 until 20) add(i, "!$i")
        tracks.open("5", 0)
        assertEquals(emptyList<String>(), pages.done)
        assertEquals("!0", String(tracks.next("5", keep = true)!!.data))
        assertEquals(4, pages.done.size)
        tracks.next("5")
        assertEquals(5, pages.done.size)
    }

    // ---- What comes out

    @Test
    fun `turned on, the picture on screen comes and those after it`() {
        add(1, "!a"); add(5, "!b"); add(20, "!c")
        assertEquals(true, tracks.open("5", 10 * S))
        assertEquals(listOf("!b", "!c"), read())
        assertEquals("the one that's over isn't unpacked", listOf("!b", "!c"), pages.done)
    }

    @Test
    fun `a page that only changed comes with what was on it, and that doesn't show by itself`() {
        add(1, "!a"); add(2, "!b"); add(3, "c"); add(5, "d"); add(20, "e")
        tracks.open("5", 10 * S)
        assertEquals(listOf("!bcd", "!bcde"), read())
        tracks.jump(3 * S + 500_000)
        assertEquals(listOf("!bc", "!bcd", "!bcde"), read())
    }

    @Test
    fun `what the video has passed goes, but not what the page is made of`() {
        add(1, "!a"); add(10, "!b"); add(30, "c"); add(50, "d"); add(100, "e")
        tracks.passed(120 * S)
        tracks.open("5", 55 * S)
        assertEquals(listOf("!bcd", "!bcde"), read())
        tracks.jump(0)
        assertEquals("a is gone", listOf("!b", "!bc", "!bcd", "!bcde"), read())
    }

    @Test
    fun `after a gap a page isn't made of what was before it`() {
        tracks.begin(0)
        add(1, "!a"); add(2, "b")
        tracks.open("5", 0)
        assertEquals(listOf("!a", "!ab"), read())
        tracks.begin(500 * S)
        tracks.jump(500 * S)
        add(501, "c"); add(502, "!d")
        assertEquals(listOf("?c", "!d"), read().takeLast(2))
        tracks.passed(500 * S)
        tracks.jump(0)
        assertEquals("nor does the old one stay", listOf("?c", "!d"), read())
    }

    @Test
    fun `loaded again, a picture isn't read twice`() {
        val load = { add(1, "!a"); add(5, "b"); add(9, "c") }
        load()
        tracks.open("5", 0)
        assertEquals(3, read().size)
        tracks.begin(0)
        load()
        assertEquals(emptyList<String>(), read())
        add(12, "d")
        assertEquals(listOf("!abcd"), read())
    }

    @Test
    fun `kept, a picture is much smaller than in the file, and comes out the same`() {
        // (as PGS has it: runs of a colour, two to four bytes each, with some single ones at the edges)
        val row = ByteArray(240) { i -> if (i % 4 == 0) 0 else if (i % 4 == 1) (0x80 or (i % 23)).toByte() else (i % 9).toByte() }
        val inFile = ByteArray(row.size * 100) { row[(it + it / row.size * 4) % row.size] }
        val kept = VeraPictures.pack(inFile)
        assertTrue("${kept.size}", kept.size * 3 < inFile.size)
        assertArrayEquals(inFile, VeraPictures.unpacked(kept))
        assertArrayEquals("the same each time, so one that loads again is known", kept, VeraPictures.pack(inFile))
        for (small in listOf(ByteArray(0), byteArrayOf(5), Random(1).nextBytes(5000))) {
            val packed = VeraPictures.pack(small)
            assertTrue(packed.size <= small.size + 1)
            assertArrayEquals(small, VeraPictures.unpacked(packed))
        }
    }

    // ---- On the other thread

    @Test
    fun `it isn't over while one is being unpacked`() {
        atOnce = false
        add(1, "!a")
        tracks.open("5", 0)
        assertNull(tracks.next("5"))
        assertFalse(tracks.over("5"))
        waiting.removeFirst().run()
        assertFalse(tracks.over("5"))
        assertEquals(listOf("!a"), read())
        assertTrue(tracks.over("5"))
    }

    @Test
    fun `one that was being unpacked when the player jumped doesn't come`() {
        atOnce = false
        var jump = true
        val slow = object : VeraPictures by pages {
            override fun unpack(data: ByteArray, start: Long, show: Boolean) = pages.unpack(data, start, show).also {
                if (jump) { jump = false; tracks.jump(21 * S) }
            }
        }
        tracks.has("6", slow)
        add(1, "!a", "6"); add(20, "!b", "6")
        tracks.open("6", 0)
        assertNull(tracks.next("6"))
        waiting.removeFirst().run()
        assertEquals(listOf("!b"), read("6"))
        assertTrue(tracks.over("6"))
    }

    @Test
    fun `with the real worker they all come, in order`() {
        val real = VeraTextTracks(MOST).apply { has("5", pages) }
        for (i in 0 until 50) real.add("5", i * S, C.TIME_UNSET, "!$i".toByteArray())
        real.open("5", 0)
        val out = ArrayList<String>()
        val until = System.nanoTime() + 5_000_000_000
        assertEquals("the first one is there the first time it's asked for", "!0", String(real.next("5")!!.data).also { out += it })
        while (!real.over("5") && System.nanoTime() < until) real.next("5")?.let { out += String(it.data) } ?: Thread.sleep(1)
        assertEquals((0 until 50).map { "!$it" }, out)
    }

    // ---- Out of the file

    /** Media3's own can't run here (it draws), so this says which kinds there are and fails when asked to unpack */
    private val parsers = object : SubtitleParser.Factory {
        override fun supportsFormat(format: Format) = format.sampleMimeType in PICTURES || format.sampleMimeType == MimeTypes.APPLICATION_SUBRIP
        override fun getCueReplacementBehavior(format: Format) = Format.CUE_REPLACEMENT_BEHAVIOR_REPLACE
        override fun create(format: Format): SubtitleParser = object : SubtitleParser {
            override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_REPLACE
            override fun reset() = error("unpacked")
            override fun parse(data: ByteArray, offset: Int, length: Int, options: SubtitleParser.OutputOptions, output: Consumer<CuesWithTiming>) =
                error("unpacked")
        }
    }

    @Test
    fun `Media3 is told it can't unpack pictures, and still does words`() {
        val packed = VeraPictures.packed(parsers)
        for (mime in PICTURES) assertFalse(packed.supportsFormat(format(mime)))
        assertTrue(packed.supportsFormat(format(MimeTypes.APPLICATION_SUBRIP)))
        assertFalse(packed.supportsFormat(format(MimeTypes.TEXT_VTT)))
    }

    @Test
    fun `a picture track goes to the lines as it is, and Media3 only hears of the track`() {
        for (mime in PICTURES) {
            val kept = VeraTextTracks(MOST, worker)
            val told = ArrayList<Format>()
            val media3 = fake<TrackOutput> { name, args -> if (name == "format") told += args[0] as Format else error(name) }
            lateinit var out: ExtractorOutput
            val reader = fake<Extractor> { name, args -> if (name == "init") out = args[0] as ExtractorOutput else error(name) }
            VeraTextTap(reader, kept, parsers).init(fake { name, _ -> if (name == "track") media3 else error(name) })
            val track = out.track(7, C.TRACK_TYPE_TEXT)
            track.format(format(mime))
            assertEquals(MimeTypes.APPLICATION_MEDIA3_CUES, told.single().sampleMimeType)
            assertEquals(mime, told.single().codecs)
            assertEquals(Format.CUE_REPLACEMENT_BEHAVIOR_REPLACE, told.single().cueReplacementBehavior)
            assertEquals(Format.OFFSET_SAMPLE_RELATIVE, told.single().subsampleOffsetUs)
            track.sampleData(ParsableByteArray(ByteArray(9000)), 9000)
            track.sampleMetadata(1 * S, C.BUFFER_FLAG_KEY_FRAME, 9000, 0, null)
            assertEquals(true, kept.open("7", 0))
            assertFalse(kept.over("7"))
        }
    }

    @Test
    fun `a picture in parts, with some of the next one behind it`() {
        val packed = VeraPacked()
        packed.add(ParsableByteArray(byteArrayOf(1, 2)), 2)
        val file = DataReader { to, at, _ -> to[at] = 3; to[at + 1] = 4; 2 }
        assertEquals(2, packed.add(file, 5, false))
        packed.add(ParsableByteArray(byteArrayOf(5)), 1)
        assertArrayEquals(byteArrayOf(1, 2, 3, 4), packed.take(4, 1))
        packed.add(ParsableByteArray(byteArrayOf(6)), 1)
        assertArrayEquals(byteArrayOf(5, 6), packed.take(2, 0))
    }

    @Test
    fun `a DVB page that starts anew is told from one that changes`() {
        fun page(state: Int, id: Int = 2) = byteArrayOf(0x0F, 0x10, 0, id.toByte(), 0, 2, 30, (0x10 or (state shl 2)).toByte())
        val display = byteArrayOf(0x0F, 0x14, 0, 2, 0, 1, 0)
        assertFalse(VeraPictures.freshDvb(page(0), 2))
        assertTrue(VeraPictures.freshDvb(page(1), 2))
        assertTrue(VeraPictures.freshDvb(display + page(2), 2))
        assertFalse("another page", VeraPictures.freshDvb(page(1, id = 3), 2))
        assertFalse(VeraPictures.freshDvb(display, 2))
        assertFalse("cut off", VeraPictures.freshDvb(page(1).copyOf(7), 2))
        assertFalse(VeraPictures.freshDvb(ByteArray(0), 2))
    }

    // ---- In the player

    private val calls = ArrayList<String>()
    private val theirs = fake<SampleStream> { name, _ -> error(name) }

    @Suppress("UNCHECKED_CAST")
    private val inner = fake<MediaPeriod> { name, args ->
        when (name) {
            "getBufferedPositionUs" -> C.TIME_END_OF_SOURCE
            "seekToUs" -> args[0].also { calls += "seek" }
            "selectTracks" -> {
                val picked = args[0] as Array<ExoTrackSelection?>
                val streams = args[2] as Array<SampleStream?>
                for (i in picked.indices) streams[i] = if (picked[i] == null) null else theirs
                args[4]
            }
            else -> error(name)
        }
    }

    private fun picked(id: String, mime: String): ExoTrackSelection {
        val format = Format.Builder().setId(id).setSampleMimeType(mime).build()
        return fake { name, _ -> if (name == "getSelectedFormat") format else error(name) }
    }

    @Test
    fun `off, on and to another, the video never loads again, and a jump brings the right picture`() {
        tracks.has("6", Pages())
        for (id in listOf("5", "6")) { add(1, "!a$id", id); add(5, "!b$id", id); add(20, "!c$id", id) }
        val period = VeraOwnText.Period(inner, tracks, false, { calls += "reload" }) {
            it.selectedFormat.sampleMimeType == MimeTypes.APPLICATION_MEDIA3_CUES
        }
        val video = picked("1", "video/hevc")
        val streams = arrayOfNulls<SampleStream>(2)
        var before: ExoTrackSelection? = null
        fun pick(text: ExoTrackSelection?) {
            period.selectTracks(arrayOf(video, text), booleanArrayOf(streams[0] != null, before === text), streams, BooleanArray(2), 7 * S)
            before = text
        }
        fun shown(): List<String> {
            val buffer = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
            val out = ArrayList<String>()
            while (true) {
                buffer.clear()
                when (streams[1]!!.readData(FormatHolder(), buffer, 0)) {
                    C.RESULT_FORMAT_READ -> continue
                    C.RESULT_NOTHING_READ -> error("nothing is left to wait for")
                    else -> if (buffer.isEndOfStream) return out else {
                        buffer.flip()
                        out += String(ByteArray(buffer.data!!.remaining()).also { buffer.data!!.get(it) })
                    }
                }
            }
        }
        val one = picked("5", MimeTypes.APPLICATION_MEDIA3_CUES)
        val other = picked("6", MimeTypes.APPLICATION_MEDIA3_CUES)
        pick(null)
        pick(one)
        assertEquals(listOf("!b5", "!c5"), shown())
        pick(null)
        pick(one)
        assertEquals(listOf("!b5", "!c5"), shown())
        pick(other)
        assertEquals(listOf("!b6", "!c6"), shown())
        assertEquals("no reload", emptyList<String>(), calls)
        period.seekToUs(21 * S)
        assertEquals(listOf("!c6"), shown())
        assertEquals(listOf("seek"), calls)
    }

    private fun format(mime: String): Format = Format.Builder().setId("7").setSampleMimeType(mime).build()

    private inline fun <reified T> fake(crossinline answer: (String, Array<out Any?>) -> Any?): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, m, args ->
            answer(m.name, args ?: emptyArray()).takeIf { m.returnType != Void.TYPE }
        } as T

    private companion object {
        const val S = 1_000_000L
        const val MOST = 24 shl 20
        val PICTURES = listOf(MimeTypes.APPLICATION_PGS, MimeTypes.APPLICATION_VOBSUB, MimeTypes.APPLICATION_DVBSUBS)
    }
}
