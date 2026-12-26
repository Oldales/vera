package com.notdxbi.dxbi.tv.playback

import kotlin.math.abs
import kotlin.math.roundToLong

/** Vera: a frame of the video: when it is in the video, and when the screen shows it (as [System.nanoTime] counts) */
internal data class VeraFrame(val timeMs: Long, val shownNs: Long)

/**
 * Vera: says which frame comes after this one, once the last few came at an even pace. The player only tells of a frame some
 * 50 ms before it shows, which is little for a scene full of signs on a slow TV; this gives them a whole frame more.
 */
internal class VeraFramePace {
    private var first: VeraFrame? = null
    private var last: VeraFrame? = null
    private var steps = 0

    fun after(frame: VeraFrame): VeraFrame? {
        val from = first
        val before = last
        last = frame
        if (from == null || before == null) return start(frame)
        val time = frame.timeMs - before.timeMs
        val shown = frame.shownNs - before.shownNs
        if (time !in 1..MOST_MS || shown !in 1..MOST_MS * 1_000_000) return start(frame)
        steps++
        // (whole ms: 41 and 42 by turns are one pace. The average says it better the longer it lasts)
        val step = (frame.timeMs - from.timeMs).toDouble() / steps
        if (abs(time - step) > UNEVEN_MS) return start(frame)
        if (steps < STEADY) return null
        return VeraFrame(frame.timeMs + step.roundToLong(), frame.shownNs + (frame.shownNs - from.shownNs) / steps)
    }

    fun forget() {
        first = null
        last = null
    }

    private fun start(frame: VeraFrame): VeraFrame? {
        first = frame
        last = frame
        steps = 0
        return null
    }

    companion object {
        private const val STEADY = 3
        private const val UNEVEN_MS = 1.5
        private const val MOST_MS = 100L

        /**
         * Whether what was drawn for [guess] is right for [frame]: it shows within a blink of it, and no line starts or ends
         * between the two (`same_lines` in `vera/proofs/SubtitleStageSpec.lean`). [edges]: when lines do; null: not known.
         */
        fun right(guess: VeraFrame, frame: VeraFrame, delayMs: Long, edges: Sequence<Long>?): Boolean {
            if (abs(guess.shownNs - frame.shownNs) > 8_000_000) return false
            if (guess.timeMs == frame.timeMs) return true
            if (abs(guess.timeMs - frame.timeMs) > 2 || edges == null) return false
            val between = minOf(guess.timeMs, frame.timeMs) - delayMs + 1..maxOf(guess.timeMs, frame.timeMs) - delayMs
            return edges.none { it in between }
        }
    }
}
