package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin

/** First Star landing study (flare-star.html). One reusable pose per drawing surface.
 * Times are seconds. Body offsets are in artwork units, flight coordinates in pixels.
 */
internal class LumiFlarePose(private val bodySize: LumiBodySize = LumiBodySize.DEFAULT) {
    companion object {
        const val REVEAL = 1.945f
        const val DROP = 2.23f
        const val LAND = 2.87f
        const val BEAM = 0.20f
        private const val RAD = (PI / 180).toFloat()

        private fun ramp(t: Float, a: Float, b: Float) = smoothstep((t - a) / (b - a))
        private fun peak(t: Float, a: Float, b: Float, c: Float, d: Float) =
            ramp(t, a, b) * (1f - ramp(t, c, d))

        fun gaze(t: Float) = -0.91f + 0.41f * ramp(t, 0.34f, 1.31f) -
            0.44f * ramp(t, 1.54f, 2.31f) + 0.63f * ramp(t, 2.48f, 2.97f) +
            0.31f * ramp(t, 3.56f, 3.84f)
    }

    var approach = 0f
    var charge = 0f
    var emberRadius = 0f
    var emberAlpha = 0f
    var sx = 1f
    var sy = 1f
    var tilt = 0f
    var dy = 0f
    var joy = 0f
    var wonder = 0f
    var lids = 0f
    var faceY = 0f
    var bend = 0f
    var wickDy = 0f
    val wickX get() = 13f + bend
    val wickY get() = -81f + 0.46f * bend + wickDy
    var tip = 0f
    var cheeks = 0f
    var puff = 1f
    var flop = 0f
    var starX = 0f
    var starY = 0f
    var angle = 0f
    var radius = 0f
    var stretch = 1f
    var flash = 0f
    var warmth = 0f
    private var ripple = 0f

    fun sample(t: Float, fitted: Boolean, dip: Float = 0f, calm: Boolean = false) {
        val p = (t / 1.28f).coerceIn(0f, 1f)
        approach = p * p * p * (10f + p * (-15f + 6f * p))
        charge = ramp(t, 1.48f, 1.665f)
        emberRadius = 13.8f - 3.2f * charge + 8f * ramp(t, 1.63f, 1.72f)
        emberAlpha = 1f - ramp(t, 1.655f, 1.74f)

        val sec = t - LAND
        val hit = peak(sec, -0.015f, 0.084f, 0.097f, 0.229f)
        val rebound = peak(sec, 0.112f, 0.26f, 0.27f, 0.49f)
        ripple = if (sec in 0f..2f) sin(28f * sec) * exp(-7.9f * sec) else 0f
        val enter = easeOutCubic(t / 0.69f)
        val hide = peak(t, 1.72f, 1.93f, 2.15f, 2.43f)
        val rise = peak(t, 2.08f, 2.48f, 2.62f, 2.86f)
        val flinch = peak(t, 1.69f, 1.87f, 1.92f, 2.32f)
        // A softer body gives more on contact. Keep the catch and gaze on the flare clock.
        val give = (1f - .009f * (bodySize.firmness - 50f)) / 1.135f
        val force = (hit * 0.073f - rebound * 0.023f) * give
        val breath = if (calm) 0f else 0.5f - 0.5f * cos(t * (2f * PI.toFloat() / 3.6f))
        sx = lerpF(1f + 0.008f * breath - 0.035f * (1f - enter) + 0.049f * flinch - 0.016f * rise + force * 0.84f, 0.965f, dip)
        sy = lerpF(1f - 0.007f * breath + 0.014f * (1f - enter) - 0.069f * flinch + 0.019f * rise - force, 1.014f, dip)
        tilt = lerpF(-3.2f + enter * 1.7f + 1.5f * ramp(t, 1.42f, 1.69f) - 3.3f * flinch + 1.1f * hit - 0.47f * rebound, -3.2f, dip)
        dy = 81f * lerpF((1f - enter) * 0.89f + hide * 0.27f, 0.89f, dip)
        joy = peak(sec, 0.064f, 0.20f, 0.57f, 0.94f)
        val blink = peak(t, 4.51f, 4.58f, 4.614f, 4.73f)
        val shut = maxOf(peak(t, 1.751f, 1.834f, 2.078f, 2.20f), peak(sec, -0.061f, 0.018f, 0.135f, 0.229f))
        lids = maxOf(joy, blink, shut)
        wonder = (peak(t, 0.32f, 0.72f, 1.71f, 1.89f) * 0.76f + peak(t, 2.096f, 2.29f, 2.71f, 2.875f)) * (1f - joy)
        bend = if (fitted) 0f else -1.3f * rise + 2.1f * ripple
        wickDy = if (fitted) 0f else 2.3f * peak(sec, 0f, 0.067f, 0.072f, 0.198f) - 0.83f * rebound
        tip = ramp(t, 2.70f, 2.94f) * (1f - dip)
        cheeks = (hit * 0.33f + joy * 0.30f) * (bodySize.cheeks / 0.53f)
        puff = 1f + 0.23f * hit * give
        flop = 0.34f * flinch - 0.46f * rise + 1.38f * ripple
        faceY = 0.76f * hit - 0.45f * rebound
        stretch = 1f + 0.085f * peak(t, 2.41f, 2.76f, 2.79f, LAND) - 0.046f * hit + 0.012f * rebound
        flash = peak(t, 1.95f, 2.07f, 2.11f, 2.38f)
        warmth = ramp(t, 2.07f, 2.36f)
    }

    /** Transform the wick by the live body matrix, including drags and pokes.
     * The star itself stays round and its lower tip rests four units above the wick. */
    fun placeStar(
        t: Float, cx: Float, apex: Float, scale: Float, unit: Float, lift: Float,
        bodyX: Float, bodyY: Float, bodySX: Float, bodySY: Float, rotation: Float,
    ) {
        val tx = wickX * unit * bodySX
        val ty = (wickY - lift) * unit * bodySY
        val c = cos(rotation * RAD)
        val s = sin(rotation * RAD)
        val rest = rotation - 6f
        val r = 0.86f * unit
        val x = bodyX + tx * c - ty * s + sin(rest * RAD) * 37f * r
        val y = bodyY + tx * s + ty * c - cos(rest * RAD) * 37f * r - 4f * unit
        val follow = ramp(t, 2.20f, LAND)
        val drop = ((t - DROP) / (LAND - DROP)).coerceIn(0f, 1f)
        starX = lerpF(cx, x, follow) - 7.5f * scale * sin(follow * PI.toFloat())
        starY = lerpF(apex - 44f * scale * ramp(t, REVEAL, DROP), y, drop * drop)
        angle = rest - 90f * (1f - ramp(t, REVEAL, 2.64f)) + 6f * peak(t, 2.24f, 2.57f, 2.60f, 2.86f) + 2.8f * ripple
        radius = r * easeOutBack((t - REVEAL) / 0.265f)
    }
}
