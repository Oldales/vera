package com.notdxbi.dxbi.tv.playback

import java.io.IOException
import java.util.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The lines of another copy: the same as ffmpeg takes out of it, for few requests, and nothing from a damaged file */
class BorrowSubtitlesMkvTest {
    private fun file(name: String) = javaClass.classLoader!!.getResourceAsStream("borrow/$name")!!.readBytes()
    private fun open(file: ByteArray) = BorrowSubtitleMkv.open(HeldBytes(file))
    private fun text(file: ByteArray, track: Long = 1): String = HeldBytes(file).let { b ->
        BorrowSubtitleMkv.open(b)!!.let { BorrowSubtitleMkv.text(b, it, it.tracks.first { t -> t.number == track }) }
    }
    private fun refused(what: () -> Unit) = try { what(); fail("not refused") } catch (_: BorrowRefused) { }
    private val srt = listOf(MadeTrack(1, "S_TEXT/UTF8"))
    private val ass = MadeTrack(1, "S_TEXT/ASS", header = "[Script Info]\nPlayResX: 1280\n\n[V4+ Styles]\nFormat: Name, Fontname\nStyle: Default,Noto Sans\n\n[Events]\nFormat: Start, Layer\n[Other]\nkept: 1\n")

    @Test fun `the lines are those ffmpeg takes out`() {
        val film = file("lines.mkv")
        val index = open(film)!!
        assertEquals(listOf("jpn Signs", "eng "), index.tracks.map { "${it.lang} ${it.label}" })
        fun lines(ass: String) = ass.lines().filter { it.startsWith("Dialogue:") }
        assertEquals(lines(String(file("lines.ass"))), lines(text(film, index.tracks[0].number)))
        assertEquals(String(file("lines.srt")).replace("\r\n", "\n").trim(), text(film, index.tracks[1].number).trim())
    }

    @Test fun `a cluster's own header is 5 to 12 bytes long`() {
        val lines = (0 until 140).map { MadeLine(1, it * 500L, "line $it", cueMs = 400) }
        val got = text(made(srt, lines))
        assertEquals((0 until 140).map { "line $it" }, got.lines().filter { it.startsWith("line") })
        assertTrue(got.contains("5\n00:00:02,000 --> 00:00:02,400\nline 4\n"))
        assertTrue(got.contains("00:01:09,500 --> 00:01:09,900\nline 139"))
    }

    @Test fun `packed lines and those that begin alike`() {
        val tracks = listOf(MadeTrack(1, "S_TEXT/UTF8", way = 0), MadeTrack(2, "S_TEXT/UTF8", way = 3, before = "<i>"))
        val film = made(tracks, listOf(MadeLine(1, 1000, zlib("packed".toByteArray()), 500), MadeLine(2, 1000, "leaning</i>", 500)))
        assertTrue(text(film, 1).contains("\npacked\n"))
        assertTrue(text(film, 2).contains("\n<i>leaning</i>\n"))
    }

    @Test fun `webvtt keeps its styles and where lines stand`() {
        val got = text(made(listOf(MadeTrack(1, "S_TEXT/WEBVTT", header = "WEBVTT\n\nSTYLE\n::cue { color: red }")), listOf(
            MadeLine(1, 1000, "above", blockMs = 500, settings = "line:10% align:start\nname"), MadeLine(1, 2000, "below", cueMs = 500),
        )))
        assertEquals("WEBVTT\n\nSTYLE\n::cue { color: red }\n\n00:00:01.000 --> 00:00:01.500 line:10% align:start\nabove\n\n00:00:02.000 --> 00:00:02.500\nbelow\n\n", got)
    }

    @Test fun `ass lines go back to their order, and nothing comes after them`() {
        val got = text(made(listOf(ass), listOf(
            MadeLine(1, 1000, "2,1,Default,,0,0,0,,{\\pos(1,2)}sign", 500), MadeLine(1, 1000, "0,0,Default,,0,0,0,,one\r\ntwo, three", 500), MadeLine(1, 3000, "1,0,Default,,0,0,0,,later", 500),
        )))
        assertEquals(
            "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n" +
                "Dialogue: 0,0:00:01.00,0:00:01.50,Default,,0,0,0,,one\\Ntwo, three\nDialogue: 0,0:00:03.00,0:00:03.50,Default,,0,0,0,,later\n" +
                "Dialogue: 1,0:00:01.00,0:00:01.50,Default,,0,0,0,,{\\pos(1,2)}sign\n",
            got.substring(got.indexOf("[Events]")),
        )
        assertTrue(got.startsWith("[Script Info]\nPlayResX: 1280\n") && got.contains("kept: 1"))
    }

