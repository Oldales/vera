package com.notdxbi.dxbi.tv.phone.ui.shared

/**
 * Happy (the guide's Delight), Irritated and Sad from sheet 05 of the character guide, shared by every look. The guide's
 * timing table sets how each one arrives and leaves; the stage decides how long it stays. On a poke the last mood gives
 * way exactly as fast as the next one arrives, so the resting face never shows in between (LumiMoodSpec.lean).
 */
internal class LumiMoodFace {
    /** How far one mood has arrived (0..1). The eyes lead, then the whole face moves, then the mouth. */
    class Part(private val enterMs: Float, private val releaseMs: Float) {
        var eye = 0f
            private set
        var lift = 0f
            private set
        var mouth = 0f
            private set
        private var on = false
        private var next: Part? = null
        private var ms = 0f
        private var fromEye = 0f
        private var fromLift = 0f
        private var fromMouth = 0f

        /** [to] is the mood taking over, already stepped; without one this mood leaves on its own release time. */
        fun step(active: Boolean, dtMs: Float, to: Part? = null) {
            if (active != on || to !== next) {
                on = active
                next = to
                ms = 0f
                fromEye = eye
                fromLift = lift
                fromMouth = mouth
            }
            ms = (ms + dtMs).coerceAtMost(1000f)
            eye = ease(fromEye, 0f, to)
            lift = ease(fromLift, LIFT_LAG, to)
            mouth = ease(fromMouth, MOUTH_LAG, to)
        }

        private fun ease(from: Float, lag: Float, to: Part?): Float = when {
            on -> lerpF(from, 1f, arrival(lag))
            to != null -> from * (1f - to.arrival(lag))
            else -> from * (1f - smoothstep(ms / releaseMs))
        }

        /** Progress since this mood took over, which starts at 0 even when some of its last visit is still showing. */
        private fun arrival(lag: Float): Float = smoothstep((ms / enterMs - lag) / (1f - lag))

        /** Exactly this far, for a scene that says itself how its faces come and go */
        fun place(eye: Float, lift: Float, mouth: Float) {
            this.eye = eye
            this.lift = lift
            this.mouth = mouth
        }

        fun set(active: Boolean) {
            on = active
            next = null
            ms = 1000f
            eye = if (active) 1f else 0f
            lift = eye
            mouth = eye
            fromEye = eye
            fromLift = eye
            fromMouth = eye
        }
    }

    val happy = Part(enterMs = 185f, releaseMs = 265f)
    val irritated = Part(enterMs = 145f, releaseMs = 280f)
    val sad = Part(enterMs = 355f, releaseMs = 390f)

    /** What is left of the look's own eyes, smile and joy. Happy uses the look's own, so it doesn't count. */
    val rest: Float get() = (1f - irritated.eye - sad.eye).coerceIn(0f, 1f)

    /** What is left of the stage's own height for the face. */
    val height: Float get() = (1f - irritated.lift - sad.lift).coerceIn(0f, 1f)

    /** How far the face sinks, in artwork units. */
    val drop: Float get() = irritated.lift + 4f * sad.lift

    fun step(reaction: LumiStageReaction, dt: Float) {
        val to = when (reaction) {
            LumiStageReaction.Happy -> happy
            LumiStageReaction.Irritated -> irritated
            LumiStageReaction.Sad -> sad
            LumiStageReaction.Awe -> null
        }
        to?.step(true, dt * 1000f)
        if (to !== happy) happy.step(false, dt * 1000f, to)
        if (to !== irritated) irritated.step(false, dt * 1000f, to)
        if (to !== sad) sad.step(false, dt * 1000f, to)
    }

    /** Jumps straight to a settled face. */
    fun set(reaction: LumiStageReaction) {
        happy.set(reaction == LumiStageReaction.Happy)
        irritated.set(reaction == LumiStageReaction.Irritated)
        sad.set(reaction == LumiStageReaction.Sad)
    }

    companion object {
        private const val LIFT_LAG = 0.12f
        private const val MOUTH_LAG = 0.28f

        /** Half width, inner handle, start, first handle, second handle, end, stroke: the same order as the smiles. */
        val IRRITATED_MOUTH = floatArrayOf(5.3f, 2f, 8f, 8.6f, 8.6f, 8f, 4.25f)
        val SAD_MOUTH = floatArrayOf(7f, 3f, 11f, 4.5f, 4.5f, 11f, 4.25f)
        val GIGGLE_MOUTH = floatArrayOf(5.5f, 3f, 6f, 10f, 10f, 6f, 7.15f)
    }
}
