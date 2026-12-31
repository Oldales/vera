package com.notdxbi.dxbi.tv.playback

import kotlin.math.abs

/**
 * Vera: which piece of a video's sound to get next while a TV plays it (`SubtitleSyncSpec.lean`, "What is listened to").
 * Until the timing is sure it's all of it. From then on it's the end of every two minutes, well ahead of the picture: when
 * the timing there is still the same, what came before it needs no listening. When it isn't, that is listened to after all,
 * so where it changed is known before the TV gets there.
 *
 * [guess]: a new look at the file that shows, by all that was heard. It's asked for one piece after the other.
 */
class SyncHearing(
    private val window: Int = WINDOW, private val every: Int = EVERY, private val ahead: Int = AHEAD, private val guess: () -> (Int) -> SyncGuess,
) {
    /** From here up to [closed] all is known that has to be */
    private var from = 0
    private var closed = 0
    private var look: ((Int) -> SyncGuess)? = null
    /** What it made of the last piece before [closed], and at how many in a row that was sure */
    private var last: SyncGuess? = null
    private var sure = 0

    /** The timing is sure enough to skip some */
    val settled get() = sure >= SETTLED

    /** Where what [next] looked at ends: the pieces from the one it gave up to here are wanted too, as far as they aren't done */
    var until = 0
        private set

    /** Another file shows, so what's known of the timing is of no use */
    fun again() { from = -1; closed = -1 }

    /** The next piece to get with the TV at piece [now], of [pieces]; null: none for the moment. [done]: it was heard, or can't be. */
    fun next(now: Int, pieces: Int, done: (Int) -> Boolean): Int? {
        // (also after a jump, and when the phone fell behind)
        if (now !in from..closed) {
            from = now
            closed = now
            look = null
            last = null
            sure = 0
        }
        while (closed < pieces) {
            if (!settled) {
                until = minOf(now + NEAR + 1, pieces)
                if (closed > now + NEAR) return null
                if (!done(closed)) return closed
                close(closed + 1)
                continue
            }
            val end = minOf(closed + every, pieces)
            until = end
            if (end > now + ahead) return null
            (maxOf(closed, end - window) until end).firstOrNull { !done(it) }?.let { return it }
            val before = last!!
            if ((closed until end).any { !done(it) }) {
                val there = look()(end - 1)
                if (!same(before, there, end)) {
                    // (looked at again from the start once it's heard: this look went past what's still missing)
                    look = null
                    return (closed until end).first { !done(it) }
                }
                closed = end
                last = there
            } else close(end)
        }
        return null
    }

    private fun look() = look ?: guess().also { look = it }

    private fun close(end: Int) {
        val there = look()(end - 1)
        sure = if (!there.sure) 0 else if (settled) sure else sure + 1
        closed = end
        last = there
    }

    private fun same(a: SyncGuess, b: SyncGuess, piece: Int): Boolean {
        val at = piece * SyncEar.PIECE_S.toDouble()
        return a.sure && b.sure && abs(a.timing.at(at) - b.timing.at(at)) <= SAME_S
    }

    companion object {
        const val WINDOW = 8
        const val EVERY = 24
        /** Over three minutes: a window, what comes before it, and the time to get that as well */
        const val AHEAD = 40
        /** Until it's sure: as far as the matcher looks */
        const val NEAR = 18
        const val SETTLED = 4
        private const val SAME_S = 0.3
    }
}