    @Test fun `an empty line doesn't cut one off, and one with nothing in it is left out`() {
        val got = text(made(srt, listOf(MadeLine(1, 1000, "a\r\n\r\nb\n", 500), MadeLine(1, 2000, "\n", 500), MadeLine(1, 3000, "c\u0000", 500))))
        assertEquals("1\n00:00:01,000 --> 00:00:01,500\na\nb\n\n2\n00:00:03,000 --> 00:00:03,500\nc\n\n", got)
    }

    @Test fun `the line itself says how long it shows, else the index`() {
        val lines = (0 until 20).map { MadeLine(1, it * 1000L, "x$it", cueMs = 300, blockMs = if (it == 0) 700 else null) }
        val got = text(made(srt, lines + MadeLine(1, 30_000, "says nothing")))
        assertTrue(got.contains("00:00:00,000 --> 00:00:00,700\nx0") && got.contains("00:00:01,000 --> 00:00:01,300\nx1"))
        assertTrue("says nothing" !in got)
        refused { text(made(srt, lines.take(5) + MadeLine(1, 30_000, "says nothing"))) }
    }

    @Test fun `long lines, lines close together and no byte twice`() {
        val long = "y".repeat(3000)
        val film = made(srt, (0 until 300).map { MadeLine(1, it * 100L, if (it % 50 == 0) "$long$it" else "short $it", cueMs = 90) })
        val bytes = HeldBytes(film) // (which refuses pieces over one another)
        val index = BorrowSubtitleMkv.open(bytes)!!
        assertEquals(2, bytes.asked.size)
        val got = BorrowSubtitleMkv.text(bytes, index, index.tracks[0])
        assertEquals(6, Regex("y{3000}\\d+\n").findAll(got).count())
        assertEquals(300, Regex("-->").findAll(got).count())
        assertTrue("${bytes.asked.size} requests", bytes.asked.size <= 5)
        assertTrue(bytes.got <= film.size + 400_000)
    }

    @Test fun `what a look costs in a large file`() {
        val film = made(srt, (0 until 1500).map { MadeLine(1, it * 4000L, "line $it", cueMs = 900) }, lengthMs = 6e6, between = 60_000)
        val bytes = HeldBytes(film)
        val index = BorrowSubtitleMkv.open(bytes)!!
        assertEquals(2, bytes.asked.size)
        assertTrue("${bytes.got} bytes", bytes.got <= BorrowFile.HEAD + 260 * 1024 + 16)
        BorrowSubtitleMkv.text(bytes, index, index.tracks[0])
        assertTrue("${bytes.asked.size} requests", bytes.asked.size <= 2 + 6 + 15)
    }

    @Test fun `what isn't text or can't be placed isn't offered`() {
        val line = MadeLine(1, 1000, "x", 500)
        assertNull(open(made(listOf(MadeTrack(1, "S_HDMV/PGS")), listOf(line))))
        assertNull(open(made(listOf(MadeTrack(1, "S_TEXT/UTF8", way = 1)), listOf(line))))
        assertNull(open(made(srt, listOf(line, MadeLine(1, 2000, "y".toByteArray(), 500, place = false)))))
        refused { open(made(srt, listOf(line), lengthMs = 0.0)) }
        assertEquals(listOf("eng", "und", "pt-BR"), open(made(listOf(MadeTrack(1, "S_TEXT/UTF8", lang = null), MadeTrack(2, "S_TEXT/UTF8", lang = "../../x"), MadeTrack(3, "S_TEXT/UTF8", lang = "pt-BR")),
            listOf(line, MadeLine(2, 1000, "x", 500), MadeLine(3, 1000, "x", 500))))!!.tracks.map { it.lang })
    }

