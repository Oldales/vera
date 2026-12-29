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
import android.os.Handler
import android.os.Looper
import android.util.Rational
import android.widget.FrameLayout
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import com.notdxbi.dxbi.tv.playback.BorrowLimits
import com.notdxbi.dxbi.tv.playback.BorrowSubtitleIndex
import com.notdxbi.dxbi.tv.playback.BorrowSubtitlePlayer
import com.notdxbi.dxbi.tv.playback.BorrowSubtitleRules
import com.notdxbi.dxbi.tv.playback.BorrowSyncCheck
import com.notdxbi.dxbi.tv.playback.BorrowTrack
import com.notdxbi.dxbi.tv.playback.BorrowedAudio
import com.notdxbi.dxbi.tv.playback.BorrowedSubtitles
import com.notdxbi.dxbi.tv.playback.CallAudioFocus
import com.notdxbi.dxbi.tv.playback.CastMediaSpec
import com.notdxbi.dxbi.tv.playback.CastWithPicture
import com.notdxbi.dxbi.tv.playback.PlaybackHealthEngine
import com.notdxbi.dxbi.tv.playback.PreparedSwitchOffer
import com.notdxbi.dxbi.tv.playback.SubtitleSync
import com.notdxbi.dxbi.tv.playback.VeraDolbyVision
import com.notdxbi.dxbi.tv.playback.VeraFileFacts
import com.notdxbi.dxbi.tv.playback.VeraOwnText
import com.notdxbi.dxbi.tv.playback.VeraPlayback
import com.notdxbi.dxbi.tv.playback.VeraPlayerPrefs
import com.notdxbi.dxbi.tv.playback.VeraQualityChoice
import com.notdxbi.dxbi.tv.playback.VeraSkipTimes
import com.notdxbi.dxbi.tv.playback.VeraSlowStart
import com.notdxbi.dxbi.tv.playback.VeraStandbySlots

/**
 * The phone app's part of [PlayerActivity]: controls laid out like a streaming app's and worked by
 * touch, gestures, a small window when leaving the app, lock screen and headphone controls, carrying
 * on in another app, and downloads played from the phone.
 */
@UnstableApi
class PhonePlayer(private val host: PlayerHost, private val stream: JSONObject) : PlayerHooks {

    private val activity get() = host.activity
    // Vera: the times to skip that come after the player opened (VeraSkipTimes.kt)
    private val veraSkipTimes = VeraSkipTimes(host.activity, stream, onOsHash = ::onOsHash, tell = PlaybackBus::dispatchControl)
    private val factsGen = VeraFileFacts.captureGeneration()
    private var factsSaved: String? = null
    private var factsListener: Player.Listener? = null
    private val prefs = VeraPlayerPrefs(activity, stream.optString("viewer"), stream.optString("veraTitle").ifEmpty { stream.optString("metaId") })
    // Vera: subtitles that sync themselves
    private val sync = SubtitleSync(
        activity, host, prefs,
        stream.optLong("veraHandoffSubtitleDelayMs").takeIf { stream.has("veraHandoffSubtitleDelayMs") },
    )
    override val listener get() = sync
    private var exo: ExoPlayer? = null
    private var callFocus: CallAudioFocus? = null
    private var gestures: PlayerGestures? = null
    private var session: MediaSession? = null
    private var listening = false
    // Vera: the stream handed to a Chromecast from the player (see started)
    private var castHandOff = false
    /** Cast isn't there yet: calls off hearing about it */
    private var stopCastWait: (() -> Unit)? = null
    private var stopCastListener: (() -> Unit)? = null
    /** Cast's start waits until the first picture shows: calls it off */
    private var stopCastStart: (() -> Unit)? = null

