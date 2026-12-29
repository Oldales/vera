package com.notdxbi.dxbi.tv.playback

import android.app.Activity
import android.content.Context
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Display
import android.view.View
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.ForwardingRenderer
import androidx.media3.exoplayer.Renderer
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt

/** Closed while the TV changes its picture. Read on the player's thread; opens by itself after [MOST_MS], whatever happens */
internal class VeraStartGate(open: Boolean, private val clock: () -> Long = SystemClock::elapsedRealtime) {
    @Volatile var open = open
    @Volatile private var asked = -1L

    fun lets(): Boolean {
        if (open) return true
        val now = clock()
        if (asked < 0L) asked = now
        if (now - asked >= MOST_MS) open = true
        return open
    }

    companion object {
        const val MOST_MS = 8_000L
    }
}

/**
 * A picture or sound renderer that isn't ready until [gate] opens. The picture still unpacks its first frame (PlayerView's
 * shutter hides it). The sound does nothing at all: HDMI has none while the TV changes, and an AudioTrack that can't open
 * fails the whole stream.
 */
@OptIn(UnstableApi::class)
internal class VeraHeldRenderer(renderer: Renderer, private val gate: VeraStartGate) : ForwardingRenderer(renderer) {
    private val sound = renderer.trackType == C.TRACK_TYPE_AUDIO

    override fun render(positionUs: Long, elapsedRealtimeUs: Long) {
        if (sound && !gate.lets()) return
        super.render(positionUs, elapsedRealtimeUs)
    }

    override fun isReady(): Boolean = gate.lets() && super.isReady()
}

/** What [VeraFilmCore] asks of Android's display, window and main-thread clock (faked in unit tests) */
internal interface VeraFilmPort {
    val sdk: Int
    val displayId: Int
    fun preference(): Int
    fun modes(homeId: Int): List<VeraMode>
    fun currentModeId(): Int
    fun shownModeId(targetId: Int): Int
    fun describe(id: Int): String
    fun preferredModeId(): Int
    fun setPreferredModeId(id: Int)
    fun canTouchWindow(): Boolean
    fun listen(onChanged: (displayId: Int) -> Unit)
    fun unlisten()
    fun now(): Long
    fun post(action: Runnable)
    fun postDelayed(action: Runnable, delayMs: Long)
    fun removeCallbacks(action: Runnable)
    fun removeAllCallbacks()
    fun log(message: String)
    fun setNoisy(enabled: Boolean)
    fun setShutterVisible(visible: Boolean)
}

/** State shared between consecutive TV players in one process (handed over across Next episode) */
internal class VeraFilmShared {
    /** The mode at home and the one a player on screen asks for. Main thread */
    var held: Pair<Int, Int>? = null
    var holder: WeakReference<VeraFilmCore>? = null
}

/**
 * Coordinates [VeraFilmMode] and [VeraModeHold] against a [VeraFilmPort]. Pure of Android views/display APIs so unit tests
 * can drive it with a display that answers late, never, twice or flaps.
 */
