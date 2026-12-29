package com.notdxbi.dxbi.tv.playback

import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.analytics.PlayerId
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.upstream.Allocator

/** A stream's buffer, on phones and TVs: it starts with a second there, and after a wait with three. [bytes] comes before time. */
@OptIn(UnstableApi::class)
internal fun veraLoadControl(bytes: Int, backMs: Int): DefaultLoadControl =
    DefaultLoadControl.Builder()
        .setBufferDurationsMs(50_000, 90_000, 1_000, 3_000)
        .setBackBuffer(backMs, true)
        .setTargetBufferBytes(bytes)
        .setPrioritizeTimeOverSizeThresholds(false)
        .build()

/**
 * Media3's own buffer rules ([rules]), except for how long a stop lasts: on a connection slower than the file ([slow]) it
 * waits for more video, so there are fewer stops, and a stream the loading screen switched to ([fresh]) starts with a few
 * seconds there. It never goes on before [rules] would, and always goes on in the end (VeraSlowStart.goesOn,
 * SlowStartSpec.lean section 4). At the end of the file Media3 goes on without asking.
 *
 * Every method of Media3's interface is passed on by hand, the old ones too: most have a body of their own there, which
 * Kotlin's `by` leaves in place (VeraLoadControlTest holds this against the interface).
 */
@OptIn(UnstableApi::class)
@Suppress("DEPRECATION")
internal class VeraLoadControl(
    private val rules: LoadControl,
    private var fresh: Boolean,
    private val clock: () -> Long = { SystemClock.elapsedRealtime() },
    private val slow: () -> Boolean,
) : LoadControl {
    // (all on the player's own thread)
    private var full = false
    private var askedAt = -1L

    override fun shouldStartPlayback(parameters: LoadControl.Parameters): Boolean {
        if (!rules.shouldStartPlayback(parameters)) return false
        val now = clock()
        if (askedAt < 0) askedAt = now
        val stopped = parameters.rebuffering
        val since = if (stopped && parameters.lastRebufferRealtimeMs != C.TIME_UNSET) parameters.lastRebufferRealtimeMs else askedAt
        val aheadMs = (parameters.bufferedDurationUs / 1000.0 / (parameters.playbackSpeed.takeIf { it > 0f } ?: 1f)).toLong()
        val goes = VeraSlowStart.goesOn(
            ready = true, stopped = stopped, fresh = fresh, full = full, aheadMs = aheadMs, waitedMs = now - since,
            // (asked every few ms while it waits: the connection only when that could change the answer)
            slow = stopped && aheadMs < VeraSlowStart.STOP_AHEAD_MS && slow(),
        )
        if (goes) {
            fresh = false
            askedAt = -1L
        }
        return goes
    }

    override fun shouldContinueLoading(parameters: LoadControl.Parameters): Boolean =
        rules.shouldContinueLoading(parameters).also { full = !it }

    override fun onPrepared(playerId: PlayerId) = rules.onPrepared(playerId)
    override fun onStopped(playerId: PlayerId) = rules.onStopped(playerId)
    override fun onReleased(playerId: PlayerId) = rules.onReleased(playerId)
    override fun getAllocator(playerId: PlayerId): Allocator = rules.getAllocator(playerId)
    override fun getBackBufferDurationUs(playerId: PlayerId): Long = rules.getBackBufferDurationUs(playerId)
    override fun retainBackBufferFromKeyframe(playerId: PlayerId): Boolean = rules.retainBackBufferFromKeyframe(playerId)
    override fun onTracksSelected(parameters: LoadControl.Parameters, trackGroups: TrackGroupArray, trackSelections: Array<out ExoTrackSelection?>) =
        rules.onTracksSelected(parameters, trackGroups, trackSelections)
    override fun shouldContinuePreloading(
        playerId: PlayerId, timeline: Timeline, mediaPeriodId: MediaSource.MediaPeriodId, bufferedDurationUs: Long,
    ): Boolean = rules.shouldContinuePreloading(playerId, timeline, mediaPeriodId, bufferedDurationUs)

    // ---- The interface's older forms. Media3 1.9.5 itself only calls the ones above.

    @Deprecated("Media3's older form")
    override fun onPrepared() = rules.onPrepared()

    @Deprecated("Media3's older form")
    override fun onStopped() = rules.onStopped()

    @Deprecated("Media3's older form")
    override fun onReleased() = rules.onReleased()

    @Deprecated("Media3's older form")
    override fun onTracksSelected(
        playerId: PlayerId, timeline: Timeline, mediaPeriodId: MediaSource.MediaPeriodId, renderers: Array<out Renderer>,
        trackGroups: TrackGroupArray, trackSelections: Array<out ExoTrackSelection?>,
    ) = rules.onTracksSelected(playerId, timeline, mediaPeriodId, renderers, trackGroups, trackSelections)

    @Deprecated("Media3's older form")
    override fun onTracksSelected(
        timeline: Timeline, mediaPeriodId: MediaSource.MediaPeriodId, renderers: Array<out Renderer>,
        trackGroups: TrackGroupArray, trackSelections: Array<out ExoTrackSelection?>,
    ) = rules.onTracksSelected(timeline, mediaPeriodId, renderers, trackGroups, trackSelections)

    @Deprecated("Media3's older form")
    override fun onTracksSelected(renderers: Array<out Renderer>, trackGroups: TrackGroupArray, trackSelections: Array<out ExoTrackSelection?>) =
        rules.onTracksSelected(renderers, trackGroups, trackSelections)

    @Deprecated("Media3's older form")
    override fun getBackBufferDurationUs(): Long = rules.backBufferDurationUs

    @Deprecated("Media3's older form")
    override fun retainBackBufferFromKeyframe(): Boolean = rules.retainBackBufferFromKeyframe()

    @Deprecated("Media3's older form")
    override fun shouldContinueLoading(playbackPositionUs: Long, bufferedDurationUs: Long, playbackSpeed: Float): Boolean =
        rules.shouldContinueLoading(playbackPositionUs, bufferedDurationUs, playbackSpeed)

    @Deprecated("Media3's older form")
    override fun shouldStartPlayback(
        timeline: Timeline, mediaPeriodId: MediaSource.MediaPeriodId, bufferedDurationUs: Long, playbackSpeed: Float,
        rebuffering: Boolean, targetLiveOffsetUs: Long,
    ): Boolean = rules.shouldStartPlayback(timeline, mediaPeriodId, bufferedDurationUs, playbackSpeed, rebuffering, targetLiveOffsetUs)

    @Deprecated("Media3's older form")
    override fun shouldStartPlayback(bufferedDurationUs: Long, playbackSpeed: Float, rebuffering: Boolean, targetLiveOffsetUs: Long): Boolean =
        rules.shouldStartPlayback(bufferedDurationUs, playbackSpeed, rebuffering, targetLiveOffsetUs)
}
