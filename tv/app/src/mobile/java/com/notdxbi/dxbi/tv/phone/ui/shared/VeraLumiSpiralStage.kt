package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.sin

/**
 * "Lumi spiral" loading choreography: the model sheet's soft hop with the v10 tuft flick and gaze
 * (the v10 launch study), then the star rises off the tuft, makes one
 * golden-ratio loop above Lumi and drops back onto the tuft. The cycle repeats while the video loads.
 *
 * Pure and allocation-free: [pose] fills a reused [Pose]. Positions are artwork units (LumiArtwork:
 * the body is 136 wide) from the bottom centre of Lumi at rest, y down, so the stage only scales them.
 */
internal class LumiSpiralChoreo(
    private val hat: LumiAccessoryPreset = LumiCatalog.accessoryOf(null),
    private val bodySize: LumiBodySize = LumiBodySize.DEFAULT,
) {
    companion object {
        const val CYCLE_MS = 4800f

        // The soft hop keeps the launch study's release and orbit timings.
        const val TAKEOFF = 310f
        const val APEX = 520f
        const val LAND = 690f
        const val JUMP = 40f

        const val LIFT = 430f
        const val RELEASE_END = 900f
        const val LOOP_START = 1000f
        const val LOOP_END = 2750f
        const val HOME = 3050f

        /** Where the star rests on the tuft (matches [LumiStageArt.drawBody]). */
        const val REST_X = 9.67f
        const val REST_Y = -116.65f
        const val REST_ANGLE = -6f
        const val REST_SIZE = 0.86f
        const val STAR_TIP = 37f

        const val RISE = 26f
        const val R0 = 26f
        const val PHI = 1.618034f
        const val LOOP_BOTTOM_Y = REST_Y - JUMP - RISE
        const val POLE_Y = LOOP_BOTTOM_Y - R0
        const val MAX_STRETCH = 0.16f

        /** Everything the stage draws stays inside these bounds (artwork units from the rest base). */
        const val EXTENT_TOP = 332f
        const val EXTENT_HALF_W = 106f
        const val EXTENT_BOTTOM = 6f

        /** A resting moment (star home, joy over) used by Calm, previews and the customiser. */
        const val REST_S = (HOME + 900f) / 1000f

        fun cycleMs(introElapsedS: Float): Float {
            val ms = introElapsedS.coerceAtLeast(0f) * 1000f
            return ms % CYCLE_MS
        }

        /** True while the star is off the tuft; replay waits so it never snaps home. */
        fun starAway(introElapsedS: Float): Boolean = cycleMs(introElapsedS) in (LIFT - 60f)..(HOME + 80f)

        private fun win(t: Float, a: Float, b: Float) = ((t - a) / (b - a)).coerceIn(0f, 1f)
        private fun eIn(p: Float) = p * p
        private fun ss(p: Float) = p * p * (3f - 2f * p)
        private fun ease(t: Float, a: Float, b: Float) = ss(win(t, a, b))
        private fun pulse(t: Float, a: Float, b: Float, c: Float, d: Float) = ease(t, a, b) * (1f - ease(t, c, d))
        private fun lerp(a: Float, b: Float, p: Float) = a + (b - a) * p

        private fun catchMotion(t: Float): Float {
            val elapsed = t - HOME
            if (elapsed <= 0f || elapsed >= 702f) return 0f
            return 0.48f * sin(elapsed / 48f) * exp(-elapsed / 117f) * (1f - ease(elapsed, 468f, 702f))
        }

        /** Loop radius: grows by the golden ratio every quarter turn up to the top, then shrinks back home. */
        fun loopRadius(theta: Float): Float = R0 * PHI.pow((1f - cos(theta)))
    }

    class Pose {
        var bodyDx = 0f
        var bodyDy = 0f
        var sx = 1f
        var sy = 1f
        var leanDeg = 0f
        var bend = 0f
        var flick = 0f
        var hopMs = -1f
        var hopStrength = 1f
        var hatMotion = 0f
        var clearance = 0f
        var faceY = 0f
        var wickDy = 0f
        var round = 0f
        var drop = 0f
        var cheeks = 0f
        var puff = 1f
        var tipAlpha = 1f
        var lids = 0f
        var joy = 0f
        var wonder = 0f
        var gazeX = 0f
        var gazeY = 0f
        /** 0..1: how much the choreography owns the eyes (the rest is the physics' own gaze). */
        var gazeWeight = 0f
        var starX = REST_X
        var starY = REST_Y
        var starAngle = REST_ANGLE
        var starSize = REST_SIZE
        /** 0..1 fade for flight-only effects (stretch, star glow, a halo wearer's borrowed star). */
        var flight = 0f
        var stretch = 1f
        var stretchDir = 0f
    }

    private val aim = Pose()
    private val trail = Pose()

    /**
     * Fills [out] for [tMs] into the cycle. [rest] (0..1) blends toward the resting pose (replay dip,
     * Calm); the extras are the physics springs (pointer lean, poke squash) so the attached star
     * always sits on the tuft as drawn.
     */
    fun pose(
        tMs: Float,
        out: Pose,
        rest: Float = 0f,
        extraDx: Float = 0f,
        extraLeanDeg: Float = 0f,
        extraSX: Float = 1f,
        extraSY: Float = 1f,
    ) {
        body(tMs, rest, out, extraSY)
        // Gaze follows the star 45 ms late, as in v10.
        body(max(0f, tMs - 45f), rest, aim)
        star(max(0f, tMs - 45f), rest, aim, 0f, 0f)
        val faceX = out.bodyDx
        val faceY = -33f + out.bodyDy
        val w = ease(tMs, 150f, 330f) * (1f - ease(tMs, HOME + 120f, HOME + 420f)) * (1f - rest)
        out.gazeX = ((aim.starX - faceX) / 90f).coerceIn(-1f, 1f)
        out.gazeY = ((aim.starY - faceY) / 120f).coerceIn(-1f, 1f)
        out.gazeWeight = w
        val crouch = pulse(tMs, 185f, 304f, 308f, 388f) * (1f - rest)
        val flick = out.flick
        val land = pulse(tMs, 665f, 742f, 765f, 904f) * (1f - rest)
        val catch = pulse(tMs, HOME - 30f, HOME + 50f, HOME + 80f, HOME + 300f) * (1f - rest)
        out.bodyDx += 4f * out.gazeX * w + extraDx
        out.leanDeg = out.gazeX * 3.5f * w - 4f * crouch + 3f * flick - land - catch + extraLeanDeg
        out.sx *= extraSX
        star(tMs, rest, out, crouch, flick)

        // Stretch along the flight from where the star was 16 ms earlier.
        if (out.flight > 0.001f) {
            val tPrev = max(0f, tMs - 16f)
            body(tPrev, rest, trail, extraSY)
            trail.leanDeg = out.leanDeg
            trail.bodyDx = out.bodyDx
            trail.sx *= extraSX
            star(tPrev, rest, trail, crouch, flick)
            val vx = out.starX - trail.starX
            val vy = out.starY - trail.starY
            val v = hypot(vx, vy) / 16f
            out.stretch = 1f + (v * 0.6f).coerceIn(0f, MAX_STRETCH) * out.flight
            out.stretchDir = if (v > 1e-4f) (atan2(vy, vx) * 180f / PI.toFloat()) else 0f
        } else {
            out.stretch = 1f
            out.stretchDir = 0f
        }
    }

    private fun body(t: Float, rest: Float, out: Pose, extraSY: Float = 1f) {
        sampleSpiralHop(t, out, bodySize)
        if (rest == 1f) out.hopMs = -1f
        val keep = 1f - rest
        val catch = pulse(t, HOME - 30f, HOME + 50f, HOME + 80f, HOME + 300f)
        val joy = pulse(t, HOME + 90f, HOME + 220f, HOME + 560f, HOME + 720f)
        out.sx = lerp(out.sx + 0.032f * catch, 1f, rest)
        out.sy = lerp(out.sy - 0.045f * catch, 1f, rest) * extraSY
        out.round *= keep
        out.drop *= keep
        out.clearance *= keep
        out.puff = lerp(out.puff, 1f, rest)
        out.cheeks *= keep
        out.faceY *= keep
        out.bodyDx = 0f
        // Subtract the scaled belly so the centre touches the floor exactly at 690 ms.
        out.bodyDy = -out.clearance - out.drop * out.sy
        out.bend = (out.bend + 4f * catch) * keep
        out.wickDy = (out.wickDy + 1.84f * catch) * keep
        out.flick *= keep
        out.hopStrength = keep
        out.hatMotion = (out.hatMotion + catchMotion(t)) * keep
        out.tipAlpha = lerp((1f - ease(t, 350f, 490f) + ease(t, HOME - 40f, HOME + 160f)).coerceIn(0f, 1f), 1f, rest)
        out.joy = joy * keep
        out.lids = max(out.lids, joy) * keep
        out.wonder = max(pulse(t, 410f, 498f, 705f, 863f), pulse(t, 1650f, 1760f, 1900f, 2060f)) * keep
        out.leanDeg = 0f
    }

    /** Star centre: on the tuft, then up to the loop, round the golden loop, and back down onto the tuft. */
    private fun star(t: Float, rest: Float, out: Pose, crouch: Float, flick: Float) {
        val keep = 1f - rest
        val spin = 360f * ss(win(t, LIFT, HOME)) * keep
        val angle = REST_ANGLE + spin + 7f * crouch
        var size = REST_SIZE * (1f - 0.075f * crouch + 0.04f * flick)

        // The star anticipates release even when the wick is hidden. Only the
        // seated anchor follows the stiffened crown. Free flight is unchanged.
        val bend = out.bend
        val tx = (13f + bend) * out.sx
        val ty = (-81f - hat.liftAt(out.sy) + out.wickDy) * out.sy
        val rad = out.leanDeg * PI.toFloat() / 180f
        val crownX = out.bodyDx + tx * cos(rad) - ty * sin(rad)
        val crownY = out.bodyDy + tx * sin(rad) + ty * cos(rad)
        val tip = STAR_TIP * size
        val angRad = angle * PI.toFloat() / 180f
        val anchorX = crownX + sin(angRad) * tip
        val anchorY = crownY - cos(angRad) * tip - 4f

        var x = anchorX
        var y = anchorY
        if (keep > 0f) {
            when {
                t < LIFT -> Unit
                t < LOOP_START -> {
                    val r = ss(win(t, LIFT, RELEASE_END)) * keep
                    x = lerp(anchorX, REST_X, r)
                    y = lerp(anchorY, LOOP_BOTTOM_Y, r)
                }
                t < LOOP_END -> {
                    val theta = 2f * PI.toFloat() * ss(win(t, LOOP_START, LOOP_END))
                    val radius = loopRadius(theta)
                    val phi = PI.toFloat() / 2f + theta
                    x = lerp(anchorX, REST_X + radius * cos(phi), keep)
                    y = lerp(anchorY, POLE_Y + radius * sin(phi), keep)
                    size *= lerp(1f, (radius / R0).pow(0.3f), keep)
                }
                t < HOME -> {
                    val q = eIn(win(t, LOOP_END, HOME))
                    x = lerp(anchorX, lerp(REST_X, anchorX, q), keep)
                    y = lerp(anchorY, lerp(LOOP_BOTTOM_Y, anchorY, q), keep)
                }
            }
        }
        out.starX = x
        out.starY = y
        out.starAngle = angle
        out.starSize = size
        out.flight = ease(t, LIFT, LIFT + 120f) * (1f - ease(t, HOME - 120f, HOME)) * keep
    }
}

