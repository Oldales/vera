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
}
