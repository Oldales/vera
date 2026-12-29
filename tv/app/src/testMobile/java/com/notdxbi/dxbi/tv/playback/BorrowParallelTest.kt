package com.notdxbi.dxbi.tv.playback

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
                    num(0xD7, tn) + num(0x73C5, tn) + num(0x83, 2) + str(0x86, "A_AC3") +
                        num(0x23E383, 32_000_000L) + num(0x9C, flagLacing) + str(0x22B59C, "spa") +
                        part(0xE1, part(0xB5, ByteBuffer.allocate(8).putDouble(48_000.0).array()) + num(0x9F, 6)),
                ),
            )
        }
        val tracks = part(0x1654AE6B, trackList.toByteArray())
        val voids = ByteArrayOutputStream()
        repeat(voidParts) { voids.write(part(0xEC, ByteArray(16))) }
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
        assertEquals("a.workers.dev", BorrowRules.sameServiceKey("a.workers.dev"))
        assertEquals("b.workers.dev", BorrowRules.sameServiceKey("b.workers.dev"))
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
    fun openCapsTopLevelStepsAtTwelve() {
        // 50 Void boxes before Info/Tracks exceeds MAX_OPEN_STEPS (12) and must be refused cleanly.
        val bytes = MemoryBytes(syntheticMkv(audioTracks = 1, flagLacing = 1, cueCount = 10, voidParts = 50))
        val thrown = runCatching { BorrowFile.open(bytes) }.exceptionOrNull()
        assertTrue("expected BorrowRefused, got $thrown", thrown is BorrowRefused)
        assertTrue("reads capped: ${bytes.reads}", bytes.reads <= BorrowRules.MAX_OPEN_STEPS + 2)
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
}
