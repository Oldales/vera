package com.notdxbi.dxbi.tv

import android.util.Log
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.playback.CastCopies
import com.notdxbi.dxbi.tv.playback.CastCue
import com.notdxbi.dxbi.tv.playback.CastMade
import com.notdxbi.dxbi.tv.playback.CastSubtitleConverter
import com.notdxbi.dxbi.tv.playback.CastSubtitleEntry
import com.notdxbi.dxbi.tv.playback.CastSubtitleRegistry
import com.notdxbi.dxbi.tv.playback.CastSubtitleResult
import com.notdxbi.dxbi.tv.playback.CastSubtitleSource
import com.notdxbi.dxbi.tv.playback.CastTiming
import com.notdxbi.dxbi.tv.playback.CastTrack
import com.notdxbi.dxbi.tv.playback.CastVtt
import fi.iki.elonen.NanoHTTPD
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InterruptedIOException
import java.net.Inet4Address
import java.net.SocketTimeoutException
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Reasons a cast subtitle track could not be fetched or converted for the TV. */
enum class CastSubtitleError {
    FETCH_FAILED,
    TIMEOUT,
    TOO_LARGE,
    HTTP_ERROR,
    NO_CUES,
    UNKNOWN_FORMAT;

    /** The file is here, and there is nothing in it to show. An SRT with `.` in its times is one, or with coordinates after them (Media3's limit). */
    val unreadable get() = this == NO_CUES || this == UNKNOWN_FORMAT
}

/**
 * Local-LAN HTTP server that fetches external subtitles on the phone (including loopback links),
 * converts them once via [CastSubtitleConverter] into cached [CastCue]s, and serves WebVTT to the TV
 * at `http://<lan-ip>:<port>/<secret>/<trackId>.vtt?offset=<ms>&speed=<file's by the video's>&line=<percent>`.
 *
 * Shares secret generation, CORS/Private-Network headers and Wi-Fi/LAN address selection with [CastRelay] via
 * [CastLanServer]. It keeps nothing awake: the TV has every listed subtitle seconds after a load.
 */
