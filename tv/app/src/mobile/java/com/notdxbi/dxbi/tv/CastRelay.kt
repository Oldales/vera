package com.notdxbi.dxbi.tv

import android.content.Context
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.CastFfmpegDecoder
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.playback.CastAacEncoder
import com.notdxbi.dxbi.tv.playback.CastFmp4
import com.notdxbi.dxbi.tv.playback.CastRelayFile
import com.notdxbi.dxbi.tv.playback.VeraDolbyVision
import com.notdxbi.dxbi.tv.playback.VeraMediaGuard
import com.notdxbi.dxbi.tv.playback.CastRelayPlan
import com.notdxbi.dxbi.tv.playback.CastRelayQueue
import com.notdxbi.dxbi.tv.playback.CastRelayStream
import com.notdxbi.dxbi.tv.playback.CastSound
import com.notdxbi.dxbi.tv.playback.CastThrough
import com.notdxbi.dxbi.tv.playback.PlayerTrackController
import fi.iki.elonen.NanoHTTPD
import java.io.IOException
import java.io.InputStream
import java.net.Inet4Address
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * A cast whose sound the TV may not play (Dolby, DTS, AAC of more than two channels): the TV gets the video from this phone, its picture as it is and
 * its sound as AAC, in parts (HLS). It's only for the TV: its address on the Wi-Fi has a secret in it, and it's gone
 * once the cast ends.
 */
