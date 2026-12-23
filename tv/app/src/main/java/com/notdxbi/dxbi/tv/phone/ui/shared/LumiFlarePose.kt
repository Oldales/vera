package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin

/** First Star landing study (flare-star.html), with the picks from the Lumi motion page (lumi-motion-1223): Lumi
 * leans into the coming light and holds its breath, and the star lands with weight and bounces once.
 * One reusable pose per drawing surface. Times are seconds. Body offsets are in artwork units, flight coordinates
 * in pixels. LumiFlareSpec.lean keeps the star out of the wick.
 */
internal class LumiFlarePose(private val bodySize: LumiBodySize = LumiBodySize.DEFAULT) {
    companion object {
        const val REVEAL = 1.945f
        const val DROP = 2.23f
        const val LAND = 2.87f
        const val BEAM = 0.20f

        /** The star's own small bounce, in seconds after [LAND]. */
        const val HOP_START = 0.125f
        const val HOP_END = 0.50f
        private const val HOP = 9.5f
        private const val RAD = (PI / 180).toFloat()

        private fun ramp(t: Float, a: Float, b: Float) = smoothstep((t - a) / (b - a))
        private fun peak(t: Float, a: Float, b: Float, c: Float, d: Float) =
            ramp(t, a, b) * (1f - ramp(t, c, d))

        fun gaze(t: Float) = -0.91f + 0.41f * ramp(t, 0.34f, 1.31f) -
            0.44f * ramp(t, 1.54f, 2.31f) + 0.63f * ramp(t, 2.48f, 2.97f) +
            0.31f * ramp(t, 3.56f, 3.84f)

        /** How far the eyes are ahead of the face on the way to their next look. */
        fun lead(t: Float) = 13f * (gaze(t + 0.10f) - gaze(t))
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
    /** The guide's Startled, for a moment as the light bursts. */
    var startled = 0f
    var hop = 0f
    /** How much of the scene's light lands on Lumi: from the light above, from all around, and from the falling star. */
    var litTop = 0f
    var litAll = 0f
    var litNear = 0f
    private var ripple = 0f

    fun sample(t: Float, fitted: Boolean, dip: Float = 0f, calm: Boolean = false) {
        val p = (t / 1.28f).coerceIn(0f, 1f)
        approach = p * p * p * (10f + p * (-15f + 6f * p))
        charge = ramp(t, 1.48f, 1.665f)
        emberRadius = 13.8f - 3.2f * charge + 8f * ramp(t, 1.63f, 1.72f)
        emberAlpha = 1f - ramp(t, 1.655f, 1.74f)

        val sec = t - LAND
        // The star lands on the tuft, and the blow travels: the body, the face, and last the cheeks (LumiLifeTest).
        val hit = peak(sec, -0.015f, 0.075f, 0.095f, 0.27f)
        val body = peak(sec, 0.015f, 0.10f, 0.12f, 0.30f)
        val face = peak(sec, 0.045f, 0.145f, 0.165f, 0.38f)
        val soft = peak(sec, 0.07f, 0.19f, 0.22f, 0.48f)
        val rebound = peak(sec, 0.13f, 0.29f, 0.31f, 0.58f)
        // The star comes back from its bounce.
        val second = peak(sec, HOP_END - 0.02f, HOP_END + 0.055f, HOP_END + 0.065f, HOP_END + 0.23f)
        ripple = if (sec in 0f..2.5f) sin(28f * sec) * exp(-7.9f * sec) else 0f
        if (sec in HOP_END..2.5f) ripple += 0.55f * sin(28f * (sec - HOP_END)) * exp(-7f * (sec - HOP_END))
        val enter = easeOutCubic(t / 0.69f)
        val hide = peak(t, 1.75f, 1.95f, 2.15f, 2.43f)
        val rise = peak(t, 2.08f, 2.48f, 2.62f, 2.86f)
        val flinch = peak(t, 1.75f, 1.90f, 1.94f, 2.32f)
        // Up toward the light as it brakes, down and still while it holds, then a jolt as it bursts.
        val reach = peak(t, 0.72f, 1.20f, 1.24f, 1.46f)
        val coil = peak(t, 1.24f, 1.50f, 1.565f, 1.63f)
        val jolt = peak(t, 1.568f, 1.665f, 1.70f, 1.83f)
        startled = peak(t, 1.568f, 1.673f, 1.76f, 1.875f)
        // A softer body gives more on contact. Keep the catch and gaze on the flare clock.
        val give = (1f - .009f * (bodySize.firmness - 50f)) / 1.135f
        val force = (body * 0.138f - rebound * 0.052f + second * 0.036f) * give
        sx = lerpF(1f - 0.035f * (1f - enter) + 0.049f * flinch - 0.016f * rise + force * 0.84f -
            0.020f * reach + 0.052f * coil - 0.036f * jolt, 0.965f, dip)
        sy = lerpF(1f + 0.014f * (1f - enter) - 0.069f * flinch + 0.019f * rise - force +
            0.036f * reach - 0.066f * coil + 0.066f * jolt, 1.014f, dip)
        tilt = lerpF(-3.2f + enter * 1.7f + 1.5f * ramp(t, 1.42f, 1.69f) - 3.3f * flinch +
            2.6f * peak(sec, 0.02f, 0.15f, 0.17f, 0.42f) - 1.1f * peak(sec, 0.34f, 0.50f, 0.53f, 0.82f) +
            1.5f * reach * (1f - ramp(t, 1.42f, 1.6f)), -3.2f, dip)
        dy = 81f * lerpF((1f - enter) * 0.89f + hide * 0.27f, 0.89f, dip)
        joy = peak(sec, 0.064f, 0.20f, 0.57f, 0.94f)
        val blink = peak(t, 4.51f, 4.58f, 4.614f, 4.73f)
        val shut = maxOf(peak(t, 1.80f, 1.875f, 2.078f, 2.20f), peak(sec, -0.061f, 0.018f, 0.135f, 0.229f))
        lids = maxOf(joy, blink, shut)
        wonder = (peak(t, 0.32f, 0.72f, 1.71f, 1.89f) * (0.76f + 0.24f * reach) + peak(t, 2.096f, 2.29f, 2.71f, 2.875f)) * (1f - joy)
        bend = if (fitted) 0f else -1.3f * rise + 3.57f * ripple - 2.2f * reach + 1.4f * coil
        wickDy = if (fitted) 0f else 5.824f * peak(sec, 0f, 0.045f, 0.06f, 0.20f) - 1.8f * rebound + 1.8f * second +
            2.6f * coil - 3.2f * jolt - 1.2f * reach
        tip = ramp(t, 2.70f, 2.94f) * (1f - dip)
        cheeks = (soft * 0.50f + joy * 0.30f + coil * 0.10f) * (bodySize.cheeks / 0.53f)
        puff = 1f + (0.483f * soft + 0.30f * coil) * give
        flop = 0.34f * flinch - 0.46f * rise + 1.38f * ripple
        faceY = 3.344f * face - 0.45f * rebound - 2.5f * startled + 0.9f * coil - 1.2f * reach
        stretch = 1f + 0.13f * peak(t, 2.41f, 2.76f, 2.79f, LAND) - 0.095f * hit + 0.012f * rebound
        val up = ((sec - HOP_START) / (HOP_END - HOP_START)).coerceIn(0f, 1f)
        hop = HOP * 4f * up * (1f - up)
        val keep = if (calm) 0f else 1f - dip
        litTop = keep * (0.34f * ramp(t, 0.30f, 1.26f) * (1f - ramp(t, 1.60f, 1.70f)) + 0.18f * coil * ramp(t, 1.40f, 1.56f) +
            0.40f * peak(t, 1.60f, 1.68f, 1.70f, 1.76f) + 0.92f * peak(t, 1.70f, 1.80f, 2.08f, 2.40f))
        litAll = keep * 0.85f * peak(t, 1.71f, 1.81f, 2.10f, 2.34f)
        litNear = keep * 0.62f * peak(t, 2.26f, 2.86f, 2.95f, 3.55f)
        flash = peak(t, 1.95f, 2.07f, 2.11f, 2.38f)
        warmth = ramp(t, 2.07f, 2.36f)
    }

    /** The loading screen's breath, on top of the script. [empty] 0 is a full chest. */
    fun breathe(empty: Float, ofFace: Float) {
        sx *= 1f + 0.014f * empty
        sy *= 1f - 0.022f * empty
        faceY += 1.5f * ofFace
    }

    /** The loose tuft. (The tip already comes down 0.46 for each unit it bends.) */
    fun trail(tuft: LumiTuft) {
        bend += tuft.x
        wickDy += tuft.y - 0.46f * tuft.x
    }

    /** Transform the wick by the live body matrix, including drags and pokes.
     * The star itself stays round and its lower tip rests four units above the wick. A bounce or a throw ([play])
     * lifts it off, and it leans about that tip. */
    fun placeStar(
        t: Float, cx: Float, apex: Float, scale: Float, unit: Float, lift: Float,
        bodyX: Float, bodyY: Float, bodySX: Float, bodySY: Float, rotation: Float, play: LumiStar? = null,
    ) {
        val tx = wickX * unit * bodySX
        val ty = (wickY - lift) * unit * bodySY
        val c = cos(rotation * RAD)
        val s = sin(rotation * RAD)
        val rest = rotation - 6f + (play?.swing ?: 0f)
        val r = 0.86f * unit
        val x = bodyX + tx * c - ty * s + sin(rest * RAD) * 37f * r + (play?.side ?: 0f) * unit
        val y = bodyY + tx * s + ty * c - cos(rest * RAD) * 37f * r - (4f + hop + (play?.lift ?: 0f)) * unit
        val follow = ramp(t, 2.20f, LAND)
        val drop = ((t - DROP) / (LAND - DROP)).coerceIn(0f, 1f)
        starX = lerpF(cx, x, follow) - 7.5f * scale * sin(follow * PI.toFloat())
        starY = lerpF(apex - 44f * scale * ramp(t, REVEAL, DROP), y, drop * drop)
        angle = rest - 90f * (1f - ramp(t, REVEAL, 2.64f)) + 6f * peak(t, 2.24f, 2.57f, 2.60f, 2.86f) + 2.8f * ripple + (play?.spin ?: 0f)
        radius = r * easeOutBack((t - REVEAL) / 0.265f)
    }
}
