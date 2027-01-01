package com.notdxbi.dxbi.tv

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.mediarouter.app.MediaRouteChooserDialog
import androidx.media3.common.Format
import com.google.android.gms.cast.Cast as GoogleCast
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.CastState
import com.google.android.gms.cast.framework.CastStateListener
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.SessionProvider
import com.google.android.gms.cast.framework.media.CastMediaOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import org.json.JSONArray
import org.json.JSONObject
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.playback.CastActions
import com.notdxbi.dxbi.tv.playback.CastChoice
import com.notdxbi.dxbi.tv.playback.CastComing
import com.notdxbi.dxbi.tv.playback.CastExtras
import com.notdxbi.dxbi.tv.playback.CastFound
import com.notdxbi.dxbi.tv.playback.CastKeeper
import com.notdxbi.dxbi.tv.playback.CastLanguages
import com.notdxbi.dxbi.tv.playback.CastKept
import com.notdxbi.dxbi.tv.playback.CastLoad
import com.notdxbi.dxbi.tv.playback.CastLost
import com.notdxbi.dxbi.tv.playback.CastLoadNumbers
import com.notdxbi.dxbi.tv.playback.CastLooking
import com.notdxbi.dxbi.tv.playback.CastMediaSpec
import com.notdxbi.dxbi.tv.playback.VeraDolbyVision
import com.notdxbi.dxbi.tv.playback.VeraMediaGuard
import com.notdxbi.dxbi.tv.phone.VeraPlayAnswer
import com.notdxbi.dxbi.tv.playback.CastPending
import com.notdxbi.dxbi.tv.playback.CastPickup
import com.notdxbi.dxbi.tv.playback.CastRelayPlan
import com.notdxbi.dxbi.tv.playback.CastRun
import com.notdxbi.dxbi.tv.playback.CastSessionState
import com.notdxbi.dxbi.tv.playback.CastSound
import com.notdxbi.dxbi.tv.playback.CastStart
import com.notdxbi.dxbi.tv.playback.CastSubtitleEntry
import com.notdxbi.dxbi.tv.playback.CastSubtitleLinks
import com.notdxbi.dxbi.tv.playback.CastSubtitleList
import com.notdxbi.dxbi.tv.playback.CastSubtitleLook
import com.notdxbi.dxbi.tv.playback.CastSubtitleSource
import com.notdxbi.dxbi.tv.playback.CastSubtitleStyle
import com.notdxbi.dxbi.tv.playback.CastSync
import com.notdxbi.dxbi.tv.playback.CastThrough
import com.notdxbi.dxbi.tv.playback.CastTitle
import com.notdxbi.dxbi.tv.playback.CastTransition
import com.notdxbi.dxbi.tv.playback.SyncTiming
import com.notdxbi.dxbi.tv.playback.CastTv
import com.notdxbi.dxbi.tv.playback.CastUiState
import com.notdxbi.dxbi.tv.playback.SavedSubtitles
import com.notdxbi.dxbi.tv.playback.VeraPlayerPrefs
import com.notdxbi.dxbi.tv.playback.VeraQualities
import com.notdxbi.dxbi.tv.playback.VeraSkipTimes
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved

/**
 * Phones: a stream played on a Chromecast or Google TV instead, through Google's own receiver, with
 * Vera's cast screen (phone/ui/cast). Its position goes back to Stremio as it plays, like the built-in player's.
 * Only direct and debrid streams: a torrent playing on the phone can't be reached by the TV.
 */
object Cast : CastActions {

    private data class Chooser(val activity: MainActivity, val cast: CastContext, val dialog: MediaRouteChooserDialog)
    private var chooser: Chooser? = null
    // Vera: the playback on the TV (CastRun.kt) with what the page handed over for it, and the one on its way there
    private var onTv: CastRun? = null
    private var video: JSONObject? = null
    private var coming: CastComing? = null
    // (between two of them, while the page looks for the second)
    private var looking: CastLooking? = null
    /** What the TV plays when it isn't Vera's */
    private var found: CastFound? = null
    private var sessionListener: SessionManagerListener<CastSession>? = null
    private val handler = Handler(Looper.getMainLooper())
    private var dismissRunnable: Runnable? = null
    /** In what the page or the phone's player handed over: the TV may not be able to show the picture as the link has it ([VeraDolbyVision]) */
    const val ONLY_THROUGH_PHONE = "veraOnlyThroughPhone"
    /** How long a file is looked into before it's cast as it is */
    private const val LOOK_MS = 15_000L
    /** The same, when that is only for its language: a TV most likely plays the sound */
    private const val LANGUAGE_LOOK_MS = 5_000L
    /** How long a video that nobody is asked about waits for a subtitle the viewer would want */
    private const val SLOW_SUBTITLE_MS = 4_000L
    /** What Google's receiver can do */
    private val SPEEDS = 0.5..2.0

    private val shown = MutableStateFlow(CastUiState())
    /** What the TV plays and whether it's connected, for whatever shows it */
    val state: StateFlow<CastUiState> = shown.asStateFlow()
    private val waiting = MutableStateFlow<CastPending?>(null)
    /** A cast that waits for the viewer's choice of subtitles ([startPending], [cancelPending]) */
    val pending: StateFlow<CastPending?> = waiting.asStateFlow()
    private var device: String? = null
    private var error: String? = null

    private val running get() = onTv?.state ?: coming?.let { mine -> mine.state?.copy(extras = mine.extras) } ?: looking?.takeIf { it.active }?.state

    private fun publish() {
        val session = followed?.sessionManager?.currentCastSession
        // (a session that is reconnecting can be without its device for a while)
        session?.castDevice?.friendlyName?.let { device = it }
        val connected = session?.isConnected == true
        hearVolume(session?.takeIf { connected })
        shown.value = ((running ?: looking?.seen(lost.down))?.ui(device) ?: found?.ui(device) ?: CastUiState(
            connection = if (connected) CastUiState.Connection.CONNECTED else CastUiState.Connection.OFF,
            deviceName = if (connected) device else null,
            error = error,
        )).copy(volume = loud?.volume, muted = loud?.isMute == true, transition = looking?.shown)
        keepRunning()
    }

    /** The connection whose volume is heard, also when it's changed with the TV's own remote */
    private var loud: CastSession? = null
    private val volumes = object : GoogleCast.Listener() {
        override fun onVolumeChanged() = publish()
    }
    private fun hearVolume(session: CastSession?) {
        if (session === loud) return
        loud?.removeCastListener(volumes)
        loud = session
        session?.addCastListener(volumes)
    }

    /** The TV plays a video of Vera's, or is about to get one */
    val busy get() = onTv != null || coming?.fromPlayer == false || looking?.active == true

    /**
     * The service runs from the first load to the end of the cast, and while the next video is looked for: without it an app in
     * the background has no internet to look with. (Between two playbacks there's a moment without one: that isn't the end.)
     */
    private fun keepRunning() {
        val app = app ?: return
        val now = running
        if (now != null) CastService.show(app, CastService.Note.of(now, device, onTv = onTv != null))
        else handler.post { if (running == null) CastService.hide() }
    }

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

