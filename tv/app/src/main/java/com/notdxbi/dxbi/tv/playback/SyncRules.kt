package com.notdxbi.dxbi.tv.playback

import kotlin.math.abs

/**
 * Vera: what may happen with the subtitles that sync themselves (rules and proofs: vera/proofs/SubtitleSyncSpec.lean).
 * [file]: the one that shows. [held]: the timing is the viewer's now. What they added with − and + comes on top of [timing],
 * and is the player's to keep. [picked]: the viewer chose this very file. [told]: it was said that it doesn't match.
 */
data class SyncState(
    val file: String,
    val timing: SyncTiming = SyncTiming.OWN,
    val held: Boolean = false,
    val picked: Boolean = false,
    val told: Boolean = false,
) {
    /** The listener's guess for the moment [now] (seconds): only a sure one, and only when the difference can be seen */
    fun guessed(guess: SyncGuess, now: Double): SyncState =
        if (!held && guess.sure && abs(guess.timing.at(now) - timing.at(now)) > SEEN_S) copy(timing = guess.timing) else this

    /** Another file goes with the sound better, by [lead] ([SyncMatch.fit]), with this timing here */
    fun better(other: String, lead: Double, timing: SyncTiming): SyncState =
        if (!held && !picked && lead > CLEARLY && other != file) copy(file = other, timing = timing, told = false) else this

    /** Of [pieces] of sound, the timing was sure at [sure] */
    fun heard(pieces: Int, sure: Int): SyncState = if (!held && wrong(pieces, sure)) copy(told = true) else this

    /** − or + */
    fun pressed(): SyncState = copy(held = true)

    /** Reset */
    fun again(): SyncState = copy(held = false)

    /**
     * What Vera has on screen once this comes in, with [now] there: null while the player shows [asked] by itself. After a press
     * nothing that was still on its way gets there.
     */
    fun onScreen(asked: String, now: SyncShown?): SyncShown? = when {
        held -> now
        now == null && file == asked && timing == SyncTiming.OWN -> null
        else -> SyncShown(file, timing)
    }

    companion object {
        /** The viewer picked [file] */
        fun picked(file: String) = SyncState(file, picked = true)

        /** Subtitles a sixth of a second off look right */
        const val SEEN_S = 0.15
        const val CLEARLY = 4.0
        /** Ten minutes of sound */
        const val ENOUGH = 600 / SyncEar.PIECE_S
        /** One of another episode was sure at up to 6 of those by chance, the right one at 14 or more */
        const val CHANCE = 6

        fun wrong(pieces: Int, sure: Int) = pieces >= ENOUGH && sure <= CHANCE
    }
}

/** A file that Vera put on screen, and its timing there */
data class SyncShown(val file: String, val timing: SyncTiming)

/** What the viewer is told about it, next to the switch */
enum class SyncSays(val words: String) {
    OFF("Matches subtitles to the voices"),
    LISTENING("Listening to the voices…"),
    FITS("In sync with the voices"),
    SWITCHED("In sync. Vera found a file that fits better"),
    HELD("You set the timing. Reset gives it back to Vera"),
    WRONG("These don't seem to match this video. Try others"),
    FEW("Too few lines in this file to go by"),
    SILENT("Can't hear this stream's sound"),
    // (these two while casting and on the iPhone, where the sound is got just for this)
    COUNTED("Off on a connection that counts your data"),
    BUSY("Off for now, so the video gets the whole connection"),
    // (only while casting)
    REFUSED("The TV couldn't change the timing"),
    ;

    companion object {
        /** [deaf]: its sound can't be had. [waits]: the file isn't here yet. [follows]: it has enough lines. [found]: its timing was sure since it shows. */
        fun of(state: SyncState?, asked: String, deaf: Boolean, waits: Boolean, follows: Boolean, found: Boolean): SyncSays = when {
            state == null -> OFF
            state.held -> HELD
            state.told -> WRONG
            deaf -> SILENT
            waits -> LISTENING
            !follows -> FEW
            !found -> LISTENING
            state.file != asked -> SWITCHED
            else -> FITS
        }
    }
}

/**
 * The same language, and the same kind of it where a tag says which: Brazil's subtitles aren't swapped for Portugal's.
 * [same]: whether two plain tags name one language, as the app that asks tells them apart
 */
fun sameTongue(a: String?, b: String?, same: (String, String) -> Boolean): Boolean {
    if (a.isNullOrBlank() || b.isNullOrBlank()) return false
    fun plain(tag: String) = tag.none { it == '-' || it == '_' } && tag.lowercase() !in KINDS
    return a.equals(b, ignoreCase = true) || plain(a) && plain(b) && same(a, b)
}

/** Subtitle sites' own tags: Brazilian Portuguese, Chinese in the older or the simpler script or with English, Latin America's Spanish */
private val KINDS = setOf("pob", "pb", "zht", "zhs", "zhe", "zhc", "ze", "spl", "ea")
