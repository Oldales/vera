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
import androidx.media3.extractor.text.SubtitleParser
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.ByteBuffer
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** C4: small MKVs on single-piece hosts, pause/resume hysteresis, headroom gate, ranking, and failure handling. */
class BorrowSequentialMkvTest {

    /** Minimal synthetic MKV with video + AC-3 audio blocks and cluster Cues. */
    private class SyntheticMkv(
        clusters: Int = 20,
        blocksPerCluster: Int = 10,
        pictureBytes: Int = 2500,
        soundBytes: Int = 400,
    ) {
        val lengthMs: Long = clusters * blocksPerCluster * 40L
        val bytes: ByteArray
        val expected: List<BorrowSample>

        private fun big(v: Long) = ByteBuffer.allocate(8).putLong(v).array()
        private fun part(id: Long, body: ByteArray) =
            big(id).dropWhile { it == 0.toByte() }.toByteArray() + big((1L shl 56) or body.size.toLong()) + body
        private fun number(id: Long, v: Long) = part(id, big(v))
        private fun text(id: Long, v: String) = part(id, v.toByteArray())
        private fun block(track: Int, after: Int, body: ByteArray) =
            part(0xA3, byteArrayOf((0x80 or track).toByte(), (after shr 8).toByte(), after.toByte(), 0x80.toByte()) + body)

        init {
            val info = part(0x1549A966, number(0x2AD7B1, 1_000_000) + part(0x4489, big(java.lang.Double.doubleToLongBits(lengthMs.toDouble()))))
            val tracks = part(
                0x1654AE6B,
                part(0xAE, number(0xD7, 1) + number(0x73C5, 1) + number(0x83, 1) + text(0x86, "V_VP9") + part(0xE0, number(0xB0, 640) + number(0xBA, 360))) +
                    part(
                        0xAE,
                        number(0xD7, 2) + number(0x73C5, 2) + number(0x83, 2) + text(0x86, "A_AC3") + text(0x22B59C, "spa") +
                            part(0xE1, part(0xB5, big(java.lang.Double.doubleToLongBits(48_000.0))) + number(0x9F, 2)),
                    ),
            )
            val body = ByteArrayOutputStream()
            body.write(info)
            body.write(tracks)
            val cues = ByteArrayOutputStream()
            val expectedList = ArrayList<BorrowSample>()
            for (c in 0 until clusters) {
                val offset = body.size().toLong()
                val baseMs = c * blocksPerCluster * 40
                val cluster = ByteArrayOutputStream()
                cluster.write(number(0xE7, baseMs.toLong()))
                for (b in 0 until blocksPerCluster) {
                    val t = b * 40
                    val pic = ByteArray(pictureBytes) { ((c * 31 + b + it) and 0x7F).toByte() }
                    val snd = ByteArray(soundBytes) { ((c * 17 + b * 3 + it) and 0xFF).toByte() }
                    cluster.write(block(1, t, pic))
                    cluster.write(block(2, t, snd))
                    expectedList += BorrowSample((baseMs + t) * 1000L, snd)
                }
                body.write(part(0x1F43B675, cluster.toByteArray()))
                cues.write(part(0xBB, number(0xB3, baseMs.toLong()) + part(0xB7, number(0xF7, 1) + number(0xF1, offset))))
            }
            body.write(part(0x1C53BB6B, cues.toByteArray()))
            // Prepend SeekHead pointing to Cues? Actually Cues is found after walking if near,
            // so put Cues BEFORE clusters for instant single-range open.
            val bodyWithCuesFirst = ByteArrayOutputStream()
            bodyWithCuesFirst.write(info)
            bodyWithCuesFirst.write(tracks)
            val cuesHeader = ByteArrayOutputStream()
            val clusterBuf = ByteArrayOutputStream()
            val cueOffsets = ArrayList<Pair<Long, Long>>()
            for (c in 0 until clusters) {
                val relOffset = clusterBuf.size().toLong()
                val baseMs = c * blocksPerCluster * 40
                val cluster = ByteArrayOutputStream()
                cluster.write(number(0xE7, baseMs.toLong()))
                for (b in 0 until blocksPerCluster) {
                    val t = b * 40
                    cluster.write(block(1, t, ByteArray(pictureBytes) { ((c + b + it) and 0x7F).toByte() }))
                    cluster.write(block(2, t, ByteArray(soundBytes) { ((c * 17 + b * 3 + it) and 0xFF).toByte() }))
                }
                clusterBuf.write(part(0x1F43B675, cluster.toByteArray()))
                cueOffsets += baseMs.toLong() to relOffset
            }
            // Compute SeekHead pointing to Cues at end of segment.
            val head = part(0x1A45DFA3, number(0x4286, 1) + number(0x42F7, 1) + number(0x42F2, 4) + number(0x42F3, 8) + text(0x4282, "matroska"))
            val cuesOffsetFromBody = info.size + tracks.size + 48L // SeekHead size placeholder fixed below
            val cuesPayload = ByteArrayOutputStream()
            // Build dummy Cues to calculate exact offset
            val tempCues = ByteArrayOutputStream()
            for ((ms, rel) in cueOffsets) {
                tempCues.write(part(0xBB, number(0xB3, ms) + part(0xB7, number(0xF7, 1) + number(0xF1, rel))))
            }
            val tempCuesElem = part(0x1C53BB6B, tempCues.toByteArray())
            val firstClusterShift = info.size + tracks.size + tempCuesElem.size
            for ((ms, rel) in cueOffsets) {
                cuesPayload.write(part(0xBB, number(0xB3, ms) + part(0xB7, number(0xF7, 1) + number(0xF1, firstClusterShift + rel))))
            }
            val cuesElem = part(0x1C53BB6B, cuesPayload.toByteArray())
            assertEquals(tempCuesElem.size, cuesElem.size)
            bodyWithCuesFirst.write(cuesElem)
            bodyWithCuesFirst.write(clusterBuf.toByteArray())
            bytes = head + part(0x18538067, bodyWithCuesFirst.toByteArray())
            expected = expectedList
            check(cuesOffsetFromBody > 0)
        }
    }

