package com.notdxbi.dxbi.tv

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.mediarouter.app.MediaRouteChooserDialog
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.CastStatusCodes
import com.google.android.gms.cast.HlsSegmentFormat
import com.google.android.gms.cast.HlsVideoSegmentFormat
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.MediaStatus
import com.google.android.gms.cast.MediaTrack
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.CastState
import com.google.android.gms.cast.framework.CastStateListener
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.SessionProvider
import com.google.android.gms.cast.framework.media.CastMediaOptions
import com.google.android.gms.cast.framework.media.NotificationOptions
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import com.google.android.gms.cast.framework.media.widget.ExpandedControllerActivity
import com.google.android.gms.common.images.WebImage
import java.lang.ref.WeakReference
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import org.json.JSONObject
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.playback.CastLoad
import com.notdxbi.dxbi.tv.playback.CastMediaSpec
import com.notdxbi.dxbi.tv.playback.CastRelayPlan
import com.notdxbi.dxbi.tv.playback.CastSound
import com.notdxbi.dxbi.tv.playback.CastStart
import com.notdxbi.dxbi.tv.playback.VeraPlayerPrefs

/**
 * Phones: a stream played on a Chromecast or Google TV instead, through Google's own receiver, with
 * Google's casting controls. Its position goes back to Stremio as it plays, like the built-in player's.
 * Only direct and debrid streams: a torrent playing on the phone can't be reached by the TV.
 */
object Cast {

    private data class Chooser(val activity: MainActivity, val playbackId: String, val cast: CastContext, val dialog: MediaRouteChooserDialog)
    private var chooser: Chooser? = null
    private var lastMs = 0L
    private var durationMs = 0L
    private var casting = false
    // Vera: the cast device was seen playing this load (the page keeps a stream as played only with a
    // picture shown, as the app's own player reports it)
    private var veraPlayed = false
    /**
     * Answers that mean a load was called off, not refused (2101: LOAD_CANCELLED, which the SDK names no constant for).
     * Any other, a timeout too, means the device refused it or it was never sent: the SDK waits a day for an answer.
     */
    private val LOAD_CALLED_OFF = setOf(
        CastStatusCodes.CANCELED, 2101, CastStatusCodes.REPLACED, CastStatusCodes.DEVICE_CONNECTION_SUSPENDED,
    )
    // Vera: which load the casting state is (an older one's progress and close are ignored)
    private var veraLoad = 0
    // Vera: monotonically incremented per pending async probe so a cancelled probe never disturbs an active cast's veraLoad
    private var veraProbeSeq = 0
    private var sessionListener: SessionManagerListener<CastSession>? = null
    private val handler = Handler(Looper.getMainLooper())
    private var dismissRunnable: Runnable? = null
    private var progressRemote: RemoteMediaClient? = null
    private var progressListener: RemoteMediaClient.ProgressListener? = null
    private var mediaCallback: RemoteMediaClient.Callback? = null
    // Vera: the casting session's end (or suspension), heard while a load casts
    private var endListener: SessionManagerListener<CastSession>? = null
    private var endCast: CastContext? = null
    // Vera: the phone's part in the cast being played, when it changes the sound
    private var relay: CastRelay? = null
    private var look: CastRelay.Look? = null
    /** How long a file is looked into before it's cast as it is, and how long the TV has to ask the phone for it */
    private const val LOOK_MS = 15_000L
    private const val UNASKED_MS = 15_000L
    /** In the problem log: the video through the phone failed, and its own link was cast instead */
    private const val THROUGH_PHONE_FAILED = 2190

    private fun clearChooser() {
        dismissRunnable?.let(handler::removeCallbacks)
        dismissRunnable = null
        val current = chooser ?: return
        chooser = null
        clearSessionListener(current.cast)
        current.dialog.setOnDismissListener(null)
        current.dialog.dismiss()
    }

