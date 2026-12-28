package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNotNull
import org.junit.Before
import org.junit.Test
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.UnknownHostException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/** The player goes on with the link check's connection, and the check still never asks this device anything */
class VeraWarmProbeTest {
    private lateinit var server: ServerSocket
    private val connections = AtomicInteger()
    private val asked = CopyOnWriteArrayList<String>()

    private fun answer(path: String): String = when (path) {
        "/to" -> "HTTP/1.1 302 Found\r\nLocation: /video\r\nContent-Length: 0\r\n\r\n"
        // (a server that leaves out how long its answer is)
        "/chunks" -> "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nTransfer-Encoding: chunked\r\n\r\n200\r\n${"x".repeat(512)}\r\n0\r\n\r\n"
        "/list" -> "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 8\r\n\r\n#EXTM3U\n"
        // (one that sends the whole file, whatever was asked for: more is on its way than ever comes)
        "/whole" -> "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: 52428800\r\n\r\n${"x".repeat(600)}"
        "/long" -> "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nTransfer-Encoding: chunked\r\n\r\n800\r\n${"x".repeat(2048)}\r\n"
        // (two that send what was asked for and then nothing, not even the end)
        "/stalls" -> "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nTransfer-Encoding: chunked\r\n\r\n200\r\n${"x".repeat(512)}\r\n"
        "/stalls-short" -> "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: 800\r\n\r\n${"x".repeat(512)}"
        else -> "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes 0-511/52428800\r\nContent-Length: 512\r\n\r\n${"x".repeat(512)}"
    }

    @Before
    fun up() {
        VeraHttp.streamPool.evictAll()
        server = ServerSocket(0, 50)
        thread(isDaemon = true) {
            while (!server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                connections.incrementAndGet()
                thread(isDaemon = true) {
                    runCatching {
                        socket.use { s ->
                            val input = s.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                            while (true) {
                                val path = (input.readLine() ?: break).split(" ")[1]
                                while (true) if ((input.readLine() ?: return@use).isEmpty()) break
                                asked += path
                                if (path == "/slow") Thread.sleep(400)
                                s.getOutputStream().apply { write(answer(path).toByteArray(Charsets.ISO_8859_1)); flush() }
                            }
                        }
                    }
                }
            }
        }
    }

    @After
    fun down() {
        VeraHttp.streamPool.evictAll()
        server.close()
    }

    /** As `PlayerActivity` makes it */
    private val player: OkHttpClient by lazy { VeraHttp.streamClientBuilder().followRedirects(true).build() }

    private fun play(url: String) = player.newCall(Request.Builder().url(url).build()).execute().use { it.body!!.bytes().size }

    @Test
    fun thePlayerGoesOnWithTheChecksConnection() {
        val base = "http://127.0.0.1:${server.localPort}"
        for (path in listOf("/video", "/to", "/chunks", "/list")) {
            VeraHttp.streamPool.evictAll()
            connections.set(0)
            VeraHttp.probeStream("$base$path", allowLoopback = true)
            assertEquals(512, play("$base/video"))
            assertEquals("$path left its connection open", 1, connections.get())
        }
    }

    @Test
    fun whatTheCheckFindsIsTheSame() {
        val base = "http://127.0.0.1:${server.localPort}"
        val led = VeraHttp.probeStream("$base/to", allowLoopback = true)
        assertEquals("$base/video", led.resolvedUrl)
        assertEquals(206, led.status)
        assertEquals(512, led.start.length)
        assertEquals(512, VeraHttp.probeStream("$base/chunks", allowLoopback = true).start.length)
        assertEquals("#EXTM3U\n", VeraHttp.probeStream("$base/list", allowLoopback = true).start)
    }

    /** Reading to the end would be the whole video */
    @Test
    fun aLongAnswerIsCalledOffAtOnce() {
        for (path in listOf("/whole", "/long")) {
            val before = System.nanoTime()
            val res = VeraHttp.probeStream("http://127.0.0.1:${server.localPort}$path", timeoutMs = 5_000, allowLoopback = true)
            assertEquals("", res.reason)
            assertEquals(512, res.start.length)
            assertTrue("$path waited for more", System.nanoTime() - before < 3_000_000_000)
            assertEquals(0, VeraHttp.streamPool.connectionCount())
        }
    }

    /** The check has its 512 bytes: the player doesn't wait up to the check's own time limit for the end */
    @Test
    fun anAnswerThatNeverEndsIsNotWaitedFor() {
        for (path in listOf("/stalls", "/stalls-short")) {
            val before = System.nanoTime()
            val res = VeraHttp.probeStream("http://127.0.0.1:${server.localPort}$path", timeoutMs = 10_000, allowLoopback = true)
            val tookMs = (System.nanoTime() - before) / 1_000_000
            assertEquals("", res.reason)
            assertEquals(206, res.status)
            assertEquals(512, res.start.length)
            assertTrue("$path took $tookMs ms", tookMs < 2_000)
            assertEquals("its connection is no use to the player", 0, VeraHttp.streamPool.connectionCount())
        }
    }

    /** The short wait for the end is the answer's, not the connection's: the player's own requests on it may take longer */
    @Test
    fun thatShortWaitEndsWithTheCheck() {
        val base = "http://127.0.0.1:${server.localPort}"
        VeraHttp.probeStream("$base/chunks", allowLoopback = true)
        assertEquals(1, VeraHttp.streamPool.idleConnectionCount())
        Thread.sleep(200)
        assertEquals(512, play("$base/slow"))
        assertEquals(1, connections.get())
    }

    /** With the check that real links get: OkHttp keeps connections apart by the DNS they were made with */
    @Test
    fun theGuardedChecksConnectionIsThePlayersToo() {
        assertEquals(player.dns, VeraHttp.probeBaseClient.dns)
        assertNotEquals(okhttp3.Dns.SYSTEM, player.dns)
        val here = NetworkInterface.getNetworkInterfaces().asSequence().filter { it.isUp && !it.isLoopback }
            .flatMap { it.inetAddresses.asSequence() }.firstOrNull { it is Inet4Address && it.isSiteLocalAddress }?.hostAddress
        assumeNotNull(here)
        val url = "http://$here:${server.localPort}/video"
        assertEquals(206, VeraHttp.probeStream(url).status)
        assertEquals(512, play(url))
        assertEquals(1, connections.get())
    }

    /** The player may play from this device (a torrent, a home server). The check of someone's link may not go there on that connection. */
    @Test
    fun theCheckNeverUsesThePlayersConnectionToThisDevice() {
        for (host in listOf("127.0.0.1", "localhost")) {
            VeraHttp.streamPool.evictAll()
            val url = "http://$host:${server.localPort}/video"
            play(url)
            assertEquals(1, VeraHttp.streamPool.idleConnectionCount())
            asked.clear()
            val refused = assertThrows(UnknownHostException::class.java) {
                VeraHttp.probeBaseClient.newCall(Request.Builder().url(url).build()).execute().close()
            }
            assertTrue(refused.message!!.startsWith("Blocked "))
            assertEquals("", VeraHttp.probeFailure(refused))
            assertEquals("nothing was asked", emptyList<String>(), asked.toList())
        }
    }
}