    @Test fun `too much is refused whole, never cut`() {
        val many = (0..BorrowSubtitleRules.MOST_LINES).map { MadeLine(1, it.toLong(), "x", 500) }
        assertNull(open(made(srt, many)))
        assertNotNull(open(made(srt, many.drop(1))))
        // (a few kilobytes that unpack to more than a line may be, and many that are a little less each)
        val zipped = listOf(MadeTrack(1, "S_TEXT/UTF8", way = 0))
        refused { text(made(zipped, listOf(MadeLine(1, 1000, zlib(ByteArray(BorrowSubtitleRules.MOST_BLOCK + 1) { 65 }), 500)))) }
        val bomb = zlib(ByteArray(BorrowSubtitleRules.MOST_BLOCK - 1) { 65 })
        refused { text(made(zipped, (0 until 200).map { MadeLine(1, it * 100L, bomb, 500) })) }
        // (20 lines of a megabyte: nothing of them is asked for once it's clear that it's too much)
        val large = made(srt, (0 until 20).map { MadeLine(1, it * 100L, ByteArray(1_000_000) { 66 }, 500) })
        val bytes = HeldBytes(large)
        val index = BorrowSubtitleMkv.open(bytes)!!
        val before = bytes.got
        refused { BorrowSubtitleMkv.text(bytes, index, index.tracks[0]) }
        assertTrue(bytes.got - before < 100_000)
    }

    @Test fun `an index that lies`() {
        val lines = (0 until 5).map { MadeLine(1, it * 1000L, "x", 500) }
        refused { open(made(srt, lines, shiftCluster = 1L shl 40)) }
        refused { text(made(srt, lines, shiftCluster = 3)) }
        refused { text(made(srt, lines + MadeLine(1, 7000, "x".toByteArray(), 500, asTrack = 2))) }
        refused { text(made(listOf(MadeTrack(1, "S_TEXT/UTF8", way = 0)), listOf(MadeLine(1, 1000, zlib(ByteArray(900) { it.toByte() }).copyOf(200), 500)))) }
        refused { text(made(listOf(ass), listOf(MadeLine(1, 1000, "no columns", 500)))) }
    }

    @Test fun `a damaged file is refused or still makes sense`() {
        val films = listOf(
            file("lines.mkv"),
            made(listOf(ass, MadeTrack(2, "S_TEXT/WEBVTT", way = 0)), (0 until 60).flatMap { listOf(MadeLine(1, it * 500L, "$it,0,Default,,0,0,0,,line", 300), MadeLine(2, it * 500L, zlib("line".toByteArray()), 300)) },
                fonts = listOf("Noto.ttf" to ByteArray(5000), "Other.otf" to ByteArray(3000))),
        )
        val random = Random(193)
        var read = 0
        repeat(6000) { n ->
            val film = films[n % 2].clone()
            // (mostly in the parts that are read)
            repeat(1 + random.nextInt(4)) {
                val at = when (random.nextInt(3)) { 0 -> random.nextInt(minOf(3000, film.size)); 1 -> film.size - 1 - random.nextInt(minOf(6000, film.size)); else -> random.nextInt(film.size) }
                film[at] = if (random.nextBoolean()) random.nextInt().toByte() else listOf(0, 1, 8, 127, -1)[random.nextInt(5)].toByte()
            }
            val bytes = HeldBytes(if (n % 7 == 0) film.copyOf(1 + random.nextInt(film.size)) else film)
            try {
                val index = BorrowSubtitleMkv.open(bytes) ?: return@repeat
                for (track in index.tracks) {
                    val text = BorrowSubtitleMkv.text(bytes, index, track)
                    assertTrue(text.length <= BorrowSubtitleRules.MOST_TEXT)
                    if (track.ass) BorrowSubtitleMkv.fonts(bytes, index, text)
                }
                read++
            } catch (_: IOException) { }
            assertTrue(bytes.asked.size < 40)
        }
        assertTrue("$read of 6000 read", read in 500..5900)
    }

