package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.sqrt
import kotlin.math.tanh

/*
 * What keeps Lumi from moving in one block on the loading screens: a blow travels through the body, the tuft trails
 * behind the head, and the eyes go before the face. The numbers are from the study page (lumi-motion-1223/study), the
 * rules in LumiLifeSpec.lean. Lengths are artwork units.
 */

private fun ease(t: Float, a: Float, b: Float) = smoothstep((t - a) / (b - a))
private fun peak(t: Float, a: Float, b: Float, c: Float, d: Float) = ease(t, a, b) * (1f - ease(t, c, d))

/** The star comes down on Peek's and Spiral's Lumi, nearly as heavily as on Flare's: tuft, body, face, then the cheeks. */
internal class LumiCatch {
    var sx = 0f
        private set
    var sy = 0f
        private set
    var wick = 0f
        private set
    /** The star lands to the right of the middle, so it tips Lumi. */
    var tilt = 0f
        private set
    var face = 0f
        private set
    var cheeks = 0f
        private set
    /** The eyes shut on contact. */
    var shut = 0f
        private set
    /** The star's one small bounce. */
    var hop = 0f
        private set

    /** [s] seconds after the star touches the tuft. The eyes open again from [open] on, or go straight into the smile. */
    fun sample(s: Float, size: LumiBodySize, open: Float = 0.16f) {
        val hit = peak(s, 0.012f, 0.095f, 0.115f, 0.29f)
        val back = peak(s, 0.15f, 0.30f, 0.32f, 0.57f)
        val second = peak(s, 0.42f, 0.495f, 0.51f, 0.70f)
        // A softer body gives more, as in Flare.
        val give = (1f - .009f * (size.firmness - 50f)) / 1.135f
        sx = (0.095f * hit - 0.032f * back + 0.024f * second) * give
        sy = (-0.122f * hit + 0.044f * back - 0.030f * second) * give
        wick = 5.4f * peak(s, 0f, 0.045f, 0.06f, 0.20f) - 1.6f * back + 1.7f * second
        tilt = 2.6f * peak(s, 0.02f, 0.15f, 0.17f, 0.42f) - 1.1f * peak(s, 0.34f, 0.50f, 0.53f, 0.82f)
        face = 3.2f * peak(s, 0.045f, 0.145f, 0.165f, 0.38f) - 0.5f * back
        cheeks = 0.46f * peak(s, 0.07f, 0.19f, 0.22f, 0.48f)
        shut = peak(s, -0.045f, 0.02f, open, open + 0.13f)
        val up = ((s - 0.11f) / 0.33f).coerceIn(0f, 1f)
        hop = 7.5f * 4f * up * (1f - up)
    }
}

/** The loose tuft. It trails the head, swings past it and settles, and the star rides on it. */
internal class LumiTuft {
    /** How far the tip is behind, to the side and down. Never past [SIDE] and [DOWN]. */
    var x = 0f
        private set
    var y = 0f
        private set

    private var clock = Float.NaN
    private var headX = 0f
    private var headY = 0f
    private var speedX = 0f
    private var speedY = 0f
    private var bendX = 0f
    private var bendY = 0f
    private var bendVX = 0f
    private var bendVY = 0f

    /**
     * The middle of the crown is at [cx], [cy] at [now] (the stage's clock, in seconds). Asked again for the same
     * moment, by a second screen in the handover, it stays as it is.
     */
    fun follow(now: Float, cx: Float, cy: Float, loose: Float) {
        val passed = now - clock
        if (clock.isNaN() || passed < 0f || passed > GAP_S) {
            // First seen, or away for a while: where the head is now is no news.
            headX = cx
            headY = cy
            speedX = 0f
            speedY = 0f
            clock = now
            if (passed > GAP_S) settle()
            return
        }
        if (passed == 0f) return
        clock = now
        val toX = (cx - headX) / passed
        val toY = (cy - headY) / passed
        headX = cx
        headY = cy
        val steps = (passed / STEP_S).toInt() + 1
        val dt = passed / steps
        val follow = 1f - exp(-dt * 45f)
        repeat(steps) {
            val vx = lerpF(speedX, toX, follow)
            val vy = lerpF(speedY, toY, follow)
            bendVX += -0.95f * loose * (vx - speedX) - (K * bendX + DRAG * bendVX) * dt
            bendVY += -0.38f * loose * (vy - speedY) - (K * bendY + 1.3f * DRAG * bendVY) * dt
            bendX += bendVX * dt
            bendY += bendVY * dt
            speedX = vx
            speedY = vy
        }
        x = SIDE * tanh(bendX / SIDE)
        y = DOWN * tanh(bendY / DOWN) + 0.10f * abs(x)
    }

    /** Too little left of it to see. */
    val still: Boolean get() = abs(bendX) < 0.25f && abs(bendY) < 0.25f && abs(bendVX) < 3f && abs(bendVY) < 3f

    private fun settle() {
        x = 0f
        y = 0f
        bendX = 0f
        bendY = 0f
        bendVX = 0f
        bendVY = 0f
    }

    fun reset() {
        settle()
        clock = Float.NaN
    }

    companion object {
        const val SIDE = 8f
        const val DOWN = 5.5f
        private const val K = 150f
        private val DRAG = 2f * 0.24f * sqrt(K)
        private const val STEP_S = 1f / 90f
        private const val GAP_S = 0.25f
    }
}

/** Where the eyes sit inside the face. They are ahead of it on the way, a little further out once there, and dart. */
internal class LumiEyes {
    var dartX = 0f
        private set
    var dartY = 0f
        private set
    private var toX = 0f
    private var toY = 0f
    private var wait = 0.5f

    /** True when the next dart is due: then [aim] it. */
    fun step(dt: Float): Boolean {
        val snap = 1f - exp(-dt * 60f)
        dartX = lerpF(dartX, toX, snap)
        dartY = lerpF(dartY, toY, snap)
        wait -= dt
        return wait <= 0f
    }

    /** Takes three random numbers, 0..1: where to, and how long to stay. */
    fun aim(a: Float, b: Float, c: Float) {
        toX = 2.2f * a - 1.1f
        toY = b - 0.5f
        wait = 0.45f + 1.05f * c
    }

    fun reset() {
        dartX = 0f
        dartY = 0f
        toX = 0f
        toY = 0f
        wait = 0.5f
    }

    companion object {
        const val REACH_X = 3.8f
        const val REACH_Y = 3f
        fun limitX(x: Float) = REACH_X * tanh(x / REACH_X)
        fun limitY(y: Float) = REACH_Y * tanh(y / REACH_Y)
    }
}
