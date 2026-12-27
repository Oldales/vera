package com.notdxbi.dxbi.tv

import androidx.media3.common.MimeTypes
import com.notdxbi.dxbi.tv.playback.CastCopies
import com.notdxbi.dxbi.tv.playback.CastCue
import com.notdxbi.dxbi.tv.playback.CastCuePlacement
import com.notdxbi.dxbi.tv.playback.CastMade
import com.notdxbi.dxbi.tv.playback.CastSubtitleEntry
import com.notdxbi.dxbi.tv.playback.CastSubtitleRegistry
import com.notdxbi.dxbi.tv.playback.CastSubtitleResult
import com.notdxbi.dxbi.tv.playback.CastSubtitleWatchdog
import com.notdxbi.dxbi.tv.playback.CastTiming
import com.notdxbi.dxbi.tv.playback.CastTrack
import fi.iki.elonen.NanoHTTPD
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.InputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class CastSubtitleServerTest {
    private val loopback = InetAddress.getByName("127.0.0.1") as Inet4Address
    private val client = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.SECONDS)
        .build()

    private val toStop = mutableListOf<() -> Unit>()

    @After
    fun tearDown() {
        for (fn in toStop.asReversed()) runCatching { fn() }
        toStop.clear()
    }

    private fun startUpstream(
        handler: (NanoHTTPD.IHTTPSession) -> NanoHTTPD.Response,
    ): Pair<String, AtomicInteger> {
        val hits = AtomicInteger(0)
        val server = object : NanoHTTPD("127.0.0.1", 0) {
            override fun serve(session: IHTTPSession): Response {
                hits.incrementAndGet()
                return handler(session)
            }
        }
        server.start(NanoHTTPD.SOCKET_READ_TIMEOUT, true)
        toStop += { server.stop() }
        return "http://127.0.0.1:${server.listeningPort}" to hits
    }

    private val logged = CopyOnWriteArrayList<String>()

    private fun startSubtitleServer(
        entries: List<CastSubtitleEntry>,
        preferredLanguages: List<String> = listOf("eng"),
        directLink: Boolean = true,
        timeoutMs: Long = CastSubtitleServer.FETCH_TIMEOUT_MS,
        maxBytes: Long = CastSubtitleServer.MAX_SUBTITLE_BYTES,
        onRequest: ((Long) -> Unit)? = null,
        onError: ((Long, CastSubtitleError) -> Unit)? = null,
        againMs: Long = 0,
        parseSubtitle: (ByteArray, String?, String?, String?) -> CastSubtitleResult = { bytes, _, _, _ ->
            val text = String(bytes, Charsets.UTF_8)
            when {
                text.startsWith("EMPTY") -> CastSubtitleResult.NoCues(MimeTypes.APPLICATION_SUBRIP)
                text.startsWith("UNKNOWN") -> CastSubtitleResult.UnknownFormat()
                else -> CastSubtitleResult.Parsed(
                    cues = listOf(
                        CastCue(startMs = 1_000L, endMs = 3_000L, text = "TOKYO SIGN", placement = CastCuePlacement.TOP),
                        CastCue(startMs = 1_000L, endMs = 3_000L, text = text.trim(), placement = CastCuePlacement.BOTTOM),
                    ),
                    mimeType = MimeTypes.APPLICATION_SUBRIP,
                )
            }
        },
    ): CastSubtitleServer {
        val reg = CastSubtitleRegistry(preferredLanguages).apply { registerAll(entries) }
        val srv = CastSubtitleServer(
            address = loopback,
            registry = reg,
            directLink = directLink,
            http = CastSubtitleServer.defaultHttpClient(timeoutMs),
            maxBytes = maxBytes,
            onRequest = onRequest,
            onError = onError,
            parseSubtitle = parseSubtitle,
            log = { logged += it },
            againMs = againMs,
        )
        toStop += { srv.stop() }
        return srv
    }

    /** What a load lists for a subtitle that shows this much later, without the copies of it that wait */
    private fun CastSubtitleServer.shows(file: String?, laterMs: Long = 0L, line: Int? = null) =
        tracks(CastMade(file, CastTiming(laterMs = laterMs), line)).filter { it.active || it.id == CastCopies.id(it.file) }

    /** A TV asks for the same file twice at once: a reader that breaks must leave neither waiting, nor the next try. */
    @Test(timeout = 20_000)
    fun aReaderThatBreaksAnswersEveryoneAndCanBeTriedAgain() {
        val (upstreamBase, _) = startUpstream {
            val bytes = "Hello".toByteArray(Charsets.UTF_8)
            NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.OK, "text/plain", bytes.inputStream(), bytes.size.toLong())
        }
        val broken = java.util.concurrent.atomic.AtomicBoolean(true)
        val errors = CopyOnWriteArrayList<CastSubtitleError>()
        val server = startSubtitleServer(
            entries = listOf(CastSubtitleEntry("$upstreamBase/en.srt", "eng", "English")),
            onError = { _, error -> errors += error },
            parseSubtitle = { _, _, _, _ ->
                Thread.sleep(300)
                if (broken.get()) throw IllegalStateException("broken")
                CastSubtitleResult.Parsed(listOf(CastCue(startMs = 0L, endMs = 1_000L, text = "Hello", placement = CastCuePlacement.BOTTOM)), MimeTypes.APPLICATION_SUBRIP)
            },
        )
        val url = server.shows("$upstreamBase/en.srt", 0L, null).single().url
        fun code() = client.newCall(Request.Builder().url(url).build()).execute().use { it.code }
        val codes = CopyOnWriteArrayList<Int>()
        List(2) { Thread { codes += code() }.apply { start() } }.forEach(Thread::join)
        assertEquals(listOf(502, 502), codes.toList())
        assertEquals(listOf(CastSubtitleError.FETCH_FAILED, CastSubtitleError.FETCH_FAILED), errors.toList())
        // (each try that broke says so, without the link)
        assertTrue(logged.isNotEmpty() && logged.all { it == "subtitles not read: IllegalStateException" })
        broken.set(false)
        assertEquals(200, code())
    }

    @Test
    fun servesShiftedAndPositionedVttFromLoopbackCachesPerFileAndSetsCorsHeaders() {
        val (upstreamBase, upstreamHits) = startUpstream {
            val bytes = "Hello from loopback SRT".toByteArray(Charsets.UTF_8)
            NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.OK, "text/plain; charset=utf-8", bytes.inputStream(), bytes.size.toLong())
        }
        val subUrl = "$upstreamBase/local-addon/en.srt"
        val requestedIds = CopyOnWriteArrayList<Long>()
        val errors = CopyOnWriteArrayList<Pair<Long, CastSubtitleError>>()
        val watchdog = CastSubtitleWatchdog(onSilentFailure = { throw AssertionError("Watchdog must not fire after hit") })
        watchdog.onLoad(hasActiveSubtitle = true, playing = true, nowMs = 0L)

        val server = startSubtitleServer(
            entries = listOf(CastSubtitleEntry(subUrl, "eng", "English")),
            onRequest = { id -> requestedIds += id; watchdog.onSubtitleRequested() },
            onError = { id, err -> errors += id to err },
        )

        // 128-bit random hex secret (32 hex chars)
        assertEquals(32, server.secret.length)
        assertTrue(server.secret.all { it in '0'..'9' || it in 'a'..'f' })

        // First load: offset=+500 ms, line=95 (height 5%)
        val tracks1 = server.shows(subUrl, 500L, 95)
        assertEquals(1, tracks1.size)
        val t1 = tracks1[0]
        assertEquals(1L, t1.file)
        assertTrue(t1.active)
        assertTrue(t1.url.endsWith("/${server.secret}/1.vtt?offset=500&line=95"))

        // OPTIONS preflight
        client.newCall(Request.Builder().url(t1.url).method("OPTIONS", null).build()).execute().use { resp ->
            assertEquals(200, resp.code)
            assertEquals("*", resp.header("Access-Control-Allow-Origin"))
            assertEquals("*", resp.header("Access-Control-Allow-Headers"))
            assertEquals("true", resp.header("Access-Control-Allow-Private-Network"))
            assertEquals("no-store", resp.header("Cache-Control"))
        }
        assertTrue("OPTIONS must not count as a subtitle fetch hit", requestedIds.isEmpty())

        // HEAD check
        client.newCall(Request.Builder().url(t1.url).head().build()).execute().use { resp ->
            assertEquals(200, resp.code)
            assertEquals(CastSubtitleServer.VTT_MIME, resp.header("Content-Type"))
            assertEquals("*", resp.header("Access-Control-Allow-Origin"))
            assertEquals("no-store", resp.header("Cache-Control"))
        }

        // First GET: fetches loopback upstream once, converts, serves VTT with shift + line:95%,end
        client.newCall(Request.Builder().url(t1.url).get().build()).execute().use { resp ->
            assertEquals(200, resp.code)
            assertEquals(CastSubtitleServer.VTT_MIME, resp.header("Content-Type"))
            assertEquals("*", resp.header("Access-Control-Allow-Origin"))
            assertEquals("*", resp.header("Access-Control-Allow-Headers"))
            assertEquals("true", resp.header("Access-Control-Allow-Private-Network"))
            assertEquals("no-store", resp.header("Cache-Control"))
            val body = resp.body!!.string()
            assertEquals(
                "WEBVTT\n\n" +
                    "00:00:01.500 --> 00:00:03.500 line:5%\n" +
                    "TOKYO SIGN\n\n" +
                    "00:00:01.500 --> 00:00:03.500 line:95%,end\n" +
                    "Hello from loopback SRT\n",
                body,
            )
            CastVttTest.assertValidWebVtt(body)
        }
        assertEquals(1, upstreamHits.get())
        assertEquals(listOf(1L), requestedIds)
        assertFalse(watchdog.tick(10_000L))

        // Second GET with different offset (-500 ms) and line (80%): served from RAM cache, NO second upstream fetch!
        val t2 = server.shows(subUrl, -500L, 80).single()
        client.newCall(Request.Builder().url(t2.url).get().build()).execute().use { resp ->
            assertEquals(200, resp.code)
            assertEquals(
                "WEBVTT\n\n" +
                    "00:00:00.500 --> 00:00:02.500 line:5%\n" +
                    "TOKYO SIGN\n\n" +
                    "00:00:00.500 --> 00:00:02.500 line:80%,end\n" +
                    "Hello from loopback SRT\n",
                resp.body!!.string(),
            )
        }

        // Third GET with linePercent = null: bottom cue has no line: setting, top sign still has line:5%, still 1 upstream hit.
        val t3 = server.shows(subUrl, 0L, null).single()
        assertFalse(t3.url.contains("line="))
        client.newCall(Request.Builder().url(t3.url).get().build()).execute().use { resp ->
            assertEquals(200, resp.code)
            assertEquals(
                "WEBVTT\n\n" +
                    "00:00:01.000 --> 00:00:03.000 line:5%\n" +
                    "TOKYO SIGN\n\n" +
                    "00:00:01.000 --> 00:00:03.000\n" +
                    "Hello from loopback SRT\n",
                resp.body!!.string(),
            )
        }
        assertEquals("Upstream file must be fetched and converted once", 1, upstreamHits.get())
        assertTrue(errors.isEmpty())
    }

    @Test
    fun rejectsWrongSecretUnknownIdsUrlInjectionAndUnsupportedMethods() {
        val (upstreamBase, upstreamHits) = startUpstream {
            NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.OK, "text/plain", "Ok")
        }
        val requestedIds = CopyOnWriteArrayList<Long>()
        val server = startSubtitleServer(
            entries = listOf(CastSubtitleEntry("$upstreamBase/1.srt", "eng", "English")),
            onRequest = { requestedIds += it },
        )
        val base = "http://127.0.0.1:${server.listeningPort}"

        // Wrong secret -> 403
        client.newCall(Request.Builder().url("$base/00000000000000000000000000000000/1.vtt").get().build()).execute().use { resp ->
            assertEquals(403, resp.code)
            assertEquals("*", resp.header("Access-Control-Allow-Origin"))
            assertEquals("no-store", resp.header("Cache-Control"))
        }

        // Missing secret -> 403
        client.newCall(Request.Builder().url("$base/1.vtt").get().build()).execute().use { resp ->
            assertEquals(403, resp.code)
        }

        // Unregistered ID -> 404
        client.newCall(Request.Builder().url("$base/${server.secret}/99.vtt").get().build()).execute().use { resp ->
            assertEquals(404, resp.code)
        }

        // Attempt to pass an arbitrary URL in the path or query -> 404, never fetched
        client.newCall(Request.Builder().url("$base/${server.secret}/http://127.0.0.1:1/secret.vtt?url=$upstreamBase/1.srt").get().build()).execute().use { resp ->
            assertEquals(404, resp.code)
        }

        // Path traversal normalized out of secret prefix -> 403; non-numeric / nested path under secret -> 404
        client.newCall(Request.Builder().url("$base/${server.secret}/../1.vtt").get().build()).execute().use { resp ->
            assertEquals(403, resp.code)
        }
        client.newCall(Request.Builder().url("$base/${server.secret}/abc.vtt").get().build()).execute().use { resp ->
            assertEquals(404, resp.code)
        }
        client.newCall(Request.Builder().url("$base/${server.secret}/sub/1.vtt").get().build()).execute().use { resp ->
            assertEquals(404, resp.code)
        }

        // POST method -> 405
        client.newCall(Request.Builder().url("$base/${server.secret}/1.vtt").post("x".toRequestBody()).build()).execute().use { resp ->
            assertEquals(405, resp.code)
        }

        assertEquals(0, upstreamHits.get())
        assertTrue(requestedIds.isEmpty())
    }

    @Test
    fun enforcesTenMegabyteCapForBothDeclaredAndChunkedResponses() {
        val exactLimit = ByteArray(CastSubtitleServer.MAX_SUBTITLE_BYTES.toInt()) { 'a'.code.toByte() }
        val overLimit = ByteArray(CastSubtitleServer.MAX_SUBTITLE_BYTES.toInt() + 1) { 'b'.code.toByte() }

        val (upstreamBase, _) = startUpstream { session ->
            when (session.uri) {
                "/exact" -> NanoHTTPD.newFixedLengthResponse(
                    NanoHTTPD.Response.Status.OK,
                    "text/plain",
                    exactLimit.inputStream(),
                    exactLimit.size.toLong(),
                )
                "/declared-over" -> NanoHTTPD.newFixedLengthResponse(
                    NanoHTTPD.Response.Status.OK,
                    "text/plain",
                    overLimit.inputStream(),
                    overLimit.size.toLong(),
                )
                "/chunked-over" -> NanoHTTPD.newChunkedResponse(
                    NanoHTTPD.Response.Status.OK,
                    "text/plain",
                    overLimit.inputStream(),
                )
                else -> NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.NOT_FOUND, "text/plain", "")
            }
        }

        val errors = CopyOnWriteArrayList<Pair<Long, CastSubtitleError>>()
        val exactUrl = "$upstreamBase/exact"
        val declaredUrl = "$upstreamBase/declared-over"
        val chunkedUrl = "$upstreamBase/chunked-over"

        val server = startSubtitleServer(
            entries = listOf(
                CastSubtitleEntry(exactUrl, "eng", "Exact"),
                CastSubtitleEntry(declaredUrl, "eng", "Declared Over"),
                CastSubtitleEntry(chunkedUrl, "eng", "Chunked Over"),
            ),
            onError = { id, err -> errors += id to err },
            parseSubtitle = { bytes, _, _, _ ->
                CastSubtitleResult.Parsed(
                    cues = listOf(CastCue(1_000L, 2_000L, "size=${bytes.size}")),
                    mimeType = MimeTypes.APPLICATION_SUBRIP,
                )
            },
        )

        val base = "http://127.0.0.1:${server.listeningPort}/${server.secret}"

        // Exactly the limit succeeds
        client.newCall(Request.Builder().url("$base/1.vtt?offset=0").get().build()).execute().use { resp ->
            assertEquals(200, resp.code)
            assertTrue(resp.body!!.string().contains("size=10485760"))
        }

        // Declared Content-Length = one byte more -> 413 + TOO_LARGE
        client.newCall(Request.Builder().url("$base/2.vtt?offset=0").get().build()).execute().use { resp ->
            assertEquals(413, resp.code)
        }

        // Chunked stream = one byte more -> 413 + TOO_LARGE
        client.newCall(Request.Builder().url("$base/3.vtt?offset=0").get().build()).execute().use { resp ->
            assertEquals(413, resp.code)
        }

        assertEquals(listOf(2L to CastSubtitleError.TOO_LARGE, 3L to CastSubtitleError.TOO_LARGE), errors)
    }

    /** A TV asks for all of them at once. What the addon gave is fetched for all together, also when that's nothing. */
    @Test
    fun theFileThatShowsHasManyCopiesOfOneFetch() {
        val works = java.util.concurrent.atomic.AtomicBoolean(true)
        val (upstreamBase, hits) = startUpstream {
            val bytes = "Hello".toByteArray(Charsets.UTF_8)
            if (works.get()) NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.OK, "text/plain", bytes.inputStream(), bytes.size.toLong())
            else NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.INTERNAL_ERROR, "text/plain", "")
        }
        val told = CopyOnWriteArrayList<String>()
        val server = startSubtitleServer(
            entries = listOf("en", "fr").map { CastSubtitleEntry("$upstreamBase/$it.srt", if (it == "en") "eng" else "fre", it) },
            preferredLanguages = listOf("eng", "fre"), againMs = 60_000,
            onRequest = { told += "asked $it" }, onError = { id, _ -> told += "failed $id" },
        )
        fun get(track: CastTrack) = client.newCall(Request.Builder().url(track.url).build()).execute().use { it.code to it.body!!.string() }
        // where Vera found it, 25 frames a second for a video of 24 and 2 s later, and the other one as it is
        val made = server.tracks(CastMade("$upstreamBase/en.srt", CastTiming(1.25, 2_000), othersLaterMs = 0))
        val (copies, others) = made.partition { it.from == "$upstreamBase/en.srt" }
        assertEquals(CastCopies.STEPS.size, copies.size)
        assertEquals("each its own", made.size, made.map { it.id }.toSet().size)
        assertEquals("the one that shows is where it was found", listOf(CastTiming(1.25, 2_000)), copies.filter { it.active }.map { it.timing })
        assertEquals(listOf(CastTiming()), others.map { it.timing })
        // 1 s to 3 s in the file: 0.8 s to 2.4 s at this speed
        for ((later, shows) in mapOf(2_000L to "00:00:02.800 --> 00:00:04.400", 2_250L to "00:00:03.050 --> 00:00:04.650", -8_000L to null)) {
            val (code, text) = get(copies.single { it.timing!!.laterMs == later })
            assertEquals(200, code)
            if (shows == null) assertEquals("nothing is left of it", "WEBVTT", text.trim()) else assertTrue(text, text.contains(shows))
        }
        assertEquals(1, hits.get())
        // The other one, which its addon can't give now
        works.set(false)
        told.clear()
        val french = server.tracks(CastMade("$upstreamBase/fr.srt")).filter { it.from == "$upstreamBase/fr.srt" }
        assertEquals(setOf(502), french.map { get(it).first }.toSet())
        assertEquals(2, hits.get())
        assertEquals("asked for once, so what's said of it stays said", listOf("asked 2") + List(french.size) { "failed 2" }, told.toList())
        // Vera reads it from the same place
        assertNull(server.read("$upstreamBase/fr.srt"))
        assertEquals("Hello", server.read("$upstreamBase/en.srt")!!.last().text)
        assertEquals(2, hits.get())
    }

    /** Retry fetches again, also what looked refused for good; one that was had isn't fetched twice */
    @Test
    fun aFailedSubtitleIsFetchedAgainOnceItsForgotten() {
        val answers = listOf("EMPTY", "Hello")
        val hits = AtomicInteger(0)
        val (upstreamBase, _) = startUpstream {
            val bytes = answers[minOf(hits.getAndIncrement(), 1)].toByteArray(Charsets.UTF_8)
            NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.OK, "text/plain", bytes.inputStream(), bytes.size.toLong())
        }
        val link = "$upstreamBase/en.srt"
        val server = startSubtitleServer(entries = listOf(CastSubtitleEntry(link, "eng", "English")))
        val url = server.shows(link, 0L, null).single().url
        fun code() = client.newCall(Request.Builder().url(url).build()).execute().use { it.code }
        assertEquals(listOf(422, 422, 1), listOf(code(), code(), hits.get()))
        server.forget(link)
        assertEquals(listOf(200, 2), listOf(code(), hits.get()))
        server.forget(link)
        server.forget("$upstreamBase/unknown.srt")
        assertEquals(listOf(200, 2), listOf(code(), hits.get()))
    }

    @Test
    fun reportsTimeoutOnSlowUpstreamAndAllowsRetryAfterTransientFailure() {
        assertEquals(10_000L, CastSubtitleServer.FETCH_TIMEOUT_MS)
        val defaultClient = CastSubtitleServer.defaultHttpClient(CastSubtitleServer.FETCH_TIMEOUT_MS)
        assertEquals(10_000, defaultClient.connectTimeoutMillis)
        assertEquals(10_000, defaultClient.readTimeoutMillis)
        assertEquals(10_000, defaultClient.callTimeoutMillis)

        val releaseSlow = CountDownLatch(1)
        val attempt = AtomicInteger(0)
        val (upstreamBase, _) = startUpstream {
            if (attempt.incrementAndGet() == 1) {
                val slowStream = object : InputStream() {
                    override fun read(): Int {
                        releaseSlow.await(2, TimeUnit.SECONDS)
                        return -1
                    }
                }
                NanoHTTPD.newChunkedResponse(NanoHTTPD.Response.Status.OK, "text/plain", slowStream)
            } else {
                val ok = "Recovered after timeout".toByteArray(Charsets.UTF_8)
                NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.OK, "text/plain", ok.inputStream(), ok.size.toLong())
            }
        }
        toStop += { releaseSlow.countDown() }

        val errors = CopyOnWriteArrayList<Pair<Long, CastSubtitleError>>()
        val subUrl = "$upstreamBase/slow.srt"
        val server = startSubtitleServer(
            entries = listOf(CastSubtitleEntry(subUrl, "eng", "Slow")),
            timeoutMs = 250L,
            onError = { id, err -> errors += id to err },
        )

        val trackUrl = server.shows(subUrl, 0L, null).single().url

        // First request times out -> 504 + TIMEOUT callback, never 200 OK
        client.newCall(Request.Builder().url(trackUrl).get().build()).execute().use { resp ->
            assertEquals(504, resp.code)
        }
        assertEquals(listOf(1L to CastSubtitleError.TIMEOUT), errors)

        // Transient timeout is not permanently cached: next attempt succeeds
        releaseSlow.countDown()
        client.newCall(Request.Builder().url(trackUrl).get().build()).execute().use { resp ->
            assertEquals(200, resp.code)
            assertTrue(resp.body!!.string().contains("Recovered after timeout"))
        }
    }

    @Test
    fun reportsNoCuesAndUnknownFormatAsErrorsInsteadOfEmptyVtt() {
        val (upstreamBase, _) = startUpstream { session ->
            val body = when (session.uri) {
                "/empty" -> "EMPTY"
                "/html" -> "UNKNOWN"
                else -> ""
            }
            val status = if (session.uri == "/missing") NanoHTTPD.Response.Status.NOT_FOUND else NanoHTTPD.Response.Status.OK
            NanoHTTPD.newFixedLengthResponse(status, "text/html", body)
        }

        val errors = CopyOnWriteArrayList<Pair<Long, CastSubtitleError>>()
        val server = startSubtitleServer(
            entries = listOf(
                CastSubtitleEntry("$upstreamBase/empty", "eng", "Empty Sub"),
                CastSubtitleEntry("$upstreamBase/html", "eng", "Html Error"),
                CastSubtitleEntry("$upstreamBase/missing", "eng", "404 Sub"),
            ),
            onError = { id, err -> errors += id to err },
        )
        val base = "http://127.0.0.1:${server.listeningPort}/${server.secret}"

        client.newCall(Request.Builder().url("$base/1.vtt?offset=0").get().build()).execute().use { resp ->
            assertEquals(422, resp.code)
            assertEquals("", resp.body!!.string())
        }
        client.newCall(Request.Builder().url("$base/2.vtt?offset=0").get().build()).execute().use { resp ->
            assertEquals(415, resp.code)
            assertEquals("", resp.body!!.string())
        }
        client.newCall(Request.Builder().url("$base/3.vtt?offset=0").get().build()).execute().use { resp ->
            assertEquals(502, resp.code)
            assertEquals("", resp.body!!.string())
        }

        assertEquals(
            listOf(
                1L to CastSubtitleError.NO_CUES,
                2L to CastSubtitleError.UNKNOWN_FORMAT,
                3L to CastSubtitleError.HTTP_ERROR,
            ),
            errors,
        )
    }

    @Test
    fun coalescesConcurrentFetchesForTheSameTrackIntoOneUpstreamRequest() {
        val firstEntered = CountDownLatch(1)
        val allowFinish = CountDownLatch(1)
        val (upstreamBase, upstreamHits) = startUpstream {
            firstEntered.countDown()
            allowFinish.await(2, TimeUnit.SECONDS)
            val bytes = "Coalesced line".toByteArray(Charsets.UTF_8)
            NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.OK, "text/plain", bytes.inputStream(), bytes.size.toLong())
        }
        toStop += { allowFinish.countDown() }

        val subUrl = "$upstreamBase/shared.srt"
        val server = startSubtitleServer(entries = listOf(CastSubtitleEntry(subUrl, "eng", "Shared")))
        val urlA = server.shows(subUrl, 0L, 95).single().url
        val urlB = server.shows(subUrl, 1_000L, 80).single().url

        var bodyA: String? = null
        var bodyB: String? = null
        val t1 = Thread {
            client.newCall(Request.Builder().url(urlA).get().build()).execute().use { bodyA = it.body?.string() }
        }
        val t2 = Thread {
            firstEntered.await(2, TimeUnit.SECONDS)
            client.newCall(Request.Builder().url(urlB).get().build()).execute().use { bodyB = it.body?.string() }
        }
        t1.start()
        t2.start()
        firstEntered.await(2, TimeUnit.SECONDS)
        Thread.sleep(50)
        allowFinish.countDown()
        t1.join(5_000)
        t2.join(5_000)

        assertEquals(1, upstreamHits.get())
        assertTrue(bodyA!!.contains("00:00:01.000 --> 00:00:03.000 line:95%,end"))
        assertTrue(bodyB!!.contains("00:00:02.000 --> 00:00:04.000 line:80%,end"))
        assertNull(server.shows(null, 0L, null).firstOrNull())
    }

    @Test
    fun servesLateAddonSubtitlesWithStableIdsAndCancelsInFlightFetchOnStop() {
        val (upstreamBase, _) = startUpstream { session ->
            val bytes = "Served ${session.uri}".toByteArray(Charsets.UTF_8)
            NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.OK, "text/plain", bytes.inputStream(), bytes.size.toLong())
        }
        val initialUrl = "$upstreamBase/initial.srt"
        val lateUrl = "$upstreamBase/late.srt"
        val server = startSubtitleServer(
            entries = listOf(CastSubtitleEntry(initialUrl, "eng", "English")),
            preferredLanguages = listOf("eng", "fre"),
        )
        val before = server.shows(initialUrl, 0L, 95)
        assertEquals(listOf(1L), before.map { it.file })

        server.add(listOf(CastSubtitleEntry(lateUrl, "fre", "French Late")))
        val after = server.shows(lateUrl, 0L, 95)
        assertEquals(listOf(2L, 1L), after.map { it.file })
        assertTrue(after[0].active)
        assertFalse(after[1].active)

        client.newCall(Request.Builder().url(after[0].url).get().build()).execute().use { resp ->
            assertEquals(200, resp.code)
            assertTrue(resp.body!!.string().contains("Served /late.srt"))
        }

        server.stop()
        assertTrue(server.shows(lateUrl, 0L, 95).isEmpty())
    }
}
