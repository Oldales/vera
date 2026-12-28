package com.notdxbi.dxbi.tv.castlab

import com.notdxbi.dxbi.tv.phone.ui.cast.CastClock
import com.notdxbi.dxbi.tv.playback.CastActions
import com.notdxbi.dxbi.tv.playback.CastAutoSync
import com.notdxbi.dxbi.tv.playback.CastNext
import com.notdxbi.dxbi.tv.playback.CastPending
import com.notdxbi.dxbi.tv.playback.CastSubtitleLook
import com.notdxbi.dxbi.tv.playback.CastTitle
import com.notdxbi.dxbi.tv.playback.CastTransition
import com.notdxbi.dxbi.tv.playback.CastUiState
import com.notdxbi.dxbi.tv.playback.CastUiState.Playback
import com.notdxbi.dxbi.tv.playback.SyncSays
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/** How soon the lab's TV does what it's asked */
internal enum class LabTv(val seekMs: Long?) {
    READY(0L), SLOW(1_000L),
    /** It never says a word about it */
    DEAF(null),
}

/**
 * A TV that isn't there: it does what it's asked, about as fast as a real one. Where Vera's own cast does nothing (`Cast`,
 * `CastRun`), this does nothing either, so a control that shouldn't be there is one that doesn't work here too.
 */