    @Test fun `subtitles that make no sense don't cost a copy its sound`() {
        val film = file("lines.mkv")
        val good = BorrowFile.open(HeldBytes(film))
        assertEquals(2, (good.subtitles as BorrowSubtitleIndex).tracks.size)
        // (the first subtitle line's cluster, in the index: CueTrack 3, then CueClusterPosition)
        val cues = String(film, Charsets.ISO_8859_1).let { it.indexOf("\u00F7\u0081\u0003\u00F1", it.lastIndexOf("\u001C\u0053\u00BB\u006B")) }
        assertTrue(cues > 0)
        val width = film[cues + 4].toInt() and 0x7F
        for (i in 0 until width) film[cues + 5 + i] = 0x7F
        val bad = BorrowFile.open(HeldBytes(film))
        assertNull(bad.subtitles)
        assertEquals(good.sounds.size, bad.sounds.size)
    }

    // ---- Fonts

    private fun fonts(all: List<Pair<String, Int>>, styles: String, late: () -> Boolean = { false }): Pair<List<String>, HeldBytes> {
        val film = made(listOf(ass), listOf(MadeLine(1, 1000, "0,0,Default,,0,0,0,,x", 500)), fonts = all.mapIndexed { i, (name, size) -> name to ByteArray(size) { (i + 1).toByte() } })
        val bytes = HeldBytes(film)
        val index = BorrowSubtitleMkv.open(bytes)!!
        bytes.asked.clear()
        val got = BorrowSubtitleMkv.fonts(bytes, index, "[V4+ Styles]\nFormat: Name, Fontname\n" + styles.split('|').joinToString("") { "Style: s,$it\n" }, late)
        for ((name, data) in got) all.indexOfFirst { it.first == name }.let { i -> assertEquals(all[i].second, data.size); assertTrue(data.all { it == (i + 1).toByte() }) }
        return got.map { it.first } to bytes
    }

    @Test fun `small fonts come together`() {
        val (got, bytes) = fonts((0 until 50).map { "Font $it.ttf" to 60_000 }, "Font 1|Font 2")
        assertTrue("Font 1.ttf" in got && "Font 2.ttf" in got)
        assertEquals(2, bytes.asked.size)
    }

    @Test fun `of many large ones only those that are named`() {
        val (got, bytes) = fonts((0 until 40).map { "Face${'A' + it / 26}${'A' + it % 26}-Bold.otf" to 300_000 }, "FaceAC|@Face BB")
        assertEquals(listOf("FaceAC-Bold.otf", "FaceBB-Bold.otf"), got)
        assertTrue("${bytes.asked.size} requests", bytes.asked.size <= 42)
        assertTrue(bytes.got < 800_000)
    }

    @Test fun `with one that no file is named after the small ones come too`() {
        val (got, _) = fonts(listOf("Alpha.ttf" to 3_000_000, "xx01.ttf" to 1_000_000, "Huge.ttf" to 9_000_000), "Alpha|Beta")
        assertEquals(listOf("Alpha.ttf", "xx01.ttf"), got)
        assertEquals(emptyList<String>(), fonts(listOf("Alpha.ttf" to 3_000_000, "Beta.ttf" to 3_000_000), "Alpha|Beta") { true }.first)
        assertEquals(emptyList<String>(), fonts(listOf("Alpha.ttf" to (17 shl 20)), "Alpha").first)
    }

    @Test fun `names are compared without their dots, spaces and case`() {
        assertEquals(setOf("notosansjp", "a.b title".filter { it.isLetter() }), BorrowSubtitleRules.families("[V4+ Styles]\nFormat: Name, Fontname\nStyle: x,@Noto Sans JP\n[Events]\nDialogue: {\\fnA.B Title}x"))
        val at = BorrowAttachment("NotoSansJP-Regular.v2.otf", "font/otf", 0, 5)
        assertEquals(listOf(at), BorrowSubtitleRules.pickFonts(listOf(at), "[V4+ Styles]\nFormat: Name, Fontname\nStyle: x,Noto Sans JP", most = 100))
    }

    // ---- What may be offered

    @Test fun `a tap right after rows moved does nothing, and later ones do`() {
        assertEquals(listOf(false, false, true, true), listOf(0L, 599L, 600L, 90_000L).map { BorrowSubtitleRules.tapCounts(5_000 + it, 5_000) })
    }