    private fun truthFromMatroska(bytes: ByteArray, audioIndex: Int = 0): List<BorrowSample> {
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
            override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
                val b = ByteArray(length)
                data.readBytes(b, 0, length)
                held.write(b)
            }
            override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
                val b = held.toByteArray()
                samples += BorrowSample(timeUs, b.copyOfRange(b.size - offset - size, b.size - offset))
                held.reset()
                held.write(b, b.size - offset, offset)
            }
        }
        val tracks = LinkedHashMap<Int, Out>()
        val ext = MatroskaExtractor(SubtitleParser.Factory.UNSUPPORTED, 0)
        ext.init(object : ExtractorOutput {
            override fun track(id: Int, type: Int): TrackOutput = tracks.getOrPut(id) { Out(type) }
            override fun endTracks() {}
            override fun seekMap(seekMap: SeekMap) {}
        })
        var pos = 0
        val reader = DataReader { b, off, len ->
            if (pos >= bytes.size) C.RESULT_END_OF_INPUT
            else minOf(len, bytes.size - pos).also { bytes.copyInto(b, off, pos, pos + it); pos += it }
        }
        var input = DefaultExtractorInput(reader, 0, bytes.size.toLong())
        val holder = PositionHolder()
        while (true) when (ext.read(input, holder)) {
            Extractor.RESULT_SEEK -> {
                pos = holder.position.toInt()
                input = DefaultExtractorInput(reader, holder.position, bytes.size.toLong())
            }
            Extractor.RESULT_END_OF_INPUT -> break
        }
        return tracks.values.filter { it.type == C.TRACK_TYPE_AUDIO }[audioIndex].samples
    }

    private class CountingBytes(
        private val all: ByteArray,
        private val chunkSize: Int = 1024,
        private val singlePieceOnly: Boolean = true,
    ) : BorrowBytes {
        override val size get() = all.size.toLong()
        val openNow = AtomicInteger(0)
        val maxOpen = AtomicInteger(0)
        val streamStarts = CopyOnWriteArrayList<Long>()
        val closedCount = AtomicInteger(0)

        override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
            if (singlePieceOnly && pieces.size > 1) throw BorrowSinglePiece("the link sends one piece at a time")
            return pieces.map { all.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
        }

        override fun stream(at: Long): BorrowStream {
            val now = openNow.incrementAndGet()
            maxOpen.accumulateAndGet(now, ::maxOf)
            streamStarts += at
            return object : BorrowStream {
                override var at: Long = at
                private var closed = false
                override fun read(): ByteArray {
                    if (closed) throw BorrowStopped()
                    if (this.at >= size) return ByteArray(0)
                    val end = minOf(this.at + chunkSize, size)
                    val slice = all.copyOfRange(this.at.toInt(), end.toInt())
                    this.at = end
                    return slice
                }
                override fun close() {
                    if (!closed) {
                        closed = true
                        openNow.decrementAndGet()
                        closedCount.incrementAndGet()
                    }
                }
            }
        }
    }

    private class RangeServer(
        private val body: ByteArray,
        @Volatile var mode: String = "single", // single | status200 | status429 | status403 | status503 | cutHalf | sizeChange | redirectBlocked | fromStart
    ) : AutoCloseable {
        private val server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        val url = "http://127.0.0.1:${server.localPort}/film.mkv"
        val requests = AtomicInteger(0)
        val rangeRequests = CopyOnWriteArrayList<String>()
        private val closedFlag = java.util.concurrent.atomic.AtomicBoolean(false)

        init {
            thread(isDaemon = true, name = "seq-test-server") {
                while (!closedFlag.get()) {
                    val sock = try { server.accept() } catch (_: Exception) { break }
                    thread(isDaemon = true) { handle(sock) }
                }
            }
        }

        private fun handle(sock: java.net.Socket) = sock.use { s ->
            val reader = s.getInputStream().bufferedReader()
            val reqLine = reader.readLine() ?: return
            var range = ""
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isEmpty()) break
                if (line.startsWith("Range:", ignoreCase = true)) range = line.substringAfter(':').trim()
            }
            val n = requests.incrementAndGet()
            rangeRequests += range
            val out = s.getOutputStream()
            when {
                mode == "status200" -> {
                    out.write("HTTP/1.1 200 OK\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray())
                    out.write(body)
                }
                mode == "status429" -> out.write("HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                mode == "status403" -> out.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                mode == "status503" -> out.write("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                mode == "redirectBlocked" && reqLine.startsWith("GET ") && n >= 2 -> {
                    out.write("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:${server.localPort}/xxx-adult.mkv\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                }
                mode == "sizeChange" && n >= 2 -> {
                    val fakeSize = body.size + 1234
                    out.write("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-15/$fakeSize\r\nContent-Length: 16\r\nConnection: close\r\n\r\n".toByteArray())
                    out.write(body, 0, 16)
                }
                mode == "fromStart" -> {
                    out.write("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-${body.size - 1}/${body.size}\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray())
                    out.write(body)
                }
                mode == "cutHalf" -> {
                    val spec = range.removePrefix("bytes=").split(",")[0].split("-")
                    val from = spec[0].toIntOrNull() ?: 0
                    val to = spec.getOrNull(1)?.toIntOrNull()?.coerceAtMost(body.size - 1) ?: (body.size - 1)
                    val len = to - from + 1
                    val send = when {
                        n == 1 -> len
                        n == 2 -> maxOf(1, len / 2)
                        else -> 0
                    }
                    out.write("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes $from-$to/${body.size}\r\nContent-Length: $len\r\nConnection: close\r\n\r\n".toByteArray())
                    if (send > 0) out.write(body, from, send)
                    out.flush()
                }
                else -> {
                    // Single-piece 206: always returns only the first requested range.
                    val spec = range.removePrefix("bytes=").split(",")[0].split("-")
                    val from = spec[0].toIntOrNull() ?: 0
                    val to = spec.getOrNull(1)?.toIntOrNull()?.coerceAtMost(body.size - 1) ?: (body.size - 1)
                    val len = to - from + 1
                    out.write("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes $from-$to/${body.size}\r\nContent-Length: $len\r\nConnection: close\r\n\r\n".toByteArray())
                    out.write(body, from, len)
                }
            }
            out.flush()
        }

        override fun close() {
            closedFlag.set(true)
            runCatching { server.close() }
        }
    }

    @Test
    fun `single-piece server throws BorrowSinglePiece while 200, 429, 403, 503 do not`() {
        val mkv = SyntheticMkv()
        RangeServer(mkv.bytes, "single").use { srv ->
            val link = BorrowLink(OkHttpClient.Builder(), srv.url, "test", VeraMediaGuard(JSONObject()), {})
            assertThrows(BorrowSinglePiece::class.java) {
                link.read(listOf(BorrowPiece(0, 16), BorrowPiece(4096, 16)))
            }
            link.close()
        }
        for (mode in listOf("status200", "status429", "status403", "status503")) {
            RangeServer(mkv.bytes, mode).use { srv ->
                val link = BorrowLink(OkHttpClient.Builder(), srv.url, "test", VeraMediaGuard(JSONObject()), {})
                val err = assertThrows(BorrowRefused::class.java) {
                    link.read(listOf(BorrowPiece(0, 16), BorrowPiece(4096, 16)))
                }
                assertFalse("$mode must not throw BorrowSinglePiece", err is BorrowSinglePiece)
                link.close()
            }
        }
    }

    @Test
    fun `server cutting off halfway and changing file size fail cleanly`() {
        val mkv = SyntheticMkv()
        RangeServer(mkv.bytes, "cutHalf").use { srv ->
            val link = BorrowLink(OkHttpClient.Builder(), srv.url, "test", VeraMediaGuard(JSONObject()), {})
            link.read(BorrowPiece(0, 16))
            val stream = link.stream(0)
            assertThrows(IOException::class.java) {
                while (stream.read().isNotEmpty()) Unit
            }
            stream.close()
            link.close()
        }
        RangeServer(mkv.bytes, "sizeChange").use { srv ->
            val link = BorrowLink(OkHttpClient.Builder(), srv.url, "test", VeraMediaGuard(JSONObject()), {})
            link.read(BorrowPiece(0, 16))
            assertThrows(BorrowRefused::class.java) { link.read(BorrowPiece(0, 16)) }
            link.close()
        }
    }

    @Test
    fun `sequential reader matches MatroskaExtractor truth with pause and resume`() {
        val mkv = SyntheticMkv(clusters = 15, blocksPerCluster = 8)
        val truth = truthFromMatroska(mkv.bytes)
        assertEquals(mkv.expected.size, truth.size)

        val src = CountingBytes(mkv.bytes, chunkSize = 700, singlePieceOnly = true)
        val file = BorrowFile.open(src) as BorrowMkv
        val reader = file.sequentialReader(0, src)
        reader.seek(0)
        val got = ArrayList<BorrowSample>()
        var ticks = 0
        while (!reader.ended && ticks++ < 5000) {
            // (it waits and goes on in the middle of a cluster)
            val aheadMs = when {
                ticks % 17 == 0 -> BorrowRules.SEQ_CAP_MS
                ticks % 17 == 1 -> BorrowRules.SEQ_RESUME_MS - 1
                else -> 5_000L
            }
            val chunk = reader.read(aheadMs, 20_000L)
            if (chunk == null) {
                assertEquals("open stream must close while paused", 0, src.openNow.get())
                continue
            }
            got += chunk
        }
        assertEquals("never more than one open stream", 1, src.maxOpen.get())
        assertEquals("no open stream left at EOF", 0, src.openNow.get())
        assertTrue("pause actually happened and resumed", src.streamStarts.size >= 2)
        assertEquals(truth.size, got.size)
        for (i in truth.indices) {
            assertEquals("time mismatch at $i", truth[i].timeUs, got[i].timeUs)
            assertArrayEquals("data mismatch at $i", truth[i].data, got[i].data)
        }
    }

    @Test
    fun `ten quick jumps cancel prior stream before opening next`() {
        val mkv = SyntheticMkv(clusters = 25, blocksPerCluster = 10)
        val src = CountingBytes(mkv.bytes, chunkSize = 1024)
        val file = BorrowFile.open(src) as BorrowMkv
        val reader = file.sequentialReader(0, src)
        val targets = listOf(0L, 4_000L, 8_000L, 2_000L, 6_000L, 9_500L, 1_200L, 7_000L, 3_200L, 5_600L)
        for (ms in targets) {
            reader.seek(ms * 1000L)
            assertEquals("previous stream cancelled before next read", 0, src.openNow.get())
            val samples = reader.read(0L, 20_000L)
            assertTrue(samples != null)
            assertEquals("at most 1 open stream after jump", 1, src.maxOpen.get())
        }
        reader.rest()
        assertEquals(0, src.openNow.get())
        assertEquals(1, src.maxOpen.get())
    }

    @Test
    fun `fit gate, headroom gate, bitrate cap, and MP4 exclusion`() {
        val ok = BorrowFound(opened = true, spoken = true, lengthMs = 60_000, pieces = false, isMkv = true, sequentialOnly = true, totalBps = 4_500_000)
        assertTrue(BorrowRules.fits(60_000, ok))
        assertFalse("6 Mb/s MKV refused", BorrowRules.fits(60_000, ok.copy(totalBps = 6_000_000)))
        assertFalse("3 Mb/s MP4 refused", BorrowRules.fits(60_000, ok.copy(isMkv = false, totalBps = 3_000_000)))
        assertFalse("unknown bps refused", BorrowRules.fits(60_000, ok.copy(totalBps = 0)))
        assertFalse("unknown size refused", BorrowRules.totalBitrateBps(-1L, 60_000L) > 0L)
        assertFalse("unknown duration refused", BorrowRules.totalBitrateBps(10_000_000L, 0L) > 0L)

        // Headroom: (film + donor) * 10 <= line * 7
        assertFalse("unknown line refused", BorrowRules.hasSequentialHeadroom(0, 10_000_000, 4_500_000))
        assertFalse("unknown film refused", BorrowRules.hasSequentialHeadroom(30_000_000, 0, 4_500_000))
        assertFalse("tight line refused", BorrowRules.hasSequentialHeadroom(20_000_000, 10_000_000, 5_000_000))
        assertTrue("roomy line allowed", BorrowRules.hasSequentialHeadroom(22_000_000, 10_000_000, 5_000_000))

        // Pause/resume hysteresis and film-first rule
        assertTrue(BorrowRules.seqNextPaused(false, 30_000, 20_000))
        assertTrue(BorrowRules.seqNextPaused(true, 15_000, 20_000))
        assertFalse(BorrowRules.seqNextPaused(false, 26_000, 20_000))
        assertFalse(BorrowRules.seqNextPaused(true, 14_999, 20_000))
        assertTrue("a thin film gets the line once the sound can play", BorrowRules.seqNextPaused(false, 5_500, 9_999))
        assertTrue("and keeps it for two seconds of sound", BorrowRules.seqNextPaused(true, 3_500, 9_999))
        assertFalse(BorrowRules.seqNextPaused(true, 3_499, 9_999))
        assertTrue("starving film gets line", BorrowRules.seqNextPaused(false, 5_500, 900))

        // Ceiling bps catches fractional overflow past 5 Mb/s
        assertTrue(BorrowRules.totalBitrateBps(625_001L, 1000L) > BorrowRules.SMALL_MKV_MAX_BPS)
        assertEquals(5_000_000L, BorrowRules.totalBitrateBps(625_000L, 1000L))
    }

    @Test
    fun `ranking places every multipart donor strictly ahead of every sequential donor`() {
        val dearMultipart = BorrowCandidate(
            item = "multipart-dear",
            cost = BorrowCost(isMp4 = false, estimatedReqPerSec = 2.5, avgCueGapSec = 10.0, totalTracks = 6, audioTracks = 4, hasTrueHdNeighbor = true, bitrateBps = 640_000),
            host = "a.example",
            sameHostAsVideo = true,
            channels = 2,
            region = 2,
            sequentialOnly = false,
        )
        val cheapSeq = BorrowCandidate(
            item = "seq-cheap",
            cost = BorrowCost(isMp4 = false, estimatedReqPerSec = 0.0, avgCueGapSec = 2.0, totalTracks = 2, audioTracks = 1, hasTrueHdNeighbor = false, bitrateBps = 192_000),
            host = "b.example",
            sameHostAsVideo = false,
            channels = 8,
            region = 0,
            sequentialOnly = true,
        )
        val choice = BorrowRules.selectPair(listOf(cheapSeq, dearMultipart))!!
        assertEquals("multipart-dear", choice.winner)
        assertEquals("seq-cheap", choice.spare)
    }

    @Test
    fun `redirect blocked by VeraMediaGuard on seek restart fails closed`() {
        val mkv = SyntheticMkv(clusters = 4, blocksPerCluster = 4)
        RangeServer(mkv.bytes, "redirectBlocked").use { srv ->
            val guard = VeraMediaGuard(JSONObject().put("veraAdultAllowed", false).put("veraAdultTitle", ""))
            var blocked = false
            val link = BorrowLink(OkHttpClient.Builder(), srv.url, "test", guard, onBlocked = { blocked = true })
            link.read(BorrowPiece(0, 16))
            val stream = link.stream(16)
            assertThrows(BorrowRefused::class.java) { stream.read() }
            assertTrue(blocked)
            stream.close()
            link.close()
        }
    }

    @Test
    fun `MP4 sequentialReader returns null`() {
        val mp4Bytes = javaClass.getResourceAsStream("/borrow/two.mp4")!!.use { it.readBytes() }
        val src = CountingBytes(mp4Bytes, singlePieceOnly = false)
        val file = BorrowFile.open(src)
        assertNull(file.sequentialReader(0, src))
    }

    @Test
    fun `real two_mkv fixture decodes identically through sequential reader`() {
        val mkvBytes = javaClass.getResourceAsStream("/borrow/two.mkv")!!.use { it.readBytes() }
        val truth = truthFromMatroska(mkvBytes)
        val src = CountingBytes(mkvBytes, chunkSize = 1024, singlePieceOnly = true)
        val file = BorrowFile.open(src) as BorrowMkv
        val reader = file.sequentialReader(0, src)
        reader.seek(0)
        val got = ArrayList<BorrowSample>()
        var ticks = 0
        while (!reader.ended && ticks++ < 10_000) {
            val out = reader.read(aheadMs = 5_000L, filmBufMs = 20_000L)
            if (out != null) got += out
        }
        assertEquals(0, src.openNow.get())
        assertEquals(1, src.maxOpen.get())
        assertEquals(truth.size, got.size)
        for (i in truth.indices) {
            assertEquals("time mismatch at $i", truth[i].timeUs, got[i].timeUs)
            assertArrayEquals("data mismatch at $i", truth[i].data, got[i].data)
        }
    }

    /** The film and a file read whole on one line of [lineBps] (it can change), by the app's own rules, half a second at a time */
    private class Line(val filmBps: Double, val donorBps: Double, var film: Double, val watched: Boolean = true) {
        var sound = 0.0
        var stalledMs = 0
        var requests = 0
        var givenUpAt = -1
        var ms = 0
        private var paused = true
        private val watch = BorrowFilmWatch()

        fun run(lineBps: Double, forMs: Int) {
            val end = ms + forMs
            while (ms < end) {
                val lends = givenUpAt < 0
                val waits = !lends || BorrowRules.seqNextPaused(paused, (sound * 1000).toLong(), (film * 1000).toLong())
                if (paused && !waits) requests++
                paused = waits
                val full = film >= 50
                val share = if (waits || full) 1.0 else 0.5
                if (!full) film += lineBps * share / filmBps * 0.5
                if (!waits) sound += lineBps * (if (full) 1.0 else 0.5) / donorBps * 0.5
                if (film >= 0.5) { film -= 0.5; if (sound >= 0.5) sound -= 0.5 } else stalledMs += 500
                ms += 500
                if (lends && watched && watch.loses(ms.toLong(), if (full) Long.MAX_VALUE else (film * 1000).toLong())) givenUpAt = ms
            }
        }
    }

    @Test
    fun `a line that gets too slow for both goes back to the film before it stops`() {
        for (slow in listOf(13e6, 12e6, 11.5e6)) {
            val line = Line(10.9e6, 4.5e6, film = 3.0)
            line.run(30e6, 120_000)
            assertEquals("there was room", -1, line.givenUpAt)
            line.run(slow, 600_000)
            assertTrue("given up on $slow", line.givenUpAt > 0)
            assertEquals("the film never stopped on $slow", 0, line.stalledMs)
        }
        // (without the watch it stops again and again)
        val left = Line(10.9e6, 4.5e6, film = 3.0, watched = false)
        left.run(30e6, 120_000)
        left.run(13e6, 600_000)
        assertTrue("${left.stalledMs}", left.stalledMs > 10_000)
    }

    @Test
    fun `a line with just the room asked for keeps it, from the start and after a jump`() {
        val lineBps = (10.9e6 + 4.5e6) / 0.7
        for (film in listOf(0.0, 1.0, 3.0, 20.0)) {
            val line = Line(10.9e6, 4.5e6, film)
            line.run(lineBps, 600_000)
            assertEquals("with $film s there", -1, line.givenUpAt)
            assertTrue("${line.requests} requests in ten minutes", line.requests < 80)
        }
    }

    @Test
    fun `the watch begins anew when the video jumped, and counts only a film with little there`() {
        val watch = BorrowFilmWatch()
        assertFalse(watch.loses(0, 9_000))
        assertFalse(watch.loses(5_900, 6_500))
        assertFalse("it jumped", watch.loses(6_100, 500))
        assertFalse(watch.loses(12_000, 500))
        assertTrue(watch.loses(12_100, 400))
        assertFalse(watch.loses(12_600, 10_000))
        assertFalse(watch.loses(18_000, 9_900))
        assertTrue(watch.loses(24_000, 9_000))
    }

    /** What a server can do when it's asked to go on: none of it gives sound from another place */
    @Test
    fun `going on after a wait gives the right sound or none`() {
        val mkv = SyntheticMkv(clusters = 60, blocksPerCluster = 10)
        val truth = truthFromMatroska(mkv.bytes)
        for (bad in listOf("status200", "fromStart", "sizeChange", "status403", "status429", "status503")) {
            RangeServer(mkv.bytes).use { srv ->
                val link = BorrowLink(OkHttpClient.Builder(), srv.url, "test", VeraMediaGuard(JSONObject()), {}, { BorrowPace { System.nanoTime() / 1_000_000 } })
                val reader = (BorrowFile.open(link) as BorrowMkv).sequentialReader(0, link)
                reader.seek(0)
                val got = ArrayList(reader.read(0L, 20_000L)!!)
                assertTrue("some sound first", got.isNotEmpty() && got.size < truth.size)
                assertNull(reader.read(BorrowRules.SEQ_CAP_MS, 20_000L))
                srv.mode = bad
                assertThrows(bad, BorrowRefused::class.java) { while (!reader.ended) got += reader.read(0L, 20_000L)!! }
                got.forEachIndexed { i, s ->
                    assertEquals(truth[i].timeUs, s.timeUs)
                    assertArrayEquals(truth[i].data, s.data)
                }
                link.close()
            }
        }
    }
}
