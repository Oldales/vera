package com.notdxbi.dxbi.tv.playback

import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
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

class VeraStreamHeadersTest {

    private data class Captured(
        val path: String,
        val headers: Map<String, String>,
    )

    private class TinyServer(
        private val responder: (path: String, headers: Map<String, String>) -> String,
    ) : AutoCloseable {
        val socket = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        val port: Int get() = socket.localPort
        val captured = CopyOnWriteArrayList<Captured>()
        private val worker = Thread({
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
                    captured += Captured(path, headers)
                    val raw = responder(path, headers)
                    client.getOutputStream().apply {
                        write(raw.toByteArray(Charsets.UTF_8))
                        flush()
                    }
                } catch (_: Throwable) {
                } finally {
                    runCatching { client.close() }
                }
            }
        }, "vera-stream-headers-test").apply { isDaemon = true }

        init { worker.start() }

        override fun close() {
            runCatching { socket.close() }
            worker.join(1000)
        }
    }

    @Test
    fun mediaGuardChecksTheFilenameOnAnOpaqueLink() {
        TinyServer { _, _ ->
            "HTTP/1.1 200 OK\r\nContent-Disposition: attachment; filename=movie.XXX2160p.mkv\r\nContent-Length: 4\r\nConnection: close\r\n\r\ndata"
        }.use { server ->
            val request = Request.Builder().url("http://127.0.0.1:" + server.port + "/play").build()
            val client = OkHttpClient.Builder().addNetworkInterceptor(VeraMediaGuard(JSONObject())).build()
            val failure = runCatching { client.newCall(request).execute().use { it.code } }.exceptionOrNull()
            assertTrue(failure is VeraMediaGuard.Blocked)
        }
    }

    @Test
    fun mediaGuardChecksTheActualRedirectBeforeRequestingBytes() {
        TinyServer { path, _ ->
            if (path.startsWith("/play")) "HTTP/1.1 302 Found\r\nLocation: /%2558%2558%2558/file.mkv\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            else "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\ndata"
        }.use { server ->
            val request = Request.Builder().url("http://127.0.0.1:" + server.port + "/play?token=xxx").build()
            fun client(allowed: Boolean) = OkHttpClient.Builder()
                .addNetworkInterceptor(VeraMediaGuard(JSONObject().put("veraAdultAllowed", allowed))).build()
            val failure = runCatching { client(false).newCall(request).execute().use { it.code } }.exceptionOrNull()
            assertTrue(failure is VeraMediaGuard.Blocked)
            assertEquals(listOf("/play?token=xxx"), server.captured.map { it.path })
            client(true).newCall(request).execute().use { assertEquals(200, it.code) }
        }
    }

    @Test
    fun attachesFullHeadersSameOriginHarmlessOnlyCrossOriginAndStripsOnSubtitles() {
        TinyServer { path, _ ->
            when (path) {
                "/cdn/video.mkv" -> "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\ndata"
                "/sub.srt" -> "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nsub!"
                else -> "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            }
        }.use { otherHost ->
            TinyServer { path, _ ->
                when (path) {
                    "/play" -> "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:${otherHost.port}/cdn/video.mkv\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    "/seg1.ts" -> "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\nseg"
                    "/same-origin-sub.srt" -> "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\nsrt"
                    else -> "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                }
            }.use { origin ->
                val streamUrl = "http://127.0.0.1:${origin.port}/play"
                val sameOriginSubUrl = "http://127.0.0.1:${origin.port}/same-origin-sub.srt"
                val otherHostSubUrl = "http://127.0.0.1:${otherHost.port}/sub.srt"
                val subtitleUrls = mutableSetOf<String>()
                VeraStreamHeaderInterceptor.recordSubtitleUrl(subtitleUrls, sameOriginSubUrl)
                VeraStreamHeaderInterceptor.recordSubtitleUrl(subtitleUrls, otherHostSubUrl)

                val proxyHeaders = mapOf(
                    "Cookie" to "session=top-secret",
                    "Authorization" to "Bearer secret-jwt",
                    "Proxy-Authorization" to "Basic c2VjcmV0",
                    "X-Proxy-Token" to "xyz",
                    "Referer" to "https://player.example/",
                    "Origin" to "https://player.example",
                    "User-Agent" to "CustomAddonAgent/2.0",
                    "Accept" to "*/*",
                    "Accept-Language" to "en-US",
                )
                val defaultUa = "dxbi-tv/test"
                val interceptor = VeraStreamHeaderInterceptor(
                    streamOrigin = streamUrl.toHttpUrl(),
                    rawHeaders = proxyHeaders,
                    defaultUserAgent = defaultUa,
                    subtitleUrls = subtitleUrls,
                )
                val client = OkHttpClient.Builder()
                    .followRedirects(true)
                    .addNetworkInterceptor(interceptor)
                    .build()

                // 1) Stream request redirects across host: origin gets full proxyHeaders;
                //    cross-origin CDN keeps harmless headers only and strips Cookie/Authorization/Proxy-Authorization/custom.
                client.newCall(Request.Builder().url(streamUrl).header("User-Agent", defaultUa).build()).execute().use { r ->
                    assertEquals(200, r.code)
                    assertEquals("data", r.body?.string())
                }
                val originHop = origin.captured.single { it.path == "/play" }
                assertEquals("session=top-secret", originHop.headers["cookie"])
                assertEquals("Bearer secret-jwt", originHop.headers["authorization"])
                assertEquals("Basic c2VjcmV0", originHop.headers["proxy-authorization"])
                assertEquals("xyz", originHop.headers["x-proxy-token"])
                assertEquals("https://player.example/", originHop.headers["referer"])
                assertEquals("https://player.example", originHop.headers["origin"])
                assertEquals("CustomAddonAgent/2.0", originHop.headers["user-agent"])
                assertEquals("*/*", originHop.headers["accept"])
                assertEquals("en-US", originHop.headers["accept-language"])

                val redirectedHop = otherHost.captured.single { it.path == "/cdn/video.mkv" }
                assertNull("Cookie must not leak on cross-host redirect", redirectedHop.headers["cookie"])
                assertNull("Authorization must not leak on cross-host redirect", redirectedHop.headers["authorization"])
                assertNull("Proxy-Authorization must not leak on cross-host redirect", redirectedHop.headers["proxy-authorization"])
                assertNull("Custom stream header must not leak on cross-host redirect", redirectedHop.headers["x-proxy-token"])
                assertEquals("Referer must be kept on cross-host CDN redirect", "https://player.example/", redirectedHop.headers["referer"])
                assertEquals("Origin must be kept on cross-host CDN redirect", "https://player.example", redirectedHop.headers["origin"])
                assertEquals("User-Agent must be kept on cross-host CDN redirect", "CustomAddonAgent/2.0", redirectedHop.headers["user-agent"])
                assertEquals("Accept must be kept on cross-host CDN redirect", "*/*", redirectedHop.headers["accept"])
                assertEquals("Accept-Language must be kept on cross-host CDN redirect", "en-US", redirectedHop.headers["accept-language"])

                // 2) Same-origin HLS/DASH segment receives full stream headers
                client.newCall(Request.Builder().url("http://127.0.0.1:${origin.port}/seg1.ts").header("User-Agent", defaultUa).build()).execute().use { r ->
                    assertEquals(200, r.code)
                }
                val segReq = origin.captured.single { it.path == "/seg1.ts" }
                assertEquals("session=top-secret", segReq.headers["cookie"])
                assertEquals("xyz", segReq.headers["x-proxy-token"])

                // 3) External subtitle on another host receives NO stream headers (even harmless ones)
                client.newCall(Request.Builder().url(otherHostSubUrl).header("User-Agent", defaultUa).build()).execute().use { r ->
                    assertEquals(200, r.code)
                }
                val extSubReq = otherHost.captured.single { it.path == "/sub.srt" }
                assertNull(extSubReq.headers["cookie"])
                assertNull(extSubReq.headers["authorization"])
                assertNull(extSubReq.headers["proxy-authorization"])
                assertNull(extSubReq.headers["x-proxy-token"])
                assertNull(extSubReq.headers["referer"])
                assertNull(extSubReq.headers["origin"])
                assertEquals(defaultUa, extSubReq.headers["user-agent"])

                // 4) External subtitle even on the SAME origin receives NO stream headers
                client.newCall(Request.Builder().url(sameOriginSubUrl).header("User-Agent", defaultUa).build()).execute().use { r ->
                    assertEquals(200, r.code)
                }
                val sameSubReq = origin.captured.single { it.path == "/same-origin-sub.srt" }
                assertNull("Same-origin subtitle must not receive stream Cookie", sameSubReq.headers["cookie"])
                assertNull("Same-origin subtitle must not receive stream Authorization", sameSubReq.headers["authorization"])
                assertNull("Same-origin subtitle must not receive custom stream headers", sameSubReq.headers["x-proxy-token"])
                assertNull("Same-origin subtitle must not receive stream Referer", sameSubReq.headers["referer"])
                assertNull("Same-origin subtitle must not receive stream Origin", sameSubReq.headers["origin"])
                assertEquals(defaultUa, sameSubReq.headers["user-agent"])
            }
        }
    }

    @Test
    fun headerScopeDistinguishesSameOriginCrossOriginDowngradeAndSubtitles() {
        val subs = mutableSetOf<String>()
        VeraStreamHeaderInterceptor.recordSubtitleUrl(subs, "https://subs.example/en.srt")
        val httpsInterceptor = VeraStreamHeaderInterceptor(
            streamOrigin = "https://stream.example/video.mkv".toHttpUrl(),
            rawHeaders = mapOf(
                "Cookie" to "a=b",
                "Referer" to "https://player.example/",
                "Host" to "evil.example",
                "Bad\r\nHeader" to "x",
            ),
            defaultUserAgent = "dxbi-tv/test",
            subtitleUrls = subs,
        )
        assertEquals(
            VeraStreamHeaderInterceptor.HeaderScope.ALL,
            httpsInterceptor.headerScope("https://stream.example/chunk.ts".toHttpUrl()),
        )
        assertTrue(httpsInterceptor.shouldAttach("https://stream.example/chunk.ts".toHttpUrl()))

        assertEquals(
            VeraStreamHeaderInterceptor.HeaderScope.HARMLESS,
            httpsInterceptor.headerScope("https://cdn.other.example/chunk.ts".toHttpUrl()),
        )
        assertFalse(httpsInterceptor.shouldAttach("https://cdn.other.example/chunk.ts".toHttpUrl()))

        assertEquals(
            "HTTPS -> HTTP downgrade on same host must strip all stream headers",
            VeraStreamHeaderInterceptor.HeaderScope.NONE,
            httpsInterceptor.headerScope("http://stream.example/chunk.ts".toHttpUrl()),
        )
        assertEquals(
            "HTTPS -> HTTP downgrade on cross-origin CDN must strip all stream headers",
            VeraStreamHeaderInterceptor.HeaderScope.NONE,
            httpsInterceptor.headerScope("http://cdn.other.example/chunk.ts".toHttpUrl()),
        )
        assertFalse(httpsInterceptor.shouldAttach("http://stream.example/chunk.ts".toHttpUrl()))

        assertEquals(
            "Subtitle redirecting onto stream origin must still be treated as subtitle (NONE)",
            VeraStreamHeaderInterceptor.HeaderScope.NONE,
            httpsInterceptor.headerScope(
                requestUrl = "https://stream.example/sub-target.srt".toHttpUrl(),
                initialCallUrl = "https://subs.example/en.srt".toHttpUrl(),
            ),
        )

        // HTTP -> HTTPS upgrade across origins keeps harmless headers (not a downgrade)
        val httpInterceptor = VeraStreamHeaderInterceptor(
            streamOrigin = "http://origin.example/master.m3u8".toHttpUrl(),
            rawHeaders = mapOf("Cookie" to "a=b", "Referer" to "https://ref.example/"),
            defaultUserAgent = "dxbi-tv/test",
            subtitleUrls = emptySet(),
        )
        assertEquals(
            VeraStreamHeaderInterceptor.HeaderScope.HARMLESS,
            httpInterceptor.headerScope("https://cdn.example/seg1.ts".toHttpUrl()),
        )

        // Wire-level verification of HTTPS -> HTTP downgrade stripping ALL headers and restoring default UA
        TinyServer { _, _ ->
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"
        }.use { httpTarget ->
            val downgradeInterceptor = VeraStreamHeaderInterceptor(
                streamOrigin = "https://secure.example/play.m3u8".toHttpUrl(),
                rawHeaders = mapOf(
                    "Cookie" to "secret=1",
                    "Referer" to "https://secure.example/",
                    "Origin" to "https://secure.example",
                    "User-Agent" to "CustomAgent/1.0",
                ),
                defaultUserAgent = "dxbi-tv/default",
                subtitleUrls = emptySet(),
            )
            val client = OkHttpClient.Builder().addNetworkInterceptor(downgradeInterceptor).build()
            client.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:${httpTarget.port}/seg.ts")
                    .header("User-Agent", "dxbi-tv/default")
                    .build(),
            ).execute().use { assertEquals(200, it.code) }
            val captured = httpTarget.captured.single()
            assertNull(captured.headers["cookie"])
            assertNull(captured.headers["referer"])
            assertNull(captured.headers["origin"])
            assertEquals("dxbi-tv/default", captured.headers["user-agent"])
        }

        val sanitized = VeraStreamHeaderInterceptor.sanitizeHeaders(
            mapOf("Cookie" to "a=b", "Host" to "evil.example", "Content-Length" to "10", "X-Ok" to "1", "Bad\nK" to "v"),
        )
        assertEquals(mapOf("Cookie" to "a=b", "X-Ok" to "1"), sanitized)
    }
}
