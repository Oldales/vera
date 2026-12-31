package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.Format
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** The video's file is opened once, a copy is compared once, and nothing that goes wrong counts as an answer */
class BorrowCompareTest {
    private val bytes = javaClass.getResourceAsStream("/borrow/two.mkv")!!.use { it.readBytes() }
    /** Which file each request was for */
    private val asked = CopyOnWriteArrayList<String>()
    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))

    init {
        thread(isDaemon = true) {
            while (true) {
                val s = try { server.accept() } catch (_: IOException) { break }
                thread(isDaemon = true) {
                    runCatching {
                        s.use {
                            val r = s.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                            val path = r.readLine().split(' ')[1].drop(1)
                            var range = ""
                            while (true) { val l = r.readLine(); if (l.isNullOrEmpty()) break; if (l.startsWith("Range:", true)) range = l.substringAfter("bytes=") }
                            asked += path
                            val out = s.getOutputStream()
                            if (path == "gone") { out.write("HTTP/1.1 404 No\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray()); return@runCatching }
                            fun piece(of: String) = of.split('-').let { (a, b) -> a.toInt()..minOf(b.toIntOrNull() ?: (bytes.size - 1), bytes.size - 1) }
                            val all = range.split(',').map(::piece)
                            if (all.size == 1 || path == "single") {
                                val p = all[0]
                                out.write("HTTP/1.1 206 P\r\nContent-Range: bytes ${p.first}-${p.last}/${bytes.size}\r\nContent-Length: ${p.count()}\r\nConnection: close\r\n\r\n".toByteArray() + bytes.sliceArray(p))
                            } else {
                                var body = ByteArray(0)
                                for (p in all) body += "\r\n--X\r\nContent-Range: bytes ${p.first}-${p.last}/${bytes.size}\r\n\r\n".toByteArray() + bytes.sliceArray(p)
                                body += "\r\n--X--\r\n".toByteArray()
                                out.write("HTTP/1.1 206 P\r\nContent-Type: multipart/byteranges; boundary=X\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray() + body)
                            }
                            out.flush()
                        }
                    }
                }
            }
        }
    }

    @After fun close() = server.close()

    private class Bytes(private val all: ByteArray) : BorrowBytes {
        override val size get() = all.size.toLong()
        override fun read(pieces: List<BorrowPiece>) = pieces.map { all.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
        override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
    }

    private val file = BorrowFile.open(Bytes(bytes))
    private val kept = HashMap<String, String>()
    private val films = CopyOnWriteArrayList<BorrowEnd>()
    /** What its first place says */
    private var first: Long? = null

    private fun compare(film: String = "film", check: (BorrowEnd, () -> Boolean) -> BorrowFit) = BorrowCompare(
        object : BorrowProof {
            override fun hears(format: Format) = true
            override fun check(film: BorrowEnd, copy: BorrowEnd, both: Boolean, stop: () -> Boolean, found: (Long) -> Unit): BorrowFit { films += film; first?.let(found); return check(copy, stop) }
        },
        at(film), BorrowLimits(), "eng",
        link = { copy, size -> BorrowLink(OkHttpClient.Builder(), copy.url, "test", VeraMediaGuard(JSONObject()), {}, { BorrowPace { 0 } }, size) },
        spoken = { f, plays -> BorrowSpoken(f.language, f.label, plays) }, allowed = { true }, inOneGo = { true },
        saved = kept::get, save = { files, what -> kept[files] = what },
    )

    private fun at(name: String) = BorrowCopySpec("http://127.0.0.1:${server.localPort}/$name", emptyMap())
    private fun spare(name: String, size: Long = bytes.size.toLong(), track: Int = 0) = BorrowSpare(at(name), file, track, file.sounds[track], "127.0.0.1", null, emptyList(), size)
    private fun BorrowCompare.ask(of: BorrowSpare, mostMs: Long = 10_000) = runBlocking { fit(of, file.durationMs, mostMs) }

    @Test fun aCopyIsComparedOnceAndTheVideoOpenedOnce() {
        var says: BorrowFit = BorrowFit.Fits(250)
        val c = compare { copy, _ -> copy.bytes.read(0, 16); says }
        assertEquals(BorrowFit.Fits(250), c.ask(spare("a")))
        val opening = asked.count { it == "film" }
        assertTrue("$asked", opening in 1..6)
        says = BorrowFit.Another
        assertSame(BorrowFit.Another, c.ask(spare("a", track = 1)))
        assertEquals("its index is there already", opening, asked.count { it == "film" })
        assertEquals("what was heard of the video is, too", 2, films.size)
        val before = asked.size
        assertEquals(BorrowFit.Fits(250), c.ask(spare("elsewhere")))
        assertEquals("the same file on another host has its answer already", before, asked.size)
        assertEquals(2, c.compared)
        assertTrue(c.requests >= 2)
        c.count()
        assertEquals(0, c.compared)
    }

    @Test fun itsSoundMayBeginToLoadOnceOnePlaceAgrees() {
        val told = CopyOnWriteArrayList<Long>()
        fun BorrowCompare.tell(of: BorrowSpare) = runBlocking { fit(of, file.durationMs, 10_000) { told += it } }
        val c = compare { _, _ -> BorrowFit.Fits(-4_950) }
        c.tell(spare("a", track = 1))
        assertTrue("no place did", told.isEmpty())
        first = -4_950
        c.tell(spare("a"))
        assertEquals("it's told by how much, too", listOf(4_950_000L), told.toList())
        c.tell(spare("a"))
        assertEquals("a kept answer comes at once", 1, told.size)
    }

    @Test fun whatGoesWrongIsNoAnswer() {
        for (e in listOf(IOException("cut off"), IllegalStateException("odd"), BorrowRefused("no"), OutOfMemoryError("made up")))
            assertEquals(BorrowFit.Unsure(null), compare { _, _ -> throw e }.ask(spare("a")))
        assertEquals("the video's own file is gone", BorrowFit.Unsure(null), compare("gone") { _, _ -> BorrowFit.Fits(0) }.ask(spare("a")))
        assertTrue(kept.toString(), kept.isEmpty())
        // one piece at a time: it's read in order, and that's an answer
        assertEquals(BorrowFit.Fits(0), compare("single") { _, _ -> BorrowFit.Fits(0) }.ask(spare("a")))
        assertTrue(films.last().sequential)
    }

    @Test fun itEndsInTimeAndWhenTheViewerGoesOn() = runBlocking<Unit> {
        val stopped = CopyOnWriteArrayList<Boolean>()
        val c = compare { _, stop -> while (!stop()) Thread.sleep(5); stopped += true; throw BorrowStopped() }
        assertEquals(BorrowFit.Unsure(null), c.fit(spare("a"), file.durationMs, 300))
        val job = launch(Dispatchers.Default) { c.fit(spare("a"), file.durationMs, 60_000) }
        delay(300)
        job.cancelAndJoin()
        val end = System.nanoTime() + 5_000_000_000
        while (stopped.size < 2 && System.nanoTime() < end) delay(10)
        assertEquals(2, stopped.size)
        assertTrue(kept.isEmpty())
    }

    @Test fun theViewersYesIsKept() {
        val c = compare { _, _ -> BorrowFit.Unsure(120) }
        val fit = c.ask(spare("a"))
        assertEquals(BorrowFit.Unsure(120), fit)
        c.accept(BorrowUnsure(BorrowLanguage("Spanish", "spa"), spare("a"), fit), file.durationMs)
        assertEquals(BorrowFit.Fits(120), c.ask(spare("a")))
    }
}