/** Sheet 10 at 53% cheeks and 35% firmness. Rows run from 150 to 1250 ms. */
internal fun sampleSpiralHop(t: Float, out: LumiSpiralChoreo.Pose, bodySize: LumiBodySize = LumiBodySize.DEFAULT) {
    out.hopMs = t
    out.hopStrength = 1f
    val spiralHopFrames = bodySize.frames
    val frame = ((t - 150f) / 10f).coerceIn(0f, 110f)
    val i = frame.toInt().coerceAtMost(109)
    val part = frame - i
    fun value(column: Int): Float {
        val k = i * 13 + column
        return lerpF(spiralHopFrames[k], spiralHopFrames[k + 13], part)
    }
    out.sx = value(0)
    out.sy = value(1)
    out.clearance = value(2)
    out.round = value(3)
    out.drop = value(4)
    out.puff = value(5)
    out.cheeks = value(6)
    out.faceY = value(7)
    out.lids = value(8)
    out.bend = value(9)
    out.wickDy = value(10)
    out.flick = value(11)
    out.hatMotion = value(12)
}

/**
 * Selectable "Lumi spiral" pre-video stage. Lumi stands low on the screen in the v10 Wick–Porcelain art;
 * the star loops above and comes home on every cycle. No beams, rays or flashes: a soft floor light and a
 * small glow that travels with the star. Shares [LumiStagePhysics] (blinks, pokes, reactions, pointer lean,
 * replay dip) with the other Lumi stages, so the pre-video handoff and Calm work the same way.
 */
