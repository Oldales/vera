package com.notdxbi.dxbi.tv

import okhttp3.CipherSuite
import okhttp3.Handshake
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.TlsVersion
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.playback.CONN_EPOCH_HEADER
import com.notdxbi.dxbi.tv.playback.VeraThroughput

/**
 * (REV 143, Codex round 6) NetBudgetSpec.lean's connEpoch through OkHttp itself: the shared stream pool's sockets keep
 * the network they were made on, whichever client made them, and a playback's client ([VeraHttp.withConnEpochs], as
 * `VeraPlayback.http` builds it, with a real [VeraThroughput]) tags each response with the epoch it may count for.
 */
class VeraConnEpochHttpTest {
    private lateinit var server: ServerSocket
    private lateinit var url: String
    private val handleBefore = VeraHttp.handleNow
    @Volatile private var handle: Long? = 1L

    /** A keep-alive HTTP/1.1 server: every request on a socket gets "ok", so OkHttp pools and reuses it */
    private fun serve(socket: Socket) = thread(isDaemon = true) {
        socket.use { s ->
            val input = s.getInputStream().bufferedReader(Charsets.ISO_8859_1)
            val out = s.getOutputStream()
            while (true) {
                val line = input.readLine() ?: break
                if (line.isEmpty()) continue
                while (true) { val h = input.readLine() ?: return@thread; if (h.isEmpty()) break }
                out.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok".toByteArray())
                out.flush()
            }
        }
    }

    @Before
    fun up() {
        server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        thread(isDaemon = true) {
            while (!server.isClosed) { val s = runCatching { server.accept() }.getOrNull() ?: break; serve(s) }
        }
        url = "http://127.0.0.1:${server.localPort}/stream"
        VeraHttp.handleNow = { handle }
        VeraHttp.streamPool.evictAll()
    }

    @After
    fun down() {
        VeraHttp.handleNow = handleBefore
        VeraHttp.streamPool.evictAll()
        server.close()
    }

    private fun get(client: OkHttpClient): Int? = client.newCall(Request.Builder().url(url).build()).execute().use { r ->
        r.body?.string()
        r.header(CONN_EPOCH_HEADER)?.toIntOrNull()
    }

    private fun playback(first: Long?): Pair<VeraThroughput, OkHttpClient> {
        val t = VeraThroughput()
        t.firstNetwork(first)
        return t to VeraHttp.withConnEpochs(VeraHttp.streamClientBuilder(), { t.epochNow() }, { mine, stamp -> t.connEpochOf(mine, stamp) }).build()
    }

    private val probe: OkHttpClient get() = VeraHttp.streamClientBuilder().build()

    @Test
    fun linkCheckSocketOnAnotherNetworkCountsForNone() {
        handle = 1L // Wi-Fi: the link check opens a socket
        get(probe)
        assertEquals(1, VeraHttp.streamPool.connectionCount())
        handle = 2L // mobile data: the playback starts there and reuses the pooled socket
        val (t, client) = playback(2L)
        val conn = get(client)
        assertEquals("reused, not a new socket", 1, VeraHttp.streamPool.connectionCount())
        assertEquals(-1, conn)
        assertEquals("its bytes count for neither network", -1, t.onOpen(0L, t.epochNow(), conn!!))
    }

    @Test
    fun linkCheckSocketOnTheSameNetworkCounts() {
        handle = 1L
        get(probe)
        val (t, client) = playback(1L)
        val conn = get(client)
        assertEquals(1, VeraHttp.streamPool.connectionCount())
        assertEquals(0, conn)
        assertEquals(0, t.onOpen(0L, t.epochNow(), conn!!))
    }

    @Test
    fun earlierPlaybackSocketIsAnotherClientsToo() {
        handle = 1L
        get(playback(1L).second)
        handle = 2L
        assertEquals(-1, get(playback(2L).second))
    }

    @Test
    fun unstampedNetworkCountsForNone() {
        handle = null // Android didn't say which network
        get(probe)
        assertEquals(-1, get(playback(null).second))
    }

    @Test
    fun ownSocketKeepsItsEpochAcrossAChange() {
        handle = 1L
        val (t, client) = playback(1L)
        assertEquals(0, get(client))
        t.networkChanged(System.nanoTime(), 2L)
        handle = 2L
        // (the same socket, still pooled: made in epoch 0, so not admitted in epoch 1)
        val conn = get(client)
        assertEquals(1, VeraHttp.streamPool.connectionCount())
        assertEquals(0, conn)
        assertEquals(-1, t.onOpen(0L, t.epochNow(), conn!!))
        // (a fresh socket on the new network counts)
        VeraHttp.streamPool.evictAll()
        assertEquals(1, get(client))
    }

    @Test
    fun ownSocketOpenedBeforeTheCallbackCountsForNone() {
        handle = 1L
        val (t, client) = playback(1L)
        // (Android's default moved to mobile data; the playback's callback is still queued: it still says Wi-Fi)
        handle = 2L
        val conn = get(client)
        assertEquals("a fresh socket, stamped with mobile data, noted in the Wi-Fi epoch", -1, conn)
        assertEquals(-1, t.onOpen(0L, t.epochNow(), conn!!))
        // (once the playback hears of the change, the next fresh socket counts for mobile data)
        t.networkChanged(System.nanoTime(), 2L)
        VeraHttp.streamPool.evictAll()
        assertEquals(1, get(client))
    }

