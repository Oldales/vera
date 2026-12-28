package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.Consumer
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.RendererConfiguration
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource.MediaPeriodId
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser
import com.notdxbi.dxbi.tv.playback.VeraMediaPictures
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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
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

    // ---- Back ten seconds

    @Test
    fun `ten seconds back unpacks nothing twice, and all of it comes once more`() {
        for (i in 0..90) add(i, "!$i")
        tracks.open("5", 0)
        assertEquals(91, read().size)
        tracks.passed(40 * S)
        assertEquals("all that has loaded was unpacked once", 91, pages.done.size)
        for (at in listOf(30, 20, 35)) {
            tracks.jump(at * S)
            assertEquals((at - 1..90).map { "!$it" }, read())
        }
        assertEquals("and never again", 91, pages.done.size)
        add(91, "!91")
        assertEquals(listOf("!91"), read())
        assertEquals(92, pages.done.size)
    }

    @Test
    fun `without room for all, the next ones after a jump back are the ones that are there`() {
        // (ten bytes each: room for 40 of them)
        val few = VeraTextTracks(MOST, worker, mostShown = 400).apply { has("5", pages) }
        for (i in 0..90) few.add("5", i * S, C.TIME_UNSET, "!$i".padEnd(10, '.').toByteArray())
        fun all() = generateSequence { few.next("5") }.map { String(it.data).trimEnd('.') }.toList()
        few.open("5", 0)
        assertEquals(91, all().size)
        for (at in listOf(60, 50, 55)) {
            few.jump(at * S)
            all()
            pages.done.clear()
            few.jump(at * S)
            assertEquals((at - 1..90).map { "!$it" }, all())
            val again = pages.done.map { it.trimEnd('.').drop(1).toInt() }
            assertTrue("$at: $again", again.size <= 92 - at)
            assertTrue("$at: $again", again.none { it < at + 9 })
        }
    }

    @Test
    fun `a track that is turned off isn't kept unpacked`() {
        add(1, "!a"); add(5, "!b")
        tracks.open("5", 0)
        read()
        tracks.close("5")
        tracks.open("5", 0)
        assertEquals(listOf("!a", "!b"), read())
        assertEquals(listOf("!a", "!b", "!a", "!b"), pages.done)
    }

    @Test
    fun `whatever is still unpacked, a jump shows what the whole file would`() {
        val random = Random(7)
        repeat(300) { round ->
            val some = VeraTextTracks(MOST, worker, mostShown = random.nextInt(200)).apply { has("5", Pages()) }
            val words = List(30) { if (it == 0 || random.nextInt(4) == 0) "!$it" else "+$it" }
            val whole = words.runningReduce { page, now -> if (now.startsWith('!')) now else page + now }
            words.forEachIndexed { i, it -> some.add("5", i * S, C.TIME_UNSET, it.toByteArray(), fresh = it.startsWith('!')) }
            some.open("5", 0)
            repeat(8) {
                val at = random.nextInt(1, 30)
                some.jump(at * S)
                val count = random.nextInt(1, 32)
                assertEquals("round $round", whole.drop(at - 1).take(count), generateSequence { some.next("5") }.take(count).map { String(it.data) }.toList())
            }
        }
    }

    // ---- What a new DVB page leaves as it is

    /** Shows what Media3's `DvbParser` would draw from, by its rules: "size of the screen/shapes of the ancillary page/page" */
    private class Dvb : VeraPictures {
        private var display = "?"
        private val shared = sortedMapOf<Int, Int>()
        private var page = ""
        var done = 0
        override fun reset() { display = "?"; shared.clear(); page = "" }
        override fun unpack(data: ByteArray, start: Long, show: Boolean): List<VeraTextTracks.Line> {
            val all = VeraPictures.unpacked(data)
            var at = 0
            while (at < all.size) {
                val kind = all[at + 1].toInt()
                val of = all[at + 3].toInt()
                val from = at + 6
                when {
                    kind == 0x14 && of == 2 -> display = "${all[from]}"
                    kind == 0x10 && of == 2 -> if (all[from + 1].toInt() and 0x0C != 0) page = ""
                    kind == 0x13 && of == 2 -> page += all[from + 1]
                    kind == 0x13 && of == 3 -> shared[all[from + 1].toInt()] = all[from + 2].toInt()
                }
                at = from + all[at + 5]
            }
            done++
            return if (show) listOf(VeraTextTracks.Line(start, C.TIME_UNSET, "$display/${shared.values.joinToString("")}/$page".toByteArray())) else emptyList()
        }
    }

    private fun segment(kind: Int, page: Int, vararg says: Int) =
        byteArrayOf(0x0F, kind.toByte(), 0, page.toByte(), 0, says.size.toByte()) + ByteArray(says.size) { says[it].toByte() }

    private fun screen(size: Int) = segment(0x14, 2, size)
    private fun newPage() = segment(0x10, 2, 30, 0x18)
    private fun samePage() = segment(0x10, 2, 30, 0x10)
    private fun shape(id: Int) = segment(0x13, 2, 0, id)
    private fun sharedShape(id: Int, looks: Int) = segment(0x13, 3, 0, id, looks)

    private val dvb = Dvb()
    private val dvbFile by lazy { VeraMediaPictures(parsers, format(MimeTypes.APPLICATION_DVBSUBS).buildUpon()
        .setInitializationData(listOf(byteArrayOf(0, 2, 0, 3))).build()) }

    private fun addDvb(start: Int, vararg parts: ByteArray, to: VeraTextTracks = tracks) {
        val data = parts.reduce { a, b -> a + b }
        to.add("7", start * S, C.TIME_UNSET, VeraPictures.pack(data), dvbFile.fresh(data), dvbFile.lasts(data))
    }

    @Test
    fun `the size of the screen a DVB file says once goes for every page after it`() {
        tracks.has("7", dvb)
        tracks.begin(0)
        addDvb(1, screen(9), sharedShape(5, 4), newPage(), shape(1))
        addDvb(10, newPage(), shape(2))
        addDvb(20, sharedShape(6, 7), samePage(), shape(3))
        addDvb(30, sharedShape(5, 8), newPage(), shape(4))
        addDvb(150, newPage(), shape(5))
        addDvb(160, samePage(), shape(6))
        val whole = listOf("9/4/1", "9/4/2", "9/47/23", "9/87/4", "9/87/5", "9/87/56")
        tracks.open("7", 0)
        assertEquals(whole, read("7"))
        for (at in listOf(155, 31, 21, 11)) {
            // (nothing is left unpacked)
            tracks.close("7")
            tracks.open("7", at * S)
            assertEquals("$at", whole.takeLast(read("7").size).also { tracks.jump(at * S) }, read("7"))
        }
        // (the packets that said it are long over)
        tracks.passed(155 * S + 60 * S)
        tracks.close("7")
        tracks.open("7", 0)
        assertEquals(whole.takeLast(2), read("7"))
    }

    @Test
    fun `a DVB picture that says it all itself needs one packet`() {
        tracks.has("7", dvb)
        for (i in 1..20) addDvb(i, screen(9), newPage(), shape(i))
        tracks.open("7", 18 * S)
        assertEquals("9//17", String(tracks.next("7", keep = true)!!.data))
        assertEquals("the size of the screen, and four of them", 5, dvb.done)
    }

    @Test
    fun `a DVB file loaded again from further on still knows the size of the screen`() {
        tracks.has("7", dvb)
        tracks.begin(0)
        addDvb(1, screen(9), newPage(), shape(1))
        addDvb(10, newPage(), shape(2))
        tracks.open("7", 0)
        assertEquals(listOf("9//1", "9//2"), read("7"))
        tracks.begin(8 * S)
        addDvb(10, newPage(), shape(2))
        addDvb(20, newPage(), shape(3))
        assertEquals(listOf("9//3"), read("7"))
        tracks.close("7")
        tracks.open("7", 15 * S)
        assertEquals(listOf("9//2", "9//3"), read("7"))
    }

    @Test
    fun `what lasts is found in a DVB packet, each under what it's about`() {
        val data = screen(9) + newPage() + shape(1) + sharedShape(5, 4) + segment(0x12, 3, 5, 1) + segment(0x12, 2, 5, 1) + segment(0x14, 3, 1)
        val lasts = VeraPictures.lastingDvb(data, 2, 3)
        assertEquals(listOf(0x140000, 0x130005, 0x120005), lasts.keys.toList())
        assertArrayEquals(screen(9), VeraPictures.unpacked(lasts.getValue(0x140000)))
        assertArrayEquals(sharedShape(5, 4), VeraPictures.unpacked(lasts.getValue(0x130005)))
        assertEquals("no ancillary page", setOf(0x140000), VeraPictures.lastingDvb(data, 2, 2).keys)
        assertEquals("cut off", emptySet<Int>(), VeraPictures.lastingDvb(screen(9).copyOf(6), 2, 3).keys)
        assertEquals("PGS has none", 0, VeraMediaPictures(parsers, format(MimeTypes.APPLICATION_PGS)).lasts(data).size)
    }

    // ---- Too big to unpack

    @Test
    fun `a picture there is no memory for is left out, and the ones after it come`() {
        val threads = HashSet<Thread>()
        val tight = object : VeraPictures by pages {
            override fun unpack(data: ByteArray, start: Long, show: Boolean): List<VeraTextTracks.Line> {
                threads += Thread.currentThread()
                if (String(data) == "4K") throw OutOfMemoryError("made up")
                return pages.unpack(data, start, show)
            }
        }
        val real = VeraTextTracks(MOST).apply { has("5", tight) }
        for ((i, words) in listOf("!a", "4K", "!b", "c", "4K").withIndex()) {
            real.add("5", i * S, C.TIME_UNSET, words.toByteArray(), fresh = words != "c")
        }
        fun all(): List<String> {
            val out = ArrayList<String>()
            val until = System.nanoTime() + 5_000_000_000
            while (!real.over("5") && System.nanoTime() < until) real.next("5")?.let { out += String(it.data) } ?: Thread.sleep(1)
            assertTrue(real.over("5"))
            return out
        }
        real.open("5", 0)
        assertEquals(listOf("!a", "!b", "!bc"), all())
        real.add("5", 9 * S, C.TIME_UNSET, "!d".toByteArray())
        assertEquals("it still works", listOf("!d"), all())
        assertEquals("on the same thread", 1, threads.size)
    }

    @Test
    fun `Media3 running out of memory on a picture leaves that one out`() {
        val read = ArrayList<Byte>()
        val media3 = object : SubtitleParser.Factory by parsers {
            override fun create(format: Format): SubtitleParser = object : SubtitleParser {
                override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_REPLACE
                override fun reset() = Unit
                override fun parse(data: ByteArray, offset: Int, length: Int, options: SubtitleParser.OutputOptions, output: Consumer<CuesWithTiming>) {
                    read += data[offset]
                    if (data[offset] == 1.toByte()) throw OutOfMemoryError("30000 x 30000")
                    if (data[offset] == 2.toByte()) throw IllegalStateException("broken")
                }
            }
        }
        val pictures = VeraMediaPictures(media3, format(MimeTypes.APPLICATION_PGS))
        for (i in 1..3) assertEquals(0, pictures.unpack(VeraPictures.pack(byteArrayOf(i.toByte())), 0, show = true).size)
        assertEquals(listOf<Byte>(1, 2, 3), read)
    }

    // ---- On the other thread

    @Test
    fun `a video that plays doesn't wait for the first picture, a paused one does`() {
        atOnce = false
        var plays = true
        val live = VeraTextTracks(MOST, worker, playing = { plays }).apply { has("5", pages) }
        live.add("5", 0, C.TIME_UNSET, "!a".toByteArray())
        fun ask(): Long { val from = System.nanoTime(); assertNull(live.next("5")); return (System.nanoTime() - from) / 1_000_000 }
        live.open("5", 0)
        val quick = (1..5).minOf { ask() }
        assertTrue("$quick ms", quick < 50)
        plays = false
        val paused = ask()
        assertTrue("paused before it was there: $paused ms", paused >= 90)
        waiting.removeFirst().run()
        assertEquals("!a", String(live.next("5")!!.data))
    }

    @Test
    fun `however many have started, a paused player waits for all of them together only so long`() {
        val slow = object : VeraPictures by pages {
            override fun unpack(data: ByteArray, start: Long, show: Boolean) = pages.unpack(data, start, show).also { Thread.sleep(20) }
        }
        val real = VeraTextTracks(MOST).apply { has("5", slow) }
        val count = 70
        real.open("5", 0)
        // (a jump to where nothing has loaded: all that comes from a little before it on is still to be read)
        repeat(2) { turn ->
            val at = (turn + 1) * 1_000 * S
            real.jump(at)
            real.begin(at)
            val all = (0 until count).map { "!$turn-$it" }
            for ((i, words) in all.withIndex()) real.add("5", at - (count - i) * 1_000L, C.TIME_UNSET, words.toByteArray())
            val from = System.nanoTime()
            // (asked on and on, as by one drawing after another)
            val out = ArrayList<String>()
            repeat(count) { real.next("5")?.let { out += String(it.data) } }
            val took = (System.nanoTime() - from) / 1_000_000
            assertTrue("it waits for more than one: $out", out.size > 1)
            assertTrue("each turn has its own time: $took ms", took >= 190)
            assertTrue("$took ms for $count", took < 450)
            val until = System.nanoTime() + 10_000_000_000
            while (!real.over("5") && System.nanoTime() < until) real.next("5")?.let { out += String(it.data) } ?: Thread.sleep(1)
            // (the one on screen until the jump stays until the first of these)
            assertEquals("the rest comes later", (if (turn == 0) emptyList() else listOf("!0-${count - 1}")) + all, out)
        }
    }

    @Test
    fun `a paused player doesn't go on waiting for a picture there is no memory for`() {
        val later = CountDownLatch(1)
        val tight = object : VeraPictures by pages {
            override fun unpack(data: ByteArray, start: Long, show: Boolean): List<VeraTextTracks.Line> {
                if (String(data) == "4K") {
                    Thread.sleep(30)
                    throw OutOfMemoryError("made up")
                }
                // (so nothing else wakes the player)
                later.await(5, TimeUnit.SECONDS)
                return pages.unpack(data, start, show)
            }
        }
        val real = VeraTextTracks(MOST).apply { has("5", tight) }
        real.add("5", 0, C.TIME_UNSET, "4K".toByteArray())
        real.add("5", 9 * S, C.TIME_UNSET, "!b".toByteArray())
        real.open("5", 0)
        val from = System.nanoTime()
        assertNull(real.next("5"))
        val took = (System.nanoTime() - from) / 1_000_000
        later.countDown()
        assertTrue("it did wait: $took ms", took >= 20)
        assertTrue("woken at once: $took ms", took < 150)
    }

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

    @Test
    fun `with the video stopped, the one drawing there is reads every picture that has started, also after another delay`() {
        val slow = object : VeraPictures by pages {
            override fun unpack(data: ByteArray, start: Long, show: Boolean) = pages.unpack(data, start, show).also { Thread.sleep(15) }
        }
        val real = VeraTextTracks(MOST).apply { has("5", slow) }
        // (a picture, and the empty one after it a tenth of a second before the video's place. Those between keep the worker from
        // having the last two unpacked already)
        val starts = listOf(1_000, 6_900) + (20..100 step 10).map { it * 1_000 } + listOf(120_000, 126_900, 150_000)
        for (at in starts) real.add("5", at * 1_000L, C.TIME_UNSET, "!$at".toByteArray())
        var delayMs = 0L
        val period = VeraOwnText.Period(inner, real, false, { calls += "reload" }, delayUs = { delayMs * 1_000 }, isAudio = { false }) {
            it.selectedFormat.sampleMimeType == MimeTypes.APPLICATION_MEDIA3_CUES
        }
        val streams = arrayOfNulls<SampleStream>(1)
        period.selectTracks(arrayOf(picked("5", MimeTypes.APPLICATION_MEDIA3_CUES)), BooleanArray(1), streams, BooleanArray(1), 7 * S)
        // (Media3's reads once each time it draws)
        val read = ArrayList<String>()
        lateinit var stream: SampleStream
        val renderer = fake<Renderer> { name, args ->
            when (name) {
                "enable" -> stream = args.first { it is SampleStream } as SampleStream
                "getState" -> Renderer.STATE_ENABLED
                "resetPosition" -> read.clear()
                "render" -> {
                    val buffer = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
                    if (stream.readData(FormatHolder(), buffer, 0) == C.RESULT_BUFFER_READ && !buffer.isEndOfStream) {
                        buffer.flip()
                        read += String(ByteArray(buffer.data!!.remaining()).also { buffer.data!!.get(it) })
                    }
                }
                else -> error(name)
            }
        }
        val text = DelayedText(renderer) { delayMs * 1_000 }
        text.enable(RendererConfiguration.DEFAULT, arrayOf(format(MimeTypes.APPLICATION_MEDIA3_CUES)), streams[0]!!, 7 * S, false, true, 0, 0, MediaPeriodId(Any()))
        text.render(7 * S, 0)
        assertEquals(listOf("!1000", "!6900"), read.take(2))
        delayMs = -120_000
        text.render(7 * S, 0)
        assertEquals(listOf("!120000", "!126900"), read.take(2))
        assertEquals("nothing the video had to do anything for", emptyList<String>(), calls)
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
