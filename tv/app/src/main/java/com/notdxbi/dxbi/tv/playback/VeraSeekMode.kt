package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.SeekParameters
import kotlin.math.abs

/**
 * Vera: how near to where it was asked a jump lands (`SeekSpec.lean`). An exact one decodes everything since the keyframe
 * before it, a second or more in a 4K file; the viewer's own ([veraJump], [veraStep]) may land on a keyframe near there,
 * whose picture shows at once, and are exact where there is none ([landing]). Plain [ExoPlayer.seekTo] is exact: a watch
 * party, a subtitle's seek, another app's controls.
 */
@OptIn(UnstableApi::class)
object VeraSeekMode {
    /** On whichever keyframe is nearest */
    const val ANYWHERE = Long.MAX_VALUE
    /** Skip intro is never further off than this */
    const val PART_MS = 5_000L
    /** Shorter jumps get at least half the way there: with keyframes far apart, forward would otherwise go back */
    private const val FAR_MS = 60_000L

    /** How far off the jump may be (0: not at all), and never more than [mostMs]. [lengthMs]: 0 when it isn't known. */
    fun slackMs(fromMs: Long, toMs: Long, lengthMs: Long, mostMs: Long = ANYWHERE): Long {
        val way = abs(toMs - fromMs)
        return when {
            // (the last keyframe would be before the end: the video would never get there)
            lengthMs in 1..toMs -> 0
            way >= FAR_MS -> mostMs
            else -> minOf(way / 2, mostMs)
        }
    }

    fun parameters(slackMs: Long): SeekParameters = when (slackMs) {
        0L -> SeekParameters.EXACT
        ANYWHERE -> SeekParameters.CLOSEST_SYNC
        else -> SeekParameters(slackMs * 1000, slackMs * 1000)
    }

    /**
     * Where a jump to [toUs] lands, by what the video says ([ask], Media3's `getAdjustedSeekPositionUs`). With no keyframe
     * within the slack, Media3 goes to the earliest place it allows, which decodes as long as an exact jump: exactly there
     * instead. That place can also be a keyframe itself, so the video is asked for the one before ([ask] only looks in the
     * index it has).
     */
    internal fun landing(toUs: Long, parameters: SeekParameters, ask: (SeekParameters) -> Long): Long {
        val at = ask(parameters)
        val before = parameters.toleranceBeforeUs
        if (before <= 0 || before == Long.MAX_VALUE || at != toUs - before) return at
        return if (ask(SeekParameters.PREVIOUS_SYNC) == at) at else toUs
    }

    /**
     * Whether a part (the intro) is over for the Skip button: a second before its end or, once it was [skipped], from where
     * that could land. Else the button would come back for the rest of it.
     */
    fun partOver(nowMs: Long, endMs: Long, skipped: Boolean): Boolean = nowMs >= endMs - if (skipped) PART_MS + 500 else 1000

    /** Where a step of [byMs] goes: never past either end */
    fun stepTo(fromMs: Long, byMs: Long, lengthMs: Long): Long =
        (fromMs + byMs).coerceAtMost(if (lengthMs > 0) lengthMs else Long.MAX_VALUE).coerceAtLeast(0)

    /** The player takes these three in order on its own thread, so the next plain `seekTo` is exact again */
    internal fun jump(fromMs: Long, toMs: Long, lengthMs: Long, mostMs: Long, exactness: (SeekParameters) -> Unit, seekTo: (Long) -> Unit) {
        exactness(parameters(slackMs(fromMs, toMs, lengthMs, mostMs)))
        seekTo(toMs)
        exactness(SeekParameters.EXACT)
    }
}

private val ExoPlayer.lengthMs: Long get() = duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0

/** A jump the viewer made themselves: to [toMs] or a keyframe near it, at most [mostMs] off */
@OptIn(UnstableApi::class)
fun ExoPlayer.veraJump(toMs: Long, mostMs: Long = VeraSeekMode.ANYWHERE) =
    VeraSeekMode.jump(currentPosition, toMs, lengthMs, mostMs, ::setSeekParameters, ::seekTo)

/** ±10 s */
fun ExoPlayer.veraStep(direction: Int, beforeSeek: (Long, Long) -> Unit = { _, _ -> }) {
    val fromMs = currentPosition
    val toMs = VeraSeekMode.stepTo(fromMs, if (direction > 0) seekForwardIncrement else -seekBackIncrement, lengthMs)
    beforeSeek(fromMs, toMs)
    veraJump(toMs)
}