    private fun handOff() {
        val exo = exo ?: return
        if (castHandOff || veraSavedId != null || offlineId != null) return // (Vera: a download stays on the phone)
        // (the sound it plays now, surer than what the file's name says; with several in the file, the TV may start another)
        // (the TV plays the video's own, not one borrowed from another copy)
        val heard = borrowed.ownFormat(exo.audioFormat)
        val several = exo.currentTracks.groups.count {
            it.type == androidx.media3.common.C.TRACK_TYPE_AUDIO &&
                it.mediaTrackGroup.id != BorrowTrack.ID &&
                !VeraStandbySlots.isBorrowSlot(it.mediaTrackGroup.id)
        } > 1
        val sound = com.notdxbi.dxbi.tv.playback.CastSound.ofTrack(heard?.sampleMimeType, heard?.channelCount ?: 0).takeIf { !several || com.notdxbi.dxbi.tv.playback.CastSound.risky(it) }.orEmpty()
        // (this phone shows the plain picture of Dolby Vision's Profile 7, which the TV wouldn't get from the link)
        val plain = exo.currentTracks.groups.any { g -> (0 until g.length).any { VeraDolbyVision.isPlainPicture(g.getTrackFormat(it)) } }
        Cast.takeOver(
            activity,
            // (a file's own id for the track, whatever the player put before it)
            JSONObject(host.streamNow(stream).toString()).put("veraSoundTrack", heard?.id.orEmpty().substringAfterLast(':'))
                .put(Cast.ONLY_THROUGH_PHONE, plain)
                .apply {
                    if (sound.isNotEmpty() || several) put("veraSound", sound)
                    // (cast before the player has read the file: its name alone doesn't tell enough, so the file is looked into)
                    else if (exo.currentTracks.isEmpty && optString("veraSound") == com.notdxbi.dxbi.tv.playback.CastSound.PLAIN) put("veraSound", "")
                },
            exo.currentPosition,
            selectedSubtitle = host.activeExternalSubtitle(),
            subtitleDelayMs = host.shiftSubtitles(0),
            subtitleTiming = sync.timing,
            subtitleHeld = sync.says == com.notdxbi.dxbi.tv.playback.SyncSays.HELD,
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
    private val veraPlayback by lazy {
        VeraPlayback(host, stream, saved = veraSavedId != null, prepareSwitch = ::prepareSwitchOffer)
    }

    private suspend fun prepareSwitchOffer(ask: PlaybackHealthEngine.Effect.PrepareSwitch): Pair<PreparedSwitchOffer?, Int> {
        val app = VeraSaved.stremio ?: return null to 0
        val what = JSONObject().put("videoId", stream.optString("videoId")).put("hash", stream.optString("hash"))
        val how = JSONObject()
            .put("reason", ask.reason.key)
            .put("measuredMbps", ask.measuredMbps)
            .put("percent", VeraSlowStart.headroomPercent(ask.network))
            .put("playbackProbesUsed", ask.playbackProbesUsed)
            .put("tried", stream.optJSONArray("veraTried") ?: JSONArray())
        val kind = if (ask.reason.source) "source" else "lighter"
        val who = stream.optString("viewer")
        val answer = (if (who.isEmpty()) app.veraCall("phone.veraPrepareSwitch", what, kind, how)
            else app.veraCallForViewer(who, "phone.veraPrepareSwitch", what, kind, how)) as? JSONObject ?: return null to 0
        val probes = answer.optInt("probesUsed")
        val picked = answer.optJSONObject("picked") ?: return null to probes
        val choice = VeraQualityChoice(picked.getString("link"), picked.optString("label"), picked.optInt("res"), picked.optDouble("mbps", 0.0), current = false)
        return PreparedSwitchOffer(choice, picked.optBoolean("lightestFallback"), picked.optBoolean("sameRes")) to probes
    }

    private val veraSavedId = if (offlineId != null) null else stream.optString("url").takeIf { it.isNotEmpty() }?.let { u -> Downloads.items.value.firstOrNull { it.done && it.stream.optString("url") == u }?.id }

    // Vera: languages the video doesn't have, from another copy
    override val borrowed: BorrowedAudio by lazy {
        BorrowedAudio(
            host, stream, prefs, sync,
            possible = offlineId == null && veraSavedId == null && veraPlayback.streaming,
            onWait = veraPlayback::reloading,
            lineBps = veraPlayback::lineBps,
            filmBps = veraPlayback::filmBps,
            onSubtitles = { copy, index, link -> (index as? BorrowSubtitleIndex)?.let { borrowedSubs.remember(copy, it, link.size, link.ledUrl, link.lastDispositions) } },
            onWorking = ::subtitlesWait,
            limits = BorrowLimits(behindBytes = BorrowTrack.behindBudgetBytes(activity.getSystemService(android.app.ActivityManager::class.java)?.isLowRamDevice == true)),
            makeCheck = { BorrowSyncCheck(activity, adult = !VeraFileFacts.mayRecord(stream)) { film?.sound } },
        )
    }
    /** The video's own files, whose sound the borrowed one is compared with */
    private var film: VeraOwnText? = null
    // Vera: and the text subtitles in one
    private val borrowedSubs: BorrowedSubtitles by lazy {
        BorrowedSubtitles(
            possible = offlineId == null && veraSavedId == null && veraPlayback.streaming, MainScope(),
            BorrowSubtitlePlayer(host, stream, length = { exo?.duration?.takeIf { it > 0 } ?: 0 }, sync = { sync.possible && sync.on }),
        )
    }
    /** The film and the borrowed sound load first */
    private fun subtitlesWait() = borrowedSubs.busy(exo?.playbackState == Player.STATE_BUFFERING || borrowed.working)
    private val waits = object : Player.Listener {
        override fun onPlaybackStateChanged(state: Int) = subtitlesWait()
    }

    // Vera: small pictures over the seek bar, from a small copy
    private val seekPreviews by lazy {
        com.notdxbi.dxbi.tv.playback.SeekPreviewController(
            activity = activity,
            stream = stream,
            isStreaming = veraPlayback.streaming,
            isLocal = isLocal,
            borrowBusy = { borrowed.busy || borrowedSubs.getting != null },
        )
    }

    // Carrying on in another app (VLC, mpv…) from where this one is: where it got to is where this
    // video's progress stands
    override var elsewhere = false
        private set
    /** It went there: what was heard last is the file's own sound */
    private var wentElsewhere = false
    override val heard: String? get() = if (wentElsewhere) null else borrowed.heard
    private val otherApp = ExternalPlayer.launcher(activity) { r ->
        elsewhere = false
        if (r.positionMs > 0) host.finishWith(ended = r.ended, positionMs = r.positionMs, durationMs = r.durationMs) else host.finishWith()
    }

    override val isLocal: Boolean get() = offlineId != null || veraSavedId != null

    override fun dataSource(online: DataSource.Factory): DataSource.Factory =
        if (offlineId != null || veraSavedId != null) Downloads.playback(activity, stream) else veraPlayback.dataSource(online)

    override fun controls(exo: ExoPlayer, sound: SoundMode, zoom: PictureZoom, accent: Int, hasNext: Boolean, showClock: Boolean): Controls =
        PhoneControls(
            activity, host.playerView, exo, sound, zoom, sync, borrowed, host::subtitleTextSize, accent,
            stream = stream,
            hasNext = hasNext,
            showClock = showClock,
            // (Vera: casting from the player, for a stream a TV can reach)
            canCast = (!isLocal && CastMediaSpec.refusalReason(stream) == null).let { can -> { can && Cast.ready } },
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
            standbyFormat = host::standbyFormat,
            borrowedSubs = borrowedSubs,
            seekPreviews = seekPreviews,
        )

    override fun started(exo: ExoPlayer, controls: Controls) {
        this.exo = exo
        callFocus = CallAudioFocus(activity, exo)
        // Vera: what this profile last watched on this phone, behind Edit profile
        com.notdxbi.dxbi.tv.phone.ui.settings.VeraLastArt.played(activity, stream)
        veraSkipTimes.start()
        veraPlayback.controls = controls
        veraPlayback.started(exo)
        sync.start(exo)
        borrowed.start(exo)
        exo.addListener(waits)
        subtitlesWait()
        if (!isLocal && VeraFileFacts.mayRecord(stream)) {
            val fl = object : Player.Listener {
                override fun onPlaybackStateChanged(state: Int) {
                    if (state == Player.STATE_READY && factsSaved == null) recordPlayingFacts(exo)
                }

                // (the 18+ check said no to a later address of it)
                override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                    if (generateSequence<Throwable>(error) { it.cause }.take(10).none { it is com.notdxbi.dxbi.tv.playback.VeraMediaGuard.Blocked }) return
                    factsSaved?.let { VeraFileFacts.removeAsync(activity, it) }
                }
            }
            factsListener = fl
            exo.addListener(fl)
        }
        seekPreviews.start(exo)
        // headphone buttons, Bluetooth and the small window's controls reach the player
        // (an id of its own: Up Next opens the next player before this one is gone, and two sessions
        // with one id crash the app)
        session = MediaSession.Builder(activity, exo).setId("dxbi-player-${System.identityHashCode(this)}").build()
        // Vera: a Chromecast chosen with the player's Cast button: the stream carries on there from this
        // second, and this player closes without reporting (the cast reports from then on)
        // (Cast's first start takes 0.15 to 0.25 s: [prepared] has it sent once the first picture shows, and the video doesn't wait)
        if (!isLocal) stopCastWait = Cast.whenReady(activity) { cast ->
            val manager = cast.sessionManager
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
            stopCastListener = { manager.removeSessionManagerListener(listener, com.google.android.gms.cast.framework.CastSession::class.java) }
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

    override fun prepared() {
        if (isLocal) return
        val exo = exo ?: return
        val main = Handler(Looper.getMainLooper())
        val cast = CastWithPicture({ late, ms -> main.postDelayed(late, ms) }, main::removeCallbacks) { Cast.start(activity) }
        val listener = object : Player.Listener {
            override fun onRenderedFirstFrame() = cast.picture()
        }
        exo.addListener(listener)
        stopCastStart = {
            cast.close()
            exo.removeListener(listener)
        }
    }

    override fun subtitleId(source: String, index: Int) = "$source:$index"

    override fun http(builder: okhttp3.OkHttpClient.Builder) = veraPlayback.http(builder)
    override fun player(builder: ExoPlayer.Builder, sources: androidx.media3.exoplayer.source.DefaultMediaSourceFactory) = veraPlayback.player(builder, sources)
    override fun sources(own: androidx.media3.exoplayer.source.MediaSource.Factory): androidx.media3.exoplayer.source.MediaSource.Factory {
        film = own as? VeraOwnText
        return borrowed.sources(own)
    }
    override fun standbyFormat(id: String) = borrowed.slotFormat(id)
    override fun isBorrowedSubtitle(url: String): Boolean = BorrowSubtitleRules.isBorrowedUrl(url)
    override fun isBorrowedSubtitleLoaded(url: String): Boolean = borrowedSubs.isLoaded(url)
    override fun readBorrowedSubtitle(url: String, signStage: com.notdxbi.dxbi.tv.playback.VeraSignStage?, signLines: com.notdxbi.dxbi.tv.playback.VeraSignLines) =
        borrowedSubs.read(url, signStage, signLines)
    override fun borrowedSubtitlePicked(url: String?) = borrowedSubs.picked(url)
    override fun borrowedSubtitleFailed(url: String) = url in borrowedSubs.failed
    override val soundShift get() = borrowed.shift
    override fun failed(error: androidx.media3.common.PlaybackException, close: (androidx.media3.common.PlaybackException) -> Unit): Boolean {
        if (borrowed.failed(error)) return true
        val waits = veraPlayback.failed(error, close)
        // (a link that no longer plays may come from a kept answer: the next look at the streams asks again)
        if (!waits) com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.clear()
        return waits
    }
    override fun failureStats() = veraPlayback.withFailure()
    override fun bandwidthFailed() = veraPlayback.gaveUpOnBandwidth()
    override fun closing(positionMs: Long, durationMs: Long) {
        borrowedSubs.release()
        veraPlayback.closing(positionMs, durationMs)
    }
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
            wentElsewhere = true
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
                "back" -> host.seek(-1)
                "forward" -> host.seek(+1)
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

    override fun onActivityStart(exo: ExoPlayer) = seekPreviews.onActivityStart()
    override fun onActivityStop() = seekPreviews.onActivityStop()

    override fun leaving() {
        // (before Android 12 the app asks for the small window itself)
        if (Build.VERSION.SDK_INT in Build.VERSION_CODES.O until Build.VERSION_CODES.S && exo?.isPlaying == true) {
            pipParams()?.let { runCatching { activity.enterPictureInPictureMode(it) } }
        }
    }

    private fun onOsHash(osHash: String, sizeBytes: Long) {
        if (factsSaved != null || isLocal || !VeraFileFacts.mayRecord(stream)) return
        val exoNow = exo ?: return
        val id = VeraFileFacts.idForOsHash(osHash, sizeBytes) ?: return
        activity.runOnUiThread {
            if (factsSaved == null && this.exo === exoNow) savePlayingFacts(exoNow, id, sizeBytes)
        }
    }

    private fun recordPlayingFacts(exo: ExoPlayer) {
        val sz = veraPlayback.fileSizeBytes()
        val id = VeraFileFacts.idForTorrent(stream.optString("infoHash"), stream.optInt("fileIdx", -1), sz) ?: return
        savePlayingFacts(exo, id, sz)
    }

    private fun savePlayingFacts(exo: ExoPlayer, canonicalId: String, sizeBytes: Long) {
        if (sizeBytes <= 0L || !VeraFileFacts.mayRecord(stream)) return
        val durMs = exo.duration.takeIf { it != androidx.media3.common.C.TIME_UNSET && it > 0L } ?: 0L
        if (durMs <= 0L) return
        val audioFormats = exo.currentTracks.groups
            .filter {
                it.type == androidx.media3.common.C.TRACK_TYPE_AUDIO &&
                    it.mediaTrackGroup.id != BorrowTrack.ID &&
                    !VeraStandbySlots.isBorrowSlot(it.mediaTrackGroup.id)
            }
            .flatMap { g -> (0 until g.length).map(g::getTrackFormat) }
        val dv = VeraFileFacts.dvProfileOf(exo.videoFormat?.codecs)
        val fact = VeraFileFacts.Fact(
            durationMs = durMs,
            audio = VeraFileFacts.audioSummaryOf(audioFormats),
            dvProfile = dv,
            sizeBytes = sizeBytes,
            rangeMode = VeraFileFacts.RANGE_UNKNOWN,
            dayEpochSec = VeraFileFacts.dayRoundSec(),
        )
        factsSaved = canonicalId
        VeraFileFacts.putAsync(activity, stream, canonicalId, fact, factsGen)
    }

    override fun release() {
        veraPlayback.release()
        factsListener?.let { exo?.removeListener(it) }
        factsListener = null
        sync.release()
        borrowedSubs.release()
        exo?.removeListener(waits)
        borrowed.release()
        seekPreviews.release()
        callFocus?.release()
        callFocus = null
        veraSkipTimes.stop()
        stopCastStart?.invoke()
        stopCastStart = null
        stopCastWait?.invoke()
        stopCastWait = null
        stopCastListener?.invoke()
        stopCastListener = null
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
