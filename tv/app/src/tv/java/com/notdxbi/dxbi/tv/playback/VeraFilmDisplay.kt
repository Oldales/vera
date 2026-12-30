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
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt

/** Closed while the TV changes its picture. Read on the player's thread; opens by itself after [MOST_MS], whatever happens */
internal class VeraStartGate(open: Boolean, private val clock: () -> Long = SystemClock::elapsedRealtime) {
    @Volatile var open = open
        private set
    @Volatile private var asked = -1L

    fun lets(): Boolean {
        if (open) return true
        val now = clock()
        if (asked < 0L) asked = now
        if (now - asked >= MOST_MS) open = true
        return open
    }

    fun open() { open = true }

    fun close() {
        asked = -1L
        open = false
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
    /** What the TV can show now, [VeraMode.hdr] and [VeraMode.free] as seen from mode [homeId] */
    fun modes(homeId: Int): List<VeraMode>
    fun currentModeId(): Int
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
    /** HDMI sound comes and goes while the TV changes ([changing]) */
    fun sound(changing: Boolean)
    fun setShutterVisible(visible: Boolean)
}

/** State shared between consecutive TV players in one process (handed over across Next episode). Main thread */
internal class VeraFilmShared {
    /** The mode at home and the one a player on screen asks for */
    var held: Pair<Int, Int>? = null
    var holder: WeakReference<VeraFilmCore>? = null
    /** Until then the TV may still be on its way to [held]'s mode */
    var until = 0L
    /** Modes the TV was asked for and didn't show (Fire OS has a switch of its own): not waited for again until a restart */
    val refused = mutableSetOf<Int>()
    /** The TV did change when asked */
    var came = false
}

/**
 * Coordinates [VeraFilmMode] and [VeraModeHold] against a [VeraFilmPort]. Pure of Android views/display APIs so unit tests
 * can drive it with a display that answers late, never, twice or flaps.
 */
@OptIn(UnstableApi::class)
internal class VeraFilmCore(private val port: VeraFilmPort, switch: Boolean, private val shared: VeraFilmShared) {
    /** Every mode seen: a TV that was off comes back with new numbers for the same ones */
    private val seen = HashMap<Int, VeraMode>()
    val may: Boolean = VeraFilmMode.allowed(port.sdk, port.preference(), switch) && look(port.currentModeId()).size > 1
    private val hold: VeraModeHold = port.currentModeId().let { now ->
        val soon = port.now() < shared.until
        val from = shared.held?.takeIf { now == it.second || soon }
        VeraModeHold(may, now, from, port.now().takeIf { soon && now == from?.second })
    }
    internal val gate = VeraStartGate(!may, port::now)
    private val times = ConcurrentHashMap<Int, Long>()
    private val posted = AtomicBoolean(false)
    /** Picture and sound are held. The gate's own eight seconds don't end this: what was changed for the wait is put back here */
    private var waiting = may
    /** They are held for a change of the TV's, not only until the film's rate is known */
    private var changing = false
    private var covered = false
    private var stopped = false
    private var askedAt = 0L
    private var again = false
    private var cover: WeakReference<VeraFilmCore>? = null

    private val tick = Runnable {
        hold.tick(port.now())
        follow()
    }
    private val soundAgain = Runnable { port.sound(changing = false) }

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

    fun onTracksChanged(tracks: Tracks) {
        if (stopped || hold.decided || tracks.isEmpty) return
        decide(filmOf(tracks))
    }

    fun onRenderedFirstFrame() {
        if (stopped || !waiting) return
        covered = true
        port.setShutterVisible(true)
    }

    internal fun onDisplayChanged(id: Int) {
        if (stopped || id != port.displayId) return
        hold.display(shown(), port.now())
        follow()
    }

    internal fun decide(film: Long?) {
        if (stopped || hold.decided) return
        val all = look(hold.home)
        val home = all.firstOrNull { it.id == hold.home } ?: all.firstOrNull { it.id == port.currentModeId() }
        // (two that never came, and none that did: this TV doesn't change, so no film waits for it again)
        val never = shared.refused.size > 1 && !shared.came
        val pick = if (home == null || never) null else VeraFilmMode.choose(film, home, all.filter { it.id !in shared.refused })
        askedAt = port.now()
        hold.decide(pick?.id ?: 0, askedAt)
        port.log("film ${film?.let { "%.3f".format(1e9 / it) } ?: "of unknown rate"}: ${pick?.let { "asks for ${describe(it.id)}" } ?: "asks for nothing"}, TV at ${describe(port.currentModeId())}")
        follow()
    }