    /** `same_rows_lose_no_tap` */
    @Test fun `a file that arrives without a row moving takes no tap`() {
        assertEquals(1_000L, BorrowSubtitleRules.movedAt(listOf("a", "b"), listOf("a", "b"), 1_000, 9_000))
        assertEquals(9_000L, BorrowSubtitleRules.movedAt(listOf("a", "b"), listOf("a", "c", "b"), 1_000, 9_000))
    }

    @Test fun `lengths`() {
        val film = 5_400_000L
        assertTrue(BorrowSubtitleRules.offersLength(film, film + 500, autoSync = false))
        assertTrue(!BorrowSubtitleRules.offersLength(film, film + 501, autoSync = false))
        assertTrue(BorrowSubtitleRules.offersLength(film, film + 501, autoSync = true))
        assertTrue(BorrowSubtitleRules.offersLength(film, film - 540_000, autoSync = true))
        assertTrue(!BorrowSubtitleRules.offersLength(film, film - 540_001, autoSync = true))
        assertTrue(!BorrowSubtitleRules.offersLength(0, film, autoSync = true) && !BorrowSubtitleRules.offersLength(film, 0, autoSync = true))
    }

    @Test fun `one-pass reads all clusters without cluster-head requests including 5-byte headers`() {
        // Build 8 clusters spaced apart so windows don't merge across clusters, covering header lengths 6..12.
        val film = made(srt, (0 until 8).map { MadeLine(1, it * 10_000L, "cluster $it", cueMs = 500) }, lengthMs = 90_000.0, between = 2000)
        val bytes = HeldBytes(film)
        val index = BorrowSubtitleMkv.open(bytes)!!
        bytes.asked.clear()
        val got = BorrowSubtitleMkv.text(bytes, index, index.tracks[0])
        assertEquals(1, bytes.asked.size)
        assertEquals((0 until 8).map { "cluster $it" }, got.lines().filter { it.startsWith("cluster") })

        // Verify 5-byte cluster header (delta = 0) is also uniquely inferred.
        val block = MadeLine(1, 1000L, "five", cueMs = 400).block()
        val buf = block + ByteArray(64)
        assertEquals(5, BorrowSubtitleMkv.inferHeaderLen(buf, baseAt = 100L, fileSize = 10_000L, trackNumber = 1L))
    }

