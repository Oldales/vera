package com.notdxbi.dxbi.tv.phone.ui.shared

import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.Shader
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.asAndroidPath
import androidx.compose.ui.graphics.vector.PathParser
import kotlin.math.roundToInt

/** Resting dome width, in dp. Ignore squash and stretch so the shadow stays steady during a hop. */
internal fun lumiShadowAlpha(widthDp: Float): Int = when {
    widthDp < 96f -> 37   // 14.5%
    widthDp < 200f -> 63  // ~24.5%, including the 136 dp splash
    else -> 76            // ~30%
}

/**
 * Wick–Porcelain, in the launch study's dp coordinates. Each drawing surface owns its own paths
 * and paints (the launch surface can draw concurrently with Compose). No bitmaps or per-frame
 * shader allocations. Keep the resting pose in vera_splash_lumi.xml in step with this painter.
 */
internal class LumiArtwork(
    ivory: Int = VeraTokens.Ivory.toArgb(),
    amber: Int = VeraTokens.BrandAmber.toArgb(),
    ink: Int = VeraTokens.LumiEye.toArgb(),
    outline: Int? = null,
    widthDp: Float = 136f,
    shadow: Int = 0x7B654F,
    starCore: Int? = null,
    private val showWick: Boolean = true,
    closeUp: Boolean = false,
    bodySize: LumiBodySize = LumiBodySize.DEFAULT,
) {
    private val size = bodySize.cheeks
    private fun paint(argb: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = argb }

    private val body = paint(ivory)
    private val rim = outline?.let { paint(it).apply { style = Paint.Style.STROKE; strokeWidth = 1.4f } }
    private val light = paint(amber)
    private val core = starCore?.let { paint(it) }
    private val dot = paint(ink)
    private val line = paint(ink).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val base = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        val alpha = if (closeUp) 76 else lumiShadowAlpha(widthDp)
        val rgb = shadow and 0xFFFFFF
        val mid = (alpha * 0.38947f).roundToInt()
        shader = LinearGradient(
            0f, -39f, 0f, 2f,
            intArrayOf(rgb, rgb or (mid shl 24), rgb or (alpha shl 24)),
            floatArrayOf(0f, 0.72f, 1f), Shader.TileMode.CLAMP,
        )
    }
    private val warmth = RadialGradient(0f, 0f, 16f, 0x29E5A93C, 0x00E5A93C, Shader.TileMode.CLAMP)
    private val tip = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = warmth }
    private val tipPosition = Matrix()
    private val basePosition = Matrix()
    private val dome = Path()
    private val expression = Path()
    private val star = PathParser().parsePathString(
        "M-1.9 -34 Q0 -40 1.9 -34 C7 -12 11 -8 31 -2 Q37 0 31 2 C11 8 7 12 1.9 34 " +
            "Q0 40 -1.9 34 C-7 12 -11 8 -31 2 Q-37 0 -31 -2 C-11 -8 -7 -12 -1.9 -34Z"
    ).toPath().asAndroidPath()

    fun drawStar(canvas: Canvas) {
        canvas.drawPath(star, light)
        if (core != null) {
            val save = canvas.save()
            canvas.scale(0.46f, 0.56f)
            canvas.drawPath(star, core)
            canvas.restoreToCount(save)
        }
    }

    fun drawStar(canvas: Canvas, color: Int, alpha: Float) {
        val original = light.color
        val coreAlpha = core?.alpha ?: 0
        val opacity = alpha.coerceIn(0f, 1f)
        light.color = color
        light.alpha = (light.alpha * opacity).roundToInt()
        core?.alpha = (coreAlpha * opacity).roundToInt()
        drawStar(canvas)
        light.color = original
        core?.alpha = coreAlpha
    }

    private fun Path.crown(x: Float, y: Float, flick: Float, visible: Boolean) {
        if (visible) {
            cubicTo(-10f, -66f, x - 9f, y + 8f, x - 3f, y + 1f)
            quadTo(x + 1f, y - 3f, x + 1f, y + 2f)
            quadTo(x + 1f, y + 11f, x - 6f + 8f * flick, -66f)
        } else {
            cubicTo(-12f, -66f, -4f, -66f, 7f, -66f)
        }
    }

    /** Origin at the bottom centre. The tip bends ahead of the jump and springs back on landing. */
    fun drawBody(canvas: Canvas, bend: Float = 0f, tipAlpha: Float = 1f, flick: Float = 0f, tiltedHat: Boolean = false) {
        val x = 13f + bend
        val y = -81f + bend * 0.46f
        dome.apply {
            rewind()
            moveTo(-68f, -9f)
            cubicTo(-66f, -37f, -49f, -59f, -23f, -64f)
            crown(x, y, flick, showWick && !tiltedHat)
            cubicTo(43f, -64f, 65f, -40f, 68f, -10f)
            quadTo(69f, -1f, 59f, -1f)
            quadTo(0f, 2f, -59f, -1f)
            quadTo(-69f, -1f, -68f, -9f)
            close()
        }
        paintDome(canvas, x, y, if (tiltedHat) 0f else tipAlpha)
    }

    private fun paintDome(canvas: Canvas, x: Float, y: Float, tipAlpha: Float) {
        canvas.drawPath(dome, body)
        canvas.drawPath(dome, base)
        if (showWick && tipAlpha > 0f) {
            tipPosition.setTranslate(x, y)
            warmth.setLocalMatrix(tipPosition)
            tip.alpha = (255f * tipAlpha.coerceAtMost(1f)).roundToInt()
            canvas.drawPath(dome, tip)
        }
        rim?.let { canvas.drawPath(dome, it) }
    }

    /** Model sheet 11. Only launch blends from the system splash silhouette. */
    fun drawSoftBody(
        canvas: Canvas, x: Float, y: Float, puff: Float, tipAlpha: Float, tiltedHat: Boolean,
        round: Float = 0f, drop: Float = 0f, flick: Float = 0f, softness: Float = 1f,
    ) {
        if (softness == 0f) {
            drawBody(canvas, tipAlpha = tipAlpha)
            return
        }
        val cheek = 63.5f + size * (7.6f + 1.86f * puff) - 1.2f * round
        val cy = -14.2f - 4f * round - size * (3.4f + 1.05f * puff)
        // Mirror both handles about the join so the cheek flows smoothly into the belly.
        val joinX = 50f + 3f * size - 5f * round
        val joinY = -1.5f + 0.596f * drop - 0.68f * round
        val dx = 9f + 3f * size + round
        val dy = 2.1f + 3.5f * round
        val bottom = 0.5f + drop
        // Split the splash sides at their midpoints and express its lower quadratics as
        // cubics. Corresponding handles move together while the wick stays on one path.
        fun blend(splash: Float, soft: Float) = if (softness == 1f) soft else lerpF(splash, soft, softness)
        dome.apply {
            rewind()
            moveTo(blend(-68f, -cheek), blend(-9f, cy))
            cubicTo(blend(-67f, -cheek), blend(-23f, cy - 11f), blend(-62.25f, -64f), blend(-35.5f, -36f),
                blend(-54.5f, -57f), blend(-45.125f, -43f))
            cubicTo(blend(-46.75f, -49f), blend(-54.75f, -52f), blend(-36f, -38f), blend(-61.5f, -61f), -23f, -64f)
            crown(x, y, flick, showWick && !tiltedHat)
            cubicTo(blend(25f, 31f), -65f, blend(39.5f, 48f), blend(-58.5f, -52f),
                blend(49.875f, 57f), blend(-48.5f, -43f))
            cubicTo(blend(60.25f, 64f), blend(-38.5f, -36f), blend(66.5f, cheek), blend(-25f, cy - 11f),
                blend(68f, cheek), blend(-10f, cy))
            cubicTo(blend(68f + 2f / 3, cheek), blend(-4f, cy + 11f), blend(65f + 2f / 3, joinX + dx),
                blend(-1f, joinY - dy), blend(59f, joinX), blend(-1f, joinY))
            cubicTo(blend(118f / 3, joinX - dx), blend(0f, joinY + dy), blend(59f / 3, 22f),
                blend(0.5f, bottom), 0f, bottom)
            cubicTo(blend(-59f / 3, -22f), blend(0.5f, bottom), blend(-118f / 3, -joinX + dx),
                blend(0f, joinY + dy), blend(-59f, -joinX), blend(-1f, joinY))
            cubicTo(blend(-65f - 2f / 3, -joinX - dx), blend(-1f, joinY - dy), blend(-68f - 2f / 3, -cheek),
                blend(-11f / 3, cy + 11f), blend(-68f, -cheek), blend(-9f, cy))
            close()
        }
        // Keep the light shading at the bottom of the airborne contour.
        if (drop > 0f) {
            basePosition.setScale(1f, 1f + drop / 41f, 0f, -39f)
            base.shader?.setLocalMatrix(basePosition)
        }
        paintDome(canvas, x, y, if (tiltedHat) 0f else tipAlpha)
        if (drop > 0f) base.shader?.setLocalMatrix(null)
    }

    /** Director and Nightcap sit behind the wick. Fitted hats have no exposed tip. */
    fun drawFrontWick(canvas: Canvas, x: Float, y: Float, tipAlpha: Float, flick: Float = 0f) {
        dome.apply {
            rewind()
            moveTo(-15f, -59f)
            cubicTo(-9f, -65f, x - 9f, y + 8f, x - 3f, y + 1f)
            quadTo(x + 1f, y - 3f, x + 1f, y + 2f)
            quadTo(x + 1f, y + 11f, x - 6f + 8f * flick, -66f)
            cubicTo(3f, -60f, -8f, -57f, -15f, -59f)
            close()
        }
        paintDome(canvas, x, y, tipAlpha)
    }

    /** A dot compresses first, then its centre line bends into the rounded Delight lid. */
    fun drawFlareFace(canvas: Canvas, pose: LumiFlarePose, drawEyes: Boolean, drawMouth: Boolean) {
        drawSoftFace(canvas, pose.lids, pose.joy, pose.wonder, pose.cheeks, 0f, false, drawEyes, drawMouth)
    }

    fun drawSoftFace(
        canvas: Canvas, lids: Float, joy: Float, wonder: Float, cheeks: Float, gazeX: Float,
        frown: Boolean, drawEyes: Boolean, drawMouth: Boolean,
        settled: Float = 0f, concern: Float = 0f, curious: Boolean = false,
    ) {
        if (drawEyes) for (side in -1..1 step 2) {
            val save = canvas.save()
            canvas.translate(25f * side, 0f)
            if (gazeX != 0f) canvas.scale(1f - gazeX * side * 0.055f, 1f)
            if (cheeks > 0f) {
                val y = 11f - 6f * cheeks
                val edge = 13f * side
                expression.apply {
                    rewind()
                    moveTo(-edge, -13f)
                    lineTo(edge, -13f)
                    lineTo(edge, y)
                    quadTo(0f, y - 2f, -edge, y + 10f)
                    close()
                }
                canvas.clipPath(expression)
            }
            if (lids <= 0.62f) {
                val ry = 8.35f * (1f - lids) * (1f + 0.06f * wonder)
                canvas.drawOval(-8.35f, -ry, 8.35f, ry, dot)
            } else {
                val u = (lids - 0.62f) / 0.38f
                val eased = smoothstep(u)
                val h = lerpF(8.35f * 0.38f, 1.95f, u)
                val span = lerpF(0.005f, 7.6f, eased)
                val stretch = (lerpF(8.35f, 9.55f, eased) - span) / h
                canvas.translate(0f, joy * eased)
                canvas.scale(stretch, 1f)
                expression.rewind()
                expression.moveTo(-span / stretch, 0f)
                expression.quadTo(0f, (-1.8f - 6.7f * joy + 7.6f * settled) * eased * eased, span / stretch, 0f)
                line.strokeWidth = 2f * h
                canvas.drawPath(expression, line)
            }
            canvas.restoreToCount(save)
        }
        if (!drawMouth) return
        if (frown) {
            expression.rewind()
            expression.moveTo(-8.2f, 11f)
            expression.quadTo(0f, 3f, 8.2f, 11f)
            line.strokeWidth = 4.25f
            canvas.drawPath(expression, line)
            return
        }
        if (concern > 0f || settled > 0f) {
            // Keep a single smile stroke as the cheeks relax or the corners turn down.
            fun point(start: Float, rest: Float, worried: Float) =
                lerpF(lerpF(start, rest, settled), worried, concern)
            val rx = point(8.2f, 6.5f, 6.7f)
            val cx = point(4.428f, 3.1f, 3.5f)
            expression.rewind()
            expression.moveTo(-rx, point(6.4f, 7f, 10.6f))
            expression.cubicTo(
                -cx, point(14.3f + 2f * joy, 12.3f, 5.6f),
                cx, point(14.4f + 2f * joy, 12.3f, 5.6f),
                rx, point(5.65f, 7f, 10.6f),
            )
            line.strokeWidth = 4.25f
            canvas.drawPath(expression, line)
            return
        }
        // Uncurl the smile into one round cap, keeping a single opaque stroke throughout.
        val curl = (1f - wonder / 0.68f).coerceAtLeast(0f)
        val flat = 1f - curl * curl
        val open = smoothstep((wonder - 0.17f) / 0.83f)
        val rx = lerpF(8.2f, 0.005f, wonder)
        val cx = lerpF(4.428f, 0.005f, wonder)
        val smile = 2f * joy
        expression.rewind()
        expression.moveTo(-rx, lerpF(6.4f, 7.8f, flat))
        expression.cubicTo(
            -cx, lerpF(14.3f + smile, 7.8f, flat),
            cx, lerpF(14.4f + smile, 7.8f, flat),
            rx, lerpF(5.65f, 7.8f, flat),
        )
        val save = canvas.save()
        canvas.scale(1f, lerpF(1f, if (curious) 3.15f / 2.95f else 5.15f / 3.9f, open), 0f, 7.8f)
        line.strokeWidth = lerpF(4.25f, if (curious) 5.9f else 7.8f, open)
        canvas.drawPath(expression, line)
        canvas.restoreToCount(save)
    }

    /** Origin halfway between the eyes. Callers translate the whole face to follow the star. */
    fun drawFace(
        canvas: Canvas, lids: Float = 0f, joy: Float = 0f, wonder: Float = 0f, gazeX: Float = 0f,
        frown: Boolean = false, drawEyes: Boolean = true, drawMouth: Boolean = true,
    ) {
        val open = 1f - lids
        if (drawEyes) for (side in -1..1 step 2) {
            val x = side * 25f
            val width = 1f - gazeX * side * 0.055f
            if (open > 0.17f) {
                val rx = 8.35f * width
                val ry = 8.35f * open * (1f + 0.06f * wonder)
                canvas.drawOval(x - rx, -ry, x + rx, ry, dot)
            } else {
                expression.rewind()
                expression.moveTo(x - 7.6f * width, 1f)
                expression.quadTo(x, -2.5f - joy * 5f, x + 7.6f * width, 1f)
                line.strokeWidth = 3.9f
                canvas.drawPath(expression, line)
            }
        }
        if (!drawMouth) return
        val rx = 8.2f - 6.5f * wonder
        expression.rewind()
        if (frown) {
            expression.moveTo(-rx, 11f)
            expression.quadTo(0f, 3f, rx, 11f)
        } else {
            expression.moveTo(-rx, 6.4f)
            expression.cubicTo(
                -rx * 0.54f, 14.3f - 5.5f * wonder + 2f * joy,
                rx * 0.54f, 14.4f - 5.6f * wonder + 2f * joy,
                rx, 6.4f - 0.75f * (1f - wonder),
            )
        }
        line.strokeWidth = 4.25f
        canvas.drawPath(expression, line)
        if (wonder > 0.65f) {
            val q = ((wonder - 0.65f) / 0.3f).coerceAtMost(1f)
            val alpha = dot.alpha
            dot.alpha = (alpha * q * q * (3f - 2f * q)).roundToInt()
            canvas.drawOval(-3.45f, 3.25f, 3.45f, 12.25f, dot)
            dot.alpha = alpha
        }
    }
}