internal class LabCast(
    private val scope: CoroutineScope, private val clock: CastClock, first: CastUiState, asks: CastPending?, private val tv: LabTv = LabTv.READY,
) : CastActions {
    val state = MutableStateFlow(first)
    val pending = MutableStateFlow(asks)
    private var change: Job? = null

    private val now get() = state.value
    private val connected get() = now.connection == CastUiState.Connection.CONNECTED
    /** A video plays, or is paused, and the TV hears what it's asked */
    private val there get() = connected && now.transition == null && now.playback != Playback.NOTHING && now.playback != Playback.STARTING
    /** And it's one of Vera's */
    private val mine get() = there && !now.controlsOnly
    private val failed get() = connected && now.transition?.step == CastTransition.Step.FAILED

    private fun set(f: (CastUiState) -> CastUiState) { state.value = f(state.value) }

    /** The place as it is now, so whatever changes goes on from there */
    private fun CastUiState.here() = copy(positionMs = positionAt(clock.nowMs()), positionAtMs = clock.nowMs())

    private fun later(vararg steps: Pair<Long, (CastUiState) -> CastUiState>) {
        change?.cancel()
        change = scope.launch { steps.forEach { (ms, f) -> delay(ms); set(f) } }
    }

    /** The connection drops in [ms], and is back [forMs] later */
    fun drops(ms: Long, forMs: Long) = later(
        ms to { it.here().copy(connection = CastUiState.Connection.RECONNECTING) },
        forMs to { it.copy(connection = CastUiState.Connection.CONNECTED, positionAtMs = clock.nowMs()) },
    )

    override fun setPlaying(on: Boolean) { if (there) set { it.here().copy(playback = if (on) Playback.PLAYING else Playback.PAUSED) } }
    override fun seek(positionMs: Long) {
        if (!there) return
        val goes: (CastUiState) -> CastUiState = { it.copy(positionMs = positionMs, positionAtMs = clock.nowMs()) }
        when (val ms = tv.seekMs) {
            null -> Unit
            0L -> set(goes)
            else -> later(ms to goes)
        }
    }
    override fun setSpeed(speed: Double) { if (there && now.speedSupported) set { it.here().copy(speed = speed) } }
    override fun setVolume(volume: Double) { if (connected) set { it.copy(volume = volume, muted = false) } }
    override fun setMuted(on: Boolean) { if (connected) set { it.copy(muted = on) } }

    private fun reload(f: (CastUiState) -> CastUiState) {
        if (!mine) return
        set { f(it).here().copy(changingSubtitles = true, changingAudio = false, standsStill = true, subtitlesFailed = false) }
        later(1_400L to { it.copy(changingSubtitles = false, standsStill = false, positionAtMs = clock.nowMs()) })
    }

    override fun chooseSubtitle(url: String?) = reload { it.copy(choice = it.choice.copy(subtitle = url)) }
    /** At once: the TV has a copy for each step */
    private fun moves(says: SyncSays, f: (Long) -> Long) {
        if (mine) set { it.copy(choice = it.choice.copy(offsetMs = f(it.choice.offsetMs)), sync = it.sync?.let { sync -> if (sync.on) sync.copy(says = says) else sync }) }
    }
    override fun shiftSubtitles(byMs: Long) = moves(SyncSays.HELD) { it + byMs }
    override fun resetTiming() = moves(SyncSays.FITS) { 0 }
    override fun setAutoSync(on: Boolean) {
        if (!mine) return
        set { it.copy(sync = CastAutoSync(on), choice = it.choice.copy(offsetMs = if (on) 0 else it.choice.offsetMs, fit = null)) }
        if (on) later(4_000L to { it.copy(sync = CastAutoSync(true, SyncSays.FITS), choice = it.choice.copy(fit = LabFrames.playing.choice.fit)) })
    }
    override fun setSubtitleStyle(look: CastSubtitleLook, linePercent: Int?) {
        if (mine) set { it.copy(subtitleLook = look, choice = it.choice.copy(linePercent = linePercent)) }
    }
    override fun retrySubtitles() = reload { it }

    /** The old sound plays on while the phone looks into the file, and then the video stands still until it's there with the new one */
    override fun chooseAudio(id: String) {
        if (!mine || now.audio.none { it.id == id && !it.chosen }) return
        set { s -> s.copy(audio = s.audio.map { it.copy(chosen = it.id == id) }, changingAudio = true) }
        later(
            2_500L to { it.here().copy(standsStill = true) },
            4_000L to { it.copy(changingAudio = false, standsStill = false, positionAtMs = clock.nowMs()) },
        )
    }

    /** The page looks for a video, which then starts as any other does */
    private fun look(kind: CastTransition.Kind, found: (CastUiState) -> CastUiState) {
        set { it.here().copy(playback = Playback.PAUSED, transition = CastTransition(kind, CastTransition.Step.LOOKING)) }
        later(
            1_800L to { found(it).copy(transition = null, playback = Playback.STARTING, positionAtMs = clock.nowMs()) },
            1_600L to { it.copy(playback = Playback.PLAYING, positionAtMs = clock.nowMs()) },
        )
    }

    override fun chooseStream(link: String) {
        val stream = now.streams.firstOrNull { it.link == link } ?: return
        if (if (failed) now.transition?.kind != CastTransition.Kind.NEXT else mine && !stream.current) {
            look(CastTransition.Kind.STREAM) { s -> s.copy(streams = s.streams.map { it.copy(current = it.link == link) }) }
        }
    }

    private fun nextOne(s: CastUiState) = s.copy(
        positionMs = 0, title = CastTitle("The Glass Harbor", "S1 E4 · High Water", LabFrames.art("water")),
        next = CastNext("The Long Ferry", "S1 E5", LabFrames.art("next"), "51 min"),
    )

    override fun next() { if (mine && now.next != null) look(CastTransition.Kind.NEXT, ::nextOne) }

    override fun retry() {
        val kind = now.transition?.kind
        if (failed && kind != null) look(kind) { if (kind == CastTransition.Kind.NEXT) nextOne(it) else it }
    }

    /** The video ends, and the TV stays connected */
    private fun over() {
        change?.cancel()
        set { CastUiState(connection = CastUiState.Connection.CONNECTED, deviceName = it.deviceName, volume = it.volume) }
    }
    // (the video before ended when the look began)
    override fun cancelTransition() { if (now.transition != null) over() }
    override fun watchOnPhone() { if (mine) disconnect() }
    override fun stop() = over()
    override fun disconnect() { change?.cancel(); state.value = CastUiState() }

    override fun startPending(subtitle: String?, picked: Boolean) {
        if (pending.value == null) return
        pending.value = null
        state.value = LabFrames.playing.copy(playback = Playback.STARTING, positionMs = 0)
        later(2_000L to { it.copy(playback = Playback.PLAYING, positionAtMs = clock.nowMs()) })
    }
    override fun cancelPending() { pending.value = null }
}
