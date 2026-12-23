package com.notdxbi.dxbi.tv.phone.ui.shared

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin

/** Classic Lumi, in artwork units from the resting base. The stage owns and reuses one pose. */
internal class LumiPeek(
    private val hat: LumiAccessoryPreset,
    private val bodySize: LumiBodySize = LumiBodySize.DEFAULT,
) {
    companion object {
        const val SETTLED_S = 1.82f
        /** The star is on the tuft from here on. */
        const val CAUGHT_S = 0.957f
        const val STAR_SCALE = 0.86f
        private fun fade(t: Float, a: Float, b: Float) = smoothstep((t - a) / (b - a))
        private fun pulse(t: Float, a: Float, b: Float, c: Float, d: Float) = fade(t, a, b) * (1f - fade(t, c, d))

        private const val EYES_FIRST_MS = 95f
        private fun lookX(t: Float) = -0.77f * pulse(t, 90f, 365f, 675f, 952f) + 0.28f * fade(t, 770f, 957f) * (1f - fade(t, 1070f, 1320f))
        private fun lookY(t: Float) = -4.5f * pulse(t, 90f, 280f, 1060f, 1310f)

        fun beam(seconds: Float) = 0.04f + 0.22f * fade(seconds, 0.87f, 1.07f) - 0.13f * fade(seconds, 1.08f, 1.55f)
    }

    val pose = LumiSpiralChoreo.Pose()
    private val catch = LumiCatch()

    /** How far the eyes are ahead of the face while the entrance has them. */
    var leadX = 0f
        private set
    var leadY = 0f
        private set
    var open = 0f
        private set
    var alpha = 0f
        private set
    var glow = 0f
        private set

    fun sample(
        t: Float, dip: Float = 0f, shift: Float = 0f, tilt: Float = 0f,
        extraSX: Float = 1f, extraSY: Float = 1f, press: Float = 0f, play: LumiStar? = null,
        face: Float = 0f, tuft: LumiTuft? = null, clock: Float = 0f,
    ) {
        val p = pose
        sampleSpiralHop(t - 440f, p, bodySize)
        val peek = easeOutCubic(t / 350f)
        val ready = fade(t, 520f, 770f)
        val focus = pulse(t, 90f, 365f, 675f, 952f)
        val reach = fade(t, 770f, 957f)
        // Caught in the air. The eyes stay shut until the smile takes them.
        catch.sample((t - 957f) / 1000f, bodySize, open = 0.30f)
        val soft = if (hat.coversWick) 0f else 1f
        open = fade(t, 930f, 1120f)
        p.joy = pulse(t, 1165f, 1305f, 1575f, 1820f)
        p.wonder = max(pulse(t, 245f, 440f, 543f, 650f), pulse(t, 800f, 918f, 1065f, 1190f)) * (1f - catch.shut)
        p.lids = maxOf(p.lids, p.joy, catch.shut)
        p.gazeX = lookX(t)
        p.gazeY = lookY(t)
        leadX = 13f * (lookX(t + EYES_FIRST_MS) - p.gazeX) + 1.6f * p.gazeX
        leadY = 1.1f * (lookY(t + EYES_FIRST_MS) - p.gazeY)
        p.sx = ((p.sx + catch.sx) * extraSX).coerceIn(0.8f, 1.24f)
        p.sy = ((p.sy + catch.sy) * extraSY).coerceIn(0.74f, 1.26f)
        val lift = lerpF(95f, 18f, peek) * (1f - ready) - p.clearance - p.drop * p.sy
        p.bodyDy = lerpF(lift, 95f, dip)
        p.bodyDx = -3.2f * focus + shift
        p.leanDeg = (-4f * focus + 1.6f * p.flick + catch.tilt + tilt).coerceIn(-14f, 14f)
        p.wickDy += catch.wick * soft + press
        p.cheeks = max(p.cheeks, catch.cheeks * bodySize.cheeks / .53f)
        p.puff += 0.9f * catch.cheeks
        p.faceY += catch.face + face
        p.starHop = catch.hop
        if (tuft != null) p.trail(tuft, clock, 0.8f * soft)
        p.tipAlpha = open * (1f - dip)

        // Follow the actual transformed tip while the spark opens, including during a poke.
        val rad = p.leanDeg * PI.toFloat() / 180f
        val tx = (13f + p.bend) * p.sx
        val ty = (-81f + p.wickDy - hat.liftAt(p.sy)) * p.sy
        p.starAngle = -6f * open + 7f * sin(open * PI.toFloat())
        // A lean turns the star about the tip it rests on, a throw about its middle.
        if (play != null) p.starAngle += play.swing * open
        val angle = p.starAngle * PI.toFloat() / 180f
        if (play != null) p.starAngle += play.spin * open
        val radius = lerpF(3.8f, 37f, open) * STAR_SCALE
        val anchorX = p.bodyDx + tx * cos(rad) - ty * sin(rad) + radius * sin(angle) + (play?.side ?: 0f) * open
        val anchorY = p.bodyDy + ty * cos(rad) + tx * sin(rad) - radius * cos(angle) - 4f - p.starHop - (play?.lift ?: 0f) * open
        val remaining = (1f - t / 570f).coerceIn(0f, 1f)
        val glide = 1f - remaining * remaining
        val x = lerpF(-5f, -27f, glide) - 10f * sin(glide * PI.toFloat())
        val y = lerpF(-218f, -133f, glide) - 4f * fade(t, 571f, 705f)
        p.starX = lerpF(x, anchorX, fade(t, 670f, 951f))
        p.starY = lerpF(y, anchorY, reach)
        alpha = fade(t, 0f, 130f) * (1f - dip)
        glow = alpha * (0.28f + 0.15f * pulse(t, 957f, 1024f, 1030f, 1112f) - 0.37f * open).coerceAtLeast(0.035f)
    }
}