@Composable
fun VeraLumiSpiralStage(
    physics: LumiStagePhysics,
    apertureIntensity: Float,
    calm: Boolean,
    modifier: Modifier = Modifier,
    appearance: LumiAppearance = VeraLook.lumiAppearance.value,
    consumeDrag: Boolean = false,
) {
    val frameTick = remember { mutableLongStateOf(0L) }
    // Live body hit box [cx, topY, rx, ry] and the title-safe top limit, written while drawing.
    val hit = remember { FloatArray(5) }
    val choreo = remember(appearance.accessoryId, appearance.sizeId) {
        LumiSpiralChoreo(appearance.accessory, appearance.bodySize)
    }
    val pose = remember { LumiSpiralChoreo.Pose() }

    LaunchedEffect(calm, physics) {
        if (calm) {
            physics.resetToCalm()
            frameTick.longValue = frameTick.longValue + 1L
            return@LaunchedEffect
        }
        while (true) {
            withFrameNanos { nowNs ->
                if (physics.advanceTo(nowNs)) frameTick.longValue = nowNs
            }
        }
    }

    val touchMod = if (calm) {
        Modifier
    } else {
        Modifier.pointerInput(physics, consumeDrag) {
            val slop = viewConfiguration.touchSlop
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val cx = hit[0]
                val topY = hit[1]
                val rx = hit[2].coerceAtLeast(1f)
                val ry = hit[3].coerceAtLeast(1f)
                val downPos = down.position
                var moved = false

                fun updatePointer(p: Offset) {
                    physics.pointerActive = true
                    physics.pointerX = ((p.x - cx) / (size.width * 0.46f).coerceAtLeast(1f)).coerceIn(-1f, 1f)
                    physics.pointerY = ((p.y - (topY + ry * 0.45f)) / (size.height * 0.42f).coerceAtLeast(1f)).coerceIn(-1f, 0.7f)
                }

                try {
                    updatePointer(downPos)
                    while (true) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed) break
                        if (hypot(change.position.x - downPos.x, change.position.y - downPos.y) > slop) moved = true
                        if (consumeDrag) change.consume()
                        updatePointer(change.position)
                    }
                } finally {
                    physics.pointerActive = false
                }

                if (!moved) {
                    val dx = (downPos.x - cx) / (rx * 1.06f)
                    val dy = (downPos.y - (topY + ry * 0.62f)) / (ry * 0.85f)
                    val onBody = downPos.y >= topY - ry * 0.06f && (dx * dx + dy * dy) <= 1.05f
                    if (onBody) {
                        physics.pokeDome()
                    } else if (downPos.y < topY && downPos.y > hit[4] && abs(downPos.x - cx) <= rx * 1.6f) {
                        // A tap in the star's space above Lumi replays the hop and loop (ignored mid-flight).
                        physics.replayIntro()
                    }
                }
            }
        }
    }

    Box(modifier.fillMaxSize().clearAndSetSemantics {}.then(touchMod)) {
        key(appearance) {
            val bodyPreset = appearance.body
            val flamePreset = appearance.flame
            val isDefaultAmber = flamePreset.id == LumiCatalog.DEFAULT_FLAME
            Spacer(
                Modifier
                    .fillMaxSize()
                    .graphicsLayer()
                    .drawWithCache {
                        val w = size.width
                        val h = size.height
                        val cx = w * 0.5f
                        val isLandscape = w > h
                        // Lumi stands low; the loop uses the middle of the screen and stays clear of the title block.
                        val baseLine = h * if (isLandscape) 0.93f else 0.86f
                        val topLimit = h * if (isLandscape) 0.27f else 0.30f
                        val unitPx = minOf(
                            (baseLine - topLimit) / LumiSpiralChoreo.EXTENT_TOP,
                            (w * 0.5f - 16.dp.toPx()) / LumiSpiralChoreo.EXTENT_HALF_W,
                            1.5f.dp.toPx(),
                        ).coerceAtLeast(0.45f.dp.toPx())
                        val domeW = 136f * unitPx
                        val art = LumiStageArt(appearance, domeW, cx, h, density, baseLine = baseLine)
                        val baseY = art.baseY
                        val crownY = art.crownY
                        val u = domeW / 320f
                        val pivot = Offset(cx, baseY)

                        val eyeR = art.eyeRadius
                        val leftEyeC = Offset(cx - art.eyeOffset, art.eyeY)
                        val rightEyeC = Offset(cx + art.eyeOffset, art.eyeY)
                        val leftEyeClip = Path().apply { addOval(Rect(leftEyeC, eyeR)) }
                        val rightEyeClip = Path().apply { addOval(Rect(rightEyeC, eyeR)) }
                        val happyLeftArc = Path().apply {
                            val r = 23f * u
                            moveTo(leftEyeC.x - r, leftEyeC.y + r * 0.24f)
                            cubicTo(leftEyeC.x - r * 0.45f, leftEyeC.y - r * 0.62f, leftEyeC.x + r * 0.45f, leftEyeC.y - r * 0.62f, leftEyeC.x + r, leftEyeC.y + r * 0.24f)
                        }
                        val happyRightArc = Path().apply {
                            val r = 23f * u
                            moveTo(rightEyeC.x - r, rightEyeC.y + r * 0.24f)
                            cubicTo(rightEyeC.x - r * 0.45f, rightEyeC.y - r * 0.62f, rightEyeC.x + r * 0.45f, rightEyeC.y - r * 0.62f, rightEyeC.x + r, rightEyeC.y + r * 0.24f)
                        }
                        val mCx = cx
                        val mCy = art.mouthY
                        val mouthIrritated = Path().apply {
                            moveTo(mCx - 20f * u, mCy + 6f * u)
                            cubicTo(mCx - 10f * u, mCy - 4f * u, mCx - 4f * u, mCy + 6f * u, mCx, mCy + 2f * u)
                            cubicTo(mCx + 4f * u, mCy + 6f * u, mCx + 10f * u, mCy - 4f * u, mCx + 20f * u, mCy + 6f * u)
                        }
                        val mouthSad = Path().apply {
                            moveTo(mCx - 17f * u, mCy + 11f * u)
                            quadraticTo(mCx, mCy - 2f * u, mCx + 17f * u, mCy + 11f * u)
                        }

                        val scratchPath = Path()
                        val happyStroke = Stroke(width = (9.0f * u).coerceAtLeast(2.6f), cap = StrokeCap.Round)
                        val mouthStroke = Stroke(width = (6.0f * u).coerceAtLeast(2.0f), cap = StrokeCap.Round, join = StrokeJoin.Round)
                        val lidStrokeW = (6.8f * u).coerceAtLeast(2.2f)
                        val angerStrokeW = (4.2f * u).coerceAtLeast(1.6f)
                        val gloomStrokeW = (4.4f * u).coerceAtLeast(1.7f)

                        val light = if (isDefaultAmber) VeraTokens.BrandAmber else flamePreset.outer
                        val lightCore = if (isDefaultAmber) VeraTokens.LumiBeamCore else flamePreset.core
                        // Soft floor light under Lumi and a small glow that follows the star (radius in px at star scale 1).
                        val floorR = domeW * 0.95f
                        val floorBrush = Brush.radialGradient(
                            0f to light.copy(alpha = 0.30f),
                            0.45f to light.copy(alpha = 0.11f),
                            1f to Color.Transparent,
                            center = Offset.Zero,
                            radius = floorR,
                        )
                        val glowR = LumiSpiralChoreo.STAR_TIP * unitPx * 1.9f
                        val glowBrush = Brush.radialGradient(
                            0f to lightCore.copy(alpha = 0.34f),
                            0.35f to light.copy(alpha = 0.16f),
                            1f to Color.Transparent,
                            center = Offset.Zero,
                            radius = glowR,
                        )

                        onDrawBehind {
                            @Suppress("UNUSED_EXPRESSION")
                            frameTick.longValue

                            val react = if (calm) LumiStageReaction.Awe else physics.reaction
                            val propReact = if (calm) LumiStageReaction.Awe else physics.propReaction
                            val propAlpha = if (calm) 0f else smoothstep(physics.reactionBlend)
                            val dip = if (!calm && physics.replayDipRemaining > 0f) {
                                smoothstep(1f - physics.replayDipRemaining / LumiStagePhysics.REPLAY_DIP_S)
                            } else {
                                0f
                            }
                            val tMs = if (calm) LumiSpiralChoreo.REST_S * 1000f else LumiSpiralChoreo.cycleMs(physics.introElapsed)
                            val shakePx = if (!calm && physics.shakeTimer > 0f) {
                                sin(physics.clock * 58f) * 6.5f * u * (physics.shakeTimer / 0.42f).coerceIn(0f, 1f)
                            } else {
                                0f
                            }
                            val breath = if (calm) 0.5f else 0.5f - 0.5f * cos(physics.clock * (2.0 * PI / LumiStagePhysics.BREATH_PERIOD_S)).toFloat()
                            val extraDx = if (calm) 0f else physics.leanX * 7f + shakePx / unitPx
                            val extraLean = if (calm) 0f else physics.leanRot * 2.2f + physics.moodTiltDeg
                            val extraSX = if (calm) 1f else (1f + physics.pokeSX) * (1f + 0.012f * breath)
                            val extraSY = if (calm) 1f else (1f + physics.pokeSY) * (1f - 0.010f * breath)
                            choreo.pose(
                                tMs, pose,
                                rest = if (calm) 1f else dip,
                                extraDx = extraDx,
                                extraLeanDeg = extraLean.coerceIn(-8f, 8f),
                                extraSX = extraSX.coerceIn(0.80f, 1.24f),
                                extraSY = extraSY.coerceIn(0.76f, 1.24f),
                            )

                            val beamAlpha = computeStageBeamAlpha(physics, apertureIntensity, calm)
                            val sadDim = 1f - 0.45f * (if (calm) 0f else physics.sadBeamW)

                            // 1. Floor light: a soft pool that breathes with the stage light, never a flash.
                            translate(left = cx + pose.bodyDx * unitPx, top = baseY - 2f * unitPx) {
                                scale(scaleX = 1f, scaleY = 0.22f, pivot = Offset.Zero) {
                                    drawCircle(floorBrush, radius = floorR, center = Offset.Zero, alpha = (0.85f * beamAlpha * sadDim).coerceIn(0f, 1f))
                                }
                            }

                            val starPxX = cx + pose.starX * unitPx
                            val starPxY = baseY + pose.starY * unitPx
                            // 2. Star glow while it flies (behind the body so the landing reads cleanly).
                            if (pose.flight > 0.01f) {
                                val g = pose.flight * beamAlpha * sadDim
                                translate(left = starPxX, top = starPxY) {
                                    scale(pose.starSize, pose.starSize, pivot = Offset.Zero) {
                                        drawCircle(glowBrush, radius = glowR, center = Offset.Zero, alpha = g.coerceIn(0f, 1f))
                                    }
                                }
                            }

                            // 3. Lumi: the soft body and face share a moving base pivot.
                            val sx = pose.sx
                            val sy = pose.sy
                            hit[0] = cx + pose.bodyDx * unitPx
                            hit[1] = baseY + pose.bodyDy * unitPx - art.bodyHeight * sy
                            hit[2] = domeW * 0.5f * sx
                            hit[3] = art.bodyHeight * sy
                            hit[4] = topLimit
                            translate(left = pose.bodyDx * unitPx, top = pose.bodyDy * unitPx) {
                                rotate(degrees = pose.leanDeg, pivot = pivot) {
                                    scale(scaleX = sx, scaleY = sy, pivot = pivot) {
                                        art.drawBodyPose(drawContext.canvas.nativeCanvas, pose, physics.clock, calm)

                                        // Face: the star's gaze in flight, the physics' own gaze (saccades, finger) otherwise.
                                        val gw = pose.gazeWeight
                                        val gazeX = lerpF(if (calm) 0f else physics.eyeX * 0.8f, pose.gazeX, gw)
                                        val gazeY = lerpF(if (calm) -0.4f else physics.eyeY * 0.8f, pose.gazeY, gw)
                                        val blink = if (calm) 0f else physics.blinkClose * (1f - gw)
                                        val happy = react == LumiStageReaction.Happy
                                        val moody = react == LumiStageReaction.Irritated || react == LumiStageReaction.Sad
                                        val joy = if (happy) 1f else pose.joy
                                        val lids = when {
                                            happy -> 1f
                                            moody -> max(0.28f, blink)
                                            else -> max(pose.lids, blink)
                                        }
                                        val faceDx = gazeX * 7f * unitPx
                                        val faceDy = (gazeY * 5f + pose.faceY) * unitPx
                                        val faceC = Offset(cx, art.eyeY)
                                        translate(left = faceDx, top = appearance.faceOffsetY(faceDy, art.unit)) {
                                            rotate(degrees = -pose.leanDeg * 0.27f, pivot = faceC) {
                                                art.drawFacePose(
                                                    drawContext.canvas.nativeCanvas, pose.cheeks, lids, joy, pose.wonder * (1f - joy),
                                                    gazeX, frown = moody,
                                                )
                                                if (!art.dotEyes) {
                                                    if (happy || lids > 0.95f) {
                                                        drawPath(happyLeftArc, color = bodyPreset.eyeInk, style = happyStroke)
                                                        drawPath(happyRightArc, color = bodyPreset.eyeInk, style = happyStroke)
                                                    } else {
                                                        val lookX = gazeX * 11f * u
                                                        val lookY = gazeY * 8.5f * u
                                                        drawLumiModularEye(
                                                            eyeId = appearance.eyeId, body = bodyPreset, center = leftEyeC, radius = eyeR,
                                                            eyeClip = leftEyeClip, moodClip = null, lookX = lookX, lookY = lookY,
                                                            lidProgress = lids, glisten = react == LumiStageReaction.Sad, beamAlpha = beamAlpha, u = u,
                                                            lidStrokeW = lidStrokeW, scratch = scratchPath, overheadRim = false,
                                                        )
                                                        drawLumiModularEye(
                                                            eyeId = appearance.eyeId, body = bodyPreset, center = rightEyeC, radius = eyeR,
                                                            eyeClip = rightEyeClip, moodClip = null, lookX = lookX, lookY = lookY,
                                                            lidProgress = lids, glisten = react == LumiStageReaction.Sad, beamAlpha = beamAlpha, u = u,
                                                            lidStrokeW = lidStrokeW, scratch = scratchPath, overheadRim = false,
                                                        )
                                                    }
                                                }
                                                if (moody) {
                                                    // Brows: \ / when irritated, / \ when sad.
                                                    val r = eyeR.coerceAtLeast(12f * u)
                                                    val irritated = react == LumiStageReaction.Irritated
                                                    val inY = if (irritated) 6f * u else -14f * u
                                                    val outY = if (irritated) -14f * u else 5f * u
                                                    drawLine(
                                                        bodyPreset.eyeInk,
                                                        Offset(leftEyeC.x - r - 3f * u, leftEyeC.y - r + outY),
                                                        Offset(leftEyeC.x + r + 2f * u, leftEyeC.y - r + inY),
                                                        strokeWidth = lidStrokeW * 0.8f, cap = StrokeCap.Round,
                                                    )
                                                    drawLine(
                                                        bodyPreset.eyeInk,
                                                        Offset(rightEyeC.x - r - 2f * u, rightEyeC.y - r + inY),
                                                        Offset(rightEyeC.x + r + 3f * u, rightEyeC.y - r + outY),
                                                        strokeWidth = lidStrokeW * 0.8f, cap = StrokeCap.Round,
                                                    )
                                                }
                                                if (appearance.hasGlasses) {
                                                    art.drawGlasses(drawContext.canvas.nativeCanvas)
                                                }
                                                if (!art.simpleSmile) {
                                                    when (react) {
                                                        LumiStageReaction.Irritated -> drawPath(mouthIrritated, color = bodyPreset.mouthInk, style = mouthStroke)
                                                        LumiStageReaction.Sad -> drawPath(mouthSad, color = bodyPreset.mouthInk, style = mouthStroke)
                                                        else -> art.drawSmile(drawContext.canvas.nativeCanvas, happy || joy > 0.5f)
                                                    }
                                                }
                                                if (propReact == LumiStageReaction.Sad && propAlpha > 0.02f) {
                                                    val re = physics.reactionElapsed
                                                    drawTeardrop(scratchPath, leftEyeC.x - 16f * u, leftEyeC.y + eyeR + 5f * u, re, 0f, u, VeraTokens.LumiGloomBlue, propAlpha)
                                                    drawTeardrop(scratchPath, rightEyeC.x + 16f * u, rightEyeC.y + eyeR + 5f * u, re, 0.55f, u, VeraTokens.LumiGloomBlue, propAlpha)
                                                }
                                            }
                                        }

                                        // Reaction props ride with the body.
                                        if (propReact != LumiStageReaction.Awe && propAlpha > 0.02f) {
                                            val re = physics.reactionElapsed
                                            when (propReact) {
                                                LumiStageReaction.Happy -> {
                                                    drawFloatingHeart(scratchPath, cx - 72f * u, crownY - 16f * u, re, 0f, u, VeraTokens.LumiAngerCoral, propAlpha)
                                                    drawFloatingHeart(scratchPath, cx + 68f * u, crownY - 24f * u, re, 0.45f, u, VeraTokens.LumiBeamCore, propAlpha)
                                                }
                                                LumiStageReaction.Irritated -> {
                                                    val pulse = 0.88f + 0.16f * sin(physics.clock * 14f)
                                                    drawAngerMark(cx + 106f * u, crownY - 22f * u, 12.5f * u * pulse, angerStrokeW, VeraTokens.LumiAngerCoral.copy(alpha = propAlpha))
                                                    drawSteamCloud(scratchPath, cx - 90f * u, crownY - 20f * u, re, 0f, -1f, u, VeraTokens.LumiSteam, propAlpha)
                                                }
                                                LumiStageReaction.Sad -> {
                                                    val drop = (re % 1.4f) / 1.4f
                                                    val gloomAlpha = (0.76f * sin(drop * PI.toFloat()).coerceAtLeast(0.28f)) * propAlpha
                                                    val gx = cx + 96f * u
                                                    val gy = crownY - 46f * u + drop * 18f * u
                                                    for (i in 0 until 3) {
                                                        val lx = gx + i * 11f * u
                                                        drawLine(
                                                            VeraTokens.LumiGloomBlue.copy(alpha = gloomAlpha),
                                                            Offset(lx, gy),
                                                            Offset(lx, gy + (32f - i * 4f) * u),
                                                            strokeWidth = gloomStrokeW,
                                                            cap = StrokeCap.Round,
                                                        )
                                                    }
                                                }
                                                LumiStageReaction.Awe -> Unit
                                            }
                                        }
                                    }
                                }
                            }

                            // 4. The star, in world space so its loop is independent of the body's squash.
                            // A halo wearer's crown takes the star's place at rest; the star only shows in flight.
                            val starAlpha = if (art.halo) pose.flight else 1f
                            if (starAlpha > 0.01f) {
                                val native = drawContext.canvas.nativeCanvas
                                val save = native.save()
                                native.translate(starPxX, starPxY)
                                native.rotate(pose.stretchDir)
                                native.scale(pose.stretch, 1f / pose.stretch)
                                native.rotate(pose.starAngle - pose.stretchDir)
                                val s = pose.starSize * unitPx
                                native.scale(s, s)
                                if (starAlpha < 0.99f) {
                                    native.saveLayerAlpha(-40f, -40f, 40f, 40f, (starAlpha * 255f).toInt().coerceIn(0, 255))
                                }
                                art.drawStarShape(native)
                                native.restoreToCount(save)
                            }
                        }
                    },
            )
        }
    }
}