@OptIn(UnstableApi::class)
class CastRelay private constructor(
    private val file: CastRelayFile,
    private val plan: CastRelayPlan,
    private val picture: CastFmp4.Picture,
    private val decoder: CastFfmpegDecoder,
    private val rate: Int,
    laterUs: Long,
    address: Inet4Address,
    override val sound: String,
) : CastThrough {
    private val stream = CastRelayStream(plan, file, decoder, { CastAacEncoder(rate) }, rate, laterUs, picture.nals)
    private val server = Server(address)
    private val turn = ReentrantLock()
    private val queue = CastRelayQueue()
    private var awake: CastKeepAwake? = null
    @Volatile private var stopped = false

    @Volatile override var failed: String? = null
        private set

    private val asks = AtomicInteger()
    override val asked get() = asks.get()

    override val url: String

    init {
        server.start(NanoHTTPD.SOCKET_READ_TIMEOUT, true)
        url = server.url(CastRelayPlan.MASTER)
    }

    /** Keeps the phone sending while it's put away */
    fun keepOn(context: Context) {
        if (awake == null) awake = CastKeepAwake.acquire(context)
    }

    override fun stop() {
        if (stopped) return
        stopped = true
        queue.close()
        file.close()
        awake?.release()
        awake = null
        Thread({
            runCatching { server.stop() }
            turn.withLock { stream.release(); decoder.release(); file.release() }
        }, "vera-cast-stop").start()
    }

    /** A part on its way to the TV */
    private inner class Part(private val part: Int) : InputStream() {
        // (a link that is slow to answer isn't waited for: the TV gives up on a skip that takes too long)
        private val ask = queue.ask(part, file::hurry)
        private var piece = START
        private var at = 0
        private var began = false

        override fun read(): Int = ByteArray(1).let { if (read(it, 0, 1) < 0) -1 else it[0].toInt() and 0xff }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            while (at == piece.size) {
                piece = next() ?: return -1
                at = 0
            }
            val count = minOf(length, piece.size - at)
            piece.copyInto(buffer, offset, at, at + count)
            at += count
            return count
        }

        override fun close() { queue.done(ask) }

        private fun next(): ByteArray? {
            if (!queue.turn(ask)) throw IOException("the TV asked for something else")
            val made = turn.withLock {
                // (asked again: it can have been given up while the one before it was still being read)
                if (stopped || !queue.turn(ask)) throw IOException("the TV asked for something else")
                try {
                    if (!began) { file.again(); stream.begin(part); began = true }
                    stream.piece()
                } catch (e: Exception) {
                    Log.w(TAG, "part $part: ${e.javaClass.simpleName}")
                    // (a skip cuts off the part before it: nothing wrong with that)
                    if (!stopped && queue.wants(ask)) failed = e.javaClass.name.let { if (it.startsWith("java")) it.substringAfterLast('.') else "IOException" }
                    throw if (e is IOException) e else IOException(e)
                }
            }
            if (made == null) queue.done(ask)
            return made
        }
    }

    private inner class Server(address: Inet4Address) : CastLanServer(address) {
        override fun onAuthorized(path: String, session: IHTTPSession) { if (path == CastRelayPlan.MASTER) asks.incrementAndGet() }

        override fun handle(path: String, session: IHTTPSession): Response = when {
            session.method == Method.HEAD -> plain(Response.Status.OK)
            path == CastRelayPlan.MASTER -> text(CastRelayPlan.master("${picture.codecs},${CastFmp4.AAC}", picture.width, picture.height, bitrate()))
            path == CastRelayPlan.LIST -> text(plan.playlist())
            path == CastRelayPlan.INIT -> CastFmp4.init(picture, rate, CastAacEncoder.BITRATE)
                .let { newFixedLengthResponse(Response.Status.OK, MP4, it.inputStream(), it.size.toLong()) }
            else -> path.removeSuffix(CastRelayPlan.PART).toIntOrNull()?.takeIf { it in 0 until plan.parts }?.let(::part) ?: plain(Response.Status.NOT_FOUND)
        }

        /** (a part that fails half-way must be seen to: closing says so, where a kept connection would leave the TV waiting) */
        private fun part(n: Int): Response = newChunkedResponse(Response.Status.OK, MP4, Part(n)).apply { closeConnection(true) }
        private fun text(body: String) = newFixedLengthResponse(Response.Status.OK, "application/vnd.apple.mpegurl", body)
        private fun bitrate() = if (file.bytes > 0) file.bytes * 8_000_000 / plan.durationUs else 8_000_000L
    }

    /**
     * What looking into a file gave: how to serve it, or (null) why it's cast as it is: the sound the TV would play.
     * [servable] is false once it's known that the phone can't serve it. [tracks]: all its sounds. [late]: it was cancelled first,
     * so what wasn't found may still be there. [onlyThroughPhone]: the TV may not be able to show the picture as the file has it.
     */
    class Found(
        val relay: CastRelay?, val sound: String, val container: String?, val servable: Boolean, private val tracks: List<CastRelayPlan.Companion.Track> = emptyList(),
        val late: Boolean = false, val blocked: Boolean = false, val onlyThroughPhone: Boolean = false,
    ) {
        /** What the viewer can choose from: only this phone can send another sound than the TV's own */
        val sounds get() = if (servable) CastRelayPlan.sounds(tracks) else emptyList()
        /** The one the TV plays when it gets the file itself */
        val tvs get() = CastRelayPlan.tvs(tracks, container)?.id
    }

    /** Whether the phone is to send what it looks into: when the TV may not play its sound or would play another, always, or never (it only tells what's in it) */
    enum class Serve { IF_NEEDED, ALWAYS, NEVER }

    /** Looks into the file a cast is about to play. [run] takes a while; [cancel] ends it, and [relay][Found.relay] is then null. */
    class Look(
        private val url: String, private val playing: String?, private val languages: List<String>, private val tv: Inet4Address?, agent: String,
        guard: VeraMediaGuard,
        private val serve: Serve = Serve.IF_NEEDED,
        /** Whether the TV gets a Profile 7 video as the file has it: no when the phone's player had to show its plain picture ([VeraDolbyVision]) */
        private val showsDv7: (Format) -> Boolean = { true },
    ) {
        private val file = fileOf(url, agent, guard)

        /** Found, or given up: whichever is first */
        private val settled = AtomicBoolean()

        fun cancel() { if (settled.compareAndSet(false, true)) file.close() }

        fun run(): Found {
            var sound = ""
            var container: String? = null
            var servable = true
            var blocked = false
            var only = false
            var all = emptyList<CastRelayPlan.Companion.Track>()
            try {
                if (!file.open()) return Found(null, sound, container, servable = false, late = settled.get()).also { file.close(); file.release() }
                container = file.container
                val tracks = soundsOf(file)
                all = tracks.map { it.second }
                val heard = CastRelayPlan.heard(tracks.map { it.second }, playing, languages)
                val tvs = CastRelayPlan.tvs(tracks.map { it.second }, container)
                sound = tvs?.kind.orEmpty()
                only = file.pictures.firstOrNull()?.let { VeraDolbyVision.isPlainPicture(VeraDolbyVision.orPlain(it.format!!, showsDv7)) } == true
                if (serve == Serve.ALWAYS || serve == Serve.IF_NEEDED && (only || CastRelayPlan.convert(heard, tvs))) {
                    servable = false
                    // (a file without any sound isn't one of these)
                    if (heard != null) serve(tracks.first { it.second === heard }.first, heard.id)?.let {
                        if (settled.compareAndSet(false, true)) return Found(it, sound, container, servable = true, all, onlyThroughPhone = only)
                        it.stop()
                    }
                }
            } catch (e: Exception) {
                servable = false
                blocked = e is VeraMediaGuard.Blocked
                Log.w(TAG, "not converted: ${e.javaClass.simpleName}")
            }
            file.close()
            file.release()
            return Found(null, sound, container, servable, all, late = settled.get(), blocked = blocked, onlyThroughPhone = only)
        }

        private fun serve(sound: CastRelayFile.Track, id: String): CastRelay? {
            val picture = file.pictures.firstOrNull() ?: return null
            val shows = picture.format!!
            val sounds = sound.format!!
            if (shows.drmInitData != null || sounds.drmInitData != null || !CastFfmpegDecoder.plays(sounds.sampleMimeType)) return null
            val repacked = CastFmp4.picture(shows.sampleMimeType, shows.codecs, shows.initializationData, shows.width, shows.height, shows.pixelWidthHeightRatio) ?: return null
            val plan = CastRelayPlan.of(file.keyframes(picture), file.durationUs, file.bytes) ?: return null
            val address = CastLanServer.lanAddress(tv) ?: return null
            file.use(picture, sound)
            val rate = sounds.sampleRate.takeIf(CastFmp4::playsAt) ?: (sounds.sampleRate / 2).takeIf(CastFmp4::playsAt) ?: (sounds.sampleRate / 4).takeIf(CastFmp4::playsAt) ?: 48_000
            // (as many pictures as can come before one shown earlier, at 24 a second when the file doesn't say)
            val each = shows.frameRate.takeIf { it > 1f } ?: 24f
            val later = (shows.maxNumReorderSamples.takeIf { it >= 0 } ?: 4) * 1_000_000L / each
            val decoder = CastFfmpegDecoder(sounds)
            return try {
                CastRelay(file, plan, repacked, decoder, rate, later.toLong(), address, id)
            } catch (e: Exception) {
                decoder.release()
                throw e
            }
        }
    }

    companion object {
        private const val TAG = "VeraCast"
        private const val MP4 = "video/mp4"
        /** Sent at once, so the TV sees its answer has begun while the phone gets the rest */
        private val START: ByteArray = CastFmp4.start()

        fun fileOf(url: String, agent: String, guard: VeraMediaGuard) = CastRelayFile(
            VeraHttp.streamClientBuilder().addNetworkInterceptor(guard)
                .connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build(), url, agent,
        )

        /** The sounds of a [file] that was opened, as Vera names them */
        fun soundsOf(file: CastRelayFile): List<Pair<CastRelayFile.Track, CastRelayPlan.Companion.Track>> = file.sounds.map { t ->
            val f = t.format!!
            t to CastRelayPlan.Companion.Track(
                f.id ?: "#${t.id}", f.language, f.label, f.selectionFlags and C.SELECTION_FLAG_DEFAULT != 0,
                CastSound.ofTrack(f.sampleMimeType, f.channelCount), PlayerTrackController.audioDetail(f.channelCount, f.sampleMimeType),
            )
        }
    }
}