    private fun clearSessionListener(cast: CastContext) {
        val l = sessionListener ?: return
        sessionListener = null
        runCatching { cast.sessionManager.removeSessionManagerListener(l, CastSession::class.java) }
    }

    fun detach(activity: MainActivity) {
        val current = chooser?.takeIf { it.activity === activity } ?: return
        clearChooser()
        PlaybackBus.closed(0, 0, ended = false, error = null, playbackId = current.playbackId)
    }

    private fun clearProgressListener() {
        val r = progressRemote
        val l = progressListener
        val cb = mediaCallback
        progressRemote = null
        progressListener = null
        mediaCallback = null
        if (r != null && l != null) runCatching { r.removeProgressListener(l) }
        if (r != null && cb != null) runCatching { r.unregisterCallback(cb) }
    }

    private fun clearEndListener() {
        val l = endListener ?: return
        val cast = endCast
        endListener = null
        endCast = null
        runCatching { cast?.sessionManager?.removeSessionManagerListener(l, CastSession::class.java) }
    }

    // Vera: the first start takes 0.15 to 0.25 s, which the first title page used to wait for
    private val castStart = CastStart()

    /**
     * Cast is there, so [context], [connected] and [watch] answer at once. Compose follows it. Main thread only.
     * (Google's own notification and controls can have started it before any page asks.)
     */
    val ready get() = castStart.ready || CastContext.getSharedInstance() != null

    /**
     * Starts Cast, if nothing has yet, and [ready] says when it's there. Most of it runs in the background; Google does
     * the first part here, on the main thread (about 0.05 s), so a page calls this once it's drawn.
     */
    fun start(context: Context) {
        if (!castStart.wanted()) return
        try {
            CastContext.getSharedInstance(context.applicationContext, Dispatchers.IO.asExecutor())
                .addOnCompleteListener { if (it.isSuccessful) castStart.found() else castStart.failed() }
        } catch (_: Exception) {
            castStart.failed() // no Google Play services (Fire TV, some phones)
        }
    }

    /** Cast, waiting for its start if it isn't [ready]: for Play and the player, never while a screen is drawn */
    fun context(context: Context): CastContext? = try {
        @Suppress("DEPRECATION") CastContext.getSharedInstance(context).also { castStart.found() }
    } catch (_: Exception) {
        null // no Google Play services (Fire TV, some phones)
    }

    /** Whether a Chromecast is connected right now (Play then goes to it). Waits like [context]. */
    fun connected(context: Context): Boolean = context(context)?.sessionManager?.currentCastSession?.isConnected == true

    /** Tells [onChange] whether a Chromecast is connected as it comes and goes, until the answer is called */
    fun watch(context: Context, onChange: (Boolean) -> Unit): () -> Unit {
        val cast = context(context) ?: return {}
        val listener = CastStateListener { state -> onChange(state == CastState.CONNECTED) }
        cast.addCastStateListener(listener)
        return { cast.removeCastStateListener(listener) }
    }