    @Test fun `ambiguous cluster header length returns null and falls back to explicit cluster header`() {
        // Craft a buffer where BOTH delta=0 (H=5) and delta=4 (H=9) start a valid SimpleBlock for track 1.
        // SimpleBlock at delta=0: 0xA3, size=8 (0x88), track=1 (0x81), time=0, flags=0, then 4 bytes payload starting with 0xA3 0x84 0x81 0x00...
        val inner = byteArrayOf(0xA3.toByte(), 0x84.toByte(), 0x81.toByte(), 0x00, 0x00, 0x00)
        val outerBody = byteArrayOf(0x81.toByte(), 0x00, 0x00, 0x00) + inner
        val buf = byteArrayOf(0xA3.toByte(), (0x80 or outerBody.size).toByte()) + outerBody + ByteArray(32)
        // delta=0 has valid SimpleBlock (size=10, track=1, flags=0), delta=6 ALSO has valid SimpleBlock (size=4, track=1, flags=0)!
        assertNull(BorrowSubtitleMkv.inferHeaderLen(buf, baseAt = 100L, fileSize = 10_000L, trackNumber = 1L))

        // Full end-to-end fallback: build a 1-cluster MKV (H=6 -> delta=1) whose 1-byte-VINT SimpleBlock payload starts
        // at delta=7 (H=12) with a valid inner SimpleBlock header for track 1, forcing inferHeaderLen() to return null
        // and text() to fetch the 12-byte cluster header before decoding exact text.
        val info = el(0x1549A966, el(0x2AD7B1, num(1_000_000)), el(0x4489, java.nio.ByteBuffer.allocate(8).putDouble(20_000.0).array()))
        val entries = el(0x1654AE6B, el(0xAE, el(0xD7, num(1)), el(0x83, num(0x11)), el(0x86, "S_TEXT/UTF8".toByteArray()), el(0x22B59C, "eng".toByteArray())))
        val innerAt7 = byteArrayOf(0xA3.toByte(), 0x85.toByte(), 0x81.toByte(), 0x00, 0x00, 0x00)
        val payload = innerAt7 + "hello".toByteArray()
        val shortBlock = el(0xA3, size(1, 1) + byteArrayOf(0, 0, 0) + payload, width = 1)
        val clusterPrefix = el(0xE7, num(0)) + el(0xEC, ByteArray(2000))
        val cluster = el(0x1F43B675, clusterPrefix + shortBlock, width = 2) // 4B id + 2B size -> H = 6 (delta = 1)
        fun seek(id: Long, at: Long) = el(0x4DBB, el(0x53AB, id(id)), el(0x53AC, num(at)))
        val dummySeeks = el(0x114D9B74, seek(0x1C53BB6B, 0))
        val clusterAt = (dummySeeks.size + info.size + entries.size).toLong()
        val cuesAt = clusterAt + cluster.size
        val seeks = el(0x114D9B74, seek(0x1C53BB6B, cuesAt))
        val cues = el(0x1C53BB6B, el(0xBB, el(0xB3, num(1000)), el(0xB7, el(0xF7, num(1)), el(0xF1, num(clusterAt)), el(0xF0, num(clusterPrefix.size.toLong())), el(0xB2, num(500)))))
        val film = el(0x1A45DFA3, el(0x4282, "matroska".toByteArray())) + el(0x18538067, seeks + info + entries + cluster + cues)
        val bytes = HeldBytes(film)
        val index = BorrowSubtitleMkv.open(bytes)!!
        bytes.asked.clear()
        val got = BorrowSubtitleMkv.text(bytes, index, index.tracks[0])
        assertTrue("fallback still decodes exact text", got.contains("hello"))
        assertEquals("one-pass + 1 fallback cluster-head request", 2, bytes.asked.size)
    }

    @Test fun `gap merging coalesces nearby cue pieces`() {
        // Two cues spaced so their 519-byte windows have a ~60 byte gap (<= GAP=120): must coalesce into 1 piece.
        val pad = "a".repeat(560)
        val film = made(srt, listOf(MadeLine(1, 1000L, pad, cueMs = 400), MadeLine(1, 2000L, "second", cueMs = 400)), lengthMs = 20_000.0)
        val bytes = HeldBytes(film)
        val index = BorrowSubtitleMkv.open(bytes)!!
        bytes.asked.clear()
        val got = BorrowSubtitleMkv.text(bytes, index, index.tracks[0])
        assertTrue(got.contains("second"))
        assertEquals("first request merges both nearby cue windows into 1 piece", 1, bytes.asked[0].size)
    }

    @Test fun `concurrent batch read preserves order and propagates BorrowStopped`() {
        val film = made(srt, (0 until 320).map { MadeLine(1, it * 10_000L, "line $it", cueMs = 500) }, lengthMs = 3_500_000.0, between = 1024)
        val batches = java.util.concurrent.atomic.AtomicInteger(0)
        val parallelBytes = object : BorrowBytes {
            override val size = film.size.toLong()
            override val maxParallelReads = 3
            override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
                val n = batches.incrementAndGet()
                // Delay earlier batch slightly so batches complete out of order.
                if (n == 1) Thread.sleep(40)
                return pieces.map { film.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
            }
            override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
        }
        val index = BorrowSubtitleMkv.open(parallelBytes)!!
        batches.set(0)
        val got = BorrowSubtitleMkv.text(parallelBytes, index, index.tracks[0])
        assertTrue("multiple batches ran", batches.get() >= 3)
        assertEquals((0 until 320).map { "line $it" }, got.lines().filter { it.startsWith("line ") })

        val stoppingBytes = object : BorrowBytes {
            override val size = film.size.toLong()
            override val maxParallelReads = 3
            override fun read(pieces: List<BorrowPiece>): List<ByteArray> = throw BorrowStopped()
            override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
        }
        try {
            BorrowSubtitleMkv.text(stoppingBytes, index, index.tracks[0])
            fail("expected BorrowStopped")
        } catch (_: BorrowStopped) { }

        // If parallel connections trigger a non-blocked BorrowRefused (e.g. 429/503 concurrency limit),
        // read() falls back serially for the remaining batches and still completes cleanly.
        val inFlight = java.util.concurrent.atomic.AtomicInteger(0)
        val parallelRejected = java.util.concurrent.atomic.AtomicBoolean(false)
        val serialFallbackBytes = object : BorrowBytes {
            override val size = film.size.toLong()
            override val maxParallelReads = 3
            override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
                val active = inFlight.incrementAndGet()
                try {
                    Thread.sleep(20)
                    if (active > 1) {
                        parallelRejected.set(true)
                        throw BorrowRefused("the link answered 429")
                    }
                    return pieces.map { film.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
                } finally {
                    inFlight.decrementAndGet()
                }
            }
            override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
        }
        val recovered = BorrowSubtitleMkv.text(serialFallbackBytes, index, index.tracks[0])
        assertTrue("parallel rejection must have fired", parallelRejected.get())
        assertEquals((0 until 320).map { "line $it" }, recovered.lines().filter { it.startsWith("line ") })
    }