    private fun filmOf(tracks: Tracks): Long? {
        val formats = tracks.groups.filter { it.type == C.TRACK_TYPE_VIDEO }
            .flatMap { group -> (0 until group.length).filter(group::isTrackSelected).map(group::getTrackFormat) }
        // (HLS can hold qualities at 30 and at 60: no one rate, so none)
        return formats.map { VeraFilmMode.ofRate(it.frameRate) ?: times[it.id?.substringAfterLast(':')?.toIntOrNull()]?.let(VeraFilmMode::known) }
            .distinct().singleOrNull()
    }

    private fun look(homeId: Int): List<VeraMode> = port.modes(homeId).onEach { seen[it.id] = it }

    private fun VeraMode.same(other: VeraMode) = width == other.width && height == other.height && rate == other.rate

    /** The mode the TV has, by the number the film asked for it with */
    private fun shown(): Int {
        val now = port.currentModeId()
        val target = seen[hold.target] ?: return now
        return if (look(now).firstOrNull { it.id == now }?.same(target) == true) target.id else now
    }

    /** The number [id]'s mode has now; 0 when the TV no longer has it */
    private fun numberNow(id: Int): Int {
        if (id == 0) return 0
        val all = look(port.currentModeId())
        val mode = seen[id]
        return if (mode == null || all.any { it.id == id }) id else all.firstOrNull { it.same(mode) }?.id ?: 0
    }

    private fun describe(id: Int): String = seen[id]?.let { "${it.width}x${it.height}@%.3f".format(it.rate / 1000.0) } ?: "mode $id"

    /** What the hold says now, on the window and at the gate */
    private fun follow() {
        if (stopped) return
        request()
        port.removeCallbacks(tick)
        hold.due()?.let { port.postDelayed(tick, (it - port.now()).coerceAtLeast(0)) }
        if (!hold.decided) return
        if (hold.free) letStart() else makeWait()
    }

    private fun makeWait() {
        if (changing) return
        waiting = true
        changing = true
        gate.close()
        if (hold.ask != 0) shared.until = askedAt + VeraModeHold.LIMIT_MS
        port.removeCallbacks(soundAgain)
        port.sound(changing = true)
    }

    private fun letStart() {
        if (!waiting) return
        waiting = false
        if (changing) {
            changing = false
            shared.until = 0L
            // (one that did come before stays worth asking for: a TV can be slow to wake up)
            if (hold.refused != 0 && !again) shared.refused += hold.refused
            if (hold.refused == 0 && hold.ask != 0) shared.came = true
            port.log("TV at ${describe(port.currentModeId())} after ${port.now() - askedAt} ms${if (hold.refused != 0) ", refused ${describe(hold.refused)}" else ""}")
            port.postDelayed(soundAgain, SOUND_MS)
        }
        gate.open()
        if (covered) port.setShutterVisible(false)
        covered = false
    }

    private fun request() {
        val ask = numberNow(hold.ask)
        if (port.canTouchWindow() && port.preferredModeId() != ask) port.setPreferredModeId(ask)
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
        if (!may || stopped) return
        hold.leave()
        follow()
    }

    /** Picture and sound wait here too: sound that starts while HDMI is gone fails, and Vera would go on to another stream */
    fun back() {
        if (!may || stopped) return
        askedAt = port.now()
        again = hold.decided
        hold.back(askedAt)
        follow()
    }

    /** The player is gone. Its window may cover the next one's start, so it goes on asking: Android forgets that with the window */
    fun release() {
        if (stopped) return
        stopped = true
        gate.open()
        port.removeAllCallbacks()
        if (may) port.unlisten()
    }

    companion object {
        internal const val SOUND_MS = 1_000L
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
            override fun sound(changing: Boolean) {
                val exo = exo ?: return
                // (a TV that goes silent as it changes looks to Android like headphones pulled out, which pauses the video)
                exo.setHandleAudioBecomingNoisy(!changing)
                // (and like one that takes no Dolby. The sound is chosen again when it's back, or the film would keep plain stereo)
                (exo.trackSelectionParameters as? DefaultTrackSelector.Parameters)?.let {
                    exo.trackSelectionParameters = it.buildUpon().setAllowInvalidateSelectionsOnRendererCapabilitiesChange(changing).build()
                }
            }
            override fun setShutterVisible(visible: Boolean) {
                shutter()?.visibility = if (visible) View.VISIBLE else View.INVISIBLE
            }
        },
        switch = switch,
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
    }
}
