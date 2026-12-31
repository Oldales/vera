package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.ByteBuffer
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** B2: parallel 4-header open, measured cost formula, ranking, spare rules, open cap, live 18+ guard, local log. */
class BorrowParallelTest {
    private fun resource(name: String) = javaClass.getResourceAsStream("/borrow/$name")!!.use { it.readBytes() }

    private class MemoryBytes(private val all: ByteArray) : BorrowBytes {
        var reads = 0
        override val size get() = all.size.toLong()
        override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
            reads++
            return pieces.map { all.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
        }
        override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
    }

    private fun part(id: Long, body: ByteArray): ByteArray {
        val idBytes = ByteBuffer.allocate(8).putLong(id).array().dropWhile { it == 0.toByte() }.toByteArray()
        return idBytes + ByteBuffer.allocate(8).putLong((1L shl 56) or body.size.toLong()).array() + body
    }

    private fun num(id: Long, v: Long) = part(id, ByteBuffer.allocate(8).putLong(v).array())
    private fun str(id: Long, v: String) = part(id, v.toByteArray(Charsets.ISO_8859_1))

    /** Builds a minimal MKV header with [audioTracks] AC-3 tracks, [flagLacing], and [cueCount] cues over [durationSec]. */
    private fun syntheticMkv(
        audioTracks: Int,
        flagLacing: Long,
        cueCount: Int,
        durationSec: Int = 300,
        voidParts: Int = 0,
        voidSize: Int = 16,
        channels: List<Int> = emptyList(),
        flagged: Pair<Int, Long>? = null,
        codecs: List<String> = emptyList(),
        langs: List<String> = emptyList(),
    ): ByteArray {
        val info = part(0x1549A966, num(0x2AD7B1, 1_000_000) + part(0x4489, ByteBuffer.allocate(8).putDouble(durationSec * 1000.0).array()))
        val trackList = ByteArrayOutputStream()
        // Video track 1 (24 fps)
        trackList.write(
            part(
                0xAE,
                num(0xD7, 1) + num(0x73C5, 1) + num(0x83, 1) + str(0x86, "V_VP9") +
                    num(0x23E383, 41_666_666L) + part(0xE0, num(0xB0, 640) + num(0xBA, 360)),
            ),
        )
        for (i in 0 until audioTracks) {
            val tn = (i + 2).toLong()
            trackList.write(
                part(
                    0xAE,
                    num(0xD7, tn) + num(0x73C5, tn) + num(0x83, 2) + str(0x86, codecs.getOrElse(i) { "A_AC3" }) +
                        num(0x23E383, 32_000_000L) + num(0x9C, flagLacing) + str(0x22B59C, langs.getOrElse(i) { "spa" }) +
                        (flagged?.takeIf { it.first == i }?.let { num(it.second, 1) } ?: ByteArray(0)) +
                        part(0xE1, part(0xB5, ByteBuffer.allocate(8).putDouble(48_000.0).array()) + num(0x9F, channels.getOrElse(i) { 6 }.toLong())),
                ),
            )
        }
        val tracks = part(0x1654AE6B, trackList.toByteArray())
        val voids = ByteArrayOutputStream()
        repeat(voidParts) { voids.write(part(0xEC, ByteArray(voidSize))) }
        val clusterBody = num(0xE7, 0) + part(0xA3, byteArrayOf(0x81.toByte(), 0, 0, 0x80.toByte()) + ByteArray(64))
        val cluster = part(0x1F43B675, clusterBody)
        fun buildCues(firstAt: Long): ByteArray {
            val cuesOut = ByteArrayOutputStream()
            for (c in 0 until cueCount) {
                val timeMs = (c * durationSec * 1000L) / cueCount
                cuesOut.write(part(0xBB, num(0xB3, timeMs) + part(0xB7, num(0xF7, 1) + num(0xF1, firstAt + c))))
            }
            return part(0x1C53BB6B, cuesOut.toByteArray())
        }
        val cuesSize = buildCues(0).size
        val firstAt = (info.size + tracks.size + voids.size() + cuesSize).toLong()
        val cues = buildCues(firstAt)
        val body = info + tracks + voids.toByteArray() + cues + cluster + ByteArray(cueCount + 10)
        return part(0x1A45DFA3, str(0x4282, "matroska")) + part(0x18538067, body)
    }

    private fun format(channels: Int, mime: String = MimeTypes.AUDIO_AC3, lang: String = "spa") =
        Format.Builder().setSampleMimeType(mime).setLanguage(lang).setChannelCount(channels).setSampleRate(48_000).build()

    private fun cost(mp4: Boolean, reqPerSec: Double) = BorrowCost(mp4, reqPerSec, 2.0, 2, 1, false, 384_000L)

    @Test
    fun rankingPrefersSafeMp4DiffHostAndChannels() {
        val safeMp4 = BorrowCandidate("safeMp4", cost(true, 0.25), "cdn-a.example.com", sameHostAsVideo = false, channels = 2)
        val safeMkvDiff51 = BorrowCandidate("safeMkvDiff51", cost(false, 0.52), "cdn-b.example.com", sameHostAsVideo = false, channels = 6)
        val safeMkvDiff20 = BorrowCandidate("safeMkvDiff20", cost(false, 0.54), "cdn-c.example.com", sameHostAsVideo = false, channels = 2)
        val safeMkvSame51 = BorrowCandidate("safeMkvSame51", cost(false, 0.51), "video.example.net", sameHostAsVideo = true, channels = 6)
        val overCapMp4 = BorrowCandidate("overCapMp4", cost(true, 1.05), "cdn-d.example.com", sameHostAsVideo = false, channels = 6)

        val ranked = BorrowRules.rank(listOf(overCapMp4, safeMkvSame51, safeMkvDiff20, safeMkvDiff51, safeMp4))
        assertEquals(
            listOf("safeMp4", "safeMkvDiff51", "safeMkvDiff20", "safeMkvSame51", "overCapMp4"),
            ranked.map { it.item },
        )

        // Spare prefers a different service/host from winner when one is available.
        val winSameHost = BorrowCandidate("w", cost(false, 0.40), "store-01.tb-cdn.st", sameHostAsVideo = false, channels = 6)
        val siblingHost = BorrowCandidate("sib", cost(false, 0.41), "store-02.tb-cdn.st", sameHostAsVideo = false, channels = 6)
        val otherHost = BorrowCandidate("other", cost(false, 0.60), "edge.other-cdn.org", sameHostAsVideo = false, channels = 2)
        val choice = BorrowRules.selectPair(listOf(winSameHost, siblingHost, otherHost))!!
        assertEquals("w", choice.winner)
        assertEquals("other", choice.spare)
        assertFalse(choice.allOverCapFallback)
    }