@OptIn(UnstableApi::class)
internal class VeraFilmCore(
    private val port: VeraFilmPort,
    switch: Boolean,
    private val refused: MutableSet<Int>,
    private val shared: VeraFilmShared,
) {
    val may: Boolean = VeraFilmMode.allowed(port.sdk, port.preference(), switch) && port.modes(port.currentModeId()).size > 1
    private val hold = VeraModeHold(may, port.currentModeId(), shared.held.takeIf { port.currentModeId() == it?.second })
    internal val gate = VeraStartGate(hold.free, port::now)
    private val times = ConcurrentHashMap<Int, Long>()
    private val posted = AtomicBoolean(false)
    private var drawn = false
    private var stopped = false
    private var noisyOff = false
    private var askedAt = 0L
    private var cover: WeakReference<VeraFilmCore>? = null

    private val tick = Runnable {
        hold.tick(port.now())
        follow()
    }
    private val noisyAgain = Runnable {
        noisyOff = false
        port.setNoisy(true)
    }

    /** An MKV's video track says how long its pictures last, on the loading thread: well before the player knows its tracks.
     *  Null when nothing is to be done with it, so that nothing is read */
    val frameTime: ((track: Int, ns: Long) -> Unit)? = if (!may) null else { track, ns ->
        times[track] = ns
        val valid = VeraFilmMode.known(ns)
        if (valid != null && !posted.getAndSet(true)) port.post(Runnable { decide(valid) })
    }

    init {
        if (may) {
            cover = shared.holder?.takeIf { it.get() !== this }
            // (the same request from this window's first frame on: the TV has no reason to change between two episodes)
            if (hold.ask != 0) request()
            port.listen(::onDisplayChanged)
        }
    }

    fun held(renderer: Renderer): Renderer = if (may) VeraHeldRenderer(renderer, gate) else renderer

    fun started() {
        if (!may) return
        // (a TV that goes silent as it changes looks to Android like headphones pulled out, which pauses the video)
        if (!gate.open) {
            noisyOff = true
            port.setNoisy(false)
        }
        follow()
    }

    fun onTracksChanged(tracks: Tracks) {
        if (stopped || hold.decided || tracks.isEmpty) return
        decide(filmOf(tracks))
    }

    fun onRenderedFirstFrame() {
        if (stopped) return
        drawn = true
        if (!gate.open) port.setShutterVisible(true)
    }

    internal fun onDisplayChanged(id: Int) {
        if (stopped || id != port.displayId) return
        hold.display(port.shownModeId(hold.target), port.now())
        follow()
    }

    internal fun decide(film: Long?) {
        if (stopped || hold.decided) return
        val all = port.modes(hold.home)
        val home = all.firstOrNull { it.id == hold.home } ?: all.firstOrNull { it.id == port.currentModeId() }
        val pick = if (home == null) null else VeraFilmMode.choose(film, home, all.filter { it.id !in refused })
        askedAt = port.now()
        hold.decide(pick?.id ?: 0, askedAt)
        request()
        port.log("film ${film?.let { "%.3f".format(1e9 / it) } ?: "of unknown rate"}: ${pick?.let { "asks for ${port.describe(it.id)}" } ?: "asks for nothing"}, TV at ${port.describe(port.currentModeId())}")
        follow()
    }

    private fun filmOf(tracks: Tracks): Long? {
        val formats = tracks.groups.filter { it.type == C.TRACK_TYPE_VIDEO }
            .flatMap { group -> (0 until group.length).filter(group::isTrackSelected).map(group::getTrackFormat) }
        // (HLS can hold qualities at 30 and at 60: no one rate, so none)
        return formats.map { VeraFilmMode.ofRate(it.frameRate) ?: times[it.id?.substringAfterLast(':')?.toIntOrNull()]?.let(VeraFilmMode::known) }
            .distinct().singleOrNull()
    }

    /** What the hold says now, on the window and at the gate */
    private fun follow() {
        if (stopped) return
        request()
        port.removeCallbacks(tick)
        hold.due()?.let { port.postDelayed(tick, (it - port.now()).coerceAtLeast(0)) }
        if (!hold.free || !hold.decided || gate.open) return
        if (hold.refused != 0) refused += hold.refused
        port.log("TV at ${port.describe(port.currentModeId())} after ${port.now() - askedAt} ms${if (hold.refused != 0) ", refused ${port.describe(hold.refused)}" else ""}")
        gate.open = true
        if (drawn) port.setShutterVisible(false)
        if (noisyOff) port.postDelayed(noisyAgain, NOISY_MS)
    }

    private fun request() {
        if (port.canTouchWindow() && port.preferredModeId() != hold.ask) port.setPreferredModeId(hold.ask)
        val next = hold.handOver()
        val last = shared.holder?.get()
        if (next != null) {
            shared.held = next
            shared.holder = WeakReference(this)
        } else if (last === this || hold.decided && last?.stopped != false) {
            // (a closed player's window can still be under this one, and Android goes by the first one that asks)
            if (last !== this) last?.letGo()
            letGoCovered()
            shared.held = null
            shared.holder = null
        }
    }

    private fun letGoCovered() {
        var prev = cover?.get()
        cover = null
        while (prev != null && prev !== this && prev.stopped) {
            prev.letGo()
            val earlier = prev.cover?.get()
            prev.cover = null
            prev = earlier
        }
    }

    private fun letGo() {
        if (port.canTouchWindow() && port.preferredModeId() != 0) port.setPreferredModeId(0)
    }

    fun leave() {
        if (!may) return
        hold.leave()
        follow()
    }

    fun back() {
        if (!may) return
        hold.back()
        follow()
    }

    /** The player is gone. Its window may cover the next one's start, so it goes on asking: Android forgets that with the window */
    fun release() {
        if (stopped) return
        stopped = true
        gate.open = true
        port.removeAllCallbacks()
        if (may) port.unlisten()
    }

    companion object {
        internal const val NOISY_MS = 1_000L
    }
}

/**
 * The TV app: a film plays at its own frame rate, so a 23.976 one doesn't judder at 60 Hz. The window asks for a mode
 * (preferredDisplayModeId) as soon as the file says its rate, and the player waits for the TV. Android takes the mode back by
 * itself once no window on screen asks for it: closed, in the background, even after a crash. [switch]: Vera's own setting,
 * for Android before 12.
 */
