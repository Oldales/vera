package com.notdxbi.dxbi.tv.playback

import android.media.MediaFormat
import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.video.VideoFrameMetadataListener
import kotlin.math.abs

/**
 * Vera: which frame of the video is on screen. The player's own position follows the sound and can be a few frames off,
 * most of all when paused; a sign that moves with the picture then sits beside its place.
 *
 * Frames come in on the player's thread, a little before they show.
 */
@OptIn(UnstableApi::class)
class VeraFrameClock(private val nanos: () -> Long = System::nanoTime, private val onFrame: (timeMs: Long, shownNs: Long) -> Unit = { _, _ -> }) : VideoFrameMetadataListener {
    private class Frame(val timeMs: Long, val shownNs: Long)

    private val frames = ArrayDeque<Frame>()

    override fun onVideoFrameAboutToBeRendered(presentationTimeUs: Long, releaseTimeNs: Long, format: Format, mediaFormat: MediaFormat?) {
        synchronized(frames) {
            frames += Frame(presentationTimeUs / 1000, releaseTimeNs)
            if (frames.size > KEPT) frames.removeFirst()
        }
        onFrame(presentationTimeUs / 1000, releaseTimeNs)
    }

    /** The time of the frame on screen when something drawn now shows, or [positionMs] when that isn't known */
    fun at(positionMs: Long): Long {
        val soon = soon()
        val frame = synchronized(frames) { frames.lastOrNull { it.shownNs <= soon } } ?: return positionMs
        // (after a jump the last frame is still the one from before)
        return if (abs(frame.timeMs - positionMs) <= NEAR_MS) frame.timeMs else positionMs
    }

    /** When something drawn now shows */
    fun soon() = nanos() + DRAWN_NS

    private companion object {
        /** More than are ever waiting to show */
        const val KEPT = 16
        /** What the app draws shows about one and a half refreshes later */
        const val DRAWN_NS = 25_000_000L
        const val NEAR_MS = 500L
    }
}
