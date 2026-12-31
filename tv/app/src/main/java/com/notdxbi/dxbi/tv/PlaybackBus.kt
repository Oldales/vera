package com.notdxbi.dxbi.tv

import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import org.json.JSONObject
import com.notdxbi.dxbi.tv.playback.CoordinatorClock
import com.notdxbi.dxbi.tv.playback.CoordinatorScheduler
import com.notdxbi.dxbi.tv.playback.FallbackCoverPort
import com.notdxbi.dxbi.tv.playback.NoOpCoordinatorScheduler
import com.notdxbi.dxbi.tv.playback.NoOpFallbackCoverPort
import com.notdxbi.dxbi.tv.playback.PlaybackTransitionCoordinator
import com.notdxbi.dxbi.tv.playback.TransitionHost

/**
 * The player tells the main screen where it is, so Stremio keeps the watch progress.
 *
 * The stream being played and how it closed are kept here rather than in the page or the main
 * screen: Android can restart the page (and MainActivity recreates itself) while a video plays,
 * and the restarted page picks them up from here.
 *
 * Process-scoped facade delegating transition covers, launch timeouts, and fallback state to
 * [PlaybackTransitionCoordinator].
 */
object PlaybackBus {
    interface Listener {
        fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double = 0.0, seek: Boolean = false)
        fun onClosed()
        fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String = "")
        fun onPartyLeave()
        fun onCancelNext(nextToken: Int) {}
        fun onPlayerShown(playbackId: String) {}
        fun onMoved(playbackId: String, veraTarget: String) {}
        fun onPickedUp() {}
        fun onTransitionAwake(awake: Boolean) {}
        fun onFallbackLaunch(json: String) {}
        fun onFallbackCancelled(token: Int) {}
    }

    const val FALLBACK_EXPIRE_MS = PlaybackTransitionCoordinator.FALLBACK_EXPIRE_MS

    /** The open player, for what the page's watch party asks of it */
    @Volatile
    var player: PlayerActivity? = null

    /** Vera: what plays on a TV, or is on its way there (a phone's Cast.kt): the page's messages for it go there */
    interface ControlSink {
        /** Main thread */
        fun matches(playbackId: String): Boolean
        fun control(json: String)
    }

    @Volatile
    var cast: ControlSink? = null

    @Volatile
    var listener: Listener? = null

    /** What the page handed to the player (its route and video included), while it plays */
    @Volatile
    var activePlayback: String? = null
        private set

    @Volatile
    private var pendingClose: String? = null

    /** Vera: the stream the phone player's Quality picked (its page link), sent with the close */
    @Volatile
    var veraSwitch: String? = null

    /** Vera: display label of the chosen Quality stream, shown on the in-player transition cover */
    @Volatile
    var veraSwitchLabel: String? = null

    /** Vera: an offer's pick (a slow connection), not the viewer's from the menu: the most what plays instead may weigh, in Mbit/s; 0: no limit */
    @Volatile
    var veraSwitchMaxMbps: Double = 0.0

    /** Vera: that offer was the loading screen's: the switch is for this playback only (the page's veraLast.lend) */
    @Volatile
    var veraSwitchSlowStart: Boolean = false

    /** Vera (A2): the offer was "Try another source" (same-quality alternate host, exact link, lent, increments sourceTries) */
    @Volatile
    var veraSwitchSource: Boolean = false

    /** Vera (A2): play the exact prepared link without substituting another copy */
    @Volatile
    var veraSwitchExact: Boolean = false

    private fun clearSwitch() {
        veraSwitch = null
        veraSwitchLabel = null
        veraSwitchMaxMbps = 0.0
        veraSwitchSlowStart = false
        veraSwitchSource = false
        veraSwitchExact = false
    }

    internal var clock: () -> Long = { SystemClock.elapsedRealtime() }

    private class MainHandlerScheduler : CoordinatorScheduler {
        private val handler: Handler? by lazy {
            try {
                Looper.getMainLooper()?.let(::Handler)
            } catch (_: Throwable) {
                null
            }
        }
        private val pending = mutableMapOf<String, Runnable>()

        override fun schedule(id: String, delayMs: Long, action: () -> Unit): CoordinatorScheduler.Cancellable {
            val h = handler ?: return NoOpCoordinatorScheduler.schedule(id, delayMs, action)
            lateinit var runnable: Runnable
            runnable = Runnable {
                val current = synchronized(pending) {
                    if (pending[id] === runnable) {
                        pending.remove(id)
                        true
                    } else {
                        false
                    }
                }
                if (current) action()
            }
            val old = synchronized(pending) { pending.put(id, runnable) }
            if (old != null) h.removeCallbacks(old)
            h.postDelayed(runnable, delayMs)
            return object : CoordinatorScheduler.Cancellable {
                override fun cancel() {
                    val removed = synchronized(pending) {
                        if (pending[id] === runnable) pending.remove(id) else null
                    }
                    if (removed != null) h.removeCallbacks(removed)
                }
            }
        }

        override fun cancel(id: String) {
            val removed = synchronized(pending) { pending.remove(id) }
            if (removed != null) handler?.removeCallbacks(removed)
        }
    }

    private val defaultScheduler: CoordinatorScheduler = MainHandlerScheduler()

    private val coordinatorCallbacks = object : PlaybackTransitionCoordinator.Callbacks {
        override fun hasListener(): Boolean = listener != null
        override fun ownsPlayback(playbackId: String): Boolean = PlaybackBus.ownsPlayback(playbackId)
        override fun isPlaybackActive(json: String): Boolean = activePlayback == json
        override fun isPlayerActive(playbackId: String): Boolean =
            playbackId.isNotEmpty() && player?.playbackIdForBus() == playbackId
        override fun takeQueuedClose(playbackId: String): Boolean = PlaybackBus.takeQueuedClose(playbackId)
        override fun closeAbandonedPlayback(playbackId: String, startMs: Long) {
            if (playbackId.isNotEmpty() && PlaybackBus.ownsPlayback(playbackId)) {
                closed(startMs, 0L, ended = false, error = null, playbackId = playbackId)
            }
        }
        override fun onCancelNext(token: Int) { listener?.onCancelNext(token) }
        override fun onPlayerShown(playbackId: String) { listener?.onPlayerShown(playbackId) }
        override fun onTransitionAwake(awake: Boolean) { listener?.onTransitionAwake(awake) }
        override fun onFallbackLaunch(json: String) { listener?.onFallbackLaunch(json) }
        override fun onFallbackCancelled(token: Int) { listener?.onFallbackCancelled(token) }
    }

    internal val coordinator = PlaybackTransitionCoordinator(
        clock = object : CoordinatorClock {
            override fun elapsedMs(): Long = clock()
        },
        scheduler = defaultScheduler,
        fallbackCover = NoOpFallbackCoverPort,
        callbacks = coordinatorCallbacks,
        parsePlayToken = ::playToken,
    )

    var fallbackCover: FallbackCoverPort
        get() = coordinator.fallbackCover
        set(value) { coordinator.fallbackCover = value }

    internal var scheduler: CoordinatorScheduler
        get() = coordinator.scheduler
        set(value) { coordinator.scheduler = value }

    private data class PendingControl(val cmd: String, val playbackId: String, val json: String, val atMs: Long)
    private val pendingControls = mutableListOf<PendingControl>()
    private var queuedClose: PendingControl? = null

    // The native player survives a WebView reload. Keep the elapsed playback with its handoff.
    private var playingAt: Long? = null
    private var playedMs = 0L

    private fun activePlaybackId(): String = try {
        JSONObject(activePlayback ?: "{}").optString("playbackId")
    } catch (_: Exception) {
        ""
    }

    /**
     * The title (meta id, the page's `veraTitle`) of what plays; null when nothing does or the handoff carries none.
     * Series merge (REV 206): a late split verdict tells another title's small window apart.
     */
    fun playingTitle(): String? {
        val json = activePlayback ?: return null
        return try {
            JSONObject(json).optString("veraTitle").takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        }
    }

    fun playing(isPlaying: Boolean) {
        val now = clock()
        playingAt?.let { playedMs += now - it }
        playingAt = if (isPlaying) now else null
    }

    fun started(json: String) {
        playingAt = null
        playedMs = 0L
        activePlayback = json
        pendingClose = null
        clearSwitch()
        val newPid = try { JSONObject(json).optString("playbackId") } catch (_: Exception) { "" }
        synchronized(this) {
            val now = clock()
            pendingControls.removeAll { now - it.atMs > 15_000L }
            if (queuedClose?.playbackId != newPid) queuedClose = null
        }
    }

    fun ownsPlayback(playbackId: String): Boolean =
        activePlayback != null && playbackId == activePlaybackId()

    fun closed(positionMs: Long, durationMs: Long, ended: Boolean, error: String?, next: Boolean = false, playbackId: String? = null, veraFailed: String? = null, veraRendered: Boolean = false, veraLogCode: Int? = null, creditsAt: Double = 0.0, nextToken: Int = 0, veraAtZero: Boolean = false, veraTarget: String? = null, veraHeard: String? = null): Boolean {
        if (activePlayback == null) return false
        val stream = try { JSONObject(activePlayback ?: "{}") } catch (_: Exception) { JSONObject() }
        if (playbackId != null && playbackId != stream.optString("playbackId")) return false
        playing(false)
        val closedPid = stream.optString("playbackId")
        pendingClose = JSONObject()
            .put("timeMs", positionMs)
            .put("durationMs", durationMs)
            .put("ended", ended)
            .put("next", next)
            .put("veraSwitch", veraSwitch ?: JSONObject.NULL)
            .apply {
                if (veraSwitch != null && veraSwitchMaxMbps > 0.0 && veraSwitchMaxMbps.isFinite()) put("veraSwitchMaxMbps", veraSwitchMaxMbps)
                if (veraSwitch != null && veraSwitchSlowStart) put("veraSwitchSlowStart", true)
                if (veraSwitch != null && veraSwitchSource) put("veraSwitchSource", true)
                if (veraSwitch != null && veraSwitchExact) put("veraSwitchExact", true)
            }
            .put("veraFailed", veraFailed ?: JSONObject.NULL)
            .put("veraRendered", veraRendered)
            .put("veraNativePlayedMs", playedMs)
            .put("veraLogCode", veraLogCode ?: JSONObject.NULL)
            // (Vera: the player's own credits start, seconds: the page's finished rule, when it has none of its own)
            .put("creditsAt", if (creditsAt > 0.0 && creditsAt.isFinite()) creditsAt else 0.0)
            .put("veraLogRetry", stream.optBoolean("veraLogRetry"))
            .put("veraLogAttempt", stream.optString("veraLogAttempt"))
            .put("veraLogKind", stream.optString("veraLogKind"))
            .put("veraLogTitle", stream.optString("veraLogTitle"))
            .put("veraTitle", stream.optString("veraTitle"))
            .put("veraLogAccount", stream.optString("veraLogAccount"))
            .put("veraNext", stream.optJSONArray("veraNext"))
            .put("veraMirrors", stream.optJSONArray("veraMirrors"))
            .put("veraTried", stream.optJSONArray("veraTried"))
            .put("qualities", stream.optJSONArray("qualities"))
            .put("veraRelease", stream.optString("veraRelease"))
            .put("error", error ?: JSONObject.NULL)
            .put("hash", stream.optString("hash"))
            .put("playbackId", closedPid)
            .put("viewer", stream.optString("viewer"))
            .put("videoId", stream.optString("videoId"))
            // (Vera: for a page restarted after the close: a stream the viewer tapped, and where this one was to start)
            .put("veraManual", stream.opt("veraManual"))
            .put("startMs", stream.opt("startMs"))
            .put("veraFromZero", stream.opt("veraFromZero"))
            // (Vera, M6: a direct resume's route, title, viewer and account, so a page restarted after the close still
            // fails a dead route and falls back; the page takes it back only for the same viewer and account)
            .apply { stream.optJSONObject("veraResume")?.let { put("veraResume", it) } }
            // (Vera, REV 128: the phone's "Starting next episode…" screen this Play Next belongs to)
            .apply { if (nextToken > 0) put("nextToken", nextToken) }
            // (Vera, REV 140: the player was really at 0:00, played and brought back there, not a close before the start)
            .apply { if (veraAtZero) put("veraAtZero", true) }
            // (Vera: "Cast" when it played on a TV last: what comes after it plays there too)
            .apply { if (veraTarget != null) put("veraTarget", veraTarget) }
            // (Vera: the language heard at the end, when the sound came from another copy: CLOSE_OPTIONAL_FIELDS in contract.js)
            .apply { if (!veraHeard.isNullOrEmpty()) put("veraHeard", veraHeard) }
            .toString()
        activePlayback = null
        clearSwitch()
        synchronized(this) {
            pendingControls.clear()
            queuedClose = null
        }
        coordinator.cancelMainLaunchTimeout(closedPid.ifEmpty { null })
        listener?.onClosed()
        return true
    }

    /**
     * Vera: what plays goes on somewhere else: on a TV ("Cast"), or in the phone's player again (null). The page looks for the
     * next episode among what can play there, and a page that restarts picks it up as playing there.
     */
    fun moved(playbackId: String, veraTarget: String?) {
        if (!ownsPlayback(playbackId)) return
        val stream = JSONObject(activePlayback ?: return)
        if (veraTarget == null) stream.remove("veraTarget") else stream.put("veraTarget", veraTarget)
        activePlayback = stream.toString()
        // (what the TV plays isn't the phone's own played time)
        if (veraTarget != null) playing(false)
        listener?.onMoved(playbackId, veraTarget.orEmpty())
    }

    /**
     * Vera: a playback from before Vera was closed goes on, or its end is told now ([closed]). The page doesn't know it any
     * more: it takes it from here, as it does when it restarts while a video plays.
     */
    fun pickUp(json: String) {
        started(json)
        listener?.onPickedUp()
    }

    // -----------------------------------------------------------------------------------------
    // Transition, cover, launch, and fallback facade (delegated to PlaybackTransitionCoordinator)
    // -----------------------------------------------------------------------------------------

    fun allocateToken(): Int = coordinator.allocateToken()

    fun allocateCoverToken(): Int = coordinator.allocateCoverToken()

    fun beginFallbackCover(label: String, instant: Boolean = true): Int? =
        coordinator.beginFallbackCover(label, instant)

    fun isTransitionAwake(): Boolean = coordinator.isTransitionAwake()

    fun setTransitionForeground(host: TransitionHost, foreground: Boolean) =
        coordinator.setTransitionForeground(host, foreground)

    fun beginTransition(host: TransitionHost, foreground: Boolean = true, label: String = PlaybackTransitionCoordinator.DEFAULT_COVER_LABEL): Int =
        coordinator.beginTransition(host, foreground, label)

    fun abortTransition(token: Int) = coordinator.abortTransition(token)

    fun hasTransition(): Boolean = coordinator.hasTransition()

    fun hasActiveCover(): Boolean = coordinator.hasActiveCover()

    fun ownsTransition(token: Int): Boolean = coordinator.ownsToken(token)

    fun playToken(json: String): Int = try { JSONObject(json).optInt("nextToken") } catch (_: Exception) { 0 }

    fun shouldDropPlay(json: String): Boolean = coordinator.shouldDropPlay(playToken(json))

    fun isCoverCancelled(token: Int): Boolean = coordinator.isCoverCancelled(token)

    fun dismissCover(token: Int, snap: Boolean = false) = coordinator.dismissCover(token, snap)

    fun fallbackTransition(token: Int, label: String? = null): Boolean = coordinator.fallbackTransition(token, label)

    fun fallbackLaunch(token: Int, json: String? = null, label: String? = null): Boolean =
        coordinator.fallbackLaunch(token, json, label)

    fun takeOverLingeringCover(rawToken: Int, label: String = PlaybackTransitionCoordinator.DEFAULT_COVER_LABEL) =
        coordinator.takeOverLingeringCover(rawToken, label)

    fun hasFallback(token: Int): Boolean = coordinator.hasFallback(token)

    fun isFallbackCurrent(token: Int): Boolean = coordinator.isFallbackCurrent(token)

    fun consumeFallbackForPlay(token: Int): Int = coordinator.consumeFallbackForPlay(token)

    fun cancelFallback(expectedToken: Int? = null): Boolean = coordinator.cancelFallback(expectedToken)

    fun cancelActiveFallbackOrCover(): Boolean = coordinator.cancelActiveFallbackOrCover()

    fun onFallbackCoverCancelled(token: Int) = coordinator.onFallbackCoverCancelled(token)

    fun dismissAllTransitions(seamless: Boolean = false, keepToken: Int = 0) =
        coordinator.dismissAllTransitions(seamless, keepToken)

    fun cancelTransition(token: Int): Boolean = coordinator.cancelTransition(token)

    fun endTransition(token: Int) = coordinator.endTransition(token)

    fun pageGone() = coordinator.pageGone()

    fun handoffToNext(json: String): Boolean {
        val parsed = try { JSONObject(json) } catch (_: Exception) { null }
        val token = parsed?.optInt("nextToken") ?: 0
        val playbackId = parsed?.optString("playbackId").orEmpty()
        val startMs = parsed?.optLong("startMs") ?: 0L
        return coordinator.handoffToNext(json, token, playbackId, startMs)
    }

    fun onHandoffDeferred(handoffToken: Int) = coordinator.onHandoffDeferred(handoffToken)

    fun onHandoffLaunchStarted(handoffToken: Int) = coordinator.onHandoffLaunchStarted(handoffToken)

    fun registerHandoff(token: Int): Boolean = coordinator.registerHandoff(token)

    fun handoffRegistered(token: Int): Boolean = coordinator.handoffRegistered(token)

    fun completeHandoff(token: Int, seamless: Boolean = true) = coordinator.completeHandoff(token, seamless)

    fun cancelHandoff(token: Int) = coordinator.cancelHandoff(token)

    fun detachTransition(host: TransitionHost) = coordinator.detachTransition(host)

    fun armMainLaunchTimeout(playbackId: String, json: String, startingToken: Int, onTimeout: () -> Unit) =
        coordinator.armMainLaunchTimeout(playbackId, json, startingToken, onTimeout)

    fun cancelMainLaunchTimeout(playbackId: String? = null) = coordinator.cancelMainLaunchTimeout(playbackId)

    fun onPlayerRegistered(playbackId: String) = coordinator.onPlayerRegistered(playbackId)

    fun armFirstDrawTimeout(watchKey: Any, canWait: () -> Boolean, onTimeout: () -> Unit) =
        coordinator.armFirstDrawTimeout(watchKey, canWait, onTimeout)

    fun pauseFirstDrawTimeout(watchKey: Any) = coordinator.pauseFirstDrawTimeout(watchKey)

    fun onPlayerShown(watchKey: Any, incomingHandoffToken: Int, startingToken: Int, playbackId: String) =
        coordinator.onPlayerShown(watchKey, incomingHandoffToken, startingToken, playbackId)

    fun dispatchControl(json: String) {
        val parsed = try { JSONObject(json) } catch (_: Exception) { null }
        val cmd = parsed?.optString("cmd").orEmpty()
        val pid = parsed?.optString("playbackId").orEmpty()
        // (while the phone's player hands its video over, both have it)
        val toCast = cast?.takeIf { pid.isNotEmpty() && it.matches(pid) }
        toCast?.control(json)
        val target = player
        if (target != null && !target.isClosing &&
            (if (cmd == "close" && pid.isNotEmpty()) target.playbackIdForBus() == pid else target.matchesPlaybackId(pid))) {
            target.runOnUiThread { target.control(json) }
            return
        }
        if (toCast != null) return
        val queueClose = cmd == "close" && pid.isNotEmpty() && pid == activePlaybackId() &&
            (target == null || target.isClosing || target.playbackIdForBus() != pid)
        if (!queueClose && cmd !in setOf("skips", "subtitles", "party", "next")) return
        synchronized(this) {
            val liveTarget = player
            val now = clock()
            if (cmd == "close") {
                if (pid == activePlaybackId()) queuedClose = PendingControl(cmd, pid, json, now)
                return
            }
            liveTarget?.takeIf { !it.isClosing && it.matchesPlaybackId(pid) }?.let { live ->
                live.runOnUiThread { live.control(json) }
                return
            }
            pendingControls.removeAll { now - it.atMs > 15_000L }
            pendingControls.add(PendingControl(cmd, pid, json, now))
            while (pendingControls.size > 16) pendingControls.removeAt(0)
        }
    }

    fun takeQueuedClose(pid: String): Boolean {
        if (pid.isEmpty()) return false
        return synchronized(this) {
            if (queuedClose?.playbackId != pid) return false
            queuedClose = null
            true
        }
    }

    fun drainControls(): List<String> = drainControls(player?.playbackIdForBus().orEmpty())

    fun drainControls(targetPid: String): List<String> = synchronized(this) {
        val now = clock()
        pendingControls.removeAll { now - it.atMs > 15_000L }
        val items = mutableListOf<String>()
        pendingControls.removeAll {
            val matches = it.playbackId.isEmpty() || it.playbackId == targetPid
            if (matches) items.add(it.json)
            matches
        }
        // A deferred launch can wait in the background indefinitely. Back belongs to that launch until it is replaced.
        queuedClose?.takeIf { it.playbackId == targetPid }?.let {
            items.add(it.json)
            queuedClose = null
        }
        items
    }

    @Synchronized
    fun takePendingClose(): String? = pendingClose.also { pendingClose = null }

    internal fun reset() {
        synchronized(this) {
            player = null
            cast = null
            listener = null
            activePlayback = null
            pendingClose = null
            clearSwitch()
            pendingControls.clear()
            queuedClose = null
            playingAt = null
            playedMs = 0L
            clock = { SystemClock.elapsedRealtime() }
        }
        coordinator.reset()
        coordinator.scheduler = defaultScheduler
        coordinator.fallbackCover = NoOpFallbackCoverPort
    }
}

object BuildConfigVersion {
    fun name(context: Context): String = try {
        context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "0"
    } catch (_: PackageManager.NameNotFoundException) {
        "0"
    }
}
