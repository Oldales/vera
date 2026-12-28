package com.notdxbi.dxbi.tv

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody

class VeraHttpProbeTest {

    private data class RecordedRequest(
        val path: String,
        val headers: Map<String, String>,
    )

    private class TestServer(
        private val handler: (path: String, headers: Map<String, String>, count: Int) -> Pair<Int, String>,
    ) : AutoCloseable {
        val socket = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        val port: Int get() = socket.localPort
        val requests = CopyOnWriteArrayList<RecordedRequest>()
        private val counter = AtomicInteger(0)
        private val thread = Thread({
            while (!socket.isClosed) {
                val client = try { socket.accept() } catch (_: Throwable) { break }
                try {
                    client.soTimeout = 3000
                    val reader = BufferedReader(InputStreamReader(client.getInputStream()))
                    val reqLine = reader.readLine() ?: continue
                    val path = reqLine.split(" ").getOrNull(1) ?: "/"
                    val headers = LinkedHashMap<String, String>()
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) break
                        val idx = line.indexOf(':')
                        if (idx > 0) {
                            headers[line.substring(0, idx).trim().lowercase(Locale.US)] =
                                line.substring(idx + 1).trim()
                        }
                    }
                    requests += RecordedRequest(path, headers)
                    val (_, rawResponse) = handler(path, headers, counter.incrementAndGet())
                    client.getOutputStream().apply {
                        write(rawResponse.toByteArray(Charsets.UTF_8))
                        flush()
                    }
                } catch (_: Throwable) {
                } finally {
                    runCatching { client.close() }
                }
            }
        }, "vera-http-probe-test").apply { isDaemon = true }

        init { thread.start() }

        override fun close() {
            runCatching { socket.close() }
            thread.join(1000)
        }
    }

    @Test
    fun loopbackUrlsAreRejectedByDefault() {
        TestServer { _, _, _ ->
            200 to "HTTP/1.1 200 OK\r\nContent-Length: 52428800\r\nConnection: close\r\n\r\n"
        }.use { srv ->
            val r1 = VeraHttp.probeStream("http://127.0.0.1:${srv.port}/movie.mkv")
            val r2 = VeraHttp.probeStream("http://localhost:${srv.port}/movie.mkv")
            assertEquals("", r1.reason)
            assertNull(r1.resolvedUrl)
            assertEquals(0, r1.status)
            assertEquals(0, r2.status)
            assertEquals(0, srv.requests.size)
        }
        assertTrue(VeraHttp.isLoopbackHost("127.0.0.1"))
        assertTrue(VeraHttp.isLoopbackHost("LOCALHOST"))
        assertTrue(VeraHttp.isLoopbackHost("[::1]"))
        assertFalse(VeraHttp.isLoopbackHost("cdn.real-debrid.com"))
    }

    @Test
    fun range206ReturnsHealthyWithWarmStatus() {
        TestServer { _, _, _ ->
            val body = "0".repeat(512)
            206 to "HTTP/1.1 206 Partial Content\r\nContent-Type: video/x-matroska\r\nContent-Range: bytes 0-511/52428800\r\nContent-Length: 512\r\nConnection: close\r\n\r\n$body"
        }.use { srv ->
            val res = VeraHttp.probeStream(
                "http://127.0.0.1:${srv.port}/video.mkv",
                allowLoopback = true,
            )
            assertEquals("", res.reason)
            assertNull(res.resolvedUrl)
            assertEquals(206, res.status)
            assertEquals("bytes=0-511", srv.requests.single().headers["range"])
        }
    }

    @Test
    fun sameOriginKeepsHeadersWhileCrossOriginStripsHeadersAndRecordsResolvedUrl() {
        TestServer { path, _, _ ->
            if (path == "/same-redir") {
                302 to "HTTP/1.1 302 Found\r\nLocation: /same-target\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            } else {
                val b = "1".repeat(512)
                206 to "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes 0-511/10485760\r\nContent-Length: 512\r\nConnection: close\r\n\r\n$b"
            }
        }.use { srvB ->
            TestServer { path, _, _ ->
                if (path == "/cross") {
                    302 to "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:${srvB.port}/cdn/movie.mkv\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                } else {
                    302 to "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:${srvB.port}/final.mkv\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                }
            }.use { srvA ->
                val headers = mapOf("Authorization" to "Bearer secret-token", "X-Proxy" to "1")
                val sameRes = VeraHttp.probeStream(
                    "http://127.0.0.1:${srvB.port}/same-redir",
                    headers = headers,
                    allowLoopback = true,
                )
                assertEquals("", sameRes.reason)
                assertEquals("http://127.0.0.1:${srvB.port}/same-target", sameRes.resolvedUrl)
                assertEquals("Bearer secret-token", srvB.requests[0].headers["authorization"])
                assertEquals("Bearer secret-token", srvB.requests[1].headers["authorization"])

                srvB.requests.clear()
                val crossRes = VeraHttp.probeStream(
                    "http://127.0.0.1:${srvA.port}/cross",
                    headers = headers,
                    allowLoopback = true,
                )
                assertEquals("", crossRes.reason)
                assertEquals("http://127.0.0.1:${srvB.port}/cdn/movie.mkv", crossRes.resolvedUrl)
                assertEquals("Bearer secret-token", srvA.requests.single().headers["authorization"])
                assertNull(srvB.requests.single().headers["authorization"])
                assertNull(srvB.requests.single().headers["x-proxy"])
            }
        }
    }

    @Test
    fun deadHtmlShortClipManifestAndRedirectCapBehaveCleanly() {
        TestServer { path, _, _ ->
            when (path) {
                "/dead" -> 404 to "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                "/html" -> 200 to "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: 15\r\nConnection: close\r\n\r\n<html>hi</html>"
                "/short" -> {
                    val b = "x".repeat(128)
                    206 to "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes 0-127/128\r\nContent-Length: 128\r\nConnection: close\r\n\r\n$b"
                }
                "/live.m3u8" -> 200 to "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: 26\r\nConnection: close\r\n\r\n#EXTM3U\n#EXT-X-VERSION:3\n"
                else -> 302 to "HTTP/1.1 302 Found\r\nLocation: /loop\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            }
        }.use { srv ->
            val base = "http://127.0.0.1:${srv.port}"
            assertEquals("dead (HTTP 404)", VeraHttp.probeStream("$base/dead", allowLoopback = true).reason)
            assertEquals("a page", VeraHttp.probeStream("$base/html", allowLoopback = true).reason)
            assertEquals("a short clip", VeraHttp.probeStream("$base/short", allowLoopback = true).reason)
            assertEquals("", VeraHttp.probeStream("$base/live.m3u8", allowLoopback = true).reason)
            val loopRes = VeraHttp.probeStream("$base/loop", allowLoopback = true)
            assertEquals("", loopRes.reason)
            assertEquals(302, loopRes.status)
            assertNull(loopRes.resolvedUrl)
        }
    }

    @Test
    fun connectionFailuresAreDeadAndTimeoutsAreNot() {
        // refused: a port nothing listens on any more
        val closedPort = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }
        val refused = VeraHttp.probeStream("http://127.0.0.1:$closedPort/movie.mkv", allowLoopback = true)
        assertEquals(VeraHttp.PROBE_NO_ANSWER, refused.reason)
        assertEquals(0, refused.status)
        // no answer in time: a server that takes the connection and never replies
        ServerSocket(0, 4, InetAddress.getByName("127.0.0.1")).use { silent ->
            val held = CopyOnWriteArrayList<java.net.Socket>()
            val t = Thread({ while (!silent.isClosed) { held += try { silent.accept() } catch (_: Throwable) { break } } }).apply { isDaemon = true; start() }
            val slow = VeraHttp.probeStream("http://127.0.0.1:${silent.localPort}/movie.mkv", timeoutMs = 600, allowLoopback = true)
            assertEquals(VeraHttp.PROBE_TIMEOUT, slow.reason)
            held.forEach { runCatching { it.close() } }
            silent.close(); t.join(1000)
        }
        // the reasons themselves
        assertEquals(VeraHttp.PROBE_NO_ANSWER, VeraHttp.probeFailure(java.net.UnknownHostException("nowhere.invalid")))
        assertEquals("", VeraHttp.probeFailure(java.net.UnknownHostException("Blocked local address for x")))
        assertEquals(VeraHttp.PROBE_NO_ANSWER, VeraHttp.probeFailure(java.net.ConnectException("Connection refused")))
        assertEquals(VeraHttp.PROBE_NO_ANSWER, VeraHttp.probeFailure(java.net.SocketException("Connection reset")))
        assertEquals(VeraHttp.PROBE_TIMEOUT, VeraHttp.probeFailure(java.net.SocketTimeoutException("timeout")))
        assertEquals(VeraHttp.PROBE_TIMEOUT, VeraHttp.probeFailure(java.io.InterruptedIOException("timeout")))
        assertEquals("", VeraHttp.probeFailure(javax.net.ssl.SSLHandshakeException("bad cert")))
    }

    @Test
    fun loopbackHostGuardsVariantsAndAllowsPublicHosts() {
        val blockedHosts = listOf(
            "localhost.",
            "sub.localhost",
            "127.1",
            "127.0.1",
            "0x7f000001",
            "0177.0.0.1",
            "2130706433",
            "0.0.0.0",
            "[::]",
            "[0:0::1]",
            "[::ffff:127.0.0.1]",
            "[::ffff:7f00:1]",
            "[fe80::1]",
            "fe80::1%eth0",
            "[fe80::1%eth0]",
            "[fe80::1%en0]",
            "::ffff:127.0.0.1%eth0",
            "not:an:ipv6",
            "169.254.169.254",
        )
        for (host in blockedHosts) {
            assertTrue("expected isLoopbackHost(\"$host\") to be true", VeraHttp.isLoopbackHost(host))
        }

        val publicHosts = listOf(
            "cdn.real-debrid.com",
            "stream.example.org",
            "8.8.8.8",
            "1.1.1.1",
            "[2001:4860:4860::8888]",
        )
        for (host in publicHosts) {
            assertFalse("expected isLoopbackHost(\"$host\") to be false", VeraHttp.isLoopbackHost(host))
        }
    }

    @Test
    fun probeResultToJsonIncludesRawHttpMetadata() {
        val full = VeraHttp.ProbeResult(
            reason = "",
            resolvedUrl = "https://cdn.example/final.mkv",
            status = 206,
            total = 52_428_800L,
            type = "video/x-matroska",
            start = "#EXTM3U\n",
        )
        val fullJson = JSONObject(full.toJson())
        assertEquals("", fullJson.getString("reason"))
        assertEquals("https://cdn.example/final.mkv", fullJson.getString("resolvedUrl"))
        assertEquals(206, fullJson.getInt("status"))
        assertEquals(52_428_800L, fullJson.getLong("total"))
        assertEquals("video/x-matroska", fullJson.getString("type"))
        assertEquals("#EXTM3U\n", fullJson.getString("start"))

        val dead = VeraHttp.ProbeResult(
            reason = "dead (HTTP 404)",
            resolvedUrl = null,
            status = 404,
            total = 0L,
            type = "text/html",
            start = "<html>404</html>",
        )
        val deadJson = JSONObject(dead.toJson())
        assertEquals("dead (HTTP 404)", deadJson.getString("reason"))
        assertTrue(deadJson.isNull("resolvedUrl"))
        assertEquals(404, deadJson.getInt("status"))
        assertEquals(0L, deadJson.getLong("total"))
        assertEquals("text/html", deadJson.getString("type"))
        assertEquals("<html>404</html>", deadJson.getString("start"))
    }

    @Test
    fun schemeDowngradeIsRefusedInGetCachedAndProbeStreamWhileExplicitHttpStaysAllowed() {
        assertTrue(VeraHttp.isSchemeDowngrade("https://addon.example/a".toHttpUrl(), "http://addon.example/b".toHttpUrl()))
        assertFalse(VeraHttp.isSchemeDowngrade("https://addon.example/a".toHttpUrl(), "https://cdn.example/b".toHttpUrl()))
        assertFalse(VeraHttp.isSchemeDowngrade("http://192.168.1.5/a".toHttpUrl(), "http://192.168.1.5/b".toHttpUrl()))
        assertFalse(VeraHttp.isSchemeDowngrade("http://addon.example/a".toHttpUrl(), "https://addon.example/b".toHttpUrl()))

        val seenUrls = CopyOnWriteArrayList<String>()
        val downgradeClient = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                seenUrls += req.url.toString()
                when (req.url.toString()) {
                    "https://secure.example/start" -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(302)
                        .message("Found")
                        .header("Location", "http://secure.example/downgraded")
                        .body("".toResponseBody("text/plain".toMediaType()))
                        .build()
                    "http://lan.example/start" -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(302)
                        .message("Found")
                        .header("Location", "http://lan.example/final")
                        .body("".toResponseBody("text/plain".toMediaType()))
                        .build()
                    "http://lan.example/final" -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("Content-Type", "video/mp4")
                        .header("Content-Length", "52428800")
                        .body("ok".toResponseBody("video/mp4".toMediaType()))
                        .build()
                    else -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body("should-not-happen".toResponseBody("text/plain".toMediaType()))
                        .build()
                }
            }
            .build()

        // 1) getCached refuses HTTPS -> HTTP redirect downgrade and never calls the HTTP URL
        seenUrls.clear()
        val cachedDowngrade = VeraHttp.getCached("https://secure.example/start", clientOverride = downgradeClient)
        assertNull("getCached must refuse https -> http redirect downgrade", cachedDowngrade)
        assertEquals(listOf("https://secure.example/start"), seenUrls)

        // 2) probeStream refuses HTTPS -> HTTP redirect downgrade and never calls the HTTP URL
        seenUrls.clear()
        val probedDowngrade = VeraHttp.probeStream("https://secure.example/start", allowLoopback = true, clientOverride = downgradeClient)
        assertEquals(302, probedDowngrade.status)
        assertNull("probeStream must refuse https -> http redirect downgrade", probedDowngrade.resolvedUrl)
        assertEquals(listOf("https://secure.example/start"), seenUrls)

        // 3) Explicit http:// -> http:// redirect still works in both getCached and probeStream
        seenUrls.clear()
        val cachedHttp = VeraHttp.getCached("http://lan.example/start", clientOverride = downgradeClient)
        assertEquals(200, cachedHttp?.code)
        assertEquals("http://lan.example/final", cachedHttp?.finalUrl)
        assertEquals(listOf("http://lan.example/start", "http://lan.example/final"), seenUrls)

        seenUrls.clear()
        val probedHttp = VeraHttp.probeStream("http://lan.example/start", allowLoopback = true, clientOverride = downgradeClient)
        assertEquals(200, probedHttp.status)
        assertEquals("http://lan.example/final", probedHttp.resolvedUrl)
        assertEquals(listOf("http://lan.example/start", "http://lan.example/final"), seenUrls)
    }

    @Test
    fun apiClientAdvertisesAndDecompressesBrotliAcrossNetworkAndDiskCache() {
        val brBytes = java.util.Base64.getDecoder().decode("Cw+AeyJ2IjoxLCJtIjpbNjAzLDEzMzA5M10sInQiOltdfQM=")
        val seenAcceptEncoding = CopyOnWriteArrayList<String>()
        val hits = AtomicInteger(0)
        val socket = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        val srvThread = Thread({
            while (!socket.isClosed) {
                val client = try { socket.accept() } catch (_: Throwable) { break }
                try {
                    client.soTimeout = 3000
                    val reader = BufferedReader(InputStreamReader(client.getInputStream()))
                    reader.readLine() ?: continue
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) break
                        val idx = line.indexOf(':')
                        if (idx > 0 && line.substring(0, idx).trim().equals("Accept-Encoding", ignoreCase = true)) {
                            seenAcceptEncoding += line.substring(idx + 1).trim()
                        }
                    }
                    hits.incrementAndGet()
                    val hdr = "HTTP/1.1 200 OK\r\n" +
                        "Content-Type: application/json\r\n" +
                        "Content-Encoding: br\r\n" +
                        "Cache-Control: public, max-age=3600\r\n" +
                        "Content-Length: ${brBytes.size}\r\n" +
                        "Connection: close\r\n\r\n"
                    client.getOutputStream().apply {
                        write(hdr.toByteArray(Charsets.UTF_8))
                        write(brBytes)
                        flush()
                    }
                } catch (_: Throwable) {
                } finally {
                    runCatching { client.close() }
                }
            }
        }, "vera-http-brotli-test").apply { isDaemon = true; start() }

        val cacheDir = java.nio.file.Files.createTempDirectory("vera-br-cache").toFile()
        try {
            VeraHttp.initApiCacheDir(cacheDir)
            val url = "http://127.0.0.1:${socket.localPort}/s/v1/ids.json"
            val first = VeraHttp.getCached(
                url = url,
                policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 3600, staleOnErrorSeconds = 0),
                headers = mapOf("Accept" to "application/json"),
            )
            assertEquals(200, first?.code)
            assertFalse(first!!.fromCache)
            assertEquals("""{"v":1,"m":[603,133093],"t":[]}""", first.body)
            assertTrue("apiClient must advertise br", seenAcceptEncoding.any { it.contains("br", ignoreCase = true) })

            val second = VeraHttp.getCached(
                url = url,
                policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 3600, staleOnErrorSeconds = 0),
                headers = mapOf("Accept" to "application/json"),
            )
            assertEquals(200, second?.code)
            assertTrue("second fetch should come from OkHttp disk cache", second!!.fromCache)
            assertEquals("""{"v":1,"m":[603,133093],"t":[]}""", second.body)
            assertEquals("disk cache hit should not hit origin again", 1, hits.get())

            // Video stream client must NOT include BrotliInterceptor (keeps Range streams raw).
            val streamClient = VeraHttp.streamClientBuilder().build()
            assertTrue(
                "streamClientBuilder must not attach BrotliInterceptor",
                streamClient.interceptors.none { it.javaClass.name.contains("Brotli", ignoreCase = true) },
            )
        } finally {
            runCatching { socket.close() }
            srvThread.join(1000)
            cacheDir.deleteRecursively()
        }
    }
}
