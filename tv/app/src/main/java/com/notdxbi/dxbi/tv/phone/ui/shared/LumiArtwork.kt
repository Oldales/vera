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

/** Stroke of the edge around a dark body and its ears, in artwork units. */
internal const val LUMI_RIM = 1.4f

/** Resting dome width, in dp. Ignore squash and stretch so the shadow stays steady during a hop. */
internal fun lumiShadowAlpha(widthDp: Float): Int = when {
    widthDp < 96f -> 37   // 14.5%
    widthDp < 200f -> 63  // ~24.5%, including the 136 dp splash
    else -> 76            // ~30%
}

/**
 * The scene's light on Lumi's own skin, clipped to the body: from above, from all around, and from a star nearby.
 * Shaders are made once. The amounts change every frame.
 */
internal class LumiBodyLight(flame: LumiFlamePreset) {
    var top = 0f
    var all = 0f
    var near = 0f

    private val position = Matrix()
    private val amber = flame.id == LumiCatalog.DEFAULT_FLAME
    private fun tone(argb: Long, of: androidx.compose.ui.graphics.Color): Int =
        if (amber) argb.toInt() else (of.toArgb() and 0xFFFFFF) or (argb.toInt() and (0xFF shl 24))

    private val allPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = LinearGradient(
            0f, -84f, 0f, 2f,
            intArrayOf(tone(0xB3FFC14A, flame.inner), tone(0x80F7A63A, flame.outer), tone(0x8CC76A2C, flame.deepGlow)),
            floatArrayOf(0f, 0.45f, 1f), Shader.TileMode.CLAMP,
        )
    }
    private val topPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = RadialGradient(
            0f, -112f, 88f,
            intArrayOf(tone(0xFFFFC445, flame.inner), tone(0xE6FFC445, flame.inner), tone(0x66FFB93A, flame.outer), tone(0x00F5A623, flame.outer)),
            floatArrayOf(0f, 0.5f, 0.74f, 1f), Shader.TileMode.CLAMP,
        )
    }
    private val nearShader = RadialGradient(
        0f, 0f, 96f,
        intArrayOf(tone(0xFFFFC650, flame.inner), tone(0xCCFFC650, flame.inner), tone(0x00F5A623, flame.outer)),
        floatArrayOf(0f, 0.35f, 1f), Shader.TileMode.CLAMP,
    )
    private val nearPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = nearShader }

    /** Where the star is, from the bottom centre of the body. */
    fun place(x: Float, y: Float) {
        position.setTranslate(x, y)
        nearShader.setLocalMatrix(position)
    }

    fun draw(canvas: Canvas, skin: Path) {
        layer(canvas, skin, allPaint, all)
        layer(canvas, skin, topPaint, top)
        layer(canvas, skin, nearPaint, near)
    }

    private fun layer(canvas: Canvas, skin: Path, paint: Paint, amount: Float) {
        if (amount < 0.004f) return
        paint.alpha = (255f * amount.coerceAtMost(1f)).roundToInt()
        canvas.drawPath(skin, paint)
    }
}