    fun play(activity: MainActivity, json: String) {
        clearChooser()
        val stream = JSONObject(json)
        val playbackId = stream.optString("playbackId")
        val cast = context(activity) ?: return fail(activity, playbackId, "Casting needs Google Play services, which this device doesn't have")
        CastMediaSpec.refusalReason(stream)?.let { return fail(activity, playbackId, it) }
        // What the viewer last chose for this title in the phone's player (PhoneControls' key)
        val saved = VeraPlayerPrefs(activity, stream.optString("viewer"), stream.optString("veraTitle").ifEmpty { stream.optString("metaId") })
        val savedSubtitles = saved.subtitles
        val savedAudio = saved.audioLanguage
        val session = cast.sessionManager.currentCastSession
        if (session?.isConnected == true) {
            load(activity, session, stream, savedSubtitles = savedSubtitles, savedAudio = savedAudio)
            return
        }
        // Not connected yet: choose a device first, then it plays
        val selector = cast.mergedSelector ?: return fail(activity, playbackId, "No cast devices found")
        val dialog = MediaRouteChooserDialog(activity).apply { routeSelector = selector }
        val current = Chooser(activity, playbackId, cast, dialog)
        chooser = current
        val l = object : SessionManagerListener<CastSession> {
            private fun connected(session: CastSession) {
                if (chooser !== current) return
                clearChooser()
                if (PlaybackBus.ownsPlayback(playbackId)) load(activity, session, stream, savedSubtitles = savedSubtitles, savedAudio = savedAudio)
            }
            override fun onSessionStarted(session: CastSession, sessionId: String) = connected(session)
            override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) = connected(session)
            override fun onSessionStartFailed(session: CastSession, error: Int) {
                if (chooser !== current) return
                clearChooser()
                fail(activity, playbackId, "Couldn't connect to that device")
            }
            override fun onSessionStarting(session: CastSession) {}
            override fun onSessionEnding(session: CastSession) {}
            override fun onSessionEnded(session: CastSession, error: Int) {}
            override fun onSessionResuming(session: CastSession, sessionId: String) {}
            override fun onSessionResumeFailed(session: CastSession, error: Int) {}
            override fun onSessionSuspended(session: CastSession, reason: Int) {}
        }
        sessionListener = l
        cast.sessionManager.addSessionManagerListener(l, CastSession::class.java)
        dialog.setOnDismissListener {
            // Give Cast a chance to report a selected device before treating dismissal as Back.
            val task = Runnable {
                if (chooser === current && cast.sessionManager.currentCastSession?.isConnected != true) {
                    clearChooser()
                    PlaybackBus.closed(0, 0, ended = false, error = null, playbackId = playbackId)
                }
            }
            dismissRunnable = task
            handler.postDelayed(task, 1500)
        }
        if (runCatching { dialog.show() }.isFailure) {
            clearChooser()
            fail(activity, playbackId, "Couldn't open the Cast device chooser")
        }
    }

    /**
     * Vera: the phone's player hands its stream to the device just chosen, from [positionMs].
     * When [onHandedOff] is supplied, local playback stays open until the Cast load is actually sent
     * (including across an async extensionless probe), so a refused or aborted cast never kills local playback.
     */
    fun takeOver(
        context: Context,
        stream: JSONObject,
        positionMs: Long,
        selectedSubtitle: SelectedSubtitle? = null,
        positionProvider: (() -> Long)? = null,
        onHandedOff: (() -> Unit)? = null,
    ): Boolean {
        val session = context(context)?.sessionManager?.currentCastSession?.takeIf { it.isConnected } ?: return false
        CastMediaSpec.refusalReason(stream)?.let { reason ->
            Downloads.toast(context, reason, long = true)
            return false
        }
        load(
            context,
            session,
            JSONObject(stream.toString()).put("startMs", positionMs),
            selectedSubtitle = selectedSubtitle,
            hasExplicitSubtitleSelection = true,
            fromTakeOver = true,
            positionProvider = positionProvider,
            onSent = onHandedOff,
        )
        return true
    }

    private fun load(
        context: Context,
        session: CastSession,
        stream: JSONObject,
        selectedSubtitle: SelectedSubtitle? = null,
        hasExplicitSubtitleSelection: Boolean = false,
        savedSubtitles: String? = null,
        savedAudio: String? = null,
        fromTakeOver: Boolean = false,
        positionProvider: (() -> Long)? = null,
        onSent: (() -> Unit)? = null,
    ) {
        val playbackId = stream.optString("playbackId")
        fun refuse(message: String) {
            if (fromTakeOver) Downloads.toast(context, message, long = true)
            else fail(context, playbackId, message)
        }
        CastMediaSpec.refusalReason(stream)?.let { return refuse(it) }
        val remote = session.remoteMediaClient ?: return refuse("That device can't play videos")
        val initialSpec = CastMediaSpec.build(
            stream = stream,
            selectedSubtitle = selectedSubtitle,
            hasExplicitSubtitleSelection = hasExplicitSubtitleSelection,
            savedSubtitles = savedSubtitles,
        )
        val probeSeq = ++veraProbeSeq
        var told = stream.has("veraLooked") // (that it's starting)
        look?.cancel()
        look = null
        /** What was looked up for this cast is here (main thread): the device, unless this cast is over by now */
        fun still(): RemoteMediaClient? {
            if (probeSeq != veraProbeSeq) return null
            if (playbackId.isNotEmpty() && !PlaybackBus.ownsPlayback(playbackId)) return null
            if (!session.isConnected) { refuse("Disconnected from the Cast device"); return null }
            val now = session.remoteMediaClient
            if (now == null) refuse("That device can't play videos")
            else positionProvider?.invoke()?.takeIf { it >= 0L }?.let { stream.put("startMs", it) }
            return now
        }
        fun send(to: RemoteMediaClient, spec: CastMediaSpec, sound: String, relay: CastRelay? = null) {
            val risky = relay == null && CastSound.risky(sound)
            if (risky || !told) Downloads.toast(context, CastSound.starting(if (risky) sound else ""), long = risky)
            sendToRemote(context, to, stream, spec, relay)
            onSent?.invoke()
        }
        // Vera: a sound the TV may stay silent for is changed to AAC on its way through this phone (CastRelay.kt)
        val said = stream.optString("veraSound")
        val file = initialSpec.contentType?.startsWith("application/") != true // (HLS and DASH come in parts already)
        if (file && CastRelayPlan.look(said) && !stream.has("veraLooked")) {
            Downloads.toast(context, CastSound.starting(""))
            told = true
            @Suppress("DEPRECATION") val tv = session.castDevice?.ipAddress
            val look = CastRelay.Look(
                url = stream.optString("url"),
                playing = stream.optString("veraSoundTrack").ifEmpty { null },
                languages = listOfNotNull(savedAudio, stream.optString("audioLanguage"), stream.optString("audioLanguage2")).filter { it.isNotEmpty() },
                tv = tv,
                agent = "dxbi-tv/${BuildConfigVersion.name(context)}",
            )
            this.look = look
            val late = Runnable { look.cancel() }
            handler.postDelayed(late, LOOK_MS)
            Thread({
                val found = look.run()
                handler.post {
                    handler.removeCallbacks(late)
                    if (this.look === look) this.look = null // (it holds the file's whole index)
                    val to = still()
                    if (to == null) { found.relay?.stop(); return@post }
                    // (as it is, when it can't be changed or needn't be)
                    val direct = CastMediaSpec.build(
                        stream = stream,
                        selectedSubtitle = selectedSubtitle,
                        hasExplicitSubtitleSelection = hasExplicitSubtitleSelection,
                        savedSubtitles = savedSubtitles,
                        probedContentType = found.container,
                        probed = found.container != null,
                    )
                    val relay = found.relay
                    if (relay != null) send(to, direct, found.sound, relay)
                    else if (found.container != null) send(to, direct, found.sound)
                    else load(
                        context, session, JSONObject(stream.toString()).put("veraLooked", true), selectedSubtitle,
                        hasExplicitSubtitleSelection, savedSubtitles, savedAudio, fromTakeOver, positionProvider, onSent,
                    )
                }
            }, "vera-cast-look").start()
            return
        }
        if (CastMediaSpec.needsProbe(stream, initialSpec)) {
            val url = stream.optString("url")
            VeraHttp.probeStreamAsync(url, timeoutMs = 2500, allowLoopback = false) { res ->
                handler.post {
                    val currentRemote = still() ?: return@post
                    val probedSpec = CastMediaSpec.build(
                        stream = stream,
                        selectedSubtitle = selectedSubtitle,
                        hasExplicitSubtitleSelection = hasExplicitSubtitleSelection,
                        savedSubtitles = savedSubtitles,
                        probedContentType = res.type.ifEmpty { null },
                        probedHead = res.start,
                        probedResolvedUrl = res.resolvedUrl,
                        probed = true,
                    )
                    send(currentRemote, probedSpec, said)
                }
            }
            return
        }
        val readySpec = if (initialSpec.contentType == null) {
            CastMediaSpec.build(
                stream = stream,
                selectedSubtitle = selectedSubtitle,
                hasExplicitSubtitleSelection = hasExplicitSubtitleSelection,
                savedSubtitles = savedSubtitles,
                probed = true,
            )
        } else {
            initialSpec
        }
        send(remote, readySpec, said)
    }

    private fun sendToRemote(
        context: Context,
        remote: RemoteMediaClient,
        stream: JSONObject,
        spec: CastMediaSpec,
        // (Vera: the phone in between, changing the sound; [spec] is then what's sent if the TV can't play that)
        through: CastRelay? = null,
    ) {
        val playbackId = stream.optString("playbackId")
        val url = through?.url ?: spec.url
        val before = relay
        relay = through
        through?.keepOn(context)
        before?.stop()
        val metadata = MediaMetadata(MediaMetadata.MEDIA_TYPE_MOVIE).apply {
            putString(MediaMetadata.KEY_TITLE, stream.optString("title"))
            stream.optString("subtitle").takeIf { it.isNotEmpty() }?.let { putString(MediaMetadata.KEY_SUBTITLE, it) }
            stream.optString("background").takeIf { it.startsWith("http") }?.let { addImage(WebImage(Uri.parse(it))) }
        }
        val mediaTracks = spec.tracks.map { track ->
            MediaTrack.Builder(track.id, MediaTrack.TYPE_TEXT)
                .setSubtype(MediaTrack.SUBTYPE_SUBTITLES)
                .setContentId(track.url)
                .setContentType(track.contentType)
                .setName(track.name)
                .apply { track.language?.let { setLanguage(it) } }
                .build()
        }
        val info = MediaInfo.Builder(url)
            .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
            .apply {
                if (through != null) {
                    setContentType("application/x-mpegurl")
                    setHlsSegmentFormat(HlsSegmentFormat.FMP4)
                    setHlsVideoSegmentFormat(HlsVideoSegmentFormat.FMP4)
                } else {
                    spec.contentType?.let { setContentType(it) }
                }
            }
            .setMetadata(metadata)
            .apply { if (mediaTracks.isNotEmpty()) setMediaTracks(mediaTracks) }
            .build()
        lastMs = stream.optLong("startMs", 0L)
        durationMs = 0L
        casting = true
        veraPlayed = false
        val request = MediaLoadRequestData.Builder()
            .setMediaInfo(info)
            .setAutoplay(true)
            .setCurrentTime(lastMs)
            .apply { if (spec.activeTrackIds.isNotEmpty()) setActiveTrackIds(spec.activeTrackIds) }
            .build()
        val loadNo = ++veraLoad
        clearProgressListener()
        val load = CastLoad(subtitles = mediaTracks.isNotEmpty(), converted = through != null)
        // Google's screen closes itself when the video before this one ends, so it opens once the device has this one
        var controlsWait = true
        fun hear(event: CastLoad.Event) {
            if (!casting || loadNo != veraLoad) return
            val step = load.on(event)
            veraPlayed = load.played
            when (step) {
                CastLoad.Step.NONE -> Unit
                CastLoad.Step.DIRECT -> {
                    // (its sound may be gone from here on)
                    logFailure(context, stream, THROUGH_PHONE_FAILED, through?.failed)
                    Downloads.toast(context, "The TV couldn't play this through your phone. Trying it as it is…", long = true)
                    CastControls.close()
                    // (from where it got to, when it had begun)
                    sendToRemote(context.applicationContext, remote, stream.put("startMs", lastMs), spec)
                }
                CastLoad.Step.WITHOUT_SUBTITLES -> {
                    Downloads.toast(context, "The TV couldn't start this with subtitles. Trying without them…", long = true)
                    CastControls.close()
                    // (the player this came from may be closed by now)
                    sendToRemote(context.applicationContext, remote, stream, spec.copy(tracks = emptyList(), activeTrackIds = longArrayOf()))
                }
                CastLoad.Step.ENDED -> finish(ended = true, error = null, playbackId = playbackId)
                CastLoad.Step.STOPPED -> finish(ended = false, error = null, playbackId = playbackId)
                CastLoad.Step.FAILED -> {
                    val code = if (event == CastLoad.Event.REFUSED) CastStatusCodes.FAILED else CastStatusCodes.MEDIA_ERROR
                    logFailure(context, stream, code)
                    finish(ended = false, error = "the cast device couldn't play it (it may not support this file's format)", playbackId = playbackId, logCode = code)
                }
            }
        }
        fun hearStatus() {
            val status = remote.mediaStatus ?: return
            // (Vera: the file this load replaced, interrupted by it, isn't this one's end)
            if (status.idleReason == MediaStatus.IDLE_REASON_INTERRUPTED && status.mediaInfo?.contentId?.let { it != url } == true) return
            if (status.playerState == MediaStatus.PLAYER_STATE_IDLE) {
                when (status.idleReason) {
                    MediaStatus.IDLE_REASON_ERROR -> hear(CastLoad.Event.ERROR)
                    MediaStatus.IDLE_REASON_FINISHED -> hear(CastLoad.Event.FINISHED)
                    MediaStatus.IDLE_REASON_CANCELED -> hear(CastLoad.Event.CANCELED)
                    MediaStatus.IDLE_REASON_INTERRUPTED -> hear(CastLoad.Event.INTERRUPTED)
                }
            } else if (status.mediaInfo?.contentId == url) {
                hear(if (status.playerState == MediaStatus.PLAYER_STATE_PLAYING) CastLoad.Event.PLAYING else CastLoad.Event.ACTIVE)
            }
        }
        fun openWaitingControls() {
            if (!controlsWait || !load.begun || !casting || loadNo != veraLoad) return
            controlsWait = false
            CastControls.open(context)
        }
        // (a refused load may only say so here, never in a status)
        val sent = try { remote.load(request) } catch (_: IllegalArgumentException) { null } // (too large to send)
        if (sent == null) handler.post { hear(CastLoad.Event.REFUSED) }
        sent?.setResultCallback { answer ->
            if (answer.status.isSuccess) {
                hear(CastLoad.Event.ACCEPTED)
                // (the status that carried this answer came before it, when it could still have been the last video's)
                hearStatus()
                openWaitingControls()
            } else {
                hear(if (answer.status.statusCode in LOAD_CALLED_OFF) CastLoad.Event.CALLED_OFF else CastLoad.Event.REFUSED)
            }
        }
        if (through != null) handler.postDelayed({ if (!through.asked) hear(CastLoad.Event.UNASKED) }, UNASKED_MS)
        val pListener = RemoteMediaClient.ProgressListener { position, duration ->
            if (!casting || loadNo != veraLoad) return@ProgressListener
            // (until the device answers, this is still where the video before got to)
            if (!load.answered) return@ProgressListener
            if (position > 0) lastMs = position
            if (duration > 0) durationMs = duration
            if (remote.isPlaying) hear(CastLoad.Event.PLAYING)
            PlaybackBus.listener?.onProgress(lastMs, durationMs, !remote.isPlaying, playbackId)
        }
        progressRemote = remote
        progressListener = pListener
        remote.addProgressListener(pListener, 5000)
        val cb = object : RemoteMediaClient.Callback() {
            override fun onStatusUpdated() {
                // (Vera: a newer load took over: this one is over, and says nothing)
                if (loadNo != veraLoad) { remote.unregisterCallback(this); return }
                hearStatus()
                openWaitingControls()
            }
        }
        mediaCallback = cb
        remote.registerCallback(cb)
        // Vera: Stop casting, the TV turned off or the Wi-Fi lost end (or suspend) the session without the media
        // status saying so: this load ends there, where it got to, so the page saves its place and moves on
        clearEndListener()
        context(context)?.let { cast ->
            val end = object : SessionManagerListener<CastSession> {
                private fun over() { if (loadNo == veraLoad) finish(ended = false, error = null, playbackId = playbackId) }
                override fun onSessionEnded(session: CastSession, error: Int) = over()
                override fun onSessionSuspended(session: CastSession, reason: Int) = over()
                override fun onSessionStarting(session: CastSession) {}
                override fun onSessionStarted(session: CastSession, sessionId: String) {}
                override fun onSessionStartFailed(session: CastSession, error: Int) {}
                override fun onSessionEnding(session: CastSession) {}
                override fun onSessionResuming(session: CastSession, sessionId: String) {}
                override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) {}
                override fun onSessionResumeFailed(session: CastSession, error: Int) {}
            }
            endListener = end
            endCast = cast
            cast.sessionManager.addSessionManagerListener(end, CastSession::class.java)
        }
    }

    /** A cast that failed, in the problem log as the player's own failures are (codes 2100, 2104 and 2190 are only a cast's) */
    private fun logFailure(context: Context, stream: JSONObject, code: Int, error: String? = null) = VeraCrashLog.record(
        context, "player", "failed", error, code,
        stream.optString("veraRelease").ifEmpty { null }, "http", stream.optString("veraLogAttempt").ifEmpty { null },
        title = stream.optString("veraLogTitle").ifEmpty { null }, position = (lastMs / 1000).toInt(),
        length = durationMs.takeIf { it > 0 }?.let { (it / 1000).toInt() }, startedUnder = stream.optString("veraLogAccount"),
    )

    private fun finish(ended: Boolean, error: String?, playbackId: String, logCode: Int? = null) {
        if (!casting) return
        casting = false
        clearProgressListener()
        clearEndListener()
        relay?.stop()
        relay = null
        // (Google's screen can stay, empty: a lost connection, or a load that ended before it reported anything)
        CastControls.close()
        // (a link that no longer plays may come from a kept answer: the next look at the streams asks again)
        if (error != null) com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.clear()
        PlaybackBus.closed(if (ended) durationMs else lastMs, durationMs, ended, error, playbackId = playbackId.ifEmpty { null }, veraRendered = veraPlayed, veraLogCode = logCode)
    }

    private fun fail(context: Context, playbackId: String, message: String) {
        if (!PlaybackBus.ownsPlayback(playbackId)) return
        Downloads.toast(context, message, long = true)
        PlaybackBus.closed(0, 0, ended = false, error = null, playbackId = playbackId)
    }
}