    @Test fun `font prefetch fetches header fonts early and finish fetches only fn-tag delta`() {
        val allFonts = (0 until 20).map { "Face${'A' + it / 26}${'A' + it % 26}.otf" to ByteArray(300_000) { (it + 1).toByte() } }
        val film = made(listOf(ass), listOf(MadeLine(1, 1000, "0,0,Default,,0,0,0,,{\\fnFaceAB}x", 500)), fonts = allFonts)
        val bytes = HeldBytes(film)
        val index = BorrowSubtitleMkv.open(bytes)!!
        bytes.asked.clear()
        val headerAss = "[V4+ Styles]\nFormat: Name, Fontname\nStyle: Default,FaceAA\n"
        val prefetch = BorrowSubtitleMkv.prefetchFonts(bytes, index, headerAss)
        assertNotNull(prefetch)
        val afterPrefetch = bytes.got
        val fullAss = headerAss + "[Events]\nDialogue: 0,0:00:01.00,0:00:01.50,Default,,0,0,0,,{\\fnFaceAB}x\n"
        val got = prefetch!!.finish(bytes, fullAss)
        assertEquals(listOf("FaceAA.otf", "FaceAB.otf"), got.map { it.first })
        val deltaBytes = bytes.got - afterPrefetch
        assertTrue("finish should fetch only FaceAB (~300KB), not FaceAA again: $deltaBytes", deltaBytes in 300_000..350_000)

        // Partial IO failure during prefetch (e.g. 2nd font fails) must keep the 1st font already fetched.
        val twoStyleAss = "[V4+ Styles]\nFormat: Name, Fontname\nStyle: A,FaceAA\nStyle: B,FaceAB\n"
        // Make FaceAA and FaceAB exceed ASK_BYTES together (2 MiB) so they fetch in separate requests.
        val bigFonts = listOf("FaceAA.otf" to ByteArray(1_500_000) { 1 }, "FaceAB.otf" to ByteArray(1_500_000) { 2 }, "FaceAC.otf" to ByteArray(1_500_000) { 3 })
        val bigFilm = made(listOf(ass), listOf(MadeLine(1, 1000, "0,0,Default,,0,0,0,,x", 500)), fonts = bigFonts)
        val bigIndex = BorrowSubtitleMkv.open(HeldBytes(bigFilm))!!
        var largeReads = 0
        val flakyBig = object : BorrowBytes {
            override val size = bigFilm.size.toLong()
            override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
                val total = pieces.sumOf { it.length }
                if (total >= 1_000_000 && ++largeReads >= 2) throw IOException("2nd font failed")
                return pieces.map { bigFilm.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
            }
            override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
        }
        val partial = BorrowSubtitleMkv.prefetchFonts(flakyBig, bigIndex, twoStyleAss)
        assertNotNull("partial IO failure after catalog parse must keep already-fetched fonts", partial)
        val kept = partial!!.finish(flakyBig, twoStyleAss)
        assertEquals(listOf("FaceAA.otf"), kept.map { it.first })
    }
}