    @Test
    fun triesOnceMoreWhenOnlyTheConnectionFailed() {
        fun again(round: Int = 0, found: Boolean = false, byItself: Boolean = false, link: Boolean = false, offered: Boolean = true, wire: Boolean = true) =
            BorrowRules.triesAgain(round, found, byItself, link, offered, wire)
        assertTrue(again())
        assertTrue("the page had no list yet", again(offered = false, wire = false))
        assertFalse("twice at most", again(round = 1))
        assertFalse(again(found = true))
        assertFalse("read, and none of them fits", again(wire = false))
        assertFalse("the viewer's pick goes on with another copy", again(link = true))
        assertTrue("which one that comes by itself never does", again(link = true, byItself = true))
    }

    @Test
    fun refusalAndAllRefusedFallbackToCheapest() {
        val good = BorrowFound(opened = true, spoken = true, lengthMs = 100_000, pieces = true)
        assertTrue(BorrowRules.fitsCost(100_000, good, cost(false, 0.92)))
        assertFalse(BorrowRules.fitsCost(100_000, good, cost(false, 1.05)))
        // Non-stepping (pieces=false) is not refused by cost alone.
        assertTrue(BorrowRules.underCap(pieces = false, cost(false, 5.0)))

        // When every fitting copy exceeds 1.0 req/s, take the cheapest instead of none.
        val costly = BorrowCandidate("costly", cost(false, 3.2), "a.example.org", false, 6)
        val cheapest = BorrowCandidate("cheapest", cost(false, 1.2), "b.example.org", false, 2)
        val choice = BorrowRules.selectPair(listOf(costly, cheapest))!!
        assertEquals("cheapest", choice.winner)
        assertEquals("costly", choice.spare)
        assertTrue(choice.allOverCapFallback)
    }

    @Test
    fun trackSelectionPrefersRegionThenMoreChannels() {
        val spanish = BorrowLanguage("Spanish", "spa")
        val latin = BorrowLanguage("Spanish (Latino)", "spa", "latin")
        val tracks = listOf(
            BorrowSpoken("es-ES", null, plays = true, channels = 6),
            BorrowSpoken("es-419", null, plays = true, channels = 2),
            BorrowSpoken("es-419", null, plays = true, channels = 6),
        )
        assertEquals(0, BorrowRules.track(tracks, spanish))
        assertEquals(2, BorrowRules.track(tracks, latin))
        val sameRegion = listOf(
            BorrowSpoken("spa", null, plays = true, channels = 2),
            BorrowSpoken("spa", null, plays = true, channels = 6),
        )
        assertEquals(1, BorrowRules.track(sameRegion, spanish))
    }

    @Test
    fun sameServiceKeyGroupsDebridSubdomainsButKeepsDistinctHosts() {
        assertEquals("tb-cdn.st", BorrowRules.sameServiceKey("store-01.tb-cdn.st"))
        assertEquals("tb-cdn.st", BorrowRules.sameServiceKey("STORE-02.TB-CDN.ST"))
        assertEquals("127.0.0.1", BorrowRules.sameServiceKey("127.0.0.1"))
        assertEquals("localhost", BorrowRules.sameServiceKey("localhost"))
        assertEquals("tb-cdn.st", BorrowRules.sameServiceKey("tb-cdn.st"))
        assertEquals("::1", BorrowRules.sameServiceKey("::1"))
        assertEquals("", BorrowRules.sameServiceKey(""))
        assertEquals("a.workers.dev", BorrowRules.sameServiceKey("cdn.a.workers.dev"))
        assertEquals("b.workers.dev", BorrowRules.sameServiceKey("b.workers.dev"))
        // (names that many share, each a service of its own)
        for ((one, two) in listOf("one.duckdns.org" to "two.duckdns.org", "one.s3.amazonaws.com" to "two.s3.amazonaws.com", "one.com.tr" to "two.com.tr")) {
            assertFalse(one, BorrowRules.sameServiceKey(one) == BorrowRules.sameServiceKey(two))
            assertFalse(one, BorrowPace.of(one) === BorrowPace.of(two))
        }
        assertTrue(BorrowPace.of("store-01.tb-cdn.st") === BorrowPace.of("store-02.tb-cdn.st"))
        assertEquals("example.co.uk", BorrowRules.sameServiceKey("cdn1.example.co.uk"))
    }