@OptIn(UnstableApi::class)
internal class VeraFilmDisplay(private val activity: Activity, private val shutter: () -> View?, switch: Boolean) {
    private val displays = activity.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
    @Suppress("DEPRECATION")
    private val display: Display = activity.windowManager.defaultDisplay
    private val main = Handler(Looper.getMainLooper())
    private var exo: ExoPlayer? = null
    private var listener: DisplayManager.DisplayListener? = null

    private val core = VeraFilmCore(
        port = object : VeraFilmPort {
            override val sdk: Int get() = Build.VERSION.SDK_INT
            override val displayId: Int get() = display.displayId

            override fun preference(): Int =
                if (Build.VERSION.SDK_INT >= 31) displays.matchContentFrameRateUserPreference else -1

            override fun modes(homeId: Int): List<VeraMode> {
                val all = display.supportedModes
                val home = all.firstOrNull { it.modeId == homeId } ?: display.mode
                val seamless = if (Build.VERSION.SDK_INT >= 31) home.alternativeRefreshRates.map(::rate) else emptyList()
                return all.map { m ->
                    VeraMode(
                        m.modeId, m.physicalWidth, m.physicalHeight, rate(m.refreshRate),
                        hdr = Build.VERSION.SDK_INT < 34 || m.supportedHdrTypes.toSet().containsAll(home.supportedHdrTypes.toSet()),
                        free = rate(m.refreshRate) in seamless,
                    )
                }
            }

            override fun currentModeId(): Int = display.mode.modeId

            /** (a TV that comes back after the change can have new numbers for the same modes) */
            override fun shownModeId(targetId: Int): Int {
                val mode = display.mode
                val target = display.supportedModes.firstOrNull { it.modeId == targetId } ?: return mode.modeId
                val same = mode.physicalWidth == target.physicalWidth && mode.physicalHeight == target.physicalHeight && rate(mode.refreshRate) == rate(target.refreshRate)
                return if (same) target.modeId else mode.modeId
            }

            override fun describe(id: Int): String = display.supportedModes.firstOrNull { it.modeId == id }
                ?.let { "${it.physicalWidth}x${it.physicalHeight}@%.3f".format(it.refreshRate) } ?: "mode $id"

            override fun preferredModeId(): Int = activity.window.attributes.preferredDisplayModeId

            override fun setPreferredModeId(id: Int) {
                activity.window.attributes = activity.window.attributes.apply { preferredDisplayModeId = id }
            }

            override fun canTouchWindow(): Boolean = !activity.isDestroyed

            override fun listen(onChanged: (Int) -> Unit) {
                val l = object : DisplayManager.DisplayListener {
                    override fun onDisplayAdded(id: Int) = Unit
                    override fun onDisplayRemoved(id: Int) = Unit
                    override fun onDisplayChanged(id: Int) = onChanged(id)
                }
                listener = l
                displays.registerDisplayListener(l, main)
            }

            override fun unlisten() {
                listener?.let(displays::unregisterDisplayListener)
                listener = null
            }

            override fun now(): Long = SystemClock.elapsedRealtime()
            override fun post(action: Runnable) { main.post(action) }
            override fun postDelayed(action: Runnable, delayMs: Long) { main.postDelayed(action, delayMs) }
            override fun removeCallbacks(action: Runnable) { main.removeCallbacks(action) }
            override fun removeAllCallbacks() { main.removeCallbacksAndMessages(null) }
            override fun log(message: String) { Log.i(TAG, message) }
            override fun setNoisy(enabled: Boolean) { exo?.setHandleAudioBecomingNoisy(enabled) }
            override fun setShutterVisible(visible: Boolean) {
                shutter()?.visibility = if (visible) View.VISIBLE else View.INVISIBLE
            }
        },
        switch = switch,
        refused = refused,
        shared = shared,
    )

    val frameTime: ((track: Int, ns: Long) -> Unit)? get() = core.frameTime
    fun held(renderer: Renderer): Renderer = core.held(renderer)

    fun started(player: ExoPlayer) {
        if (!core.may) return
        exo = player
        player.addListener(object : Player.Listener {
            override fun onTracksChanged(tracks: Tracks) = core.onTracksChanged(tracks)
            // (PlayerView opened its shutter just now, in this same call)
            override fun onRenderedFirstFrame() = core.onRenderedFirstFrame()
        })
        core.started()
    }

    fun leave() = core.leave()
    fun back() = core.back()

    fun release() {
        core.release()
        exo = null
    }

    private fun rate(hz: Float) = (hz * 1000).roundToInt()

    companion object {
        private const val TAG = "VeraFilm"
        private val shared = VeraFilmShared()
        /** Modes the TV was asked for and didn't show (Fire OS has a switch of its own): not waited for again until a restart */
        private val refused = mutableSetOf<Int>()
    }
}
