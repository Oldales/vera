package com.notdxbi.dxbi.tv.playback

import androidx.compose.runtime.Immutable
import kotlin.math.abs
import kotlin.math.roundToLong

/** Where a subtitle file's lines are on the TV: each at its own time by [speed], and [laterMs] later */
data class CastTiming(val speed: Double = 1.0, val laterMs: Long = 0L) {
    fun later(byMs: Long) = copy(laterMs = laterMs + byMs)

    /** How much later than the file says a line shows with the video at [placeMs] */
    fun lateAt(placeMs: Long): Long = placeMs - (speed * (placeMs - laterMs)).roundToLong()

    companion object {
        fun of(timing: SyncTiming) = CastTiming(timing.speed, (-timing.shift * 1000).roundToLong())
    }
}

/** What Vera shows for the subtitle the viewer chose: [file] (its address), which can be another one, in time with the voices */
data class CastFit(val file: String, val timing: SyncTiming)

/** Subtitles that sync themselves, on the TV: whether that's on, and how it goes. Null in a state: it can't be done here. */
@Immutable
data class CastAutoSync(val on: Boolean, val says: SyncSays = if (on) SyncSays.LISTENING else SyncSays.OFF)

/** What a load's subtitles are made for. [othersLaterMs]: where the files that don't show have their lines. */
data class CastMade(
    val file: String?, val timing: CastTiming = CastTiming(), val linePercent: Int? = null, val othersLaterMs: Long = timing.laterMs,
)

/**
 * A TV can't move the lines of a subtitle it has, and another file takes a new load of the video. So it gets the file that shows
 * many times over, each copy with its lines somewhere else, and going from one to the next is a switch it does at once
 * (`CastSessionSpec.lean`, "Another subtitle").
 */
object CastCopies {
    /** From the timing a load is made for, which comes first: a quarter of a second apart up to 4 s, half a second up to 10 */
    val STEPS: List<Long> = listOf(0L) + ((250L..4_000L step 250) + (4_500L..10_000L step 500)).flatMap { listOf(-it, it) }

    /** The viewer moved the lines, so they see where they go: half a step at most */
    const val EXACT_MS = 125L
    /** Vera did */
    const val NEAR_MS = 250L

    /** A subtitle's copies, for the TV to tell apart */
    private const val IDS = 100L
    fun id(file: Long, copy: Int = 0) = file * IDS + copy

    /** The one of [tracks] that shows this [file] as it should be; null: the TV has none, and needs a new load */
    fun find(tracks: List<CastTrack>, file: String, timing: CastTiming, withinMs: Long): CastTrack? =
        tracks.filter { it.from == file.trim() }.minByOrNull { it.offBy(timing) }?.takeIf { it.offBy(timing) <= withinMs }

    // (none: an addon's own link, which shows as it is whatever is asked)
    private fun CastTrack.offBy(want: CastTiming): Long =
        timing?.let { if (it.speed == want.speed) abs(it.laterMs - want.laterMs) else Long.MAX_VALUE } ?: 0L

    /** In the TV's own list of subtitles, should somebody open that: "English · 0.25 s later" */
    fun name(name: String, stepMs: Long): String =
        if (stepMs == 0L) name else "${name.take(NAME)} · ${"%.2f".format(java.util.Locale.ROOT, abs(stepMs) / 1000.0)} s ${if (stepMs > 0) "later" else "earlier"}"

    private const val NAME = 40
}
