package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import kotlin.math.PI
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

        /** Five loops, then around again, no two in a row alike (LumiLifeSpec.lean): which way, how big, how glad after. */
        private val WAY = floatArrayOf(1f, -1f, 1f, -1f, 1f)
        private val SIZE = floatArrayOf(1f, 0.86f, 0.72f, 1f, 0.80f)
        private val GLAD = floatArrayOf(1f, 0f, 0f, 1f, 0f)

        /** Which of the loops it is, [introElapsedS] into the scene. */
        fun loopAt(introElapsedS: Float): Int = (introElapsedS.coerceAtLeast(0f) * 1000f / CYCLE_MS).toInt() % WAY.size

        fun cycleMs(introElapsedS: Float): Float {
            val ms = introElapsedS.coerceAtLeast(0f) * 1000f
            return ms % CYCLE_MS
        }

        /** True while the star is off the tuft; replay waits so it never snaps home. */
        fun starAway(introElapsedS: Float): Boolean = cycleMs(introElapsedS) in (LIFT - 60f)..(HOME + 80f)

        /** A tap may throw the star: it lands before the next loop takes it (LumiTouchSpec.lean). */
        fun starTappable(introElapsedS: Float): Boolean = cycleMs(introElapsedS) in (HOME + 80f)..4200f

        /** The cycle's clock while a petted Lumi rests: it waits just before the next hop. */
        fun waitHome(introElapsedS: Float, dt: Float): Float {
            val at = cycleMs(introElapsedS)
            if (at < HOME + 720f) return introElapsedS + dt
            return introElapsedS + dt.coerceAtMost(((CYCLE_MS - 10f - at) / 1000f).coerceAtLeast(0f))
        }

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
        fun loopRadius(theta: Float, r0: Float = R0): Float = r0 * PHI.pow((1f - cos(theta)))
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
        /** 0..1: how much the choreography owns the face (the rest is the physics' own gaze). */
        var gazeWeight = 0f
        /** The same for the eyes, which are ahead of the face. */
        var eyeX = 0f
        var eyeY = 0f
        var eyeWeight = 0f
        /** What the star's landing does: the tip to its side, and its own small bounce. */
        var tilt = 0f
        var starHop = 0f
        var starX = REST_X
        var starY = REST_Y
        var starAngle = REST_ANGLE
        var starSize = REST_SIZE
        /** 0..1 fade for flight-only effects (stretch, star glow). */
        var flight = 0f
        var stretch = 1f
        var stretchDir = 0f

        /** The tuft trails behind the crown, wherever this pose has just put it. */
        fun trail(tuft: LumiTuft, clock: Float, loose: Float) {
            if (loose <= 0f) return
            val rad = leanDeg * PI.toFloat() / 180f
            tuft.follow(clock, bodyDx + 81f * sy * sin(rad), bodyDy - 81f * sy * cos(rad), loose)
            bend += tuft.x
            wickDy += tuft.y
        }
    }

    private val catch = LumiCatch()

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
        press: Float = 0f,
        play: LumiStar? = null,
        loop: Int = 0,
        face: Float = 0f,
        tuft: LumiTuft? = null,
        clock: Float = 0f,
    ) {
        this.loop = loop
        body(tMs, rest, out, extraSY)
        out.wickDy += press
        out.faceY += face
        // The eyes keep up with the star, the face follows, and the body turns last.
        val keep = 1f - rest
        look(tMs - 230f)
        val chest = lookX * ease(tMs, 330f, 560f) * (1f - ease(tMs, HOME + 240f, HOME + 620f)) * keep
        look(tMs - 120f)
        out.gazeX = lookX
        out.gazeY = lookY
        out.gazeWeight = ease(tMs, 230f, 430f) * (1f - ease(tMs, HOME + 190f, HOME + 500f)) * keep
        look(tMs - 10f)
        out.eyeX = lookX
        out.eyeY = lookY
        out.eyeWeight = ease(tMs, 150f, 330f) * (1f - ease(tMs, HOME + 120f, HOME + 420f)) * keep
        val crouch = pulse(tMs, 185f, 304f, 308f, 388f) * (1f - rest)
        val flick = out.flick
        val land = pulse(tMs, 665f, 742f, 765f, 904f) * (1f - rest)
        out.bodyDx += 5.5f * chest + extraDx
        out.leanDeg = 6f * chest - 4f * crouch + 3f * flick - land + out.tilt + extraLeanDeg
        out.sx *= extraSX
        val tipBend = out.bend
        val tipDy = out.wickDy
        if (tuft != null) out.trail(tuft, clock, if (hat.coversWick) 0f else 0.55f)
        val trailX = out.bend - tipBend
        val trailY = out.wickDy - tipDy
        star(tMs, rest, out, crouch, flick, play)

        // Stretch along the flight from where the star was 16 ms earlier.
        if (out.flight > 0.001f) {
            val tPrev = max(0f, tMs - 16f)
            body(tPrev, rest, trail, extraSY)
            trail.leanDeg = out.leanDeg
            trail.bodyDx = out.bodyDx
            trail.sx *= extraSX
            trail.bend += trailX
            trail.wickDy += press + trailY
            star(tPrev, rest, trail, crouch, flick, play)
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

    private var loop = 0
    private var lookX = 0f
    private var lookY = 0f

    /** Where the star is at [t], seen from Lumi's face. */
    private fun look(t: Float) {
        val at = max(0f, t)
        body(at, 0f, aim)
        star(at, 0f, aim, 0f, 0f)
        lookX = (aim.starX / 90f).coerceIn(-1f, 1f)
        lookY = ((aim.starY + 33f) / 120f).coerceIn(-1f, 1f)
    }

    private fun body(t: Float, rest: Float, out: Pose, extraSY: Float = 1f) {
        sampleSpiralHop(t, out, bodySize)
        catch.sample((t - HOME) / 1000f, bodySize)
        val glad = GLAD[loop]
        if (rest == 1f) out.hopMs = -1f
        val keep = 1f - rest
        val joy = pulse(t, HOME + 90f, HOME + 220f, HOME + 560f, HOME + 720f)
        out.sx = lerp(out.sx + catch.sx, 1f, rest)
        out.sy = lerp(out.sy + catch.sy, 1f, rest) * extraSY
        out.round *= keep
        out.drop *= keep
        out.clearance *= keep
        out.puff = lerp(out.puff + 0.9f * catch.cheeks, 1f, rest)
        // Not every catch gets the big smile. The others warm the cheeks.
        out.cheeks = maxOf(out.cheeks, catch.cheeks * bodySize.cheeks / .53f, 0.20f * (1f - glad) * joy) * keep
        out.faceY = (out.faceY + catch.face) * keep
        out.bodyDx = 0f
        // Subtract the scaled belly so the centre touches the floor exactly at 690 ms.
        out.bodyDy = -out.clearance - out.drop * out.sy
        out.bend *= keep
        out.wickDy = (out.wickDy + if (hat.coversWick) 0f else catch.wick) * keep
        out.flick *= keep
        out.hopStrength = keep
        out.hatMotion = (out.hatMotion + catchMotion(t)) * keep
        out.tipAlpha = lerp((1f - ease(t, 350f, 490f) + ease(t, HOME - 40f, HOME + 160f)).coerceIn(0f, 1f), 1f, rest)
        out.tilt = catch.tilt * keep
        out.starHop = catch.hop * keep
        out.joy = joy * glad * keep
        out.lids = maxOf(out.lids, joy * glad, catch.shut) * keep
        out.wonder = max(pulse(t, 410f, 498f, 705f, 863f), pulse(t, 1650f, 1760f, 1900f, 2060f) * (0.35f + 0.65f * glad)) * keep
        out.leanDeg = 0f
    }

    /** Star centre: on the tuft, then up to the loop, round the golden loop, and back down onto the tuft. */
    private fun star(t: Float, rest: Float, out: Pose, crouch: Float, flick: Float, play: LumiStar? = null) {
        val keep = 1f - rest
        // Once home the whole turn is done with: a replay must not unwind it.
        val spin = if (t >= HOME) 0f else WAY[loop] * 360f * ss(win(t, LIFT, HOME)) * keep
        val flight = ease(t, LIFT, LIFT + 120f) * (1f - ease(t, HOME - 120f, HOME)) * keep
        // Its lean and any throw belong to the tuft: they are gone while the star flies its loop.
        val seat = 1f - flight
        val angle = REST_ANGLE + spin + 7f * crouch + (if (play != null) (play.swing + play.spin) * seat else 0f)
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
        // A throw turns the star about its middle, a lean about the tip it rests on.
        val lean = if (play != null) angRad - play.spin * seat * PI.toFloat() / 180f else angRad
        val anchorX = crownX + sin(lean) * tip + (play?.side ?: 0f) * seat
        val anchorY = crownY - cos(lean) * tip - 4f - out.starHop - (play?.lift ?: 0f) * seat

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
                    val small = R0 * SIZE[loop]
                    val radius = loopRadius(theta, small)
                    val phi = PI.toFloat() / 2f + theta
                    x = lerp(anchorX, REST_X + WAY[loop] * radius * cos(phi), keep)
                    y = lerp(anchorY, LOOP_BOTTOM_Y - small + radius * sin(phi), keep)
                    size *= lerp(1f, (radius / small).pow(0.3f), keep)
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
        out.flight = flight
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
    exit: LumiExit = LumiStays,
) {
    val frameTick = remember { mutableLongStateOf(0L) }
    val hit = remember { LumiHit() }
    val choreo = remember(appearance.accessoryId, appearance.sizeId) {
        LumiSpiralChoreo(appearance.accessory, appearance.bodySize)
    }
    val pose = remember { LumiSpiralChoreo.Pose() }

    LumiStageFrames(physics, calm, frameTick)
    val touchMod = if (calm) Modifier else Modifier.lumiTouch(physics, hit, consumeDrag)

    Box(modifier.fillMaxSize().clearAndSetSemantics {}.then(touchMod)) {
        key(appearance) {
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
                        val u = domeW / 320f
                        val pivot = Offset(cx, baseY)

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
                            val air = if (calm) 0f else physics.empty() * physics.depth
                            val leaving = exit.now() * LumiGoodbye.MS
                            val pop = LumiGoodbye.pop(leaving)
                            val fade = curtainFade(exit.now())
                            val extraDx = if (calm) 0f else physics.leanX * 7f + shakePx / unitPx + physics.playX
                            val extraLean = if (calm) 0f else physics.leanRot * 2.2f + physics.moodTiltDeg
                            val extraSX = if (calm) 1f else physics.playSX * (1f + 0.014f * air) * (1f - 0.040f * pop)
                            val extraSY = if (calm) 1f else physics.playSY * (1f - 0.022f * air) * (1f + 0.075f * pop)
                            choreo.pose(
                                tMs, pose,
                                rest = if (calm) 1f else dip,
                                extraDx = extraDx,
                                extraLeanDeg = (extraLean.coerceIn(-8f, 8f) + physics.playLean).coerceIn(-14f, 14f),
                                extraSX = extraSX.coerceIn(0.80f, 1.24f),
                                extraSY = extraSY.coerceIn(0.74f, 1.26f),
                                press = physics.playWick,
                                play = physics.star,
                                loop = if (calm) 0 else LumiSpiralChoreo.loopAt(physics.introElapsed),
                                face = if (calm) 0f else 1.5f * physics.airOfFace,
                                tuft = if (calm) null else physics.tuft,
                                clock = physics.clock,
                            )
                            pose.puff += 0.29f * physics.petting.stroke
                            // Lumi stands above the bottom edge here, so it has further to drop.
                            val duck = LumiGoodbye.duck(leaving) * (h - baseY + 160f * unitPx)

                            val beamAlpha = computeStageBeamAlpha(physics, apertureIntensity, calm)
                            val sadDim = 1f - 0.45f * (if (calm) 0f else physics.sadBeamW)

                            // 1. Floor light: a soft pool that breathes with the stage light, never a flash.
                            translate(left = cx + pose.bodyDx * unitPx, top = baseY - 2f * unitPx) {
                                scale(scaleX = 1f, scaleY = 0.22f, pivot = Offset.Zero) {
                                    drawCircle(floorBrush, radius = floorR, center = Offset.Zero, alpha = (0.85f * beamAlpha * sadDim * fade).coerceIn(0f, 1f))
                                }
                            }

                            val starPxX = cx + pose.starX * unitPx
                            // A star in the air has further to fall, and is home as Lumi goes.
                            val starPxY = baseY + pose.starY * unitPx +
                                (duck + LumiGoodbye.duck(leaving) * physics.star.lift * unitPx) * (1f - pose.flight)
                            // A star in its loop fades with the screen instead of ducking with Lumi.
                            if (leaving <= 0f) physics.starStays = 1f - pose.flight
                            val starAlpha = lerpF(fade, 1f, physics.starStays)
                            // 2. Star glow while it flies (behind the body so the landing reads cleanly).
                            if (pose.flight > 0.01f) {
                                val g = pose.flight * beamAlpha * sadDim * fade
                                translate(left = starPxX, top = starPxY) {
                                    scale(pose.starSize, pose.starSize, pivot = Offset.Zero) {
                                        drawCircle(glowBrush, radius = glowR, center = Offset.Zero, alpha = g.coerceIn(0f, 1f))
                                    }
                                }
                            }

                            // 3. Lumi: the soft body and face share a moving base pivot.
                            val sx = pose.sx
                            val sy = pose.sy
                            hit.x = cx + pose.bodyDx * unitPx
                            hit.top = baseY + pose.bodyDy * unitPx - art.bodyHeight * sy
                            hit.rx = domeW * 0.5f * sx
                            hit.ry = art.bodyHeight * sy
                            hit.unit = unitPx
                            hit.starX = starPxX
                            hit.starY = starPxY
                            hit.starR = if (!calm && physics.starThere) physics.star.reach * unitPx else 0f
                            hit.replayTop = topLimit
                            hit.replayReach = hit.rx * 1.6f
                            translate(left = pose.bodyDx * unitPx, top = pose.bodyDy * unitPx + duck) {
                                rotate(degrees = pose.leanDeg, pivot = pivot) {
                                    scale(scaleX = sx, scaleY = sy, pivot = pivot) {
                                        art.drawBodyPose(drawContext.canvas.nativeCanvas, pose, calm)

                                        // Face: the star's gaze in flight, the physics' own gaze (saccades, finger) otherwise.
                                        val gw = pose.gazeWeight
                                        val gazeX = lerpF(if (calm) 0f else physics.faceX * 0.8f, pose.gazeX, gw)
                                        val gazeY = lerpF(if (calm) -0.4f else physics.faceY * 0.8f, pose.gazeY, gw)
                                        val blink = if (calm) 0f else physics.blinkClose * (1f - pose.eyeWeight)
                                        val mood = if (calm) null else physics.mood
                                        val faceDx = (gazeX * 7f + physics.playFaceX) * unitPx
                                        val faceDy = (gazeY * 5f * (1f - (mood?.sad?.lift ?: 0f)) + pose.faceY + (mood?.drop ?: 0f) +
                                            physics.playFaceY) * unitPx
                                        val faceC = Offset(cx, art.eyeY)
                                        translate(left = faceDx, top = appearance.faceOffsetY(faceDy, art.unit)) {
                                            rotate(degrees = -pose.leanDeg * 0.27f, pivot = faceC) {
                                                art.drawStageFace(
                                                    drawContext.canvas.nativeCanvas, if (calm) null else physics,
                                                    pose.cheeks, pose.lids, pose.joy, pose.wonder, blink, gazeX,
                                                    bye = LumiGoodbye.joy(leaving),
                                                    eyeDx = if (calm) 0f else physics.eyeDx(
                                                        1f - pose.eyeWeight, 9f * (pose.eyeX - pose.gazeX * gw) + 1.6f * pose.eyeX,
                                                    ),
                                                    eyeDy = if (calm) 0f else physics.eyeDy(
                                                        1f - pose.eyeWeight, 6f * (pose.eyeY - pose.gazeY * gw) + 0.8f * pose.eyeY,
                                                    ),
                                                )
                                                if (appearance.hasGlasses) {
                                                    art.drawGlasses(drawContext.canvas.nativeCanvas)
                                                }
                                            }
                                        }
                                    }
                                }
                            }

                            // 4. The star, in world space so its loop is independent of the body's squash.
                            val native = drawContext.canvas.nativeCanvas
                            val save = native.save()
                            native.translate(starPxX, starPxY)
                            native.rotate(pose.stretchDir)
                            native.scale(pose.stretch, 1f / pose.stretch)
                            native.rotate(pose.starAngle - pose.stretchDir)
                            val s = pose.starSize * unitPx
                            native.scale(s, s)
                            art.drawStarShape(native, appearance.flame.swatch.toArgb(), starAlpha)
                            native.restoreToCount(save)
                        }
                    },
            )
        }
    }
}
