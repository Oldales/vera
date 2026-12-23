package com.notdxbi.dxbi.tv

import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.drawable.Icon
import android.os.Build
import android.util.Rational
import android.widget.FrameLayout
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import com.notdxbi.dxbi.tv.phone.net.VeraNet
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import com.notdxbi.dxbi.tv.playback.CallAudioFocus
import com.notdxbi.dxbi.tv.playback.VeraPlayback
import com.notdxbi.dxbi.tv.playback.VeraSkipGaps

/**
 * The phone app's part of [PlayerActivity]: controls laid out like a streaming app's and worked by
 * touch, gestures, a small window when leaving the app, lock screen and headphone controls, carrying
 * on in another app, and downloads played from the phone.
 */
@UnstableApi
class PhonePlayer(private val host: PlayerHost, private val stream: JSONObject) : PlayerHooks {

    private val activity get() = host.activity
    // Vera: Stremio's own skip intro and credits, for the parts the episode has no times for (VeraSkipGaps.kt)
    private val veraSkipGaps = VeraSkipGaps(host.activity, stream) { com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.stremio }
    private val skipScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var skipJob: Job? = null
    private var exo: ExoPlayer? = null
    private var callFocus: CallAudioFocus? = null
    private var gestures: PlayerGestures? = null
    private var session: MediaSession? = null
    private var listening = false
    // Vera: the stream handed to a Chromecast from the player (see started)
    private var castHandOff = false
    private var castListener: com.google.android.gms.cast.framework.SessionManagerListener<com.google.android.gms.cast.framework.CastSession>? = null

    private fun handOff() {
        val exo = exo ?: return
        if (castHandOff || veraSavedId != null || offlineId != null) return // (Vera: a download stays on the phone)
        // (the sound it plays now, surer than what the file's name says; with several in the file, the TV may start another)
        val heard = exo.audioFormat
        val several = exo.currentTracks.groups.count { it.type == androidx.media3.common.C.TRACK_TYPE_AUDIO } > 1
        val sound = com.notdxbi.dxbi.tv.playback.CastSound.ofMime(heard?.sampleMimeType).takeIf { !several || com.notdxbi.dxbi.tv.playback.CastSound.risky(it) }.orEmpty()
        Cast.takeOver(
            activity,
            // (a file's own id for the track, whatever the player put before it)
            JSONObject(stream.toString()).put("veraSoundTrack", heard?.id.orEmpty().substringAfterLast(':'))
                .apply { if (sound.isNotEmpty() || several) put("veraSound", sound) },
            exo.currentPosition,
            selectedSubtitle = host.activeExternalSubtitle(),
            positionProvider = { this.exo?.currentPosition ?: -1L },
        ) {
            if (castHandOff || activity.isFinishing || activity.isDestroyed) return@takeOver
            castHandOff = true
            this.exo?.pause()
            host.finishWith()
        }
    }

    /** A download playing from the phone (its id), rather than a stream the page handed over */
    private val offlineId = stream.optString("offline").ifEmpty { null }

    // Vera: a finished download the page handed over (VeraSaved.kt): read from the phone, its time going to the
    // page as any stream's does; its own place and watched mark are kept too
    // Vera (REV 88): a stream from the internet's connection, buffers and log (VeraPlayback.kt)
    private val veraPlayback by lazy { VeraPlayback(host, stream, saved = veraSavedId != null) }

    private val veraSavedId = if (offlineId != null) null else stream.optString("url").takeIf { it.isNotEmpty() }?.let { u -> Downloads.items.value.firstOrNull { it.done && it.stream.optString("url") == u }?.id }

    // Carrying on in another app (VLC, mpv…) from where this one is: where it got to is where this
    // video's progress stands
    override var elsewhere = false
        private set
    private val otherApp = ExternalPlayer.launcher(activity) { r ->
        elsewhere = false
        if (r.positionMs > 0) host.finishWith(ended = r.ended, positionMs = r.positionMs, durationMs = r.durationMs) else host.finishWith()
    }

    override val isLocal: Boolean get() = offlineId != null || veraSavedId != null

    override fun dataSource(online: DataSource.Factory): DataSource.Factory =
        if (offlineId != null || veraSavedId != null) Downloads.playback(activity) else veraPlayback.dataSource(online)

    override fun controls(exo: ExoPlayer, sound: SoundMode, zoom: PictureZoom, accent: Int, hasNext: Boolean, showClock: Boolean): Controls =
        PhoneControls(
            activity, host.playerView, exo, sound, zoom, host::shiftSubtitles, accent,
            stream = stream,
            hasNext = hasNext,
            showClock = showClock,
            // (Vera: casting from the player, for a stream a TV can reach)
            canCast = offlineId == null && veraSavedId == null && !stream.optBoolean("torrent") && stream.optString("url").isNotEmpty() && Cast.context(activity) != null,
            seek = host::seek,
            flash = host::flash,
            leaveParty = host::leaveParty,
            leave = { go -> host.finishWith(next = go) },
            onLock = { gestures?.lock() },
            onUnlock = { gestures?.unlock() },
            onExternal = ::playElsewhere,
            onPlay = { callFocus?.play() },
            onAttachLateSubtitle = { picked, all -> host.attachLateSubtitlesAndSelect(picked.lang, picked.label, picked.url, all) },
            onUserSubtitleAction = host::userSubtitleAction,
        )