    @Test
    fun costFormulaMatchesRealFixturesAndLacing() {
        val twoMkv = BorrowFile.open(MemoryBytes(resource("two.mkv")))
        val mkvCost = twoMkv.cost(1)!!
        assertFalse(mkvCost.isMp4)
        assertTrue("short unlaced fixture should cost > 1 req/s: ${mkvCost.estimatedReqPerSec}", mkvCost.estimatedReqPerSec > 1.0)

        val twoMp4 = BorrowFile.open(MemoryBytes(resource("two.mp4")))
        val mp4Cost = twoMp4.cost(0)!!
        assertTrue(mp4Cost.isMp4)
        assertTrue("MP4 should cost <= 1 req/s: ${mp4Cost.estimatedReqPerSec}", mp4Cost.estimatedReqPerSec <= 1.0)

        val laced6 = BorrowFile.open(MemoryBytes(syntheticMkv(audioTracks = 6, flagLacing = 1, cueCount = 150)))
        val unlaced10 = BorrowFile.open(MemoryBytes(syntheticMkv(audioTracks = 10, flagLacing = 0, cueCount = 150)))
        assertTrue("laced 6-track should fit <= 1.0: ${laced6.cost(1)!!.estimatedReqPerSec}", laced6.cost(1)!!.estimatedReqPerSec <= 1.0)
        assertTrue("unlaced 10-track should exceed 1.0: ${unlaced10.cost(1)!!.estimatedReqPerSec}", unlaced10.cost(1)!!.estimatedReqPerSec > 1.0)
    }

    @Test
    fun partsThatCameAlongCostNoRequest() {
        // Fourteen parts in front of the index, as a file with chapters, tags and covers has: all in the first request.
        val bytes = MemoryBytes(syntheticMkv(audioTracks = 1, flagLacing = 1, cueCount = 10, voidParts = 14))
        assertEquals(1, BorrowFile.open(bytes).sounds.size)
        assertEquals(1, bytes.reads)
    }

    /** Media3's own reader says nothing of a DTS track before it has heard some of it */
    @Test
    fun aDtsTrackIsFoundInTheHeaderToo() {
        fun open(vararg codecs: String) = BorrowFile.open(MemoryBytes(syntheticMkv(codecs.size, 0, 10, codecs = codecs.toList(), langs = listOf("fre", "ger"))))
        val alone = open("A_DTS").sounds.single()
        assertEquals(listOf(MimeTypes.AUDIO_DTS, "fr", 6, 48_000), listOf(alone.sampleMimeType, alone.language, alone.channelCount, alone.sampleRate))
        val lossless = open("A_AC3", "A_DTS/LOSSLESS")
        assertEquals(listOf(MimeTypes.AUDIO_AC3 to "fr", MimeTypes.AUDIO_DTS_HD to "de"), lossless.sounds.map { it.sampleMimeType to it.language })
        assertTrue("nothing in it that can't be read", lossless.all)
        assertTrue("no sound at all", runCatching { open() }.exceptionOrNull() is BorrowRefused)
    }

    @Test
    fun anIndexFarApartIsLookedForTwelveTimesAtMost() {
        // Each part is behind a stretch longer than what comes along with a request.
        fun far(parts: Int) = MemoryBytes(syntheticMkv(audioTracks = 1, flagLacing = 1, cueCount = 10, voidParts = parts, voidSize = 150_000))
        val few = far(9)
        assertEquals(1, BorrowFile.open(few).sounds.size)
        assertTrue("${few.reads}", few.reads <= 1 + BorrowRules.MOST_OPEN_ASKS)
        val many = far(30)
        assertTrue(runCatching { BorrowFile.open(many) }.exceptionOrNull() is BorrowRefused)
        assertEquals(1 + BorrowRules.MOST_OPEN_ASKS, many.reads)
        val endless = MemoryBytes(syntheticMkv(audioTracks = 1, flagLacing = 1, cueCount = 10, voidParts = 50))
        assertTrue(runCatching { BorrowFile.open(endless) }.exceptionOrNull() is BorrowRefused)
    }

    /** A commentary in 5.1 that says so only in the file's own flag, in front of or behind the dialogue in stereo */
    @Test
    fun aCommentaryIsntChosenForItsChannels() {
        for (flag in listOf(0x55AFL, 0x55ACL)) {
            val file = BorrowFile.open(MemoryBytes(syntheticMkv(audioTracks = 2, flagLacing = 1, cueCount = 10, channels = listOf(2, 6), flagged = 1 to flag)))
            val roles = file.sounds.map { it.roleFlags and (C.ROLE_FLAG_COMMENTARY or C.ROLE_FLAG_DESCRIBES_VIDEO) != 0 }
            assertEquals(listOf(false, true), roles)
            val spoken = file.sounds.mapIndexed { i, f -> BorrowSpoken(f.language, f.label, plays = true, commentary = roles[i], channels = f.channelCount) }
            assertEquals(0, BorrowRules.track(spoken, BorrowLanguage("Spanish", "spa")))
        }
    }

    @Test
    fun anotherRegionsKindComesLastHoweverGoodItIs() {
        val wrong = BorrowCandidate("wrong", cost(true, 0.1), "a.example.com", false, 6, region = 2)
        val dear = BorrowCandidate("dear", cost(false, 3.0), "a.example.com", true, 2, region = 0)
        val unsaid = BorrowCandidate("unsaid", cost(false, 0.5), "a.example.com", true, 2, region = 1)
        assertEquals(listOf("unsaid", "dear", "wrong"), BorrowRules.rank(listOf(wrong, dear, unsaid)).map { it.item })
        assertEquals("dear", BorrowRules.selectPair(listOf(wrong, dear))!!.winner)
    }

    /** One good copy and one that costs too much: that one still waits as the spare */
    @Test
    fun aDearCopyIsStillASpare() {
        val good = BorrowCandidate("good", cost(false, 0.5), "a.example.com", false, 2)
        val dear = BorrowCandidate("dear", cost(false, 3.0), "b.example.org", false, 2)
        val choice = BorrowRules.selectPair(listOf(dear, good))!!
        assertEquals("good", choice.winner)
        assertEquals("dear", choice.spare)
        assertFalse(choice.allOverCapFallback)
        // (another service doesn't make up for the price)
        val sibling = BorrowCandidate("sibling", cost(false, 0.6), "c.example.com", false, 2)
        assertEquals("sibling", BorrowRules.selectPair(listOf(dear, sibling, good))!!.spare)
    }