class CastSubtitleServer internal constructor(
    address: Inet4Address,
    private val registry: CastSubtitleRegistry,
    @Volatile override var directLink: Boolean = true,
    private val http: OkHttpClient = defaultHttpClient(FETCH_TIMEOUT_MS),
    private val maxBytes: Long = MAX_SUBTITLE_BYTES,
    private val onRequest: ((trackId: Long) -> Unit)? = null,
    private val onError: ((trackId: Long, error: CastSubtitleError) -> Unit)? = null,
    private val parseSubtitle: (bytes: ByteArray, mimeHint: String?, urlHint: String?, language: String?) -> CastSubtitleResult =
        CastSubtitleConverter::parse,
    private val log: (String) -> Unit = { Log.w(TAG, it) },
    private val againMs: Long = AGAIN_MS,
) : CastSubtitleSource {

    private sealed interface LoadOutcome {
        data class Ready(val cues: List<CastCue>) : LoadOutcome
        /** [atNs]: when. One that may go better the next time ([transient]) is tried again a moment later, but not for every copy of it. */
        data class Failed(val error: CastSubtitleError, val transient: Boolean, val atNs: Long = System.nanoTime()) : LoadOutcome
    }

    private class HttpStatus(
        private val code: Int,
        private val reason: String,
    ) : NanoHTTPD.Response.IStatus {
        override fun getRequestStatus(): Int = code
        override fun getDescription(): String = "$code $reason"
    }

    private val server = Server(address)
    private val cache = ConcurrentHashMap<Long, CompletableFuture<LoadOutcome>>()
    private val inFlightCalls = Collections.synchronizedSet(HashSet<Call>())
    private val stopped = AtomicBoolean(false)
    override val fromPhone get() = true

    val listeningPort: Int get() = server.listeningPort
    val secret: String get() = server.secret

    init {
        server.start(NanoHTTPD.SOCKET_READ_TIMEOUT, true)
    }

    /** One it has already keeps its id */
    override fun add(more: List<CastSubtitleEntry>) = registry.registerAll(more)

    /** The file that shows comes with all its copies ([CastCopies]), the others once each */
    override fun tracks(made: CastMade): List<CastTrack> {
        if (stopped.get()) return emptyList()
        val line = made.linePercent?.coerceIn(MIN_LINE_PERCENT, MAX_LINE_PERCENT)
        val others = CastTiming(laterMs = made.othersLaterMs)
        val files = registry.select(activeUrl = made.file, directLink = directLink, urlFor = { id -> trackUrl(id, others, line) })
        return files.flatMap { file ->
            if (!file.active) listOf(file.copy(id = CastCopies.id(file.id), file = file.id, timing = others))
            else CastCopies.STEPS.mapIndexed { i, step ->
                val timing = made.timing.later(step)
                file.copy(
                    id = CastCopies.id(file.id, i), url = trackUrl(file.id, timing, line), name = CastCopies.name(file.name, step),
                    active = i == 0, file = file.id, timing = timing,
                )
            }
        }
    }

    override fun read(file: String): List<CastCue>? {
        val id = registry.idOf(file) ?: return null
        val entry = registry.entryFor(id) ?: return null
        return (loadTrack(id, entry) as? LoadOutcome.Ready)?.cues
    }

    override fun forget(failed: String) {
        val id = registry.idOf(failed) ?: return
        cache.computeIfPresent(id) { _, answer -> answer.takeUnless { it.getNow(null) is LoadOutcome.Failed } }
    }

    override fun stop() {
        if (!stopped.compareAndSet(false, true)) return
        val calls = synchronized(inFlightCalls) { inFlightCalls.toList().also { inFlightCalls.clear() } }
        cache.clear()
        Thread({
            calls.forEach(Call::cancel)
            server.stop()
        }, "vera-cast-subtitles-stop").start()
    }

    private fun trackUrl(id: Long, timing: CastTiming, linePercent: Int?): String = buildString {
        append(server.url("$id.vtt?offset="))
        append(timing.laterMs)
        if (timing.speed != 1.0) append("&speed=").append(timing.speed)
        if (linePercent != null) append("&line=").append(linePercent)
    }

    /** That it can't be had is known already: for good, or since a moment ago */
    private fun failedJustNow(id: Long): LoadOutcome.Failed? = (cache[id]?.getNow(null) as? LoadOutcome.Failed)?.takeUnless(::isOver)

    private fun isOver(failed: LoadOutcome.Failed) = failed.transient && System.nanoTime() - failed.atNs >= againMs * 1_000_000

    private fun loadTrack(id: Long, entry: CastSubtitleEntry): LoadOutcome {
        cache.computeIfPresent(id) { _, answer -> answer.takeUnless { (it.getNow(null) as? LoadOutcome.Failed)?.let(::isOver) == true } }
        val created = CompletableFuture<LoadOutcome>()
        val existing = cache.putIfAbsent(id, created)
        if (existing != null) {
            return runCatching { existing.get() }
                .getOrElse { LoadOutcome.Failed(CastSubtitleError.FETCH_FAILED, transient = true) }
        }
        var outcome: LoadOutcome = LoadOutcome.Failed(CastSubtitleError.FETCH_FAILED, transient = true)
        try {
            outcome = fetchAndConvert(entry)
        } catch (e: Exception) {
            // (the kind only: the message can hold the link)
            log("subtitles not read: ${e.javaClass.simpleName}")
        } finally {
            created.complete(outcome)
        }
        return outcome
    }

    private fun fetchAndConvert(entry: CastSubtitleEntry): LoadOutcome {
        if (stopped.get()) return LoadOutcome.Failed(CastSubtitleError.FETCH_FAILED, transient = true)
        val request = try {
            Request.Builder().url(entry.url).get().build()
        } catch (_: IllegalArgumentException) {
            return LoadOutcome.Failed(CastSubtitleError.FETCH_FAILED, transient = false)
        }

        val call = http.newCall(request)
        inFlightCalls.add(call)
        val bytes: ByteArray
        val contentType: String?
        try {
            call.execute().use { response ->
                if (!response.isSuccessful) {
                    return LoadOutcome.Failed(
                        CastSubtitleError.HTTP_ERROR,
                        transient = response.code >= 500 || response.code == 429,
                    )
                }
                contentType = response.header("Content-Type")
                val body = response.body ?: return LoadOutcome.Failed(CastSubtitleError.NO_CUES, transient = false)
                val declared = body.contentLength()
                if (declared > maxBytes) {
                    return LoadOutcome.Failed(CastSubtitleError.TOO_LARGE, transient = false)
                }
                bytes = readBounded(body.byteStream(), maxBytes)
                    ?: return LoadOutcome.Failed(CastSubtitleError.TOO_LARGE, transient = false)
            }
        } catch (_: SocketTimeoutException) {
            return LoadOutcome.Failed(CastSubtitleError.TIMEOUT, transient = true)
        } catch (_: InterruptedIOException) {
            return LoadOutcome.Failed(
                if (stopped.get()) CastSubtitleError.FETCH_FAILED else CastSubtitleError.TIMEOUT,
                transient = true,
            )
        } catch (_: Exception) {
            return LoadOutcome.Failed(CastSubtitleError.FETCH_FAILED, transient = true)
        } finally {
            inFlightCalls.remove(call)
        }

        return when (val parsed = parseSubtitle(bytes, contentType, entry.url, entry.lang)) {
            is CastSubtitleResult.Parsed -> LoadOutcome.Ready(parsed.cues)
            is CastSubtitleResult.NoCues -> LoadOutcome.Failed(CastSubtitleError.NO_CUES, transient = false)
            is CastSubtitleResult.UnknownFormat -> LoadOutcome.Failed(CastSubtitleError.UNKNOWN_FORMAT, transient = false)
        }
    }

    private inner class Server(address: Inet4Address) : CastLanServer(address) {
        override fun handle(path: String, session: IHTTPSession): Response {
            val idStr = path.removeSuffix(".vtt").takeIf { it != path && it.isNotEmpty() && it.all(Char::isDigit) }
                ?: return plain(Response.Status.NOT_FOUND)
            val trackId = idStr.toLongOrNull() ?: return plain(Response.Status.NOT_FOUND)
            val entry = registry.entryFor(trackId) ?: return plain(Response.Status.NOT_FOUND)

            if (session.method == Method.HEAD) {
                return newFixedLengthResponse(Response.Status.OK, VTT_MIME, null, 0L)
            }

            // (a TV asks for every copy of a file: one that can't be had is told of as failed once more, not as asked for again)
            if (failedJustNow(trackId) == null) onRequest?.invoke(trackId)
            val offsetMs = session.parameters["offset"]?.firstOrNull()?.toLongOrNull() ?: 0L
            val speed = session.parameters["speed"]?.firstOrNull()?.toDoubleOrNull()?.takeIf { it in 0.5..2.0 } ?: 1.0
            val lineParam = session.parameters["line"]?.firstOrNull()?.toIntOrNull()
            val verticalOffset = lineParam?.let { 100 - it.coerceIn(MIN_LINE_PERCENT, MAX_LINE_PERCENT) }

            return when (val outcome = loadTrack(trackId, entry)) {
                is LoadOutcome.Ready -> {
                    val vttBytes = CastVtt.render(outcome.cues, offsetMs = offsetMs, verticalOffsetPercent = verticalOffset, speed = speed)
                        .toByteArray(Charsets.UTF_8)
                    newFixedLengthResponse(Response.Status.OK, VTT_MIME, vttBytes.inputStream(), vttBytes.size.toLong())
                }
                is LoadOutcome.Failed -> {
                    onError?.invoke(trackId, outcome.error)
                    plain(statusFor(outcome.error))
                }
            }
        }
    }

    companion object {
        private const val TAG = "VeraCast"
        /** An ASS file with its signs and karaoke can be several MB */
        const val MAX_SUBTITLE_BYTES: Long = 10L * 1024L * 1024L
        const val FETCH_TIMEOUT_MS: Long = 10_000L
        /** A TV asks for all copies of a file at once, a few at a time */
        private const val AGAIN_MS = 3_000L
        const val VTT_MIME: String = "text/vtt; charset=utf-8"

        private val MIN_LINE_PERCENT = 100 - CastVtt.MAX_VERTICAL_OFFSET_PERCENT
        private val MAX_LINE_PERCENT = 100 - CastVtt.MIN_VERTICAL_OFFSET_PERCENT

        private val STATUS_UNPROCESSABLE = HttpStatus(422, "Unprocessable Entity")
        private val STATUS_BAD_GATEWAY = HttpStatus(502, "Bad Gateway")
        private val STATUS_GATEWAY_TIMEOUT = HttpStatus(504, "Gateway Timeout")

        /**
         * Starts a subtitle server on the phone's Wi-Fi/LAN address for [tv], or returns `null` if no
         * usable LAN IPv4 address exists (never binds to loopback, VPN or Tailscale).
         */
        fun start(
            preferredLanguages: List<String> = emptyList(),
            initialSubtitles: Iterable<CastSubtitleEntry> = emptyList(),
            tv: Inet4Address? = null,
            directLink: Boolean = true,
            onRequest: ((trackId: Long) -> Unit)? = null,
            onError: ((trackId: Long, error: CastSubtitleError) -> Unit)? = null,
        ): CastSubtitleServer? {
            val registry = CastSubtitleRegistry(preferredLanguages).apply { registerAll(initialSubtitles) }
            return try {
                val address = CastLanServer.lanAddress(tv) ?: return null
                CastSubtitleServer(
                    address = address,
                    registry = registry,
                    directLink = directLink,
                    onRequest = onRequest,
                    onError = onError,
                )
            } catch (e: IOException) {
                Log.w(TAG, "no subtitles from the phone: ${e.javaClass.simpleName}")
                null
            }
        }

        internal fun defaultHttpClient(timeoutMs: Long): OkHttpClient =
            VeraHttp.newBuilder()
                .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .followRedirects(true)
                .followSslRedirects(true)
                .build()

        internal fun readBounded(stream: java.io.InputStream, maxBytes: Long): ByteArray? {
            val out = ByteArrayOutputStream(minOf(maxBytes, 16_384L).toInt())
            val buf = ByteArray(8_192)
            var total = 0L
            while (true) {
                val n = stream.read(buf)
                if (n < 0) break
                total += n
                if (total > maxBytes) return null
                out.write(buf, 0, n)
            }
            return out.toByteArray()
        }

        private fun statusFor(error: CastSubtitleError): NanoHTTPD.Response.IStatus = when (error) {
            CastSubtitleError.TOO_LARGE -> NanoHTTPD.Response.Status.PAYLOAD_TOO_LARGE
            CastSubtitleError.UNKNOWN_FORMAT -> NanoHTTPD.Response.Status.UNSUPPORTED_MEDIA_TYPE
            CastSubtitleError.NO_CUES -> STATUS_UNPROCESSABLE
            CastSubtitleError.TIMEOUT -> STATUS_GATEWAY_TIMEOUT
            CastSubtitleError.HTTP_ERROR, CastSubtitleError.FETCH_FAILED -> STATUS_BAD_GATEWAY
        }
    }
}