/** One closed contour, from a small round light to the full four-point silhouette. */
internal class LumiPeekSpark(look: LumiAppearance) {
    private val shape = Path()
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val star = look.flame.swatch.toArgb()
    private val glow = if (look.flameId == LumiCatalog.DEFAULT_FLAME) Color(0xFFFFD881).toArgb() else look.flame.pale.toArgb()

    fun draw(canvas: Canvas, open: Float, alpha: Float) {
        fun mix(a: Float, b: Float) = lerpF(a, b, open)
        val a = mix(3.5f, 34f)
        val b = mix(3.5f, 31f)
        val dx = mix(1.45f, 1.9f)
        val dy = mix(1.45f, 2f)
        val w = mix(4.1f, 37f)
        val h = mix(4.1f, 40f)
        val x1 = mix(2.47f, 7f)
        val y1 = mix(3.09f, 12f)
        val x2 = mix(3.09f, 11f)
        val y2 = mix(2.47f, 8f)
        shape.apply {
            rewind()
            moveTo(-dx, -a)
            quadTo(0f, -h, dx, -a)
            cubicTo(x1, -y1, x2, -y2, b, -dy)
            quadTo(w, 0f, b, dy)
            cubicTo(x2, y2, x1, y1, dx, a)
            quadTo(0f, h, -dx, a)
            cubicTo(-x1, y1, -x2, y2, -b, dy)
            quadTo(-w, 0f, -b, -dy)
            cubicTo(-x2, -y2, -x1, -y1, -dx, -a)
            close()
        }
        fun tone(shift: Int) = mix((glow shr shift and 0xFF).toFloat(), (star shr shift and 0xFF).toFloat()).toInt()
        paint.color = android.graphics.Color.rgb(tone(16), tone(8), tone(0))
        paint.alpha = (255f * alpha).toInt()
        canvas.drawPath(shape, paint)
    }
}