    /** A pooled socket as OkHttp hands it over: only its TLS handshake and protocol are asked */
    private class Pooled(private val tls: Handshake?, private val proto: Protocol) : okhttp3.Connection {
        override fun route(): okhttp3.Route = throw UnsupportedOperationException()
        override fun socket(): Socket = throw UnsupportedOperationException()
        override fun handshake(): Handshake? = tls
        override fun protocol(): Protocol = proto
    }

    private fun handshake() = Handshake.get(TlsVersion.TLS_1_3, CipherSuite.TLS_AES_128_GCM_SHA256, emptyList(), emptyList())
    private val addr = InetSocketAddress.createUnresolved("cdn.example", 443)

    @Test
    fun callThatRacedAnotherDoesntClaimThePooledSocket() {
        // (a link check made this HTTP/2 socket on Wi-Fi and stamped it)
        handle = 1L
        val pooled = Pooled(handshake(), Protocol.HTTP_2)
        val probeCall = probe.newCall(Request.Builder().url(url).build())
        val probeEvents = probe.eventListenerFactory.create(probeCall)
        val made = handshake()
        val probePooled = Pooled(made, Protocol.HTTP_2)
        probeEvents.connectStart(probeCall, addr, Proxy.NO_PROXY)
        probeEvents.secureConnectEnd(probeCall, made)
        probeEvents.connectEnd(probeCall, addr, Proxy.NO_PROXY, Protocol.HTTP_2)
        probeEvents.connectionAcquired(probeCall, probePooled)
        assertEquals(1L, VeraHttp.stampOf(probePooled)?.handle)

        // (the playback, now on mobile data, connects its own socket, but OkHttp coalesces it onto the pooled one: same
        // contents of handshake, not the same one)
        handle = 2L
        val t = VeraThroughput()
        t.firstNetwork(2L)
        val epochs = VeraHttp.VeraConnEpochs({ t.epochNow() }, { mine, stamp -> t.connEpochOf(mine, stamp) })
        val call = probe.newCall(Request.Builder().url(url).build())
        val events = epochs.listener()
        val mine = handshake()
        events.connectStart(call, addr, Proxy.NO_PROXY)
        events.secureConnectEnd(call, mine)
        events.connectEnd(call, addr, Proxy.NO_PROXY, Protocol.HTTP_2)
        assertEquals("equal, not identical", mine, made)
        events.connectionAcquired(call, probePooled)
        assertEquals("the link check's stamp stays", 1L, VeraHttp.stampOf(probePooled)?.handle)
        assertEquals("not noted as the playback's own: Wi-Fi's socket counts for none on mobile data", -1, epochs.epochOf(probePooled))

        // (a socket nobody stamped yet, still in the link check's hands, isn't claimed either)
        val call2 = probe.newCall(Request.Builder().url(url).build())
        val events2 = epochs.listener()
        events2.connectStart(call2, addr, Proxy.NO_PROXY)
        events2.secureConnectEnd(call2, handshake())
        events2.connectEnd(call2, addr, Proxy.NO_PROXY, Protocol.HTTP_2)
        events2.connectionAcquired(call2, pooled)
        assertNull(VeraHttp.stampOf(pooled))
        assertEquals(-1, epochs.epochOf(pooled))

        // (its own socket is claimed: stamped with mobile data, noted in its epoch)
        val call3 = probe.newCall(Request.Builder().url(url).build())
        val events3 = epochs.listener()
        val own = handshake()
        val ownSocket = Pooled(own, Protocol.HTTP_2)
        events3.connectStart(call3, addr, Proxy.NO_PROXY)
        events3.secureConnectEnd(call3, own)
        events3.connectEnd(call3, addr, Proxy.NO_PROXY, Protocol.HTTP_2)
        events3.connectionAcquired(call3, ownSocket)
        assertNotNull(VeraHttp.stampOf(ownSocket))
        assertEquals(0, epochs.epochOf(ownSocket))
    }

    @Test
    fun failedConnectDoesntClaimAPooledSocket() {
        handle = 1L
        val (t, _) = playback(1L)
        val epochs = VeraHttp.VeraConnEpochs({ t.epochNow() }, { mine, stamp -> t.connEpochOf(mine, stamp) })
        val call = probe.newCall(Request.Builder().url(url).build())
        val events = epochs.listener()
        // (its route failed; the retry found a pooled HTTP/1.1 socket nobody stamped)
        events.connectStart(call, addr, Proxy.NO_PROXY)
        events.connectFailed(call, addr, Proxy.NO_PROXY, null, java.io.IOException("refused"))
        val pooled = Pooled(null, Protocol.HTTP_1_1)
        events.connectionAcquired(call, pooled)
        assertNull(VeraHttp.stampOf(pooled))
        assertEquals(-1, epochs.epochOf(pooled))
    }
}