    /** The screen that asks for a device or for subtitles goes away, and nobody answers any more */
    fun detach(activity: MainActivity) {
        if (chooser?.activity === activity || coming?.askedOn === activity) callOff(coming)
    }

    // Vera: the session with the TV, heard from when Cast is there: a playback can lose it, get it back or end with it
    private var followed: CastContext? = null
    private var app: Context? = null
    /** The connection dropped, and Google still tries to get it back */
    private val lost = CastLost({ endHopeless() }) { ms, what -> lookHost.later(ms, what) }
    private val sessions = object : SessionManagerListener<CastSession> {
        override fun onSessionStarted(session: CastSession, sessionId: String) = isBack()
        override fun onSessionSuspended(session: CastSession, reason: Int) {
            lost.dropped()
            coming?.let(::hold)
            onTv?.suspended()
            publish()
        }
        override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) {
            session.remoteMediaClient?.let { onTv?.resumed(CastSdkTv(session, it)) }
            leaveFound() // (it heard the connection before this one)
            isBack()
        }
        // Vera: Stop casting, or the TV turned off, ends the session without the media status saying so: the cast ends
        // there, where it got to, so the page saves its place and moves on
        override fun onSessionEnded(session: CastSession, error: Int) {
            lost.settled()
            subtitleStyle = null
            // (while a device is chosen, this is the connection before: [endLost])
            if (chooser == null) coming?.let { refuse(it, "Disconnected from the Cast device") }
            endLook()
            onTv?.sessionEnded()
            leaveFound()
            publish()
        }
        override fun onSessionStarting(session: CastSession) = lost.settled()
        override fun onSessionStartFailed(session: CastSession, error: Int) {}
        override fun onSessionEnding(session: CastSession) {}
        override fun onSessionResuming(session: CastSession, sessionId: String) {}
        // (Google doesn't say whether [onSessionEnded] follows. What plays on it waits for that, or for [CastRun.RECONNECT_MS]
        // to pass; the next video doesn't.)
        override fun onSessionResumeFailed(session: CastSession, error: Int) = lost.giveUp()
    }

    /** [coming] isn't sent before the connection is back, and called off when that takes too long (`heldIsLoadedOrDropped`) */
    private fun hold(coming: CastComing) {
        if (coming.waitsFor(CastComing.Need.CONNECTION)) return
        coming.waitFor(CastComing.Need.CONNECTION)
        val task = Runnable { if (coming.waitsFor(CastComing.Need.CONNECTION)) refuse(coming, "Disconnected from the Cast device") }
        holding = task
        handler.postDelayed(task, CastRun.RECONNECT_MS)
        coming.onEnd { handler.removeCallbacks(task) }
    }
    private var holding: Runnable? = null

    /** Google can hold on to a connection that stays gone, and its TV couldn't be chosen again: it ends, and what the TV plays doesn't */
    private fun endLost() {
        if (!lost.givenUp) return
        lost.settled()
        followed?.sessionManager?.takeIf { it.currentCastSession?.isConnected == false }?.endCurrentSession(false)
    }

    /** Asking again after a failed look needs the connection, and nobody waits for that any more */
    private fun endHopeless() { if (lost.givenUp && looking?.active == false) endLook() }

    private fun isBack() {
        lost.settled()
        holding?.let(handler::removeCallbacks)
        holding = null
        coming?.got(CastComing.Need.CONNECTION)
        publish()
        pickUp()
    }

    private fun follow(cast: CastContext, context: Context) {
        if (followed != null) return
        followed = cast
        app = context.applicationContext
        cast.sessionManager.addSessionManagerListener(sessions, CastSession::class.java)
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) = inFront()
        })
        publish()
        // (Google can have the connection back before anyone here listens)
        if (session() != null) pickUp()
    }

    /** Vera is on screen again: the TV says what it does now before anything about it is saved */
    private fun inFront() {
        onTv?.lookAgain()
        app?.let(CastService::again)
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
                .addOnCompleteListener {
                    if (it.isSuccessful) { castStart.found(); follow(it.result, context) } else castStart.failed()
                }
        } catch (_: Exception) {
            castStart.failed() // no Google Play services (Fire TV, some phones)
        }
    }

    /** Tells [then] once Cast is there, without starting it or waiting for it. The answer calls that off. */
    fun whenReady(context: Context, then: (CastContext) -> Unit): () -> Unit {
        // (Google can have started it by itself)
        if (CastContext.getSharedInstance() != null) context(context)
        return castStart.whenReady { context(context)?.let(then) }
    }

    /** Cast, waiting for its start if it isn't [ready]: for Play, never while a screen is drawn or a video starts */
    fun context(context: Context): CastContext? {
        val cast = try {
            @Suppress("DEPRECATION") CastContext.getSharedInstance(context)
        } catch (_: Exception) {
            return null // no Google Play services (Fire TV, some phones)
        }
        castStart.found()
        follow(cast, context)
        return cast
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
        val stream = JSONObject(json)
        val playbackId = stream.optString("playbackId")
        app = activity.applicationContext
        val look = looking?.takeIf { it.token == PlaybackBus.playToken(json) }
        if (look != null) {
            // (before MainActivity says that every transition is over: this one went well)
            PlaybackBus.abortTransition(look.token)
            if (look.arrived() && look.reopens) {
                handler.post {
                    if (looking !== look) return@post
                    if (PlaybackBus.ownsPlayback(playbackId)) return@post lookFor(look.kind, look.state, look.ask)
                    looking = null
                    publish()
                }
                return
            }
            looking = null
        }
        val mine = CastComing(playbackId, stream) { PlaybackBus.closed(0, 0, ended = false, error = null, playbackId = playbackId) }
        comes(mine)
        look?.followedBy(mine)
        // (a subtitle addon can be faster than this)
        PlaybackBus.drainControls(playbackId).forEach(sink::control)
        val cast = context(activity) ?: return refuse(mine, "Casting needs Google Play services, which this device doesn't have")
        CastMediaSpec.refusalReason(stream)?.let { return refuse(mine, it) }
        when {
            session() != null -> hasDevice(activity, mine)
            // (it dropped, and mostly comes back: no list of devices for that)
            lost.waiting -> { hold(mine); hasDevice(activity, mine) }
            // (it wasn't the viewer who asked for a TV just now)
            stream.optBoolean("veraCastAuto") -> refuse(mine, "Disconnected from the Cast device")
            else -> choose(activity, cast, mine)
        }
    }

    /** [mine] is on its way from now on */
    private fun comes(mine: CastComing) {
        coming?.replaced()
        coming = mine
        mine.onEnd { if (coming === mine) coming = null }
    }

    /** Not connected yet: a device is chosen first, then it plays */
    private fun choose(activity: MainActivity, cast: CastContext, mine: CastComing) {
        val selector = cast.mergedSelector ?: return refuse(mine, "No cast devices found")
        val dialog = MediaRouteChooserDialog(activity).apply { routeSelector = selector }
        val current = Chooser(activity, cast, dialog)
        chooser = current
        mine.onEnd { if (chooser === current) clearChooser() }
        endLost()
        val l = object : SessionManagerListener<CastSession> {
            private fun connected(session: CastSession) {
                if (chooser !== current) return
                clearChooser()
                if (PlaybackBus.ownsPlayback(mine.playbackId)) hasDevice(activity, mine) else mine.replaced()
            }
            override fun onSessionStarted(session: CastSession, sessionId: String) = connected(session)
            override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) = connected(session)
            override fun onSessionStartFailed(session: CastSession, error: Int) {
                if (chooser === current) refuse(mine, "Couldn't connect to that device")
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
            val task = Runnable { if (chooser === current && session() == null) callOff(mine) }
            dismissRunnable = task
            handler.postDelayed(task, 1500)
        }
        if (runCatching { dialog.show() }.isFailure) refuse(mine, "Couldn't open the Cast device chooser")
    }

    /**
     * There is a device for [mine]. A video the viewer started waits for their choice of subtitles, while its file is looked
     * into already; one that follows by itself, or that Vera picked, doesn't ask.
     */
    private fun hasDevice(activity: MainActivity, mine: CastComing) {
        if (mine.stream.optBoolean("veraCastAuto")) {
            starts(mine)
            waitForSubtitle(mine)
        } else {
            mine.askOn(activity)
            mine.onEnd { waiting.value = null }
            ask(mine)
        }
        load(activity, mine)
    }

    /** Nothing is sent to the TV for a subtitle that comes after the video, so one the viewer would want gets a moment to come */
    private fun waitForSubtitle(mine: CastComing) {
        val saved = prefsOf(app ?: return, mine.stream).subtitles
        if (!CastMediaSpec.wantsSubtitle(mine.stream, saved) || CastMediaSpec.startingSubtitle(mine.stream, saved, any = true) != null) return
        mine.waitFor(CastComing.Need.SLOW_SUBTITLE)
        val late = Runnable { mine.got(CastComing.Need.SLOW_SUBTITLE) }
        handler.postDelayed(late, SLOW_SUBTITLE_MS)
        mine.onEnd { handler.removeCallbacks(late) }
    }

    /** An addon brought more subtitles for [mine] */
    private fun moreFor(mine: CastComing) {
        if (waiting.value != null) return ask(mine)
        if (!mine.waitsFor(CastComing.Need.SLOW_SUBTITLE)) return
        val saved = prefsOf(app ?: return, mine.stream).subtitles
        if (CastMediaSpec.startingSubtitle(mine.stream, saved, any = true) != null) mine.got(CastComing.Need.SLOW_SUBTITLE)
    }

    private fun ask(mine: CastComing) {
        val app = app ?: return
        waiting.value = CastPending(
            titleOf(mine.stream), session()?.castDevice?.friendlyName ?: device, CastSubtitleList.of(mine.stream),
            CastMediaSpec.startingSubtitle(mine.stream, prefsOf(app, mine.stream).subtitles, any = true),
            VeraQualities.parse(mine.stream).firstOrNull { it.current }
                ?.let { q -> listOf(q.label, q.detail).filter { it.isNotEmpty() }.joinToString(" · ") }.orEmpty(),
            ask = mine.number, languages = CastLanguages.of(mine.stream),
        )
    }

    /** From now on the screen shows [mine] as starting */
    private fun starts(mine: CastComing) {
        mine.state = CastSessionState(titleOf(mine.stream), mine.stream.optLong("startMs"), languages = CastLanguages.of(mine.stream))
        publish()
    }

    /** The answer to [pending]: one of its subtitles, or null for off */
    override fun startPending(subtitle: String?, picked: Boolean) {
        val mine = coming?.takeIf { it.waitsFor(CastComing.Need.SUBTITLES) } ?: return
        val best = waiting.value?.best
        if (subtitle != best) keepSubtitle(mine.stream, subtitle)
        waiting.value = null
        mine.chosen = CastChoice(subtitle)
        mine.picked = subtitle != null && (picked || subtitle != best)
        starts(mine)
        mine.got(CastComing.Need.SUBTITLES)
    }

    override fun cancelPending() { coming?.takeIf { it.waitsFor(CastComing.Need.SUBTITLES) }?.let(::callOff) }

    /** What the page says about a playback after it handed it over (late subtitles, the next episode, that it's to close) */
    private val sink = object : PlaybackBus.ControlSink {
        override fun matches(playbackId: String) = playbackId == coming?.playbackId || playbackId == onTv?.playbackId

        override fun control(json: String) {
            val command = JSONObject(json)
            val playbackId = command.optString("playbackId")
            coming?.takeIf { it.playbackId == playbackId }?.let { mine ->
                if (command.optString("cmd") == "close") callOff(mine)
                else if (mine.heard(command)) moreFor(mine)
            }
            val run = onTv?.takeIf { it.playbackId == playbackId } ?: return
            val stream = video ?: return
            when (command.optString("cmd")) {
                "close" -> run.stop()
                "subtitles" -> {
                    val more = CastSubtitleEntry.fromJsonArray(JSONArray(CastSubtitleList.add(stream, command.optJSONArray("list"))))
                    if (more.isNotEmpty()) run.moreSubtitles(more, CastSubtitleList.of(stream), bestOf(stream, any = !run.linksOnly))
                }
                "party" -> {
                    CastComing.partyNow(stream, command)
                    app?.let { run.party(command.optBoolean("on"), guest(stream), speedOf(it, stream)) }
                }
                else -> {
                    // (for the phone's player, if the video goes back there)
                    if (command.optString("cmd") == "next") stream.put("next", command.optJSONObject("next") ?: JSONObject.NULL)
                    run.around { it.heard(command).told(pageOf(stream)) }
                }
            }
        }
    }
    init { PlaybackBus.cast = sink }

    /** As fast as the phone's player would play it */
    private fun speedOf(context: Context, stream: JSONObject): Double =
        prefsOf(context, stream).speed?.takeIf { !stream.optBoolean("party") }?.toDouble()?.coerceIn(SPEEDS) ?: 1.0

    private fun bestOf(stream: JSONObject, any: Boolean) = CastMediaSpec.startingSubtitle(stream, saved = null, any = any)

    private fun prefsOf(context: Context, stream: JSONObject) =
        VeraPlayerPrefs(context, stream.optString("viewer"), stream.optString("veraTitle").ifEmpty { stream.optString("metaId") })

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
        subtitleDelayMs: Long = 0L,
        subtitleTiming: SyncTiming = SyncTiming.OWN,
        subtitleHeld: Boolean = false,
        positionProvider: (() -> Long)? = null,
        onHandedOff: (() -> Unit)? = null,
    ): Boolean {
        if (context(context) == null || session() == null) return false
        CastMediaSpec.refusalReason(stream)?.let { reason ->
            Downloads.toast(context, reason, long = true)
            return false
        }
        val mine = CastComing(stream.optString("playbackId"), JSONObject(stream.toString()).put("startMs", positionMs), fromPlayer = true)
        // (an addon can have brought it after the page handed the stream over)
        selectedSubtitle?.let { CastSubtitleList.add(mine.stream, JSONArray().put(JSONObject().put("url", it.url).put("lang", it.lang).put("label", it.label))) }
        val subtitle = selectedSubtitle?.url?.trim()?.ifEmpty { null }
        mine.chosen =
            if (subtitle == null || !prefsOf(context, stream).autoSync) CastChoice(subtitle, subtitleDelayMs)
            else CastChoice.fromPhone(subtitle, subtitleTiming, subtitleDelayMs, positionMs, subtitleHeld)
        mine.picked = subtitle != null
        mine.held = subtitleHeld
        comes(mine)
        load(context, mine, positionProvider, onHandedOff)
        return true
    }

    /** The connection there is right now */
    private fun session(): CastSession? = followed?.sessionManager?.currentCastSession?.takeIf { it.isConnected }

    /**
     * Finds out how [mine] gets to the TV, and sends it. [place]: where the phone's player is by then. [looked]: its file was
     * looked into, and that told nothing; [again]: not in the short time it had, so it can still be looked into later.
     */
    private fun load(
        context: Context, mine: CastComing, place: (() -> Long)? = null, onSent: (() -> Unit)? = null, looked: Boolean = false, again: Boolean = !looked,
    ) {
        val stream = mine.stream
        // What the viewer last chose for this title in the phone's player (PhoneControls' key)
        val saved = prefsOf(context, stream)
        val savedSubtitles = saved.subtitles
        val initialSpec = CastMediaSpec.build(stream)
        initialSpec.refusalReason?.let { return refuse(mine, it) }
        error = null
        publish()
        // (that it's starting)
        var told = looked
        /** What was looked up for this cast is here (main thread), and it may be over by now */
        fun gone(): Boolean {
            if (!mine.over && !PlaybackBus.ownsPlayback(mine.playbackId)) { mine.replaced(); publish() }
            return mine.over
        }
        val said = stream.optString("veraSound")
        val languages = soundLanguages(stream, saved.audioLanguage.takeIf { !mine.fromPlayer })
        val file = isFile(initialSpec.contentType)
        fun sendWith(
            spec: CastMediaSpec, sound: String, found: CastRelay.Found?, own: CastLoad.Own, server: CastSubtitleServer?, asks: SubtitleAsks,
        ) = mine.whenReady {
            val relay = found?.relay
            val session = if (gone()) null else session()
            val to = session?.remoteMediaClient
            if (session == null || to == null) {
                relay?.stop()
                server?.stop()
                refuse(mine, if (session == null) "Disconnected from the Cast device" else "That device can't play videos")
                return@whenReady
            }
            place?.invoke()?.takeIf { it >= 0L }?.let { stream.put("startMs", it) }
            val risky = relay == null && CastSound.risky(sound)
            if (risky || !told) Downloads.toast(context, CastSound.starting(if (risky) sound else ""), long = risky)
            // (those that came while the server started)
            server?.add(CastSubtitleEntry.fromStream(stream))
            val first = mine.chosen.let { if (it != null) it.subtitle else CastMediaSpec.startingSubtitle(stream, savedSubtitles, any = server != null) }
            sendToRemote(
                context, CastSdkTv(session, to), mine, spec, first,
                // (without a Wi-Fi address of the phone's own: the addons' links, as far as a TV can show those)
                server ?: CastSubtitleLinks(stream), asks, found, own,
                // (links of parts, and files that told nothing just now, aren't looked into for their sounds either)
                Around(context.applicationContext, stream, languages, listSounds = file && again && found == null),
            )
            onSent?.invoke()
        }
        fun send(spec: CastMediaSpec, sound: String, found: CastRelay.Found? = null, own: CastLoad.Own = CastLoad.Own.KNOWN) {
            val asks = SubtitleAsks()
            serveSubtitles(stream, savedSubtitles, asks) { sendWith(spec, sound, found, own, it, asks) }
        }
        // Vera: a sound the TV may stay silent for, or not start with by itself, goes through this phone as AAC (CastRelay.kt)
        // (one that isn't looked into now can be after all, when the TV can't play it)
        val untried = if (file && again) CastLoad.Own.UNTRIED else CastLoad.Own.KNOWN
        // (Dolby Vision that this phone shows without: only as the phone sends it, or not at all)
        val only = stream.optBoolean(ONLY_THROUGH_PHONE)
        if (only && !file) return refuse(mine, "This Dolby Vision video can't be sent to the TV")
        val forLanguage = !only && !CastRelayPlan.look(said, asksLanguage = false)
        if (file && (only || CastRelayPlan.look(said, asksLanguage = languages.isNotEmpty() && !mine.fromPlayer)) && !looked) {
            if (!mine.waitsFor(CastComing.Need.SUBTITLES)) {
                Downloads.toast(context, CastSound.starting(""))
                told = true
            }
            val look = lookInto(
                context, stream, languages, if (only) CastRelay.Serve.ALWAYS else CastRelay.Serve.IF_NEEDED, limitMs = if (forLanguage) LANGUAGE_LOOK_MS else LOOK_MS,
                showsDv7 = { !mine.fromPlayer || VeraDolbyVision.shows7(context, it) },
            ) { found ->
                if (gone()) { found.relay?.stop(); return@lookInto }
                if (found.blocked) return@lookInto refuse(mine, VeraPlayAnswer.DENIED_MESSAGE)
                if (only || found.onlyThroughPhone) {
                    if (found.relay == null) return@lookInto refuse(mine, "This Dolby Vision video can't be sent to the TV")
                    stream.put(ONLY_THROUGH_PHONE, true)
                }
                val tooShort = forLanguage && found.late
                // (as it is, when it can't be changed or needn't be)
                if (found.container != null && !tooShort) {
                    send(
                        CastMediaSpec.build(stream, probedContentType = found.container, probed = true), found.sound, found,
                        if (found.servable && found.relay == null) untried else CastLoad.Own.KNOWN,
                    )
                } else load(context, mine, place, onSent, looked = true, again = tooShort)
            }
            mine.onEnd { look.cancel() }
            return
        }
        if (CastMediaSpec.needsProbe(stream, initialSpec)) {
            VeraHttp.probeStreamAsync(stream.optString("url"), timeoutMs = 2500, allowLoopback = false) { res ->
                handler.post {
                    if (gone()) return@post
                    val probedSpec = CastMediaSpec.build(
                        stream, probedContentType = res.type.ifEmpty { null }, probedHead = res.start, probedResolvedUrl = res.resolvedUrl, probed = true,
                    )
                    probedSpec.refusalReason?.let { return@post refuse(mine, it) }
                    send(probedSpec, said, own = untried)
                }
            }
            return
        }
        send(if (initialSpec.contentType == null) CastMediaSpec.build(stream, probed = true) else initialSpec, said, own = untried)
    }

    /** The languages of the sound, most wanted first */
    private fun soundLanguages(stream: JSONObject, saved: String?) =
        listOfNotNull(saved, stream.optString("audioLanguage"), stream.optString("audioLanguage2")).filter { it.isNotEmpty() }

    /** One file, which can be looked into. HLS and DASH come in parts already. */
    private fun isFile(contentType: String?) = contentType?.startsWith("application/") != true

    /**
     * The TV gets its subtitles from this phone, whose server for them isn't started on the main thread. (Without any yet: an
     * addon can still bring some.) [then], on the main thread: null when the phone has no address on a Wi-Fi.
     */
    private fun serveSubtitles(stream: JSONObject, saved: String?, asks: SubtitleAsks, then: (CastSubtitleServer?) -> Unit) {
        @Suppress("DEPRECATION") val tv = session()?.castDevice?.ipAddress
        val entries = CastSubtitleEntry.fromStream(stream)
        val wanted = languagesOf(stream, saved)
        Thread({
            val server = CastSubtitleServer.start(
                preferredLanguages = wanted,
                initialSubtitles = entries,
                tv = tv,
                onRequest = { track -> handler.post { asks.by?.subtitleAsked(track) } },
                onError = { track, error -> handler.post { asks.by?.subtitleFailed(track, error.unreadable) } },
            )
            handler.post { then(server) }
        }, "vera-cast-subtitles").start()
    }

    /** [coming] can't be cast: the viewer hears why, and the page that nothing plays */
    private fun refuse(coming: CastComing, message: String) {
        if (coming.over) return
        app?.takeIf { coming.fromPlayer || PlaybackBus.ownsPlayback(coming.playbackId) }?.let { Downloads.toast(it, message, long = true) }
        callOff(coming)
    }

    private fun callOff(coming: CastComing?) {
        if (coming?.calledOff() == true) publish()
    }

    private fun agentOf(context: Context) = "dxbi-tv/${BuildConfigVersion.name(context)}"

    /** Looks into the file, for [limitMs] at most. [then] always hears what was found (main thread); cancelled, that's nothing. */
    private fun lookInto(
        context: Context, stream: JSONObject, languages: List<String>, serve: CastRelay.Serve = CastRelay.Serve.IF_NEEDED,
        /** The one to send, a [CastAudio.id][com.notdxbi.dxbi.tv.playback.CastAudio.id]; null: the one the viewer would hear */
        sound: String? = null, limitMs: Long = LOOK_MS, showsDv7: (Format) -> Boolean = { true }, then: (CastRelay.Found) -> Unit,
    ): CastRelay.Look {
        @Suppress("DEPRECATION") val tv = followed?.sessionManager?.currentCastSession?.castDevice?.ipAddress
        val look = CastRelay.Look(
            url = stream.optString("url"),
            guard = VeraMediaGuard(stream),
            playing = sound ?: stream.optString("veraSoundTrack").ifEmpty { null },
            languages = languages,
            tv = tv,
            agent = agentOf(context),
            serve = serve,
            showsDv7 = showsDv7,
        )
        val late = Runnable { look.cancel() }
        handler.postDelayed(late, limitMs)
        Thread({
            val found = look.run()
            handler.post {
                handler.removeCallbacks(late)
                then(found)
            }
        }, "vera-cast-look").start()
        return look
    }

    /** Who hears what the TV asks this phone's subtitle server for: the playback that server belongs to, once there is one */
    private class SubtitleAsks { var by: CastRun? = null }

    private fun sendToRemote(
        context: Context,
        tv: CastSdkTv,
        coming: CastComing,
        spec: CastMediaSpec,
        /** The subtitle it starts with */
        subtitle: String?,
        source: CastSubtitleSource,
        asks: SubtitleAsks,
        // (Vera: with the phone in between, changing the sound; [spec] is then what's sent if the TV can't play that)
        found: CastRelay.Found?,
        own: CastLoad.Own,
        around: Around,
    ) {
        val through = found?.relay
        val app = context.applicationContext
        val stream = coming.stream
        onTv?.makeRoom()
        leaveFound()
        through?.keepOn(app)
        val settings = stream.optJSONObject("subtitleStyle")
        val saved = prefsOf(app, stream)
        val style = subtitleStyle
        val start = CastSessionState(
            title = titleOf(stream),
            placeMs = stream.optLong("startMs"),
            speed = speedOf(app, stream),
            party = stream.optBoolean("party"),
            guest = guest(stream),
            subtitles = CastSubtitleList.of(stream),
            picked = coming.picked,
            choice = CastChoice(subtitle, coming.chosen?.offsetMs ?: 0L, fit = coming.chosen?.fit, linePercent = if (style != null) style.linePercent else CastSubtitleStyle.from(settings).linePercent),
            look = (style?.look ?: CastSubtitleLook()).copy(size = saved.subtitleSize ?: 1f),
            extras = coming.extras.told(pageOf(stream)),
            best = bestOf(stream, any = source.fromPhone), languages = CastLanguages.of(stream),
        )
        val playbackId = stream.optString("playbackId")
        coming.sent()
        val sync = around.syncs(source, spec.contentType)
        val next = CastRun(
            playbackId, spec.url, spec.contentType, start.copy(sync = sync?.first), source, { CastSubtitleStyle.from(settings, it) }, numbers(app),
            // (left by "Watch on phone" in what the player was opened with)
            playerNumber = stream.optInt("veraCastLoad"), tv, around, onlyThroughPhone = stream.optBoolean(ONLY_THROUGH_PHONE),
        )
        asks.by = next
        onTv = next
        syncing = sync
        sync?.begin(next, coming.held)
        video = stream
        if (coming.fromPlayer) PlaybackBus.moved(playbackId, "Cast")
        next.start(through, own)
        found?.let { next.sounds(it.sounds, it.tvs) }
    }

    private fun titleOf(stream: JSONObject) = CastTitle(
        stream.optString("title"), stream.optString("subtitle"), stream.optString("background").takeIf { it.startsWith("http") }, factsOf(stream),
    )

    /** The title page of what plays: it's open as the video starts, and often still while it plays */
    private fun pageOf(stream: JSONObject) =
        VeraSaved.stremio?.details?.value?.takeIf { it.title != null && it.title.id == stream.optString("veraTitle") }

    /** What the page doesn't hand over with a film */
    private fun factsOf(stream: JSONObject): String {
        val title = pageOf(stream)?.title
        if (title == null || stream.optString("subtitle").isNotEmpty()) return ""
        return listOfNotNull(title.year, title.runtime, title.genres.firstOrNull()).filter { it.isNotBlank() }.joinToString(" · ")
    }

    /** The viewer's languages, most wanted first, as in the phone's player (PlayerTrackController.preferredLanguages) */
    private fun languagesOf(stream: JSONObject, saved: String?): List<String> = listOfNotNull(
        SavedSubtitles.parse(saved)?.lang,
        stream.optString("subtitleLanguage"),
        stream.optString("subtitleMenuLanguage").takeIf { stream.optBoolean("subtitlesForeign") },
        stream.optString("subtitleLanguage2"),
        stream.optString("subtitleMenuLanguage"),
        stream.optString("audioLanguage"),
    )

    private var keeper: CastKeeper? = null
    private fun keeper(app: Context): CastKeeper = keeper ?: run {
        val prefs = app.getSharedPreferences("vera-cast-kept", Context.MODE_PRIVATE)
        CastKeeper(object : CastKeeper.Store {
            override fun read(name: String): String? = prefs.getString(name, null)
            override fun write(values: Map<String, String?>) = prefs.edit().apply { values.forEach { (name, value) -> putString(name, value) } }.apply()
        }).also { keeper = it }
    }

    private var numbers: CastLoadNumbers? = null
    private fun numbers(app: Context): CastLoadNumbers = numbers ?: run {
        val prefs = app.getSharedPreferences("vera-cast", Context.MODE_PRIVATE)
        CastLoadNumbers(
            kept = { prefs.getString("playback", null)?.let { CastLoad.Tag(it, prefs.getInt("load", 0)) } },
            // (on the phone's storage before the load is sent, so not apply())
            keep = { if (!prefs.edit().putString("playback", it.playback).putInt("load", it.load).commit()) Log.w("VeraCast", "load number not kept") },
        ).also { numbers = it }
    }

    /** What a playback on the TV needs of the app */
    private class Around(
        private val app: Context, private val stream: JSONObject,
        /** Of the sound, most wanted first */
        private val languages: List<String>,
        /** The file wasn't looked into yet for what sounds it has. That waits until the TV plays it, to start no later for it. */
        private var listSounds: Boolean,
    ) : CastRun.Host {
        private val playbackId = stream.optString("playbackId")
        override val nowMs get() = SystemClock.elapsedRealtime()

        override fun later(ms: Long, what: () -> Unit): () -> Unit {
            val task = Runnable(what)
            handler.postDelayed(task, ms)
            return { handler.removeCallbacks(task) }
        }

        private val skipTimes = VeraSkipTimes(app, stream) { command ->
            handler.post { onTv?.takeIf { it.playbackId == playbackId }?.around { it.heard(JSONObject(command)).told(pageOf(stream)) } }
        }

        /** Subtitles that sync themselves: only with a server of the phone's own, which moves them */
        var sync: CastSync? = null
            private set
        fun syncs(source: CastSubtitleSource, contentType: String?): CastSync? =
            if (!source.fromPhone) null
            else CastSync(app, stream.optString("url"), agentOf(app), VeraMediaGuard(stream), isFile(contentType), source, prefsOf(app, stream), languages, ::say).also { sync = it }

        override fun show(state: CastSessionState) {
            sync?.look(state)
            if (state.seen) {
                skipTimes.start()
                if (listSounds) {
                    listSounds = false
                    lookFor(CastRelay.Serve.NEVER, null) {}
                }
            }
            publish()
        }

        private val account = VeraSaved.account(app)
        override fun keep(kept: CastKept) = keeper(app).keep(account, kept, stream)

        override fun progress(placeMs: Long, durationMs: Long, paused: Boolean, seek: Boolean, creditsAtSec: Double) {
            val page = PlaybackBus.listener
            page?.onProgress(placeMs, durationMs, paused, playbackId, creditsAtSec, seek)
            keeper(app).heard(CastKeeper.Place(playbackId, placeMs, durationMs, creditsAtSec = creditsAtSec), toPage = page != null)
        }

        override fun say(message: String) = Downloads.toast(app, message, long = true)

        /** A cast that failed, in the problem log as the player's own failures are (codes 2100, 2104 and 2190 are only a cast's) */
        override fun failed(code: Int, error: String?, placeMs: Long, durationMs: Long) = VeraCrashLog.record(
            app, "player", "failed", error, code,
            stream.optString("veraRelease").ifEmpty { null }, "http", stream.optString("veraLogAttempt").ifEmpty { null },
            title = stream.optString("veraLogTitle").ifEmpty { null }, position = (placeMs / 1000).toInt(),
            length = durationMs.takeIf { it > 0 }?.let { (it / 1000).toInt() }, startedUnder = stream.optString("veraLogAccount"),
        )

        private var look: CastRelay.Look? = null
        override fun tryThroughPhone(sound: String?, found: (CastThrough?) -> Unit) = lookFor(CastRelay.Serve.ALWAYS, sound) {
            it.relay?.keepOn(app)
            found(it.relay)
        }

        private fun lookFor(serve: CastRelay.Serve, sound: String?, then: (CastRelay.Found) -> Unit) {
            look?.cancel()
            var mine: CastRelay.Look? = null
            mine = lookInto(app, stream, languages, serve, sound) {
                if (look === mine) look = null
                // (one for a sound of the list was made with that list)
                if (sound == null && it.sounds.isNotEmpty()) { listSounds = false; onTv?.takeIf { it.playbackId == playbackId }?.sounds(it.sounds, it.tvs) }
                then(it)
            }
            look = mine
        }

        override fun openControls() = CastControls.open(app)
        override fun closeControls() = CastControls.close()

        override fun gone() {
            sync?.let { if (syncing === it) syncing = null; it.release() }
            skipTimes.stop()
            look?.cancel()
            keeper(app).over()
        }

        override fun over(end: CastRun.End) {
            val state = onTv?.state
            onTv = null
            video = null
            // (a link that no longer plays may come from a kept answer: the next look at the streams asks again)
            if (end.error != null) com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.clear()
            val kind = when {
                end.error != null -> CastTransition.Kind.SPARE
                end.ended && goesOn(stream) && state?.extras?.next != null -> CastTransition.Kind.NEXT
                else -> null
            }
            if (kind != null && state != null && PlaybackBus.listener != null && session() != null) {
                val link = stream.optString("hash").takeIf { kind == CastTransition.Kind.SPARE }
                return lookFor(kind, state, CastLooking.Ask(stream, end.placeMs, end.durationMs, link), end)
            }
            error = end.error
            publish()
            val page = PlaybackBus.listener
            closed(end, playbackId)
            if (page != null) return
            // (Vera was swiped away: the next page is told where it got to, once it's this viewer's, and not what to do next)
            PlaybackBus.takePendingClose()
            keeper(app).leave(account, stream, CastKeeper.Place(playbackId, end.placeMs, end.durationMs, end.ended, end.creditsAtSec))
        }
    }

    private fun closed(end: CastRun.End, playbackId: String, next: Boolean = false, token: Int = 0, target: String? = "Cast") = PlaybackBus.closed(
        end.placeMs, end.durationMs, end.ended, end.error, next, playbackId = playbackId.ifEmpty { null },
        veraRendered = end.played, veraLogCode = end.logCode, creditsAt = end.creditsAtSec, nextToken = token, veraTarget = target,
    )

    /** The viewer's own setting: the next episode starts by itself. A guest of a watch party follows its host. */
    private fun goesOn(stream: JSONObject) = (stream.optString("upNext", "10").toIntOrNull() ?: 0) > 0 && !guest(stream)
    private fun guest(stream: JSONObject) = stream.optBoolean("party") && !stream.optBoolean("partyHost")

    /**
     * The page looks for the video after this one. [end]: how this one ended just now; null when it ended before, and the page
     * opened it again only to be asked.
     */
    private fun lookFor(kind: CastTransition.Kind, state: CastSessionState, ask: CastLooking.Ask, end: CastRun.End? = null) {
        val look = CastLooking(kind, state.copy(playing = false), ask, lookHost)
        looking = look
        look.asked(PlaybackBus.beginTransition(look))
        publish()
        val next = kind == CastTransition.Kind.NEXT
        val playbackId = PlaybackBus.activePlayback?.let { JSONObject(it).optString("playbackId") }.orEmpty()
        // (for a spare the page has a list of its own as long as it hears why; asked again it checks that one stream)
        if (!next && end?.error == null) PlaybackBus.veraSwitch = ask.link
        // (what it got to was saved when it ended)
        val told = end ?: CastRun.End(if (next) 0 else ask.placeMs, if (next) 0 else ask.durationMs, ended = false, error = null, played = true, logCode = null)
        if (!closed(told, playbackId, next, look.token)) endLook()
    }

    private val lookHost = object : CastLooking.Host {
        override fun later(ms: Long, what: () -> Unit): () -> Unit {
            val task = Runnable(what)
            handler.postDelayed(task, ms)
            return { handler.removeCallbacks(task) }
        }
        override fun stillAsked(token: Int) = PlaybackBus.hasFallback(token)
        override fun cancel(token: Int) { if (!PlaybackBus.cancelTransition(token)) PlaybackBus.cancelFallback(token) }
        override fun stopTv() {
            val session = session() ?: return
            session.remoteMediaClient?.let { CastSdkTv(session, it).stop() }
        }
        override fun changed() { endHopeless(); publish() }
    }

    private fun endLook() {
        val look = looking ?: return
        looking = null
        look.calledOff()
        publish()
    }

    // Vera: what the TV plays since before Vera was closed, and where a cast got to that no page heard the end of

    /** When a page was there with its viewer: a lost connection is given [BACK_MS] from then to come back */
    private var thereMs = 0L
    private const val BACK_MS = 20_000L
    private var asking = false

    /** PhoneApp: [page] is there from now on. Once its viewer is past "Who's watching?" the last cast goes on, now or when the TV is back. */
    suspend fun pickUps(context: Context, page: Stremio) {
        combine(page.engine.ready, page.veraBrowsing, page.viewer) { ready, browsing, viewer -> viewer?.id.takeIf { ready && browsing } }
            .distinctUntilChanged()
            .collectLatest { viewer ->
                if (viewer == null) return@collectLatest
                app = context.applicationContext
                thereMs = SystemClock.elapsedRealtime()
                val keeper = keeper(context.applicationContext)
                if (keeper.cast() != null) start(context)
                pickUp()
                while (!keeper.empty) {
                    delay(30_000)
                    pickUp()
                }
            }
    }

    private fun isThere(page: Stremio) = page.engine.ready.value && page.veraBrowsing.value && page.viewer.value != null

    private fun pickUp() {
        val app = app ?: return
        val page = VeraSaved.stremio?.takeIf(::isThere) ?: return
        if (asking || busy || coming != null || !VeraSaved.quiet(page)) return
        val session = session()
        val tv = session?.remoteMediaClient?.let { CastSdkTv(session, it) }
        if (tv == null) {
            if (keeper(app).cast() == null || SystemClock.elapsedRealtime() - thereMs >= BACK_MS) {
                keeper(app).isLeft()
                tellLeft(app)
            }
            return
        }
        // (what it says by itself can be from before)
        asking = true
        tv.ask { done ->
            asking = false
            if (done) pickUp(app, page, session, tv)
        }
    }

    private fun pickUp(app: Context, page: Stremio, session: CastSession, tv: CastSdkTv) {
        val kept = keeper(app).cast()
        val told = tv.told?.takeIf { it.says != CastTv.Says.IDLE }
        val ready = CastPickup.Ready(
            page = isThere(page), mine = { VeraSaved.isOn(it.viewer, it.account) }, session = session() === session,
            playing = busy || coming != null || !VeraSaved.quiet(page), onTv = told?.tag?.playback,
        )
        when (CastPickup.of(ready, kept)) {
            CastPickup.USE -> return goOn(app, kept!!, session, tv, told!!)
            CastPickup.CONTROLS_ONLY -> {
                keeper(app).over()
                if (found == null) found = CastFound(tv, SystemClock::elapsedRealtime, ::publish)
                publish()
            }
            CastPickup.DISCONNECT_ONLY -> { leaveFound(); publish() }
            CastPickup.WAIT, CastPickup.LEAVE -> return
        }
        tellLeft(app)
    }

    /** The cast that was [kept] is on this [tv], and Vera's again */
    private fun goOn(app: Context, kept: CastKeeper.Cast, session: CastSession, tv: CastSdkTv, told: CastTv.Told) {
        val stream = kept.stream
        val saved = prefsOf(app, stream)
        val asks = SubtitleAsks()
        asking = true
        serveSubtitles(stream, saved.subtitles, asks) { server ->
            asking = false
            val page = VeraSaved.stremio
            if (session() !== session || page == null || !VeraSaved.quiet(page) || busy || coming != null || !VeraSaved.isOn(kept.owner.viewer, kept.owner.account)) {
                server?.stop()
                return@serveSubtitles
            }
            leaveFound()
            val source = server ?: CastSubtitleLinks(stream)
            val state = CastSessionState(
                title = titleOf(stream), placeMs = told.placeMs, placeAtMs = SystemClock.elapsedRealtime(), speed = told.speed.takeIf { it > 0 } ?: 1.0,
                party = stream.optBoolean("party"), guest = guest(stream), subtitles = CastSubtitleList.of(stream), choice = kept.kept.newest.choice, picked = kept.kept.picked, look = kept.kept.look,
                extras = CastExtras.of(stream).told(pageOf(stream)), best = bestOf(stream, any = source.fromPhone), languages = CastLanguages.of(stream),
            )
            PlaybackBus.pickUp(JSONObject(stream.toString()).put("veraTarget", "Cast").toString())
            val around = Around(app, stream, soundLanguages(stream, saved.audioLanguage), listSounds = isFile(kept.kept.contentType) && !kept.kept.newest.how.converted)
            val sync = around.syncs(source, kept.kept.contentType)
            val run = CastRun(
                kept.kept.playback, kept.kept.url, kept.kept.contentType, state.copy(sync = sync?.first), source,
                { CastSubtitleStyle.from(stream.optJSONObject("subtitleStyle"), it) }, numbers(app), playerNumber = 0, tv, around,
                onlyThroughPhone = stream.optBoolean(ONLY_THROUGH_PHONE),
            )
            asks.by = run
            onTv = run
            syncing = sync
            sync?.begin(run, kept.kept.held)
            video = stream
            run.pickUp(kept.kept, told.tag!!.load)
        }
    }

    /** Where a cast got to without a page. It's only the place: what comes next is the viewer's to say by now. */
    private fun tellLeft(app: Context) {
        val left = keeper(app).left { VeraSaved.isOn(it.viewer, it.account) } ?: return
        keeper(app).told(left)
        PlaybackBus.pickUp(left.stream.toString())
        val place = left.place
        PlaybackBus.closed(
            place.placeMs, place.durationMs, place.ended, error = null, playbackId = place.playback, veraRendered = true, creditsAt = place.creditsAtSec,
        )
    }

    private fun leaveFound() {
        found?.over()
        found = null
    }

    /** Signed out: nothing of that account's stays */
    fun forget(context: Context) = keeper(context.applicationContext).forget()

    /** The page writes where the TV is, while what the TV plays is still the page's: before another playback takes its place */
    fun save() { onTv?.save() }

    /**
     * The page writes for another profile now. [save] came before the switch, so what's left is to stop, and to tell the page
     * that it closed, which it writes nothing for (`switchSavesUnderTheOldViewer`).
     */
    fun viewerSwitched() {
        subtitleStyle = null
        leaveFound()
        endVideo()
        publish()
    }

    /**
     * Another playback starts, here or on the TV ([playbackId]): what the TV plays stops, without telling the page it closed.
     * [token]: the transition it's the answer to.
     */
    fun makeRoom(playbackId: String, token: Int) {
        if (looking?.token != token) endLook()
        coming?.takeIf { it.playbackId != playbackId }?.replaced()
        onTv?.takeIf { it.playbackId != playbackId }?.let { onTv = null; video = null; it.makeRoom() }
        leaveFound()
        publish()
    }

    /**
     * A download plays on the phone by itself. The page has no playback for it, so what the TV plays is closed there, with its
     * place, and nothing comes after it (`closedOnlyWithNothingInItsPlace`).
     */
    fun makeRoomForDownload() {
        save()
        leaveFound()
        endVideo()
        publish()
    }

    // Vera: what the cast screen asks for. With nothing on the TV none of them does anything, but for the volume.

    override fun setPlaying(on: Boolean) { onTv?.setPlaying(on) ?: found?.setPlaying(on) }
    override fun seek(positionMs: Long) { onTv?.seek(positionMs) ?: found?.seek(positionMs) }
    override fun setSpeed(speed: Double) {
        val app = app ?: return
        val run = onTv ?: return found?.setSpeed(speed) ?: Unit
        if (run.setSpeed(speed)) video?.let { prefsOf(app, it).speed = speed.toFloat() }
    }

    override fun setVolume(volume: Double) = toTv { it.volume = volume.coerceIn(0.0, 1.0) }
    override fun setMuted(on: Boolean) = toTv { it.isMute = on }
    /** The connection can go between the check and the request: the SDK throws then */
    private fun toTv(ask: (CastSession) -> Unit) {
        val session = followed?.sessionManager?.currentCastSession?.takeIf { it.isConnected } ?: return
        try { ask(session) } catch (e: java.io.IOException) { unheard(e) } catch (e: IllegalStateException) { unheard(e) }
    }
    private fun unheard(e: Exception) {
        Log.w("VeraCast", "the TV didn't get it: ${e.javaClass.simpleName}")
        publish()
    }

    /** [url]: one of [CastUiState.subtitles]; null: off */
    override fun chooseSubtitle(url: String?) {
        syncing?.pick()
        onTv?.chooseSubtitle(url)
        video?.let { keepSubtitle(it, url) }
    }

    /** What the viewer chose for this title is what its next episode starts with, on the TV and in the phone's player */
    private fun keepSubtitle(stream: JSONObject, url: String?) {
        val app = app ?: return
        val prefs = prefsOf(app, stream)
        prefs.subtitles =
            if (url == null) SavedSubtitles.off(null, prefs.subtitles) else CastSubtitleEntry.fromStream(stream).firstOrNull { it.url == url }?.let(SavedSubtitles::on) ?: return
    }
    /** Of what the TV plays */
    private var syncing: CastSync? = null

    /** Later ([byMs] above 0) or earlier, by one tap */
    override fun shiftSubtitles(byMs: Long) {
        syncing?.press()
        onTv?.shiftSubtitles(byMs)
    }
    override fun resetTiming() {
        syncing?.again()
        onTv?.resetTiming()
    }
    override fun setAutoSync(on: Boolean) { syncing?.turn(on) }
    /** [linePercent]: how far down the picture they are; null: where the file says */
    override fun setSubtitleStyle(look: CastSubtitleLook, linePercent: Int?) {
        val app = app ?: return
        val stream = video ?: return
        if (onTv?.setSubtitleStyle(look, linePercent) != true) return
        subtitleStyle = Style(look, linePercent)
        prefsOf(app, stream).subtitleSize = look.size
    }
    /** What was last set there, for the videos after this one, for as long as the TV is connected. (The size is kept for good.) */
    private class Style(val look: CastSubtitleLook, val linePercent: Int?)
    private var subtitleStyle: Style? = null
    /** After [CastUiState.subtitlesFailed] */
    override fun retrySubtitles() {
        syncing?.pick()
        onTv?.retrySubtitles()
    }

    override fun chooseAudio(id: String) {
        val run = onTv ?: return
        val app = app ?: return
        if (!run.chooseAudio(id)) return
        // (for its next episode too, as in the phone's player)
        val language = run.state.extras.audio.firstOrNull { it.id == id }?.language ?: return
        video?.let { prefsOf(app, it).apply { audioLanguage = language; lastAudio = language } }
    }

    /** The same episode from another stream, at the same place. After a failure nothing is on the TV any more: then it's asked again. */
    override fun chooseStream(link: String) {
        val run = onTv ?: return askAgain { it.again(link) }
        if (run.state.extras.streams.any { it.link == link && !it.current }) goTo(run, CastTransition.Kind.STREAM, link)
    }

    override fun next() {
        val run = onTv ?: return
        if (run.state.extras.next != null && video?.let(::guest) == false) goTo(run, CastTransition.Kind.NEXT, null)
    }

    private fun goTo(run: CastRun, kind: CastTransition.Kind, link: String?) {
        val stream = video ?: return
        // (with no page to look, what plays plays on)
        if (PlaybackBus.listener == null) return
        val end = run.leave() ?: return
        onTv = null
        video = null
        lookFor(kind, run.state, CastLooking.Ask(stream, end.placeMs, end.durationMs, link), end)
    }

    override fun cancelTransition() = endLook()

    override fun retry() = askAgain { it.again() }

    /** After a look that failed */
    private fun askAgain(anew: (CastLooking) -> CastLooking?) {
        val page = VeraSaved.stremio ?: return
        if (session() == null) return
        val look = looking?.let(anew) ?: return
        looking = look
        look.asked(PlaybackBus.beginTransition(look))
        publish()
        page.playAgain(look.ask.stream.optString("hash"), look.token)
    }

    /**
     * The phone's player goes on where the TV is, as the same playback for the page (`movingKeepsEverything`). The connection
     * ends: the viewer is done with that TV, and the next video would go there. Nothing while it reconnects: the TV would play on.
     */
    override fun watchOnPhone() {
        val run = onTv ?: return
        val stream = video ?: return
        val app = app ?: return
        val end = run.leave() ?: return
        onTv = null
        video = null
        val back = run.state.extras.forPhone(stream, end.placeMs, run.state.choice, run.loadNumber)
        PlaybackBus.moved(run.playbackId, null)
        followed?.sessionManager?.endCurrentSession(true)
        publish()
        if (!PlayerActivity.start(app, back.toString())) closed(end, run.playbackId, target = null)
    }

    /** Ends the video. The TV stays connected. */
    override fun stop() {
        found?.stop()
        endVideo()
    }

    /** One of Vera's */
    private fun endVideo() {
        callOff(coming)
        endLook()
        onTv?.stop()
    }

    /** Ends the video, and the connection with it */
    override fun disconnect() {
        stop()
        followed?.sessionManager?.endCurrentSession(true)
    }
}

/** What casting uses: Google's standard receiver, and Vera's own screen for the phone ([CastControls]). The notification is Vera's own too (CastService.kt). */
class CastSetup : OptionsProvider {
    override fun getCastOptions(context: Context): CastOptions = CastOptions.Builder()
        .setReceiverApplicationId(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID)
        .setCastMediaOptions(
            CastMediaOptions.Builder()
                .setExpandedControllerActivityClassName(CastControls::class.java.name)
                .setNotificationOptions(null)
                .build(),
        )
        .build()

    override fun getAdditionalSessionProviders(context: Context): List<SessionProvider>? = null
}
