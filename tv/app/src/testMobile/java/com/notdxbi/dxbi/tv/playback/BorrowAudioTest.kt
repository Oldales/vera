package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.extractor.DefaultExtractorInput
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.mkv.MatroskaExtractor
import androidx.media3.extractor.mp4.Mp4Extractor
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread
import java.util.concurrent.CopyOnWriteArrayList
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Audio from another copy: vera/proofs/BorrowAudioSpec.lean, and the readers against the player's own on real files */
class BorrowAudioTest {
    private fun file(name: String) = javaClass.getResourceAsStream("/borrow/$name")!!.use { it.readBytes() }

    private class Bytes(private val all: ByteArray, override var left: Long = Long.MAX_VALUE) : BorrowBytes {
        val asked = ArrayList<List<BorrowPiece>>()
        override val size get() = all.size.toLong()
        override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
            assertTrue("in order, none over another", pieces.zipWithNext().all { (a, b) -> a.end <= b.at })
            assertTrue("a hundred at most", pieces.size <= 100)
            asked += pieces
            return pieces.map { all.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
        }
        val total get() = asked.flatten().sumOf { it.length.toLong() }
    }

    /** What the player's own reader makes of the whole file: every sound of the [track]th sound track */
    private fun truth(all: ByteArray, extractor: Extractor, track: Int): List<BorrowSample> {
        class Out(val type: Int) : TrackOutput {
            val held = ByteArrayOutputStream()
            val samples = ArrayList<BorrowSample>()
            override fun format(format: Format) {}
            override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
                val b = ByteArray(length)
                val n = input.read(b, 0, length)
                if (n > 0) held.write(b, 0, n)
                return n
            }
            override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) { val b = ByteArray(length); data.readBytes(b, 0, length); held.write(b) }
            override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
                val b = held.toByteArray()
                samples += BorrowSample(timeUs, b.copyOfRange(b.size - offset - size, b.size - offset))
                held.reset()
                held.write(b, b.size - offset, offset)
            }
        }
        val tracks = LinkedHashMap<Int, Out>()
        extractor.init(object : ExtractorOutput {
            override fun track(id: Int, type: Int): TrackOutput = tracks.getOrPut(id) { Out(type) }
            override fun endTracks() {}
            override fun seekMap(seekMap: SeekMap) {}
        })
        var at = 0
        val reader = DataReader { b, o, n -> if (at >= all.size) -1 else minOf(n, all.size - at).also { all.copyInto(b, o, at, at + it); at += it } }
        var input = DefaultExtractorInput(reader, 0, all.size.toLong())
        val go = PositionHolder()
        while (true) when (extractor.read(input, go)) {
            Extractor.RESULT_SEEK -> { at = go.position.toInt(); input = DefaultExtractorInput(reader, go.position, all.size.toLong()) }
            Extractor.RESULT_END_OF_INPUT -> break
        }
        return tracks.values.filter { it.type == C.TRACK_TYPE_AUDIO }[track].samples
    }

    /** Reads on until the end, as if the video stood still with [ahead] of sound in front of it */
    private fun all(reader: BorrowReader, ahead: Long = 20_000): List<BorrowSample> {
        val out = ArrayList<BorrowSample>()
        var idle = 0
        while (!reader.ended) reader.read(ahead)?.let { out += it; idle = 0 } ?: assertTrue("it rests with sound to come", ++idle < 3)
        return out
    }

    private fun same(want: List<BorrowSample>, got: List<BorrowSample>, within: Long = 0) {
        assertEquals(want.size, got.size)
        for ((a, b) in want.zip(got)) {
            assertTrue("${a.timeUs} and ${b.timeUs}", kotlin.math.abs(a.timeUs - b.timeUs) <= within)
            assertArrayEquals(a.data, b.data)
        }
    }

    private val mkv get() = MatroskaExtractor(SubtitleParser.Factory.UNSUPPORTED, 0)
    private val mp4 get() = Mp4Extractor(SubtitleParser.Factory.UNSUPPORTED, 0)

    // ---- The rules

    @Test fun onlyACopyAsLongAsTheVideoLends() {
        assertTrue(BorrowRules.sameLength(2_700_000, 2_700_500))
        assertTrue(BorrowRules.sameLength(2_700_500, 2_700_000))
        assertFalse(BorrowRules.sameLength(2_700_000, 2_700_501))
        assertFalse("an addon's two-minute placeholder", BorrowRules.sameLength(2_700_000, 120_000))
        assertFalse(BorrowRules.sameLength(0, 0))
        val good = BorrowFound(opened = true, spoken = true, lengthMs = 1000, pieces = true)
        assertTrue(BorrowRules.fits(1000, good))
        for (bad in listOf(good.copy(opened = false), good.copy(spoken = false), good.copy(lengthMs = 9000), good.copy(pieces = false))) assertFalse(BorrowRules.fits(1000, bad))
    }

    @Test fun whatIsReadNext() {
        val full = BorrowPace.FULL
        assertEquals(BorrowRules.Read.WHOLE, BorrowRules.next(14_999, 60_000, 0, 3, true))
        assertEquals(BorrowRules.Read.WIDEN, BorrowRules.next(0, 60_000, 0, 0, true))
        assertEquals(BorrowRules.Read.ROUND, BorrowRules.next(15_000, 60_000, full, 3, true))
        assertEquals("what's left is kept for when it's needed at once", BorrowRules.Read.REST, BorrowRules.next(15_000, 60_000, BorrowPace.RESERVE - 1, 3, true))
        assertEquals(BorrowRules.Read.WIDEN, BorrowRules.next(59_000, 60_000, full, 0, true))
        assertEquals(BorrowRules.Read.REST, BorrowRules.next(60_000, 60_000, full, 0, true))
        assertEquals(BorrowRules.Read.REST, BorrowRules.next(0, 60_000, full, 0, false))
    }

    @Test fun aHostIsNeverAskedOver210TimesAMinute() {
        for (gap in listOf(0L, 3, 200, 999)) {
            var now = 0L
            val pace = BorrowPace { now }
            val sent = ArrayList<Long>()
            while (now < 600_000) {
                val wait = pace.ask()
                if (wait == 0L) { sent += now; now += gap } else now += wait
            }
            for (i in sent.indices) assertTrue(sent.subList(i, sent.size).takeWhile { it < sent[i] + 60_000 }.size <= 210)
        }
    }

    @Test fun theRightTrack() {
        fun t(lang: String?, label: String? = null, plays: Boolean = true, commentary: Boolean = false) = BorrowSpoken(lang, label, plays, commentary)
        val spanish = BorrowLanguage("Spanish", "spa")
        val latin = BorrowLanguage("Spanish (Latino)", "spa", "latin")
        val brazil = BorrowLanguage("Portuguese (Brazil)", "por", "brazil")
        assertEquals(2, BorrowRules.track(listOf(t("eng"), t("spa", "Comentarios"), t("es-ES"), t("es-419")), spanish))
        assertEquals(3, BorrowRules.track(listOf(t("eng"), t("spa", "Comentarios"), t("es-ES"), t("es-419")), latin))
        assertEquals(1, BorrowRules.track(listOf(t("spa"), t("spa", "Latinoamérica")), latin))
        assertEquals(1, BorrowRules.track(listOf(t("pt-PT"), t("por", "Brazilian")), brazil))
        assertEquals("a track that can't play here, or is a commentary, is none", -1, BorrowRules.track(listOf(t("spa", plays = false), t("spa", commentary = true)), spanish))
        assertEquals(-1, BorrowRules.track(listOf(t("eng"), t(null)), spanish))
        assertTrue("its name said Spanish, its tracks don't", BorrowRules.lacks(listOf(t("eng"), t("spa", plays = false)), spanish))
        assertFalse("a track without a language can be it", BorrowRules.lacks(listOf(t("eng"), t(null)), spanish))
        assertFalse(BorrowRules.lacks(listOf(t("es-ES")), latin))
        assertTrue(BorrowRules.has(listOf(t("es")), spanish, ""))
        assertTrue("sound that doesn't name its language is the title's own", BorrowRules.has(listOf(t(null)), BorrowLanguage("Korean", "kor"), "ko"))
        assertFalse(BorrowRules.has(listOf(t("es-ES")), latin, ""))
    }

    @Test fun onlyTheLastChoiceCounts() {
        val t = BorrowTurns()
        val first = t.pick()
        assertEquals(BorrowTurns.Sound.GETTING, t.sound)
        t.pickOwn()
        assertFalse("the video's own track is one tap away", t.found(first, BorrowTurns.Answer.SWITCH) || t.found(first, BorrowTurns.Answer.BORROW))
        assertEquals(BorrowTurns.Sound.OWN, t.sound)
        val second = t.pick()
        assertTrue(t.found(second, BorrowTurns.Answer.BORROW))
        val third = t.pick()
        assertEquals("it plays on until the next one is there", BorrowTurns.Sound.BORROWED, t.sound)
        assertTrue(t.found(third, BorrowTurns.Answer.STAY))
        assertEquals(BorrowTurns.Sound.BORROWED, t.sound)
        assertFalse(t.lost(first))
        assertTrue(t.lost(second))
        assertEquals(BorrowTurns.Sound.OWN, t.sound)
        assertFalse(t.lost(second))
        assertTrue(t.found(t.pick(), BorrowTurns.Answer.STAY))
        assertEquals(BorrowTurns.Sound.OWN, t.sound)
        for (a in BorrowTurns.Answer.entries) assertTrue(BorrowTurns.byItself(a) != BorrowTurns.Answer.SWITCH)
    }

    @Test fun onlySoundThatPlaysFromAnotherCopyIsToldAsHeard() {
        val french = BorrowLanguage("French", "fra")
        val latin = BorrowLanguage("Spanish (Latino)", "spa", "latin")
        val t = BorrowTurns()
        assertEquals(null, t.heard(null, null, "own", played = false))
        val first = t.pick()
        assertEquals(null, t.heard(null, null, "own", played = false))
        t.found(first, BorrowTurns.Answer.BORROW)
        assertEquals("French", t.heard(french, "a", "a", played = true))
        assertEquals(null, t.heard(french, "a", "own", played = false))
        val second = t.pick()
        assertEquals("French", t.heard(french, "a", "a", played = true))
        t.found(second, BorrowTurns.Answer.BORROW)
        assertEquals(null, t.heard(latin, "b", "a", played = false))
        assertEquals(null, t.heard(latin, "b", "b", played = false))
        assertEquals("Spanish (Latino)", t.heard(latin, "b", "b", played = true))
        t.pickOwn()
        assertEquals(null, t.heard(latin, "b", "b", played = true))
        val third = t.pick()
        t.found(third, BorrowTurns.Answer.BORROW)
        assertTrue(t.lost(third))
        assertEquals(null, t.heard(french, "a", "a", played = true))
    }

    // ---- Reading only the sound

    @Test fun anMkvsSoundIsTheSameAsTheWholeFiles() {
        val all = file("two.mkv")
        val bytes = Bytes(all)
        val open = BorrowFile.open(bytes)
        assertEquals(24_000L, open.durationMs, 60)
        assertEquals(listOf(MimeTypes.AUDIO_AAC, MimeTypes.AUDIO_AC3), open.sounds.map { it.sampleMimeType })
        assertEquals("Español (Latinoamérica)", open.sounds[1].label)
        assertTrue(open.all)
        for (i in 0..1) same(truth(all, mkv, i), all(open.reader(i)))
        // read whole, as at the start or after a jump
        same(truth(all, mkv, 1), all(open.reader(1), ahead = 0))
    }

    @Test fun anMp4sSoundIsTheSameAsTheWholeFiles() {
        val all = file("two.mp4")
        val open = BorrowFile.open(Bytes(all))
        assertEquals(24_000L, open.durationMs, 60)
        assertEquals(listOf("en", "fr"), open.sounds.map { it.language })
        assertTrue(open.all)
        // (what the encoder put before the start is before 0 here, and dropped by the player's decoder there)
        for (i in 0..1) same(truth(all, mp4, i), all(open.reader(i)), within = 22_000)
    }

    private fun assertEquals(want: Long, got: Long, within: Long) = assertTrue("$got", kotlin.math.abs(want - got) <= within)

    @Test fun aJumpGoesOnFromThere() {
        for ((name, reader) in listOf("two.mkv" to mkv, "two.mp4" to mp4)) {
            val all = file(name)
            val open = BorrowFile.open(Bytes(all))
            val sound = open.reader(1)
            all(sound)
            val truth = truth(all, reader, 1)
            for (to in listOf(9_300_000L, 2_000_000L, 0L, 23_000_000L)) {
                sound.seek(to)
                val got = all(sound)
                assertTrue("$name $to: from ${got.first().timeUs}", got.first().timeUs <= to)
                assertArrayEquals(truth.last().data, got.last().data)
                same(truth.takeLast(got.size), got, within = 22_000)
            }
            // forward into what is being read already
            sound.seek(0)
            sound.read(20_000)
            sound.seek(8_000_000)
            assertTrue(all(sound).first().timeUs <= 8_000_000)
        }
    }

    @Test fun aSmallJumpBackStartsThatPlaceAgain() {
        val all = file("two.mkv")
        val sound = BorrowFile.open(Bytes(all)).reader(1)
        val truth = truth(all, mkv, 1)
        for (to in listOf(9_300_000L, 0L, 15_000_000L)) {
            sound.seek(to)
            // (sound of that place is handed out, and thrown away by the jump)
            var got = emptyList<BorrowSample>()
            while (got.isEmpty()) got = sound.read(20_000).orEmpty()
            sound.seek(to)
            val again = all(sound)
            assertTrue("$to: from ${again.first().timeUs}", again.first().timeUs <= to)
            same(truth.takeLast(again.size), again, within = 22_000)
        }
    }

    @Test fun aLinkWithNoRequestsLeftIsNotAsked() {
        val bytes = Bytes(file("two.mkv"))
        val sound = BorrowFile.open(bytes).reader(0)
        sound.read(20_000)
        bytes.left = 0
        val before = bytes.asked.size
        assertNull(sound.read(20_000))
        assertEquals(before, bytes.asked.size)
        assertTrue("but it is when there's little left to hear", sound.read(1000)!!.isNotEmpty())
    }

    @Test fun otherFilesAreRefused() {
        assertThrows(BorrowRefused::class.java) { BorrowFile.open(Bytes(ByteArray(5000) { it.toByte() })) }
        assertThrows(BorrowRefused::class.java) { BorrowFile.open(Bytes(file("two.mkv").copyOf(3000))) }
        assertThrows(BorrowRefused::class.java) { BorrowFile.open(Bytes(file("two.mp4").copyOf(3000))) }
    }

    @Test fun severalSoundsInOneBlock() {
        fun vint(v: Int) = byteArrayOf((0x40 or (v shr 8)).toByte(), v.toByte())
        fun block(lacing: Int, vararg body: Int) = byteArrayOf(0xA3.toByte()) + vint(4 + body.size) + byteArrayOf(0x82.toByte(), 0, 10, (lacing shl 1).toByte()) + ByteArray(body.size) { body[it].toByte() }
        val cluster = byteArrayOf(0x1F, 0x43, 0xB6.toByte(), 0x75, 0x01, -1, -1, -1, -1, -1, -1, -1, 0xE7.toByte(), 0x81.toByte(), 5)
        val file = cluster + byteArrayOf(0xA3.toByte()) + vint(5) + byteArrayOf(0x81.toByte(), 0, 0, 0, 9) + // (the picture)
            block(0, 1, 2) + block(1, 2, 1, 2, 3, 4, 5, 6) + block(2, 1, 7, 7, 8, 8) + block(3, 2, 0x82, 0xC0, 1, 2, 3, 4, 5, 6, 7)
        for (step in listOf(24, 48, 4096)) {
            val walk = BorrowMkv.Walk(0, 0, file.size.toLong(), BorrowMkv.Track(2, 32_000_000, byteArrayOf(99)), 1_000_000)
            var steps = 0
            while (!walk.done) { val p = walk.want(step); walk.feed(file.copyOfRange(p.at.toInt(), p.end.toInt()), step); assertTrue(++steps < 50) }
            assertEquals(
                listOf("15000 1 2", "15000 3", "47000 4 5", "79000 6", "15000 7 7", "47000 8 8", "15000 1 2", "47000 3 4 5", "79000 6 7"),
                walk.out.map { s -> assertEquals(99, s.data[0].toInt()); "${s.timeUs} " + s.data.drop(1).joinToString(" ") },
            )
        }
    }

    // ---- The link

    private class Answer(val code: Int, val headers: Map<String, String> = emptyMap(), val body: ByteArray = ByteArray(0))

    /** What a file host answers a request for pieces of [all] */
    private fun pieces(all: ByteArray, range: String): Answer {
        val ranges = range.removePrefix("bytes=").split(",").map { r -> r.split("-").let { it[0].toInt()..minOf(it[1].toInt(), all.size - 1) } }
        if (ranges.size == 1) return Answer(206, mapOf("Content-Range" to "bytes ${ranges[0].first}-${ranges[0].last}/${all.size}"), all.copyOfRange(ranges[0].first, ranges[0].last + 1))
        val body = ByteArrayOutputStream()
        for (r in ranges) {
            body.write("\r\n--THIS_IS_IT\r\nContent-Type: video/x-matroska\r\nContent-Range: bytes ${r.first}-${r.last}/${all.size}\r\n\r\n".toByteArray())
            body.write(all, r.first, r.last + 1 - r.first)
        }
        body.write("\r\n--THIS_IS_IT--\r\n".toByteArray())
        return Answer(206, mapOf("Content-Type" to "multipart/byteranges; boundary=THIS_IS_IT"), body.toByteArray())
    }

    /** [answer]: by path and range; null as a good host does */
    private fun server(all: ByteArray, answer: (String, String) -> Answer? = { _, _ -> null }, use: (String, List<String>) -> Unit) {
        val asked = CopyOnWriteArrayList<String>()
        val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        thread(isDaemon = true) {
            while (true) {
                val socket = try { server.accept() } catch (e: java.io.IOException) { break }
                thread(isDaemon = true) {
                    try {
                        socket.use {
                            val lines = socket.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                            while (true) {
                                val path = (lines.readLine() ?: break).split(" ")[1]
                                val range = generateSequence { lines.readLine()?.ifEmpty { null } }.toList().first { it.startsWith("Range:") }.substringAfter(": ")
                                asked += path
                                val a = answer(path, range) ?: pieces(all, range)
                                val head = "HTTP/1.1 ${a.code} x\r\nContent-Length: ${a.body.size}\r\n" + a.headers.entries.joinToString("") { "${it.key}: ${it.value}\r\n" } + "\r\n"
                                socket.getOutputStream().run { write(head.toByteArray() + a.body); flush() }
                            }
                        }
                    } catch (e: java.io.IOException) { /* (the reader left) */ }
                }
            }
        }
        server.use { use("http://127.0.0.1:${server.localPort}/v", asked) }
    }

    private fun link(url: String, pace: BorrowPace = BorrowPace { System.nanoTime() / 1_000_000 }, onBlocked: () -> Unit = {}) =
        BorrowLink(OkHttpClient.Builder(), url, "test", VeraMediaGuard(JSONObject()), onBlocked, { pace })

    @Test fun castSubtitleTimingChecksItsOwnConnectionBeforeReadingSound() {
        server(ByteArray(1000), { _, _ -> Answer(302, mapOf("Location" to "/XXX/clip.mkv")) }) { url, asked ->
            val file = com.notdxbi.dxbi.tv.CastRelay.fileOf(url, "test", VeraMediaGuard(JSONObject()))
            try {
                assertThrows(VeraMediaGuard.Blocked::class.java) { file.open() }
                assertEquals(listOf("/v"), asked.toList())
            } finally {
                file.close()
                file.release()
            }
        }
    }

    @Test fun blockedSoundIsNeverRetriedOrOfferedForSwitching() {
        for (redirect in listOf(true, false)) {
            server(ByteArray(1000), { _, range ->
                when {
                    range == "bytes=0-9" -> null
                    redirect -> Answer(302, mapOf("Location" to "/XXX/clip.mkv"))
                    else -> Answer(206, mapOf("Content-Disposition" to "attachment; filename=XXX.mkv"))
                }
            }) { url, asked ->
                var blocked = 0
                val link = link(url, onBlocked = { blocked++ })
                assertEquals(10, link.read(0, 10).size)
                assertThrows(BorrowRefused::class.java) { link.read(10, 10) }
                assertEquals(1, blocked)
                assertEquals(listOf("/v", "/v"), asked.toList())
            }
        }
    }

    @Test fun overALinkTooInFewRequests() {
        val all = file("two.mkv")
        server(all) { url, asked ->
            // (its minutes go by in a moment)
            val open = BorrowFile.open(link(url, BorrowPace { System.nanoTime() / 1000 }))
            val want = truth(all, mkv, 1)
            same(want, all(open.reader(1)))
            assertTrue("${asked.size} requests for ${want.size} sounds", asked.size < want.size / 2)
        }
    }

    @Test fun aHostThatSendsOnePieceIsRefused() {
        val all = file("two.mkv")
        server(all, { _, range -> if ("," in range) pieces(all, range.substringBefore(",")) else null }) { url, _ ->
            assertThrows(BorrowRefused::class.java) { link(url).read(listOf(BorrowPiece(0, 10), BorrowPiece(500, 10))) }
        }
    }

    @Test fun aHostThatHasEnoughIsNotAskedAgain() {
        for (code in listOf(200, 403, 429, 503)) server(ByteArray(1000), { _, _ -> Answer(code) }) { url, asked ->
            assertThrows(BorrowRefused::class.java) { link(url).read(0, 10) }
            assertEquals("$code", 1, asked.size)
        }
    }

    @Test fun aLinkThatRanOutLeadsToANewPlace() {
        var led = 0
        server(ByteArray(1000) { it.toByte() }, { path, range ->
            if (path == "/v") Answer(302, mapOf("Location" to "/to${++led}")) else if (path == "/to1" && range == "bytes=20-29") Answer(403) else null
        }) { url, asked ->
            val link = link(url)
            assertEquals(0, link.read(0, 10)[0].toInt())
            assertEquals(20, link.read(20, 10)[0].toInt())
            assertEquals(1000L, link.size)
            assertEquals(listOf("/v", "/to1", "/to1", "/v", "/to2"), asked.toList())
        }
    }

    @Test fun whoeverWaitsCanBeStopped() {
        val pace = BorrowPace { 0 }
        while (pace.ask() == 0L) Unit
        val link = link("http://127.0.0.1:9/v", pace)
        val out = java.util.concurrent.CompletableFuture.supplyAsync { runCatching { link.read(0, 10) }.exceptionOrNull() }
        Thread.sleep(100)
        link.close()
        assertTrue(out.get(2, java.util.concurrent.TimeUnit.SECONDS) is BorrowStopped)
    }

    // ---- The track the player reads

    private class Slow(private val each: Int = 10, private val fails: Boolean = false) : BorrowReader {
        @Volatile var from = 0L
        val seeks = CopyOnWriteArrayList<Long>()
        override var ended = false
        override fun seek(timeUs: Long) { from = timeUs / 20_000 * 20_000; seeks += timeUs; ended = false }
        override fun read(aheadMs: Long): List<BorrowSample>? {
            if (fails) throw BorrowRefused("no")
            if (aheadMs > 3000 || ended) return null
            val out = List(each) { BorrowSample(from + it * 20_000, byteArrayOf(1)) }.filter { it.timeUs < 60_000_000 }
            from += each * 20_000
            ended = from >= 60_000_000
            return out
        }
    }

    private fun wait(what: String, until: () -> Boolean) {
        val end = System.nanoTime() + 3_000_000_000
        while (!until()) { assertTrue(what, System.nanoTime() < end); Thread.sleep(5) }
    }

    private val format = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AAC).setLanguage("es").build()

    private fun read(stream: BorrowTrack.Stream): Long? {
        val buffer = androidx.media3.decoder.DecoderInputBuffer(androidx.media3.decoder.DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        val holder = androidx.media3.exoplayer.FormatHolder()
        while (true) when (stream.readData(holder, buffer, 0)) {
            C.RESULT_FORMAT_READ -> assertEquals(BorrowTrack.ID, holder.format!!.id)
            C.RESULT_NOTHING_READ -> return null
            else -> return if (buffer.isEndOfStream) -1 else buffer.timeUs
        }
    }

    @Test fun itLoadsAheadAndGoesWhereThePlayerGoes() {
        val reader = Slow()
        val track = BorrowTrack(reader, format, null, null) { throw it }
        track.start()
        track.prime(10_000_000)
        wait("sound ahead") { track.aheadUs(10_000_000) >= 3_000_000 }
        // the player takes it a moment later: nothing is loaded again
        track.go(11_000_000)
        val stream = track.Stream()
        assertTrue(stream.isReady)
        assertFalse(track.playedAt(11_100_000))
        assertEquals(11_000_000L, read(stream))
        assertFalse(track.playedAt(11_000_000))
        assertTrue(track.playedAt(11_020_000))
        assertEquals(11_020_000L, read(stream))
        track.go(10_500_000)
        assertFalse(track.playedAt(10_520_000))
        assertEquals("a short jump back is there already", 10_500_000L, read(stream))
        assertEquals(1, reader.seeks.size)
        track.go(40_000_000)
        wait("sound there") { stream.isReady }
        assertEquals(40_000_000L, read(stream))
        track.go(59_900_000)
        wait("the end") { track.aheadUs(59_900_000) > 3_600_000_000 }
        var last = 0L
        while (true) last = read(stream)?.takeIf { it >= 0 } ?: break
        assertEquals(59_980_000L, last)
        assertFalse(track.starving)
        track.close()
    }

    /** `ready_starts_at_once` in the proof */
    @Test fun withEnoughThereItStartsAtOnceAlsoAMomentLater() {
        assertEquals(3_500_000L, BorrowedAudio.READY_US)
        val all = List((BorrowedAudio.READY_US / 20_000).toInt() + 1) { BorrowSample(it * 20_000L, byteArrayOf(1)) }
        for (later in listOf(0L, 700_000L, BorrowedAudio.READY_US - BorrowTrack.START_US)) {
            var given = false
            val track = BorrowTrack(object : BorrowReader {
                override val ended = false
                override fun seek(timeUs: Long) {}
                override fun read(aheadMs: Long): List<BorrowSample>? = if (given) null else all.also { given = true }
            }, format, null, null) { throw it }
            track.start()
            track.prime(0)
            wait("enough of it") { track.aheadUs(0) >= BorrowedAudio.READY_US }
            track.go(later)
            assertTrue("$later us on", track.Stream().isReady)
            assertFalse(track.starving)
            track.close()
        }
    }

    @Test fun aSoundThatRanOutWaitsForABitMore() {
        val samples = java.util.concurrent.LinkedBlockingQueue<List<BorrowSample>>()
        var broken = 0
        val track = BorrowTrack(object : BorrowReader {
            override val ended = false
            override fun seek(timeUs: Long) {}
            override fun read(aheadMs: Long): List<BorrowSample>? {
                if (broken++ == 0) throw java.io.IOException("the connection")
                return samples.poll(10, java.util.concurrent.TimeUnit.MILLISECONDS)
            }
        }, format, null, null) { throw it }
        fun second(at: Int) = List(50) { BorrowSample(at * 1_000_000L + it * 20_000, byteArrayOf(1)) }
        track.start()
        track.go(0)
        val stream = track.Stream()
        samples += second(0) + second(1)
        Thread.sleep(100)
        assertFalse("not with two seconds less a bit", stream.isReady)
        assertTrue(track.starving)
        samples += second(2)
        val end = System.nanoTime() + 6_000_000_000 // (it tries again two seconds after an error)
        while (!stream.isReady) { assertTrue(System.nanoTime() < end); Thread.sleep(5) }
        repeat(150) { assertEquals(it * 20_000L, read(stream)) }
        assertNull(read(stream))
        samples += second(3)
        Thread.sleep(100)
        assertNull("it doesn't start for a second of it", read(stream))
        samples += second(4) + second(5)
        wait("sound again") { stream.isReady }
        assertEquals(3_000_000L, read(stream))
        track.close()
    }

    @Test fun itsLossIsToldOnceAndThrowsNothingAtThePlayer() {
        val lost = CopyOnWriteArrayList<Throwable>()
        val track = BorrowTrack(Slow(fails = true), format, null, null) { lost += it }
        track.start()
        track.go(0)
        wait("told") { lost.isNotEmpty() }
        val stream = track.Stream()
        stream.maybeThrowError()
        assertNull(read(stream))
        track.go(5_000_000)
        Thread.sleep(50)
        assertEquals(1, lost.size)
    }

    @Test fun whoListensHearsItFromWhereItPlays() {
        val heard = CopyOnWriteArrayList<Long>()
        var wants = false
        val listener = object : VeraSoundListener {
            override fun wants(id: String) = wants && id == BorrowTrack.ID
            override fun sound(id: String, format: Format, timeUs: Long, data: ByteArray) { heard += timeUs }
            override fun jumped() {}
        }
        val track = BorrowTrack(Slow(), format, listener, null) { throw it }
        track.start()
        track.prime(0)
        wait("sound") { track.aheadUs(0) >= 3_000_000 }
        assertTrue(heard.isEmpty())
        wants = true
        wait("heard, also what was loaded before") { heard.size > 100 }
        assertEquals(0L, heard.first())
        assertEquals(heard.sorted().distinct(), heard.toList())
        track.close()
    }

    // ---- Matching subtitles from the borrowed copy

    @Test fun borrowedSubtitleSelectionPrefersFullCaptionInBorrowedLanguage() {
        fun s(lang: String?, label: String? = null, supported: Boolean = true, forced: Boolean = false, caption: Boolean = false, commentary: Boolean = false) =
            BorrowSubtitleTrack(lang, label, supported, forced, caption, commentary)
        val english = BorrowLanguage("English", "eng")
        val latin = BorrowLanguage("Spanish (Latino)", "spa", "latin")

        // Skips bitmap (supported=false), forced/signs, commentary, wrong language; picks caption ahead of regular.
        assertEquals(
            4,
            BorrowRules.subtitleTrack(
                listOf(
                    s("eng", "English", supported = false),
                    s("eng", "Signs & Songs"),
                    s("eng", "Forced", forced = true),
                    s("eng", "English", commentary = true),
                    s("eng", "English [CC]", caption = true),
                    s("eng", "English"),
                ),
                english,
            ),
        )
        // Prefers matching region when caption status ties.
        assertEquals(
            1,
            BorrowRules.subtitleTrack(
                listOf(s("es-ES", "Español"), s("es-419", "Español (Latinoamérica)")),
                latin,
            ),
        )
        // Falls back to regular full track when no caption track exists, and -1 when none matches.
        assertEquals(1, BorrowRules.subtitleTrack(listOf(s("fra", "French"), s("eng", "English")), english))
        assertEquals("und-tagged track named English [CC] still matches", 0, BorrowRules.subtitleTrack(listOf(s("und", "English [CC]")), english))
        assertEquals(-1, BorrowRules.subtitleTrack(listOf(s("fra", "French"), s("eng", "Signs & Songs")), english))
    }

    @Test fun mkvWalkExtractsSubtitleBlockGroupsAndZlibPayloads() {
        fun vint(v: Int) = byteArrayOf((0x40 or (v shr 8)).toByte(), v.toByte())
        fun blockElem(elemId: Int, trackNum: Int, relTime: Int, payload: ByteArray): ByteArray =
            byteArrayOf(elemId.toByte()) + vint(4 + payload.size) +
                byteArrayOf((0x80 or trackNum).toByte(), (relTime shr 8).toByte(), relTime.toByte(), 0) + payload
        fun durationElem(ms: Int): ByteArray =
            byteArrayOf(0x9B.toByte(), 0x82.toByte(), (ms shr 8).toByte(), ms.toByte())
        fun group(vararg parts: ByteArray): ByteArray {
            val inner = parts.fold(ByteArray(0)) { acc, p -> acc + p }
            return byteArrayOf(0xA0.toByte()) + vint(inner.size) + inner
        }
        val cluster = byteArrayOf(0x1F, 0x43, 0xB6.toByte(), 0x75, 0x01, -1, -1, -1, -1, -1, -1, -1, 0xE7.toByte(), 0x82.toByte(), 0x03, 0xE8.toByte()) // time=1000ms
        val audioBlk = blockElem(0xA3, trackNum = 2, relTime = 0, payload = byteArrayOf(7, 8))
        val sub1 = group(blockElem(0xA1, trackNum = 3, relTime = 500, payload = "Hello dub".toByteArray()), durationElem(2000))
        val sub2 = group(durationElem(1500), blockElem(0xA1, trackNum = 3, relTime = 3000, payload = "Second line".toByteArray()))
        val file = cluster + audioBlk + sub1 + sub2

        for (step in listOf(16, 48, 4096)) {
            val walk = BorrowMkv.Walk(
                0, 0, file.size.toLong(),
                track = BorrowMkv.Track(2, 0, null),
                scale = 1_000_000,
                sub = BorrowMkv.Track(3, 0, null),
            )
            var steps = 0
            while (!walk.done) {
                val p = walk.want(step)
                walk.feed(file.copyOfRange(p.at.toInt(), p.end.toInt()), step)
                assertTrue(++steps < 100)
            }
            assertEquals(1, walk.out.size)
            assertEquals(2, walk.subOut.size)
            assertEquals(1_500_000L, walk.subOut[0].timeUs)
            assertEquals(2_000_000L, walk.subOut[0].durationUs)
            assertEquals("Hello dub", String(walk.subOut[0].data))
            assertEquals(4_000_000L, walk.subOut[1].timeUs)
            assertEquals(1_500_000L, walk.subOut[1].durationUs)
            assertEquals("Second line", String(walk.subOut[1].data))
        }

        // Zlib-compressed MKV subtitle payload
        val rawText = "Compressed subtitle line".toByteArray()
        val deflater = java.util.zip.Deflater().apply { setInput(rawText); finish() }
        val buf = ByteArray(256)
        val compLen = deflater.deflate(buf)
        deflater.end()
        val compFile = cluster + group(blockElem(0xA1, trackNum = 3, relTime = 100, payload = buf.copyOf(compLen)), durationElem(1000))
        val zWalk = BorrowMkv.Walk(0, 0, compFile.size.toLong(), BorrowMkv.Track(2, 0, null), 1_000_000, BorrowMkv.Track(3, 0, null, zlib = true))
        zWalk.feed(compFile, 4096)
        assertEquals(1, zWalk.subOut.size)
        assertEquals("Compressed subtitle line", String(zWalk.subOut[0].data))
    }

    @Test fun borrowSubtitlesParsesSrtAndAssAndServesStreamWithMoveAndEos() {
        val seen = ArrayList<Pair<String, String>>()
        val jvmFactory = object : SubtitleParser.Factory {
            override fun supportsFormat(format: Format) = BorrowSubtitles.supports(format.sampleMimeType)
            override fun getCueReplacementBehavior(format: Format) = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun create(format: Format) = object : SubtitleParser {
                override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
                override fun parse(
                    data: ByteArray,
                    offset: Int,
                    length: Int,
                    outputOptions: SubtitleParser.OutputOptions,
                    output: androidx.media3.common.util.Consumer<CuesWithTiming>,
                ) {
                    val raw = String(data, offset, length, Charsets.UTF_8)
                    seen += (format.sampleMimeType.orEmpty() to raw)
                    val cue = androidx.media3.common.text.Cue.Builder().setText(raw).build()
                    output.accept(CuesWithTiming(listOf(cue), C.TIME_UNSET, C.TIME_UNSET))
                }
            }
        }
        val encode: (List<androidx.media3.common.text.Cue>, Long) -> ByteArray = { list, _ ->
            list.joinToString("\n") { it.text?.toString().orEmpty() }.toByteArray()
        }

        val srtFormat = Format.Builder()
            .setSampleMimeType(MimeTypes.APPLICATION_SUBRIP)
            .setLanguage("en")
            .setLabel("English [CC]")
            .setRoleFlags(C.ROLE_FLAG_CAPTION)
            .build()
        val subs = BorrowSubtitles(srtFormat, jvmFactory, encode)
        assertEquals(VeraStandbySlots.BORROWED_SUBTITLE_ID, subs.format.id)
        assertEquals(MimeTypes.APPLICATION_MEDIA3_CUES, subs.format.sampleMimeType)
        assertEquals(MimeTypes.APPLICATION_SUBRIP, subs.format.codecs)
        subs.add(BorrowSubSample(2_000_000L, 3_000_000L, "<i>First line</i>".toByteArray()))
        subs.add(BorrowSubSample(2_000_000L, 3_000_000L, "<i>First line</i>".toByteArray())) // deduped
        subs.add(BorrowSubSample(10_000_000L, 2_000_000L, "Second line".toByteArray()))
        assertEquals(2, subs.cueCount())
        assertTrue(seen[0].second.contains("00:00:00,000 --> 00:00:01,000\n<i>First line</i>"))

        val stream = subs.Stream(fromUs = 3_000_000L, delayUs = 0L)
        val holder = androidx.media3.exoplayer.FormatHolder()
        val buf = androidx.media3.decoder.DecoderInputBuffer(androidx.media3.decoder.DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        assertEquals(C.RESULT_FORMAT_READ, stream.readData(holder, buf, 0))
        assertEquals(VeraStandbySlots.BORROWED_SUBTITLE_ID, holder.format?.id)
        // First cue (2s..5s) is still showing at 3s
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(2_000_000L, buf.timeUs)
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(10_000_000L, buf.timeUs)
        assertEquals(C.RESULT_NOTHING_READ, stream.readData(holder, buf, 0))

        // Seek / delay move replays cues from new position
        stream.move(9_000_000L, 500_000L)
        assertEquals(500_000L, stream.delayUs)
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(10_000_000L, buf.timeUs)

        // End of stream once reader ends
        subs.markEnded()
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertTrue(buf.isEndOfStream)

        // Backward seek after EOF resets ended, drops stale future cues, and ignores late pre-seek samples until seekReady
        val epoch = subs.beginSeek()
        stream.move(1_000_000L, 0L)
        subs.add(BorrowSubSample(20_000_000L, 2_000_000L, "Stale future line".toByteArray()))
        assertEquals("not EOS and no stale cue while seek is in flight", C.RESULT_NOTHING_READ, stream.readData(holder, buf, 0))
        subs.seekReady(epoch)
        subs.add(BorrowSubSample(1_500_000L, 2_000_000L, "Line 1\n\nLine 2".toByteArray()))
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(1_500_000L, buf.timeUs)
        assertTrue("blank lines collapsed so multi-paragraph cue is kept", seen.last().second.contains("Line 1\nLine 2"))

        // ASS Matroska block formatting wraps ReadOrder,... into a timed Dialogue line
        val assHeader = "[Script Info]\nScriptType: v4.00+\n"
        val assFormatLine = "Format: Start, End, ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
        val assFormat = Format.Builder()
            .setSampleMimeType(MimeTypes.TEXT_SSA)
            .setLanguage("en")
            .setInitializationData(listOf(assFormatLine.toByteArray(), assHeader.toByteArray()))
            .build()
        val assSubs = BorrowSubtitles(assFormat, jvmFactory, encode)
        assSubs.add(BorrowSubSample(5_000_000L, 2_500_000L, "1,0,Default,,0,0,0,,Hello ASS dub".toByteArray()))
        assertEquals(1, assSubs.cueCount())
        assertEquals("Dialogue: 0:00:05.00,0:00:07.50,1,0,Default,,0,0,0,,Hello ASS dub", seen.last().second)

        // TX3G skips 2-byte empty clear samples
        val tx3gFormat = Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_TX3G).setLanguage("en").build()
        val tx3gSubs = BorrowSubtitles(tx3gFormat, jvmFactory, encode)
        tx3gSubs.add(BorrowSubSample(1_000_000L, 1_000_000L, byteArrayOf(0, 0)))
        assertEquals(0, tx3gSubs.cueCount())
        tx3gSubs.add(BorrowSubSample(2_000_000L, 2_000_000L, byteArrayOf(0, 2, 'H'.code.toByte(), 'i'.code.toByte())))
        assertEquals(1, tx3gSubs.cueCount())

        // Undetermined/empty container tag inherits fallbackLanguage so downstream menus & PlayerTrackController match it.
        val undSubs = BorrowSubtitles(
            Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_SUBRIP).setLanguage("und").setLabel("Spanish [CC]").build(),
            jvmFactory,
            encode,
            fallbackLanguage = "spa",
        )
        assertEquals("es", undSubs.format.language)
        assertEquals("spa", VeraSubtitleStart.spoken(undSubs.format.language))
        undSubs.close()

        assSubs.close()
        tx3gSubs.close()
        subs.close()
    }

    @Test fun realMkvExtractsSubtitlesAndHearingImpairedFlag() {
        val raw = file("subs.mkv")
        val open = BorrowFile.open(Bytes(raw))
        assertEquals(1, open.sounds.size)
        assertEquals(2, open.subtitles.size)
        val srt = open.subtitles[0]
        val ass = open.subtitles[1]
        assertEquals(MimeTypes.APPLICATION_SUBRIP, srt.sampleMimeType)
        assertEquals("en", srt.language)
        assertEquals("English [CC]", srt.label)
        assertTrue("MKV FlagHearingImpaired propagates into roleFlags", srt.roleFlags and C.ROLE_FLAG_DESCRIBES_MUSIC_AND_SOUND != 0)
        assertEquals(MimeTypes.TEXT_SSA, ass.sampleMimeType)
        assertEquals("fr", ass.language)

        // Read English SRT alongside audio (both ROUND and WHOLE modes)
        for (ahead in listOf(20_000L, 0L)) {
            val gotSubs = ArrayList<BorrowSubSample>()
            val reader = open.reader(sound = 0, subtitle = 0, onSubtitle = gotSubs::add)
            val audio = all(reader, ahead = ahead)
            assertTrue(audio.isNotEmpty())
            assertEquals("ahead=$ahead", 2, gotSubs.size)
            assertEquals(1_000_000L, gotSubs[0].timeUs, 50_000)
            assertEquals(2_000_000L, gotSubs[0].durationUs, 50_000)
            assertEquals("Hello from MKV SRT", String(gotSubs[0].data).trim())
            assertEquals(5_000_000L, gotSubs[1].timeUs, 50_000)
            assertEquals(2_500_000L, gotSubs[1].durationUs, 50_000)
            assertEquals("Second line in MKV", String(gotSubs[1].data).trim())
        }

        // Read French ASS alongside audio
        val gotAss = ArrayList<BorrowSubSample>()
        all(open.reader(sound = 0, subtitle = 1, onSubtitle = gotAss::add))
        assertEquals(1, gotAss.size)
        assertEquals(2_000_000L, gotAss[0].timeUs, 50_000)
        assertTrue(String(gotAss[0].data).contains("Hello from MKV ASS"))
    }

    @Test fun realMp4ExtractsMovTextSubtitlesAlongsideAudio() {
        val raw = file("subs.mp4")
        val open = BorrowFile.open(Bytes(raw))
        assertEquals(1, open.sounds.size)
        assertEquals(1, open.subtitles.size)
        val tx3g = open.subtitles[0]
        assertEquals(MimeTypes.APPLICATION_TX3G, tx3g.sampleMimeType)
        assertEquals("en", tx3g.language)

        val gotSubs = ArrayList<BorrowSubSample>()
        val audio = all(open.reader(sound = 0, subtitle = 0, onSubtitle = gotSubs::add))
        assertTrue(audio.isNotEmpty())
        val nonEmpty = gotSubs.filter { it.data.size > 2 }
        assertEquals(2, nonEmpty.size)
        assertTrue(String(nonEmpty[0].data, Charsets.UTF_8).contains("Hello from MKV SRT"))
        assertTrue(String(nonEmpty[1].data, Charsets.UTF_8).contains("Second line in MKV"))
        assertEquals(1_000_000L, nonEmpty[0].timeUs, 50_000)
        assertEquals(5_000_000L, nonEmpty[1].timeUs, 50_000)
    }

    @Test fun mp4TransientSubtitleIoErrorDoesNotDropAudioBatch() {
        val raw = file("subs.mp4")
        var subReads = 0
        val flaky = object : BorrowBytes {
            override val size = raw.size.toLong()
            override val left = Long.MAX_VALUE
            override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
                // Header probe reads once at 0; first audio read succeeds; first subtitle read fails once.
                val result = pieces.map { raw.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
                if (pieces.first().at > 0 && subReads++ == 1) throw java.io.IOException("transient subtitle glitch")
                return result
            }
        }
        val open = BorrowFile.open(flaky)
        val wantAudio = truth(raw, mp4, 0)
        val gotSubs = ArrayList<BorrowSubSample>()
        val gotAudio = all(open.reader(sound = 0, subtitle = 0, onSubtitle = gotSubs::add))
        assertTrue("subtitle IOException fired", subReads >= 2)
        same(wantAudio, gotAudio, within = 25_000)
        // Retried subtitles on the subsequent read also arrive without premature EOS
        val nonEmpty = gotSubs.filter { it.data.size > 2 }
        assertEquals(2, nonEmpty.size)
        assertTrue(String(nonEmpty[0].data, Charsets.UTF_8).contains("Hello from MKV SRT"))
        assertTrue(String(nonEmpty[1].data, Charsets.UTF_8).contains("Second line in MKV"))
    }
}