/** The guide's Giggle, Startled and Sleepy (0..1), for whichever face is being drawn. */
internal class LumiPlayFace {
    var giggle = 0f
    var laugh = 0f
    var startled = 0f
    var sleepy = 0f
    var yawn = 0f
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
    widthDp: Float = 136f,
    shadow: Int = 0x7B654F,
    rim: Int? = null,
    private val showWick: Boolean = true,
    closeUp: Boolean = false,
    bodySize: LumiBodySize = LumiBodySize.DEFAULT,
    private val eyes: String = LumiCatalog.DEFAULT_EYE,
    smile: String = LumiCatalog.DEFAULT_SMILE,
    glasses: Boolean = false,
) {
    private val size = bodySize.cheeks
    private fun paint(argb: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = argb }

    private val body = paint(ivory)
    private val light = paint(amber)
    private val edge = rim?.let { paint(it).apply { style = Paint.Style.STROKE; strokeWidth = LUMI_RIM } }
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
    private val warmth = RadialGradient(0f, 0f, 16f, (amber and 0xFFFFFF) or (0x29 shl 24), amber and 0xFFFFFF, Shader.TileMode.CLAMP)
    private val tip = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = warmth }
    private val tipPosition = Matrix()
    private val basePosition = Matrix()
    private val dome = Path()
    private val expression = Path()
    private val mouth = when (smile) {
        "cat" -> Mouth.Cat
        "bean" -> Mouth.Bean
        "tiny" -> Mouth.Tiny
        else -> Mouth.Simple
    }
    // The cat curls stay between the lenses.
    private val mouthWidth = if (mouth == Mouth.Cat && glasses) 0.88f else 1f
    private val star = PathParser().parsePathString(
        "M-1.9 -34 Q0 -40 1.9 -34 C7 -12 11 -8 31 -2 Q37 0 31 2 C11 8 7 12 1.9 34 " +
            "Q0 40 -1.9 34 C-7 12 -11 8 -31 2 Q-37 0 -31 -2 C-11 -8 -7 -12 -1.9 -34Z"
    ).toPath().asAndroidPath()

    /** Lines on the face, relative to the eyes: half width, inner handle, start, first handle, second handle, end, stroke. */
    private enum class Mouth(
        val rest: FloatArray, val happy: FloatArray, val settled: FloatArray, val worried: FloatArray,
    ) {
        Simple(
            rest = floatArrayOf(8.2f, 4.428f, 6.4f, 14.3f, 14.4f, 5.65f, 4.25f),
            happy = floatArrayOf(8.2f, 4.428f, 6.4f, 16.3f, 16.4f, 5.65f, 4.25f),
            settled = floatArrayOf(6.5f, 3.1f, 7f, 12.3f, 12.3f, 7f, 4.25f),
            worried = floatArrayOf(6.7f, 3.5f, 10.6f, 5.6f, 5.6f, 10.6f, 4.25f),
        ),
        /** The guide's Catnap mouth: two curls that meet in the middle. Both handles share one height. */
        Cat(
            rest = floatArrayOf(10f, 6f, 6f, 12f, 12f, 6f, 3.7f),
            happy = floatArrayOf(10f, 6f, 6f, 13.6f, 13.6f, 6f, 3.7f),
            settled = floatArrayOf(9f, 5.4f, 6.6f, 10.8f, 10.8f, 6.6f, 3.7f),
            worried = floatArrayOf(9f, 5.4f, 8.5f, 5f, 5f, 8.5f, 3.7f),
        ),
        Bean(
            rest = floatArrayOf(5f, 2.6f, 7f, 10f, 10f, 7f, 6.6f),
            happy = floatArrayOf(5.5f, 3f, 6f, 10.8f, 10.8f, 6f, 9f),
            settled = floatArrayOf(4.4f, 2.2f, 7.2f, 9.4f, 9.4f, 7.2f, 6.2f),
            worried = floatArrayOf(4.6f, 2.4f, 10f, 7.2f, 7.2f, 10f, 6f),
        ),
        Tiny(
            rest = floatArrayOf(4.2f, 2.2f, 7.2f, 12.2f, 12.3f, 6.8f, 3.7f),
            happy = floatArrayOf(5.5f, 2.9f, 6.8f, 14.2f, 14.3f, 6.4f, 3.7f),
            settled = floatArrayOf(4.2f, 2f, 7.4f, 11f, 11f, 7.4f, 3.7f),
            worried = floatArrayOf(4.2f, 2.2f, 10.2f, 6.6f, 6.6f, 10.2f, 3.7f),
        ),
    }

    fun drawStar(canvas: Canvas) = canvas.drawPath(star, light)

    fun drawStar(canvas: Canvas, color: Int, alpha: Float) {
        val original = light.color
        light.color = color
        light.alpha = (light.alpha * alpha.coerceIn(0f, 1f)).roundToInt()
        drawStar(canvas)
        light.color = original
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

    private fun paintDome(canvas: Canvas, x: Float, y: Float, tipAlpha: Float, scene: LumiBodyLight? = null) {
        canvas.drawPath(dome, body)
        canvas.drawPath(dome, base)
        scene?.draw(canvas, dome)
        if (showWick && tipAlpha > 0f) {
            tipPosition.setTranslate(x, y)
            warmth.setLocalMatrix(tipPosition)
            tip.alpha = (255f * tipAlpha.coerceAtMost(1f)).roundToInt()
            canvas.drawPath(dome, tip)
        }
        edge?.let { canvas.drawPath(dome, it) }
    }

    /** Model sheet 11. Only launch blends from the system splash silhouette. */
    fun drawSoftBody(
        canvas: Canvas, x: Float, y: Float, puff: Float, tipAlpha: Float, tiltedHat: Boolean,
        round: Float = 0f, drop: Float = 0f, flick: Float = 0f, softness: Float = 1f, scene: LumiBodyLight? = null,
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
        paintDome(canvas, x, y, if (tiltedHat) 0f else tipAlpha, scene)
        if (drop > 0f) base.shader?.setLocalMatrix(null)
    }

    /** Director and Nightcap sit behind the wick. Fitted hats have no exposed tip. */
    fun drawFrontWick(
        canvas: Canvas, x: Float, y: Float, tipAlpha: Float, flick: Float = 0f, scene: LumiBodyLight? = null,
    ) {
        dome.apply {
            rewind()
            moveTo(-15f, -59f)
            cubicTo(-9f, -65f, x - 9f, y + 8f, x - 3f, y + 1f)
            quadTo(x + 1f, y - 3f, x + 1f, y + 2f)
            quadTo(x + 1f, y + 11f, x - 6f + 8f * flick, -66f)
            cubicTo(3f, -60f, -8f, -57f, -15f, -59f)
            close()
        }
        paintDome(canvas, x, y, tipAlpha, scene)
    }

    /**
     * The face, with its origin between the eyes. A dot compresses first, then its centre line bends into the
     * rounded Delight lid. Cozy rests under an arched lid, lower on the outside: a flat or sagging edge looks bored.
     * Smug wants that look: a flat, heavy lid that reaches past the eye. Both lids lift in wonder and hand over
     * to the same arc. In an Irritated or Sad [mood] every look has the guide's plain dots, lids and mouth. Happy shuts
     * the look's own eyes into the Delight arc, and its smile follows. [play] adds the guide's Giggle, Startled and
     * Sleepy, also the same in every look.
     */
    fun drawSoftFace(
        canvas: Canvas, poseLids: Float, poseJoy: Float, poseWonder: Float, cheeks: Float, gazeX: Float,
        mood: LumiMoodFace? = null, settled: Float = 0f, concern: Float = 0f, curious: Boolean = false,
        showEyes: Boolean = true, play: LumiPlayFace? = null, eyeDx: Float = 0f, eyeDy: Float = 0f,
    ) {
        val delight = mood?.happy?.eye ?: 0f
        val giggle = play?.giggle ?: 0f
        val lids = maxOf(poseLids, delight, giggle)
        val own = mood?.rest ?: 1f
        val startled = (play?.startled ?: 0f) * own
        val sleepy = (play?.sleepy ?: 0f) * own
        // The guide's lid bends all the way up from the start. Over a blink the bend grows with Happy's share of the lid.
        val joy = if (delight > 0f) maxOf(poseJoy, delight / lids) else poseJoy
        val smile = maxOf(poseJoy, mood?.happy?.mouth ?: 0f)
        val wonder = poseWonder * (1f - delight)
        val lifted = maxOf(wonder, 1f - own, startled)
        if (showEyes) for (side in -1..1 step 2) {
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
            // The eyes look around inside the face. The cheeks stay where they are.
            if (eyeDx != 0f || eyeDy != 0f) canvas.translate(eyeDx, eyeDy)
            if (lids <= 0.62f) {
                val rx = 8.35f + 0.7f * startled
                val ry = (8.35f * (1f + 0.06f * wonder) + 1.5f * startled) * (1f - lids)
                val closing = lids / 0.62f
                if (mood != null && mood.rest < 1f) clipMood(canvas, mood, side, 1f - closing)
                if (eyes == "cozy") {
                    val resting = (1f - maxOf(closing, lifted)).coerceAtLeast(0f)
                    val y = -3f - 2f * closing - 12f * lifted
                    val droop = 3f * resting
                    val edge = 12f * side
                    expression.apply {
                        rewind()
                        moveTo(-edge, y)
                        quadTo(0f, y + droop / 2f - 4f * resting, edge, y + droop)
                        lineTo(edge, 12f)
                        lineTo(-edge, 12f)
                        close()
                    }
                    canvas.clipPath(expression)
                } else if (eyes == "smug") {
                    // The lid shrinks into the dot as it lifts or closes, so both ends are the plain dot.
                    // Flare holds its surprise at 0.76, so the lid is gone by 0.7.
                    val gone = maxOf(closing, lifted / 0.7f).coerceAtMost(1f)
                    val y = lerpF(-1.6f, -5.5f * (1f - closing), gone)
                    val reach = lerpF(9.2f, 2.5f, gone)
                    line.strokeWidth = 4f
                    canvas.drawLine(-reach, y, reach, y, line)
                    canvas.clipRect(-13f, y - 4f * gone, 13f, 13f)
                }
                if (sleepy > 0f) {
                    val heavy = sleepy * (1f - closing)
                    val y = -11f + 12f * heavy
                    expression.apply {
                        rewind()
                        moveTo(-12f, y)
                        quadTo(0f, y + 1.7f * heavy, 12f, y)
                        lineTo(12f, 12f)
                        lineTo(-12f, 12f)
                        close()
                    }
                    canvas.clipPath(expression)
                }
                canvas.drawOval(-rx, -ry, rx, ry, dot)
            } else {
                val u = (lids - 0.62f) / 0.38f
                val eased = smoothstep(u)
                val h = lerpF(8.35f * 0.38f, 1.95f, u)
                val width = lerpF(7.6f, 7.3f, giggle)
                val span = lerpF(0.005f, width, eased)
                val stretch = (lerpF(8.35f, width + 1.95f, eased) - span) / h
                canvas.translate(0f, lerpF(joy, 1.5f, giggle) * eased)
                canvas.scale(stretch, 1f)
                expression.rewind()
                expression.moveTo(-span / stretch, 0f)
                expression.quadTo(
                    0f, lerpF(-1.8f - 6.7f * joy + 7.6f * settled, -9f, giggle) * eased * eased, span / stretch, 0f,
                )
                line.strokeWidth = 2f * h
                canvas.drawPath(expression, line)
            }
            canvas.restoreToCount(save)
        }
        // Keep a single stroke as the cheeks relax or the corners turn down.
        val irritated = mood?.irritated?.mouth ?: 0f
        val sad = mood?.sad?.mouth ?: 0f
        fun toMood(own: Float, cross: Float, low: Float, laugh: Float): Float {
            val base = lerpF(own, laugh, giggle)
            return base + irritated * (cross - base) + sad * (low - base)
        }
        fun own(i: Int): Float =
            lerpF(lerpF(lerpF(mouth.rest[i], mouth.happy[i], smile), mouth.settled[i], settled), mouth.worried[i], concern)
        fun point(i: Int): Float =
            toMood(own(i), LumiMoodFace.IRRITATED_MOUTH[i], LumiMoodFace.SAD_MOUTH[i], LumiMoodFace.GIGGLE_MOUTH[i])
        // Wonder uncurls the mouth into one round cap. So do a yawn and a start, at their own sizes. A settled or
        // worried mouth stays a line; on the stages it eases shut under the hand.
        val gape = if (play != null) wonder * (1f - settled) else if (settled > 0f) 0f else wonder
        val yawn = play?.yawn ?: 0f
        val gasp = if (concern > 0f) 0f
            else maxOf(gape, yawn, startled) * (1f - irritated - sad).coerceAtLeast(0f) * (1f - giggle)
        val all = gape + yawn + startled
        val capW = if (all > 0f) ((if (curious) 2.95f else 3.9f) * gape + 3.6f * yawn + 5.4f * startled) / all else 3.9f
        val capH = if (all > 0f) ((if (curious) 3.15f else 5.15f) * gape + 4.8f * yawn + 7.2f * startled) / all else 5.15f
        val curl = (1f - gasp / 0.68f).coerceAtLeast(0f)
        val flat = 1f - curl * curl
        val open = smoothstep((gasp - 0.17f) / 0.83f)
        val width = toMood(mouthWidth, 1f, 1f, 1f)
        val rx = lerpF(point(0) * width, 0.005f, gasp)
        val cx = lerpF(point(1) * width, 0.005f, gasp)
        val start = lerpF(point(2), 7.8f, flat)
        val first = lerpF(point(3), 7.8f, flat)
        expression.rewind()
        expression.moveTo(-rx, start)
        if (mouth == Mouth.Cat && irritated + sad + giggle > 0f) {
            // Two curls at one end, the guide's single line cut in half at the other. Both ends are exact.
            fun x(own: Float, share: Float): Float {
                fun line(m: FloatArray) = (m[0] + m[1]) * share
                return lerpF(
                    toMood(own * mouthWidth, line(LumiMoodFace.IRRITATED_MOUTH), line(LumiMoodFace.SAD_MOUTH),
                        line(LumiMoodFace.GIGGLE_MOUTH)), 0.005f, gasp,
                )
            }
            fun y(own: Float, share: Float): Float {
                fun line(m: FloatArray) = lerpF(m[2], m[3], share)
                return lerpF(
                    toMood(own, line(LumiMoodFace.IRRITATED_MOUTH), line(LumiMoodFace.SAD_MOUTH),
                        line(LumiMoodFace.GIGGLE_MOUTH)), 7.8f, flat,
                )
            }
            val dip = lerpF(own(2), own(3), 2f / 3f)
            val outerX = x((own(0) + 2f * own(1)) / 3f, 0.5f)
            val innerX = x(2f * own(1) / 3f, 0.25f)
            val outerY = y(dip, 0.5f)
            val innerY = y(dip, 0.75f)
            expression.cubicTo(-outerX, outerY, -innerX, innerY, 0f, y(own(2), 0.75f))
            expression.cubicTo(innerX, innerY, outerX, outerY, rx, start)
        } else if (mouth == Mouth.Cat) {
            expression.quadTo(-cx, first, 0f, start)
            expression.quadTo(cx, first, rx, start)
        } else {
            expression.cubicTo(-cx, first, cx, lerpF(point(4), 7.8f, flat), rx, lerpF(point(5), 7.8f, flat))
        }
        val save = canvas.save()
        canvas.scale(1f, lerpF(1f, capH / capW, open), 0f, 7.8f)
        line.strokeWidth = lerpF(point(6) + 1.9f * (play?.laugh ?: 0f), 2f * capW, open)
        canvas.drawPath(expression, line)
        canvas.restoreToCount(save)
    }

    /** The guide's lids: Irritated falls toward the nose, Sad toward the outside. They lift as a blink closes the dot. */
    private fun clipMood(canvas: Canvas, mood: LumiMoodFace, side: Int, open: Float) {
        val irritated = mood.irritated.eye * open
        val sad = mood.sad.eye * open
        expression.apply {
            rewind()
            moveTo(-12f * side, -11f + 14f * irritated + 4f * sad)
            quadTo(-1f * side, -11f + 9.875f * irritated + 12f * sad, 12f * side, -11f + 5f * irritated + 14f * sad)
            lineTo(12f * side, 12f)
            lineTo(-12f * side, 12f)
            close()
        }
        canvas.clipPath(expression)
    }
}