    override fun started(exo: ExoPlayer, controls: Controls) {
        this.exo = exo
        callFocus = CallAudioFocus(activity, exo)
        // Vera: what this profile last watched on this phone, behind Edit profile
        com.notdxbi.dxbi.tv.phone.ui.settings.VeraLastArt.played(activity, stream)
        veraSkipGaps.start()
        veraPlayback.started(exo)
        val videoId = stream.optString("videoId")
        if (videoId.isNotEmpty()) {
            val skipClient = VeraNet.get(activity).skip
            val playbackId = stream.optString("playbackId")
            val metaId = stream.optString("veraTitle").ifEmpty { videoId.substringBefore(':') }
            val metaType = stream.optString("metaType").ifEmpty {
                skipClient.parseTypeFromRoute(stream.optString("hash")) ?: if (videoId.contains(':')) "series" else "movie"
            }
            skipJob?.cancel()
            skipJob = skipScope.launch {
                try {
                    skipClient.fetchSegments(metaType, metaId, videoId) { list ->
                        if (list.isNotEmpty()) {
                            PlaybackBus.dispatchControl(
                                JSONObject()
                                    .put("cmd", "skips")
                                    .put("playbackId", playbackId)
                                    .put("list", JSONArray(list))
                                    .toString(),
                            )
                        }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                }
            }
        }
        // headphone buttons, Bluetooth and the small window's controls reach the player
        // (an id of its own: Up Next opens the next player before this one is gone, and two sessions
        // with one id crash the app)
        session = MediaSession.Builder(activity, exo).setId("dxbi-player-${System.identityHashCode(this)}").build()
        // Vera: a Chromecast chosen with the player's Cast button: the stream carries on there from this
        // second, and this player closes without reporting (the cast reports from then on)
        Cast.context(activity)?.sessionManager?.let { manager ->
            val listener = object : com.google.android.gms.cast.framework.SessionManagerListener<com.google.android.gms.cast.framework.CastSession> {
                override fun onSessionStarted(s: com.google.android.gms.cast.framework.CastSession, id: String) = handOff()
                override fun onSessionStarting(s: com.google.android.gms.cast.framework.CastSession) {}
                override fun onSessionStartFailed(s: com.google.android.gms.cast.framework.CastSession, error: Int) {}
                override fun onSessionEnding(s: com.google.android.gms.cast.framework.CastSession) {}
                override fun onSessionEnded(s: com.google.android.gms.cast.framework.CastSession, error: Int) {}
                override fun onSessionResuming(s: com.google.android.gms.cast.framework.CastSession, id: String) {}
                override fun onSessionResumed(s: com.google.android.gms.cast.framework.CastSession, wasSuspended: Boolean) {}
                override fun onSessionResumeFailed(s: com.google.android.gms.cast.framework.CastSession, error: Int) {}
                override fun onSessionSuspended(s: com.google.android.gms.cast.framework.CastSession, reason: Int) {}
            }
            manager.addSessionManagerListener(listener, com.google.android.gms.cast.framework.CastSession::class.java)
            castListener = listener
        }
        // taps, double taps, slides and pinches (the remote still works the same everywhere)
        val touch = PlayerGestures(activity, host.playerView, exo, controls, (controls as PhoneControls).speed, host::seek, host::flash).also { gestures = it }
        touch.onLockedTap = { controls.showUnlock() }
        host.playerView.setOnTouchListener(touch)
        // messages (±10 s, brightness, speed…) small at the top, off the picture's middle
        val flash = host.seekFlash
        val density = activity.resources.displayMetrics.density
        flash.layoutParams = (flash.layoutParams as FrameLayout.LayoutParams).apply { topMargin = (22 * density).toInt() }
        flash.textSize = 14f
        (6 * density).toInt().let { v -> flash.setPadding(v * 2, v, v * 2, v) }
        ContextCompat.registerReceiver(activity, pipButtons, IntentFilter(ACTION_PIP), ContextCompat.RECEIVER_NOT_EXPORTED)
        listening = true
        changed()
    }

    override fun subtitleId(source: String, index: Int) = "$source:$index"

    override fun http(builder: okhttp3.OkHttpClient.Builder) = veraPlayback.http(builder)
    override fun player(builder: ExoPlayer.Builder, sources: androidx.media3.exoplayer.source.DefaultMediaSourceFactory) = veraPlayback.player(builder, sources)
    override fun failed(error: androidx.media3.common.PlaybackException, close: (androidx.media3.common.PlaybackException) -> Unit): Boolean {
        val waits = veraPlayback.failed(error, close)
        // (a link that no longer plays may come from a kept answer: the next look at the streams asks again)
        if (!waits) com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.clear()
        return waits
    }
    override fun failureStats() = veraPlayback.withFailure()
    override fun bandwidthFailed() = veraPlayback.gaveUpOnBandwidth()
    override fun closing(positionMs: Long, durationMs: Long) = veraPlayback.closing(positionMs, durationMs)
    override fun reloading() { if (offlineId == null && veraSavedId == null) veraPlayback.reloading() }
    override val waiting get() = veraPlayback.waiting

    private fun playElsewhere() {
        if (Phone.isKidsViewer(activity)) return
        val exo = exo ?: return
        if (offlineId != null || veraSavedId != null) return host.flash("Downloads play here only", 1500)
        val chooser = ExternalPlayer.chooser(stream, exo.currentPosition) ?: return
        exo.pause()
        try {
            otherApp.launch(chooser)
            elsewhere = true
        } catch (_: Exception) {
            ExternalPlayer.noApp(activity)
        }
    }

    // A download wasn't handed over by the page: its place is kept here instead
    override fun keep(positionMs: Long, durationMs: Long, ended: Boolean, creditsAt: Double, closing: Boolean, atZero: Boolean): Boolean {
        if (castHandOff) return true // (Vera: the cast reports now)
        // (Vera: closed in the credits is watched, as the page counts it)
        val finished = ended || veraClosedInCredits(positionMs, durationMs, creditsAt)
        if (offlineId == null) {
            veraSavedId?.let { Downloads.leftAt(it, positionMs, durationMs, finished, closing) }
            return false
        }
        val id = offlineId
        // (Vera: told to the page once it's ready, VeraSaved.kt)
        com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.leftAlone(activity, id, stream, positionMs, durationMs, ended, creditsAt, atZero)
        Downloads.leftAt(id, positionMs, durationMs, finished, closing)
        return true
    }

    // -----------------------------------------------------------------------------------------------
    // Leaving the app while a video plays keeps it playing in a small window

    private val pipButtons = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.getStringExtra("do")) {
                "play" -> callFocus?.play()
                "pause" -> exo?.pause()
                "back" -> exo?.seekBack()
                "forward" -> exo?.seekForward()
            }
        }
    }

    @RequiresApi(Build.VERSION_CODES.O)
    private fun pipAction(icon: Int, title: String, what: String, code: Int): RemoteAction {
        val intent = PendingIntent.getBroadcast(activity, code, Intent(ACTION_PIP).setPackage(activity.packageName).putExtra("do", what), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return RemoteAction(Icon.createWithResource(activity, icon), title, title, intent)
    }

    private fun pipParams(): PictureInPictureParams? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
        val exo = exo ?: return null
        val size = exo.videoSize
        // (Android only takes shapes between 2.39:1 and 1:2.39)
        val ratio = if (size.width > 0 && size.height > 0) Rational(size.width, size.height) else Rational(16, 9)
        val shape = when {
            ratio.toFloat() > 2.39f -> Rational(239, 100)
            ratio.toFloat() < 1 / 2.39f -> Rational(100, 239)
            else -> ratio
        }
        val playing = exo.isPlaying
        val builder = PictureInPictureParams.Builder()
            .setAspectRatio(shape)
            .setActions(listOf(
                pipAction(R.drawable.ic_rewind, "Back 10 seconds", "back", 1),
                if (playing) pipAction(R.drawable.ic_pause, "Pause", "pause", 2) else pipAction(R.drawable.ic_play, "Play", "play", 2),
                pipAction(R.drawable.ic_forward, "Forward 10 seconds", "forward", 3),
            ))
        // Android 12 and later go into the small window by themselves, smoothly
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) builder.setAutoEnterEnabled(playing).setSeamlessResizeEnabled(true)
        return builder.build()
    }

    // the small window takes the video's shape, and its play button follows the player
    override fun changed() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        pipParams()?.let { runCatching { activity.setPictureInPictureParams(it) } }
    }

    override fun leaving() {
        // (before Android 12 the app asks for the small window itself)
        if (Build.VERSION.SDK_INT in Build.VERSION_CODES.O until Build.VERSION_CODES.S && exo?.isPlaying == true) {
            pipParams()?.let { runCatching { activity.enterPictureInPictureMode(it) } }
        }
    }

    override fun release() {
        veraPlayback.release()
        callFocus?.release()
        callFocus = null
        veraSkipGaps.stop()
        skipJob?.cancel()
        skipJob = null
        skipScope.cancel()
        castListener?.let { l -> Cast.context(activity)?.sessionManager?.removeSessionManagerListener(l, com.google.android.gms.cast.framework.CastSession::class.java) }
        castListener = null
        gestures?.release()
        if (listening) runCatching { activity.unregisterReceiver(pipButtons) }
        listening = false
        session?.release()
        session = null
    }

    private companion object {
        const val ACTION_PIP = "com.notdxbi.dxbi.tv.PIP"
    }
}