    /** The spare's index is from another time: when its link leads to something else now, none of that is played */
    @Test
    fun aLinkWithAnotherFileThanBeforeIsRefused() {
        val body = ByteArray(16)
        val server = ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))
        val t = thread(isDaemon = true) {
            runCatching {
                repeat(2) {
                    server.accept().use { s ->
                        val r = s.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                        while (!r.readLine().isNullOrEmpty()) Unit
                        s.getOutputStream().write("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-15/5000\r\nContent-Length: 16\r\nConnection: close\r\n\r\n".toByteArray() + body)
                        s.getOutputStream().flush()
                    }
                }
            }
        }
        fun link(expects: Long) = BorrowLink(OkHttpClient.Builder(), "http://127.0.0.1:${server.localPort}/v", "test", VeraMediaGuard(JSONObject()), {}, { BorrowPace { 0 } }, expects)
        try {
            link(5000).let { assertEquals(16, it.read(0, 16).size); it.close() }
            link(4000).let { l -> assertTrue(runCatching { l.read(0, 16) }.exceptionOrNull() is BorrowRefused); l.close() }
        } finally {
            server.close()
            t.join(1000)
        }
    }

    /** Losing its link doesn't take away what's loaded: that plays on while the spare gets ready */
    @Test
    fun whatWasLoadedPlaysOnAfterItsLinkIsLost() {
        val lost = CountDownLatch(1)
        val all = List(301) { BorrowSample(it * 20_000L, byteArrayOf(1)) }
        val track = BorrowTrack(object : BorrowReader {
            var given = false
            override val ended = false
            override fun seek(timeUs: Long) {}
            override fun read(aheadMs: Long): List<BorrowSample> = if (given) throw BorrowRefused("the link answered 429") else all.also { given = true }
        }, format(2), null, null) { lost.countDown() }
        track.start()
        track.go(0)
        assertTrue(lost.await(5, TimeUnit.SECONDS))
        assertTrue(track.over)
        val stream = track.Stream()
        assertTrue("it still has six seconds", stream.isReady)
        assertFalse(track.starving)
        assertEquals(6_000_000L, track.aheadUs(0))
        stream.skipData(6_000_000L)
        val holder = androidx.media3.exoplayer.FormatHolder()
        val buffer = androidx.media3.decoder.DecoderInputBuffer(androidx.media3.decoder.DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        repeat(2) { stream.readData(holder, buffer, 0) }
        assertFalse("then it's out", stream.isReady)
        assertTrue(track.starving)
        track.close()
        assertTrue(track.isClosed)
    }

    @Test
    fun aHostThatIsGoneIsGivenUp() {
        assertTrue("silence always ends", BorrowRules.givenUp(10_000, 0, 0, spare = false))
        assertTrue("the spare comes before the silence", BorrowRules.givenUp(0, 6_000, 19_999, spare = true))
        assertFalse("a spare, but plenty loaded", BorrowRules.givenUp(0, 60_000, 20_000, spare = true))
        assertFalse("no spare: what's loaded plays, and the host may come back", BorrowRules.givenUp(9_999, 60_000, 0, spare = false))
        assertFalse("a moment without an answer", BorrowRules.givenUp(0, 5_999, 0, spare = true))
        assertFalse("mixed in, the video's own is heard meanwhile", BorrowRules.givenUp(59_999, 0, 0, spare = false, mixed = true))
        assertTrue(BorrowRules.givenUp(60_000, 0, 0, spare = false, mixed = true))
        assertTrue("with a spare there's no reason to wait", BorrowRules.givenUp(10_000, 0, 0, spare = true, mixed = true))
    }

    @Test
    fun theSpareIsTriedBeforeItsHeard() {
        assertTrue("it ran out twice", BorrowRules.triesSpare(spare = true, mixed = true, falls = 2, thinMs = 0, outMs = 0))
        assertTrue("nothing comes", BorrowRules.triesSpare(spare = true, mixed = true, falls = 0, thinMs = 3_000, outMs = 0))
        assertTrue("the video's own is heard, and there's another", BorrowRules.triesSpare(spare = true, mixed = true, falls = 1, thinMs = 0, outMs = 3_000))
        assertFalse("once can happen", BorrowRules.triesSpare(spare = true, mixed = true, falls = 1, thinMs = 2_500, outMs = 2_500))
        assertFalse(BorrowRules.triesSpare(spare = false, mixed = true, falls = 9, thinMs = 9_000, outMs = 9_000))
        assertFalse("a TV goes on as before", BorrowRules.triesSpare(spare = true, mixed = false, falls = 9, thinMs = 9_000, outMs = 9_000))
    }

    @Test
    fun nothingCameForAWhile() {
        val thin = BorrowThin()
        fun look(aheadMs: Long, film: Long = 30_000) = thin.look(aheadMs, film, 500)
        for (a in listOf(3_500L, 3_000, 2_500, 2_000)) look(a)
        assertEquals("it only begins", 0, thin.ms)
        look(20_000)
        for (a in listOf(7_000L, 6_500, 6_000)) look(a)
        assertEquals("there's plenty", 0, thin.ms)
        for (a in listOf(5_500L, 5_000, 4_500)) look(a)
        assertEquals(1_500, thin.ms)
        look(4_600)
        assertEquals("a bit came", 0, thin.ms)
        for (a in listOf(4_100L, 3_600, 3_100, 2_600, 2_100, 1_600)) look(a)
        assertEquals(3_000, thin.ms)
        look(1_600)
        assertEquals("paused", 0, thin.ms)
        look(1_100)
        look(600, film = 9_999)
        assertEquals("the film needs the line itself", 0, thin.ms)
        look(0)
        assertEquals("that's a shortage, which has a clock of its own", 0, thin.ms)
        thin.reset()
        for (a in listOf(3_500L, 3_000, 2_500)) look(a)
        assertEquals("after a jump it begins anew", 0, thin.ms)
    }

    @Test
    fun aDecoderWithSoundLeftTakesWhateverThereIs() {
        val some = List(26) { BorrowSample(it * 20_000L, byteArrayOf(1)) }
        val track = BorrowTrack(object : BorrowReader {
            var given = false
            override val ended = false
            override fun seek(timeUs: Long) {}
            override fun read(aheadMs: Long): List<BorrowSample>? = if (given) null else some.also { given = true }
        }, format(2), null, null) { throw it }
        track.start()
        track.go(0)
        val until = System.nanoTime() + 5_000_000_000
        while (track.aheadUs(0) < 500_000) { assertTrue(System.nanoTime() < until); Thread.sleep(2) }
        assertEquals("half a second is too little to begin with", null, track.take(track.turn, Long.MIN_VALUE))
        assertTrue(track.starving)
        assertEquals(0L, track.take(track.turn, Long.MIN_VALUE, going = true)!!.timeUs)
        assertEquals("not of another turn", null, track.take(track.turn + 1, Long.MIN_VALUE, going = true))
        repeat(25) { assertTrue(track.take(track.turn, Long.MIN_VALUE, going = true) != null) }
        assertEquals("nothing there", null, track.take(track.turn, Long.MIN_VALUE, going = true))
        track.close()
    }

    @Test
    fun howLongAHostIsGoneIsCountedUntilItAnswers() {
        val answers = java.util.concurrent.atomic.AtomicBoolean(false)
        val reader = object : BorrowReader {
            override val ended = false
            override fun seek(timeUs: Long) {}
            override fun read(aheadMs: Long): List<BorrowSample> =
                if (answers.get()) listOf(BorrowSample(0, ByteArray(4))) else throw java.net.ConnectException("refused")
        }
        val track = BorrowTrack(reader, format(6), null, null) { throw AssertionError("not lost by itself") }
        fun waitFor(what: String, ok: () -> Boolean) {
            val until = System.nanoTime() + 8_000_000_000
            while (!ok()) { assertTrue(what, System.nanoTime() < until); Thread.sleep(20) }
        }
        track.start()
        try {
            assertEquals(0, track.unreachableMs)
            track.prime(0)
            waitFor("it counts over more than one try") { track.unreachableMs > 2_200 }
            answers.set(true)
            waitFor("an answer ends it") { track.unreachableMs == 0L }
        } finally { track.close() }
    }

    /** One of four throws what nobody expects: the others don't wait for it, and nothing stays open */
    @Test
    fun anErrorInOneOfFourLeavesTheOthers() = runBlocking<Unit> {
        val file = BorrowFile.open(MemoryBytes(resource("two.mp4")))
        val link = BorrowLink(OkHttpClient.Builder(), "http://127.0.0.1:9/w", "test", VeraMediaGuard(JSONObject()), {})
        val outcome = BorrowPool.openParallel(
            copies = listOf(BorrowCopySpec("http://a.example.com/1", emptyMap()), BorrowCopySpec("http://b.example.com/2", emptyMap())),
            videoHost = "v.example.net", stillAllowed = { true }, settleMs = 3_000,
            openOne = { copy, _, _ ->
                if (copy.url.endsWith("1")) throw OutOfMemoryError("made up")
                BorrowOpened(copy, file, 0, format(2), cost(true, 0.1), "b.example.com", copy.url, emptyList(), 2, 500, link)
            },
        )
        assertNotNull(outcome.winner)
        assertTrue("${outcome.openWallMs}", outcome.openWallMs < 1_500)
        outcome.winner!!.closeLink()
    }

    /** Where they're compared first, a copy of another length may lend its sound, after those that are as long as the video */
    @Test
    fun oneOfAnotherLengthComesAfterThoseThatMostLikelyFit() = runBlocking<Unit> {
        val same = BorrowCandidate("same", cost(false, 0.9), "a.example.com", sameHostAsVideo = true, channels = 2)
        val other = BorrowCandidate("other", cost(true, 0.1), "b.example.com", sameHostAsVideo = false, channels = 6, sameLength = false)
        val dear = BorrowCandidate("dear", cost(false, 2.0), "c.example.com", sameHostAsVideo = false, channels = 6)
        assertEquals(listOf("same", "other", "dear"), BorrowRules.rank(listOf(dear, other, same)).map { it.item })

        val video = 2_700_000L
        val found = BorrowFound(opened = true, spoken = true, lengthMs = video + 90_000, pieces = true)
        assertFalse(BorrowRules.fits(video, found))
        assertTrue(BorrowRules.fits(video, found, compares = true))
        assertFalse(BorrowRules.fits(video, found.copy(lengthMs = video + 120_001), compares = true))
        assertFalse("an addon's two-minute placeholder", BorrowRules.fits(video, found.copy(lengthMs = 120_000), compares = true))
        assertFalse(BorrowRules.fits(0, found, compares = true))

        // the others are kept, best first, when they're wanted
        val file = BorrowFile.open(MemoryBytes(resource("two.mkv")))
        suspend fun open(keep: Boolean) = BorrowPool.openParallel(
            copies = listOf("dear", "cheap", "best").map { BorrowCopySpec("http://$it.example.com/1", emptyMap()) },
            videoHost = "v.example.net", stillAllowed = { true }, keepOthers = keep, videoMs = file.durationMs,
            openOne = { copy, _, _ -> BorrowOpened(copy, file, 0, format(2), cost(false, when { "dear" in copy.url -> 0.8; "cheap" in copy.url -> 0.5; else -> 0.2 }), copy.url.toHttpHost(), copy.url, emptyList(), 2, 500, null) },
        )
        assertEquals(listOf("cheap.example.com", "dear.example.com"), open(true).others.map { it.host })
        assertTrue(open(false).others.isEmpty())
    }

    private fun String.toHttpHost() = removePrefix("http://").substringBefore('/')

    /** A file that has to be read whole is there at once, and one that sends pieces comes later than the usual wait */
    @Test
    fun aLastResortDoesntEndTheWaitForACopyThatSendsPieces() = runBlocking<Unit> {
        val file = BorrowFile.open(MemoryBytes(resource("two.mkv")))
        val outcome = BorrowPool.openParallel(
            copies = listOf(BorrowCopySpec("http://a.example.com/1", emptyMap()), BorrowCopySpec("http://b.example.com/2", emptyMap())),
            videoHost = "v.example.net", stillAllowed = { true }, settleMs = 100,
            openOne = { copy, _, _ ->
                val whole = copy.url.endsWith("1")
                if (!whole) delay(600)
                BorrowOpened(copy, file, 0, format(2), cost(false, 0.9), if (whole) "a.example.com" else "b.example.com", copy.url, emptyList(), 2, 500, null, sequentialOnly = whole)
            },
        )
        assertEquals("http://b.example.com/2", outcome.winner!!.copy.url)
        assertTrue(outcome.spare!!.sequentialOnly)
    }

    /** The viewer picks something else in the two seconds of waiting: what's open and what's on its way is closed */
    @Test
    fun aCancelWhileItWaitsClosesEverything() = runBlocking<Unit> {
        val file = BorrowFile.open(MemoryBytes(resource("two.mp4")))
        fun link() = BorrowLink(OkHttpClient.Builder(), "http://127.0.0.1:9/w", "test", VeraMediaGuard(JSONObject()), {})
        val open = link()
        val coming = link()
        val job = launch(Dispatchers.Default) {
            BorrowPool.openParallel(
                copies = listOf(BorrowCopySpec("http://a.example.com/1", emptyMap()), BorrowCopySpec("http://b.example.com/2", emptyMap())),
                videoHost = "v.example.net", stillAllowed = { true }, settleMs = 60_000,
                openOne = { copy, stop, _ ->
                    if (copy.url.endsWith("2")) { stop { coming.close() }; delay(60_000) }
                    BorrowOpened(copy, file, 0, format(2), cost(true, 0.1), "a.example.com", copy.url, emptyList(), 2, 500, open)
                },
            )
        }
        delay(300)
        open.pause(1)
        coming.pause(1)
        job.cancelAndJoin()
        for (l in listOf(open, coming)) assertTrue(runCatching { l.pause(1) }.exceptionOrNull() is BorrowStopped)
    }

    @Test
    fun whatAConnectionSaysOfItselfIsntLogged() {
        assertEquals("UnknownHostException", BorrowLog.words(java.net.UnknownHostException("Unable to resolve host \"store-01.example.com\"")))
        assertEquals("the link answered 404", BorrowLog.words(BorrowRefused("the link answered 404")))
    }

    @Test
    fun parallelOpenSettlesFastAndClosesLosersAndSpareSocket() = runBlocking<Unit> {
        val fastBytes = resource("two.mp4")
        val slowClosed = CountDownLatch(1)
        val slowStarted = CountDownLatch(1)
        val server = ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))
        val serverThread = thread(isDaemon = true) {
            try {
                val socket = server.accept()
                socket.use {
                    val input = it.getInputStream()
                    val reader = input.bufferedReader(Charsets.ISO_8859_1)
                    while (!reader.readLine().isNullOrEmpty()) Unit
                    slowStarted.countDown()
                    while (input.read() >= 0) Unit
                }
            } catch (_: Exception) {
            } finally {
                slowClosed.countDown()
            }
        }
        try {
            val fastFile = BorrowFile.open(MemoryBytes(fastBytes))
            val slowUrl = "http://127.0.0.1:${server.localPort}/hang.mkv"
            val winnerLink = BorrowLink(OkHttpClient.Builder(), "http://127.0.0.1:9/w", "test", VeraMediaGuard(JSONObject()), {})
            val spareLink = BorrowLink(OkHttpClient.Builder(), "http://127.0.0.1:9/s", "test", VeraMediaGuard(JSONObject()), {})
            val loserLink = BorrowLink(OkHttpClient.Builder(), "http://127.0.0.1:9/l", "test", VeraMediaGuard(JSONObject()), {})
            val slowLink = BorrowLink(OkHttpClient.Builder(), slowUrl, "test", VeraMediaGuard(JSONObject()), {})

            val cWin = BorrowCopySpec("http://win.example.com/a.mp4", emptyMap())
            val cSpare = BorrowCopySpec("http://spare.example.org/b.mp4", emptyMap())
            val cLose = BorrowCopySpec("http://lose.example.net/c.mkv", emptyMap())
            val cSlow = BorrowCopySpec(slowUrl, emptyMap())

            val outcome = BorrowPool.openParallel(
                copies = listOf(cWin, cSpare, cLose, cSlow),
                videoHost = "video.example.edu",
                stillAllowed = { true },
                openMs = 5_000L,
                settleMs = 250L,
                openOne = { copy, registerCancel, _ ->
                    when (copy.url) {
                        cWin.url -> BorrowOpened(copy, fastFile, 0, format(6), cost(true, 0.1), "win.example.com", copy.url, emptyList(), 2, 1000, winnerLink)
                        cSpare.url -> BorrowOpened(copy, fastFile, 0, format(2), cost(true, 0.2), "spare.example.org", copy.url, emptyList(), 2, 1000, spareLink)
                        cLose.url -> BorrowOpened(copy, fastFile, 0, format(2), cost(false, 0.8), "lose.example.net", copy.url, emptyList(), 3, 2000, loserLink)
                        else -> {
                            registerCancel { slowLink.close() }
                            suspendCancellableCoroutine<BorrowOpened?> { wait ->
                                wait.invokeOnCancellation { slowLink.close() }
                                Dispatchers.IO.asExecutor().execute {
                                    wait.resumeWith(runCatching { slowLink.read(0, 16); null })
                                }
                            }
                        }
                    }
                },
            )
            assertNotNull(outcome.winner)
            assertEquals(cWin.url, outcome.winner!!.copy.url)
            assertNotNull(outcome.spare)
            assertEquals(cSpare.url, outcome.spare!!.copy.url)
            assertTrue("finished quickly: ${outcome.openWallMs}ms", outcome.openWallMs < 1_500L)
            assertTrue("loser link stopped", runCatching { loserLink.pause(1) }.exceptionOrNull() is BorrowStopped)
            assertTrue("spare link closed (index only)", runCatching { spareLink.pause(1) }.exceptionOrNull() is BorrowStopped)
            assertTrue("slow link cancelled", runCatching { slowLink.pause(1) }.exceptionOrNull() is BorrowStopped)
            // Winner link remains open for priming.
            winnerLink.pause(1)
            winnerLink.close()
            assertTrue("hang server closed", slowClosed.await(2, TimeUnit.SECONDS))
        } finally {
            server.close()
            serverThread.join(1000)
        }
    }

    @Test
    fun liveGuardRevocationBlocksSpareAndParallelSelection() = runBlocking<Unit> {
        val allowed = AtomicBoolean(true)
        val guard = VeraMediaGuard(JSONObject().put("veraAdultAllowed", true), stillAllowed = { allowed.get() })
        assertTrue(guard.permits("https://cdn.example.com/movie.mkv"))
        assertTrue(guard.permitsDisposition("attachment; filename=movie.mkv"))
        allowed.set(false)
        assertFalse(guard.permits("https://cdn.example.com/movie.mkv"))
        assertFalse(guard.permitsDisposition("attachment; filename=movie.mkv"))

        assertTrue(BorrowRules.promoteSpare(stillAllowed = true, viewerMatches = true, hopPermitted = true))
        assertFalse(BorrowRules.promoteSpare(stillAllowed = false, viewerMatches = true, hopPermitted = true))
        assertFalse(BorrowRules.promoteSpare(stillAllowed = true, viewerMatches = false, hopPermitted = true))
        assertFalse(BorrowRules.promoteSpare(stillAllowed = true, viewerMatches = true, hopPermitted = false))

        // Revocation right after parallel opens closes even the winner link.
        val openAllowed = AtomicBoolean(true)
        val link = BorrowLink(OkHttpClient.Builder(), "http://127.0.0.1:9/v", "test", guard, {})
        val file = BorrowFile.open(MemoryBytes(resource("two.mp4")))
        val outcome = BorrowPool.openParallel(
            copies = listOf(BorrowCopySpec("http://a.example.com/f.mp4", emptyMap())),
            videoHost = "v.example.net",
            stillAllowed = { openAllowed.get() },
            openOne = { copy, _, _ ->
                openAllowed.set(false)
                BorrowOpened(copy, file, 0, format(2), cost(true, 0.1), "a.example.com", copy.url, emptyList(), 2, 500, link)
            },
        )
        assertNull(outcome.winner)
        assertNull(outcome.spare)
        assertTrue(runCatching { link.pause(1) }.exceptionOrNull() is BorrowStopped)
    }

    @Test
    fun blockedCopyInParallelAddsToWithout() = runBlocking<Unit> {
        val without = Collections.synchronizedSet(LinkedHashSet<String>())
        val goodFile = BorrowFile.open(MemoryBytes(resource("two.mp4")))
        val server = ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))
        val t = thread(isDaemon = true) {
            runCatching {
                server.accept().use { s ->
                    val r = s.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                    while (!r.readLine().isNullOrEmpty()) Unit
                    s.getOutputStream().write("HTTP/1.1 302 Found\r\nLocation: /XXX/bad.mkv\r\nContent-Length: 0\r\n\r\n".toByteArray())
                    s.getOutputStream().flush()
                }
            }
        }
        try {
            val badUrl = "http://127.0.0.1:${server.localPort}/v"
            val goodUrl = "http://good.example.com/g.mp4"
            val outcome = BorrowPool.openParallel(
                copies = listOf(BorrowCopySpec(badUrl, emptyMap()), BorrowCopySpec(goodUrl, emptyMap())),
                videoHost = "video.example.org",
                stillAllowed = { true },
                openOne = { copy, _, addStats ->
                    if (copy.url == badUrl) {
                        val l = BorrowLink(OkHttpClient.Builder(), badUrl, "test", VeraMediaGuard(JSONObject()), { without += badUrl })
                        try {
                            runCatching { l.read(0, 16) }
                            null
                        } finally {
                            addStats(l.requestCount, l.byteCount)
                            l.close()
                        }
                    } else {
                        val l = BorrowLink(OkHttpClient.Builder(), goodUrl, "test", VeraMediaGuard(JSONObject()), {})
                        BorrowOpened(copy, goodFile, 0, format(6), cost(true, 0.1), "good.example.com", goodUrl, emptyList(), 2, 1000, l)
                    }
                },
            )
            assertTrue(badUrl in without)
            assertTrue("failed copy requests counted: ${outcome.openRequests}", outcome.openRequests >= 3)
            assertEquals(goodUrl, outcome.winner?.copy?.url)
            outcome.winner?.closeLink()
        } finally {
            server.close()
            t.join(1000)
        }
    }

    @Test
    fun localLogContainsNoUrlsOrSecretsAndClassifiesReasons() {
        BorrowLog.clear()
        val emitted = ArrayList<String>()
        val json = BorrowLog.record(
            BorrowLog.Entry(
                lang = "spa",
                copiesOffered = 4,
                opened = 3,
                refusedOver1Rps = 1,
                allRefusedFallback = false,
                winnerContainer = "mp4",
                winnerHostSameAsVideo = false,
                winnerTracks = 3,
                winnerChannels = 6,
                winnerEstReqPerSec = 0.238,
                winnerGopSec = 0.042,
                winnerBitrateBps = 384_000,
                sparePresent = true,
                spareSameHostAsWinner = false,
                openWallMs = 420,
                primeWallMs = 810,
                openRequests = 11,
                openBytes = 123_456,
                failoverReason = "429",
                outcome = "failover",
            ),
            emit = emitted::add,
        )
        assertFalse(json.contains("http://"))
        assertFalse(json.contains("https://"))
        assertFalse(json.contains("Bearer"))
        assertEquals(1, emitted.size)
        val parsed = JSONObject(json)
        assertEquals("mp4", parsed.getString("winnerContainer"))
        assertEquals(4, parsed.getInt("copiesOffered"))
        assertEquals("429", parsed.getString("failoverReason"))
        assertEquals(0, parsed.getInt("falls") + parsed.getInt("holes") + parsed.getInt("ownMs"))

        assertEquals("429", BorrowLog.reasonOf(429, null))
        assertEquals("503", BorrowLog.reasonOf(503, null))
        assertEquals("blocked", BorrowLog.reasonOf(0, "blocked audio copy"))
        assertEquals("starved", BorrowLog.reasonOf(0, "its sound doesn't keep up"))
        assertEquals("io", BorrowLog.reasonOf(0, "reset by peer"))
        val count = AtomicInteger(0)
        repeat(40) { BorrowLog.record(BorrowLog.Entry("spa", 1, 1, 0, false, "mkv", false, 2, 2, 0.5, 2.0, 192000, false, false, 1, 1, 2, 10, "none", "borrow")) { count.incrementAndGet() } }
        assertEquals(30, BorrowLog.recent().size)
        BorrowLog.clear()
    }

    @Test
    fun spareReaderUsesFreshConnectionAfterOpenLinkCloses() {
        for ((name, idx) in listOf("two.mkv" to 1, "two.mp4" to 0)) {
            val all = resource(name)
            var closed = false
            val first = object : BorrowBytes {
                override val size get() = all.size.toLong()
                override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
                    if (closed) throw BorrowStopped()
                    return pieces.map { all.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
                }
                override fun stream(at: Long): BorrowStream = throw BorrowStopped()
            }
            val file = BorrowFile.open(first)
            closed = true // Spare's open link is closed immediately after opening headers.
            var freshReads = 0
            val fresh = object : BorrowBytes {
                override var size: Long = -1L // Mirrors a brand-new BorrowLink before its first HTTP response.
                override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
                    freshReads++
                    size = all.size.toLong()
                    return pieces.map { all.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
                }
                override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
            }
            val reader = file.reader(idx, fresh)
            reader.seek(file.durationMs * 1000 - 2_000_000L) // Seek into the final cue before fresh.size is populated.
            val got = ArrayList<BorrowSample>()
            var steps = 0
            while (!reader.ended && got.isEmpty() && steps++ < 40) {
                reader.read(0L)?.let { got += it }
            }
            assertTrue("$name should yield samples from fresh spare link", got.isNotEmpty())
            assertTrue("$name should have performed reads on fresh link", freshReads > 0)
        }
    }

    @Test
    fun aBetterCopyThatOpensInTimeStillWins(): Unit = runBlocking {
        val file = BorrowFile.open(MemoryBytes(resource("two.mkv")))
        val firstUrl = "https://cdn-a.example.com/first.mkv"
        val secondUrl = "https://cdn-b.example.com/second.mp4"
        val outcome = BorrowPool.openParallel(
            copies = listOf(BorrowCopySpec(firstUrl, emptyMap()), BorrowCopySpec(secondUrl, emptyMap())),
            videoHost = "video.example.net",
            stillAllowed = { true },
            settleMs = 800L,
            openOne = { copy, _, _ ->
                if (copy.url == secondUrl) delay(150)
                val link = BorrowLink(OkHttpClient.Builder(), copy.url, "test", VeraMediaGuard(JSONObject()), {})
                val c = if (copy.url == secondUrl) cost(true, 0.2) else cost(false, 0.6)
                BorrowOpened(copy, file, 1, format(6), c, if (copy.url == secondUrl) "cdn-b.example.com" else "cdn-a.example.com", copy.url, emptyList(), 2, 1000, link)
            },
        )
        assertEquals("better second copy still wins after settle", secondUrl, outcome.winner?.copy?.url)
        outcome.winner?.closeLink()
    }

    @Test
    fun aJumpWhileItIsComparedAimsAnew() {
        // prime() re-aims, so aheadUs() is about the new place instead of passing with what was loaded for the old one.
        val raw = resource("two.mkv")
        val file = BorrowFile.open(MemoryBytes(raw))
        val seekTrack = BorrowTrack(file.reader(1, MemoryBytes(raw)), file.sounds[1], null, null) {}
        seekTrack.prime(5_000_000L)
        seekTrack.start()
        val deadline = System.nanoTime() + 3_000_000_000L
        while (seekTrack.aheadUs(5_000_000L) < 1_000_000L && System.nanoTime() < deadline) Thread.sleep(10)
        assertTrue("loaded at 5 s", seekTrack.aheadUs(5_000_000L) >= 1_000_000L)
        seekTrack.prime(0L)
        val deadline2 = System.nanoTime() + 3_000_000_000L
        while (seekTrack.aheadUs(0L) < 2_000_000L && System.nanoTime() < deadline2) Thread.sleep(10)
        assertTrue("loaded from 0 s after the jump back", seekTrack.aheadUs(0L) >= 2_000_000L)
        seekTrack.close()
    }
}
