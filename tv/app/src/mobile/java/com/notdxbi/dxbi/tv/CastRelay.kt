package com.notdxbi.dxbi.tv

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.annotation.OptIn
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.CastFfmpegDecoder
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.playback.CastAacEncoder
import com.notdxbi.dxbi.tv.playback.CastFmp4
import com.notdxbi.dxbi.tv.playback.CastRelayFile
import com.notdxbi.dxbi.tv.playback.CastRelayPlan
import com.notdxbi.dxbi.tv.playback.CastRelayQueue
import com.notdxbi.dxbi.tv.playback.CastRelayStream
import com.notdxbi.dxbi.tv.playback.CastSound
import fi.iki.elonen.NanoHTTPD
import java.io.IOException
import java.io.InputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * A cast whose sound the TV may not play (Dolby, DTS): the TV gets the video from this phone, its picture as it is and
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
) {
    private val stream = CastRelayStream(plan, file, decoder, { CastAacEncoder(rate) }, rate, laterUs, picture.nals)
    private val secret = ByteArray(16).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it) }
    private val server = Server(address)
    private val turn = ReentrantLock()
    private val queue = CastRelayQueue()
    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null
    @Volatile private var stopped = false

    /** The kind of the last thing that went wrong with a part the TV wanted, for the problem log */
    @Volatile var failed: String? = null
        private set

    /** The TV asked for the video */
    @Volatile var asked = false
        private set

    val url: String

    init {
        server.start(NanoHTTPD.SOCKET_READ_TIMEOUT, true)
        url = "http://${address.hostAddress}:${server.listeningPort}/$secret/${CastRelayPlan.MASTER}"
    }

    /** Keeps the phone sending while it's put away */
    fun keepOn(context: Context) {
        val app = context.applicationContext
        wake = (app.getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "vera:cast")
            .apply { setReferenceCounted(false); acquire(TimeUnit.HOURS.toMillis(8)) }
        @Suppress("DEPRECATION")
        wifi = (app.getSystemService(Context.WIFI_SERVICE) as? WifiManager)?.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "vera:cast")
            ?.apply { setReferenceCounted(false); acquire() }
        CastRelayService.start(app)
    }

    fun stop() {
        if (stopped) return
        stopped = true
        queue.close()
        file.close()
        wake?.let {
            it.release()
            runCatching { wifi?.release() }
            CastRelayService.stop()
        }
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
                    Log.w(TAG, "part $part", e)
                    // (a skip cuts off the part before it: nothing wrong with that)
                    if (!stopped && queue.wants(ask)) failed = e.javaClass.name.let { if (it.startsWith("java")) it.substringAfterLast('.') else "IOException" }
                    throw if (e is IOException) e else IOException(e)
                }
            }
            if (made == null) queue.done(ask)
            return made
        }
    }

    private inner class Server(address: Inet4Address) : NanoHTTPD(address.hostAddress, 0) {
        override fun serve(session: IHTTPSession): Response {
            val name = session.uri.removePrefix("/$secret/").takeIf { it != session.uri }
            val answer = when {
                name == null -> plain(Response.Status.FORBIDDEN)
                session.method == Method.OPTIONS || session.method == Method.HEAD -> plain(Response.Status.OK)
                session.method != Method.GET -> plain(Response.Status.METHOD_NOT_ALLOWED)
                name == CastRelayPlan.MASTER -> text(CastRelayPlan.master("${picture.codecs},${CastFmp4.AAC}", picture.width, picture.height, bitrate()))
                name == CastRelayPlan.LIST -> text(plan.playlist())
                name == CastRelayPlan.INIT -> CastFmp4.init(picture, rate, CastAacEncoder.BITRATE)
                    .let { newFixedLengthResponse(Response.Status.OK, MP4, it.inputStream(), it.size.toLong()) }
                else -> name.removeSuffix(CastRelayPlan.PART).toIntOrNull()?.takeIf { it in 0 until plan.parts }?.let(::part) ?: plain(Response.Status.NOT_FOUND)
            }
            if (name != null) asked = true
            answer.addHeader("Access-Control-Allow-Origin", "*")
            answer.addHeader("Access-Control-Allow-Headers", "*")
            answer.addHeader("Access-Control-Allow-Private-Network", "true")
            answer.addHeader("Cache-Control", "no-store")
            return answer
        }

        /** (a part that fails half-way must be seen to: closing says so, where a kept connection would leave the TV waiting) */
        private fun part(n: Int): Response = newChunkedResponse(Response.Status.OK, MP4, Part(n)).apply { closeConnection(true) }
        private fun text(body: String) = newFixedLengthResponse(Response.Status.OK, "application/vnd.apple.mpegurl", body)
        private fun plain(status: Response.Status) = newFixedLengthResponse(status, MIME_PLAINTEXT, "")
        private fun bitrate() = if (file.bytes > 0) file.bytes * 8_000_000 / plan.durationUs else 8_000_000L
    }

    /** What looking into a file gave: how to serve it, or (null) why it's cast as it is: the sound the TV would play */
    class Found(val relay: CastRelay?, val sound: String, val container: String?)

    /** Looks into the file a cast is about to play. [run] takes a while; [cancel] ends it, and [relay][Found.relay] is then null. */
    class Look(private val url: String, private val playing: String?, private val languages: List<String>, private val tv: Inet4Address?, agent: String) {
        private val file = CastRelayFile(
            VeraHttp.streamClientBuilder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build(), url, agent,
        )

        /** Found, or given up: whichever is first */
        private val settled = AtomicBoolean()

        fun cancel() { if (settled.compareAndSet(false, true)) file.close() }

        fun run(): Found {
            var sound = ""
            var container: String? = null
            try {
                if (!file.open()) return Found(null, sound, container).also { file.close(); file.release() }
                container = file.container
                val tracks = file.sounds.map { t ->
                    val f = t.format!!
                    t to CastRelayPlan.Companion.Track(f.id, f.language, f.label, f.selectionFlags and C.SELECTION_FLAG_DEFAULT != 0, CastSound.ofMime(f.sampleMimeType))
                }
                val heard = CastRelayPlan.heard(tracks.map { it.second }, playing, languages)
                val tvs = CastRelayPlan.tvs(tracks.map { it.second })
                sound = tvs?.kind.orEmpty()
                if (CastRelayPlan.convert(heard, tvs)) serve(tracks.first { it.second === heard }.first)?.let {
                    if (settled.compareAndSet(false, true)) return Found(it, sound, container)
                    it.stop()
                }
            } catch (e: Exception) {
                Log.w(TAG, "not converted", e)
            }
            file.close()
            file.release()
            return Found(null, sound, container)
        }

        private fun serve(sound: CastRelayFile.Track): CastRelay? {
            val picture = file.pictures.firstOrNull() ?: return null
            val shows = picture.format!!
            val sounds = sound.format!!
            if (shows.drmInitData != null || sounds.drmInitData != null || !CastFfmpegDecoder.plays(sounds.sampleMimeType)) return null
            val repacked = CastFmp4.picture(shows.sampleMimeType, shows.codecs, shows.initializationData, shows.width, shows.height, shows.pixelWidthHeightRatio) ?: return null
            val plan = CastRelayPlan.of(file.keyframes(picture), file.durationUs, file.bytes) ?: return null
            val address = CastRelayPlan.address(addresses(), tv) ?: return null
            file.use(picture, sound)
            val rate = sounds.sampleRate.takeIf(CastFmp4::playsAt) ?: (sounds.sampleRate / 2).takeIf(CastFmp4::playsAt) ?: (sounds.sampleRate / 4).takeIf(CastFmp4::playsAt) ?: 48_000
            // (as many pictures as can come before one shown earlier, at 24 a second when the file doesn't say)
            val each = shows.frameRate.takeIf { it > 1f } ?: 24f
            val later = (shows.maxNumReorderSamples.takeIf { it >= 0 } ?: 4) * 1_000_000L / each
            val decoder = CastFfmpegDecoder(sounds)
            return try {
                CastRelay(file, plan, repacked, decoder, rate, later.toLong(), address)
            } catch (e: Exception) {
                decoder.release()
                throw e
            }
        }

        private fun addresses(): List<Pair<Inet4Address, Int>> = NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback && !it.isPointToPoint }
            // (when the TV's own isn't known: mobile data can have a home-like address too)
            .sortedBy { i -> WIFI.none(i.name::startsWith) }
            .flatMap { i -> i.interfaceAddresses.mapNotNull { a -> (a.address as? Inet4Address)?.let { it to a.networkPrefixLength.toInt() } } }
    }

    private companion object {
        const val TAG = "VeraCast"
        const val MP4 = "video/mp4"
        val WIFI = listOf("wlan", "swlan", "eth", "ap")
        /** Sent at once, so the TV sees its answer has begun while the phone gets the rest */
        val START: ByteArray = CastFmp4.start()
    }
}

/** Android stops an app that isn't on screen: this says the phone is busy with the cast, in a notification */
class CastRelayService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        shown = this
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel(CHANNEL, "Casting", NotificationManager.IMPORTANCE_LOW))
        }
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val note = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher_monochrome)
            .setContentTitle("Casting through this phone")
            .setContentText("Changing the sound to one your TV can play")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
        runCatching { ServiceCompat.startForeground(this, NOTE, note, if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0) }
        if (wanted == 0) stopSelf()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (shown === this) shown = null
        super.onDestroy()
    }

    /** Main thread only */
    companion object {
        private const val CHANNEL = "cast"
        private const val NOTE = 4107
        /** Casts going through this phone: a new one starts before the one before it is stopped */
        private var wanted = 0
        private var shown: CastRelayService? = null

        fun start(context: Context) {
            if (wanted++ > 0 && shown != null) return
            // (Android can refuse one started from the background: the cast then lasts as long as Android leaves the app be)
            runCatching { ContextCompat.startForegroundService(context, Intent(context, CastRelayService::class.java)) }
        }

        /** (one still on its way stops itself once it's there: Android closes an app that stops it before that) */
        fun stop() {
            if (--wanted == 0) shown?.stopSelf()
        }
    }
}