/** Google's cast controls. Its own class is abstract: Android can't open that one, and the app crashed once connected */
class CastControls : ExpandedControllerActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        shown = WeakReference(this)
        // (the cast was over before this opened; the notification still opens it for whatever else the device plays)
        if (closed && Cast.context(this)?.sessionManager?.currentCastSession?.remoteMediaClient?.hasMediaSession() != true) finish()
    }

    companion object {
        private var shown: WeakReference<CastControls>? = null
        private var closed = false

        fun open(context: Context) {
            closed = false
            context.startActivity(Intent(context, CastControls::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }

        fun close() {
            closed = true
            shown?.get()?.finish()
            shown = null
        }
    }
}

/** What casting uses: Google's standard receiver, and its controls for the phone */
class CastSetup : OptionsProvider {
    override fun getCastOptions(context: Context): CastOptions = CastOptions.Builder()
        .setReceiverApplicationId(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID)
        .setCastMediaOptions(
            CastMediaOptions.Builder()
                .setExpandedControllerActivityClassName(CastControls::class.java.name)
                .setNotificationOptions(NotificationOptions.Builder().setTargetActivityClassName(CastControls::class.java.name).build())
                .build(),
        )
        .build()

    override fun getAdditionalSessionProviders(context: Context): List<SessionProvider>? = null
}
