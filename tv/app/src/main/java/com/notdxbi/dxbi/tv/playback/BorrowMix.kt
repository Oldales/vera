package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi

/**
 * Mixes a borrowed sound into the video's own, which the player goes on reading: nothing in the player stops, empties or changes
 * track (the phone's `BorrowMixer`). Null on a TV, which changes tracks. All but [plain] and [heard]: main thread.
 */
@OptIn(UnstableApi::class)
interface BorrowMix {
    /** What goes to the speaker is samples, not Dolby or DTS that a receiver decodes */
    val plain: Boolean
    fun plays(format: Format): Boolean
    /** Only the checked part may be heard. [play] on the same track lifts the limit, [rest] withdraws it. */
    fun preview(track: BorrowTrack, window: BorrowWindowMs)
    /** [track] is heard as soon as it's there, and what was heard until then goes on. Nobody else may read it from here on. */
    fun play(track: BorrowTrack)
    /** The video's own sound again. The borrowed one stays ready until [rest]. */
    fun own()
    /** Nothing of [track] is decoded any more; what's decoded can still fade out */
    fun rest(track: BorrowTrack)
    /** The borrowed sound goes to the speaker now */
    val heard: Boolean
    /** It ran out while it was heard. The video's own goes on until enough is loaded ([BorrowMixRules.backMs]). */
    val out: Boolean
    /** How often that happened within the last minute of the video */
    val falls: Int
    /** How often the video's own came in for a hole in the copy itself, since [play] */
    val holes: Int
    /** It can't be decoded after all */
    var onBroken: (BorrowTrack) -> Unit
    /** Nothing is mixed or decoded any more, so the player itself may read what was. [play] begins again. */
    fun close()
}

/** Pure, as proved in `vera/proofs/BorrowMixSpec.lean`, which counts fades in frames too */
object BorrowMixRules {
    /** A fade: too short to hear as one, long enough not to click */
    const val FADE_MS = 20
    /** A hole up to this long is silence: a piece or two that got lost, for which the language doesn't change */
    const val HOLE_MS = 100
    /** ... going in and coming out this softly */
    const val SOFT_MS = 5
    /** [falls] are counted for this long */
    const val FALLS_MS = 60_000L
    /** After a jump the video's own isn't let through at once: the other copy is there in a moment */
    const val WAIT_MS = 1_200L
    /** The phone's sound output looks at the times again when they're this far off (`DefaultAudioSink`) */
    const val DRIFT_MS = 200
    const val EARLY_PLAYED_MS = 15_000L
    const val EARLY_AHEAD_MS = 30_000L
    /** What getting it ready may read of both files, when it takes listening to tell whether it fits */
    const val EARLY_BYTES = 300L shl 20
    /** A sound that isn't heard goes on loading for this long */
    const val WARM_MS = 60_000L
    const val WARM_MOBILE_MS = 10_000L
    /** Times that are this far off for [SLIP_PIECES] in a row are no rounding: a piece is missing in the file */
    const val SLIP_US = 10_000L
    const val SLIP_PIECES = 4
    /** Times this far off are another place at once */
    const val FAR_US = 40_000L

    /** One frame further. [left]: frames there are from this one on. */
    fun step(full: Int, gain: Int, left: Int, up: Boolean): Int = minOf(if (up) minOf(full, gain + 1) else maxOf(0, gain - 1), left)

    fun goal(want: Boolean, there: Int, frames: Int, full: Int): Boolean = want && frames + full <= there

    /** Whether [frames] without sound in the copy are silence, or long enough for the video's own */
    fun silent(rate: Int, frames: Long): Boolean = frames <= rate.toLong() * HOLE_MS / 1000

    /** It ran out: with this much loaded it's heard again, so that it doesn't come and go with every bit that arrives. [falls]: with this one. */
    fun backMs(falls: Int): Long = if (falls <= 1) 8_000L else 12_000L

    /** Whether the voices before this one get quieter. [begun]: this one was heard. */
    fun sinks(want: Boolean, there: Boolean, begun: Boolean): Boolean = !want || there || begun

    fun waits(want: Boolean, there: Boolean, first: Boolean, spent: Boolean, heldMs: Long): Boolean =
        want && !there && first && !spent && heldMs < WAIT_MS

    /** Which frame a piece begins at: [counted] on from the last one unless its time is really another ([tolerance] in frames) */
    fun place(tolerance: Long, counted: Long, told: Long): Long = if (kotlin.math.abs(told - counted) <= tolerance) counted else told

    fun mixes(mixer: Boolean, plain: Boolean, ownOn: Boolean, decodes: Boolean): Boolean = mixer && plain && ownOn && decodes

    /** Whether the viewer's other language is got ready before they ask. [free]: not a connection that counts its data. */
    fun early(mixer: Boolean, free: Boolean, lowMemory: Boolean, playing: Boolean, playedMs: Long, aheadMs: Long, done: Boolean, busy: Boolean): Boolean =
        mixer && free && !lowMemory && playing && playedMs >= EARLY_PLAYED_MS && aheadMs >= EARLY_AHEAD_MS && !done && !busy

    /** The first of the viewer's languages ([wanted], codes) that another copy has and this video doesn't */
    fun which(wanted: List<String>, others: List<BorrowLanguage>): BorrowLanguage? =
        wanted.firstNotNullOfOrNull { want ->
            val code = VeraSubtitleStart.spoken(want)
            if (code.isEmpty()) null else others.firstOrNull { VeraSubtitleStart.spoken(it.code) == code }
        }

    /** Whether the early look goes on listening to a copy that it couldn't tell. [allowed]: it's still this viewer's, [asked]: they picked it by now, which takes over
     *  what's known. [spent]: [EARLY_BYTES] were read. */
    fun worksOn(free: Boolean, allowed: Boolean, asked: Boolean, spent: Boolean): Boolean = free && allowed && !asked && !spent

    /** What's got ready early goes on loading. [asked]: the viewer wants it by now. */
    fun goesOn(free: Boolean, asked: Boolean): Boolean = free || asked

    /** How many pieces in a row are off by more than a rounding */
    fun row(offUs: Long, before: Int): Int = if (offUs > SLIP_US) before + 1 else 0

    fun torn(offUs: Long, inRow: Int): Boolean = offUs > FAR_US || inRow >= SLIP_PIECES

    fun warm(free: Boolean, sinceMs: Long): Boolean = sinceMs < if (free) WARM_MS else WARM_MOBILE_MS
}
