package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.animation.core.withInfiniteAnimationFrameNanos
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withTimeoutOrNull

/** Visual mood states shared across Lumi empty, loading, error, party, and welcome slots. */
enum class LumiMood { Idle, Welcome, Empty, Loading, Error, Party, Kids }

/** Shared calm-mode beam factor referenced by [VeraLumiStage]. */
internal object LumiSpec {
    const val CALM_BEAM_FACTOR = 0.75f
}

/**
 * Zero-allocation primitive-array spring & expression engine for [LumiMark] / [LumiCompanion].
 * Drives organic blinking, curiosity glances, star breathing, tap squish + happy arcs,
 * rapid-tap star-eye cheer combos, and press-and-hold cozy petting.
 */
internal class LumiMarkPhysics {
    companion object {
        private const val SQUISH = 0
        private const val HOP = 1
        private const val FACE_X = 2
        private const val FACE_Y = 3
        private const val TILT = 4
        private const val STAR_HOP = 5
        private const val STAR_ROT = 6
        private const val STAR_SCALE = 7
        private const val PET = 8
        private const val SWAY = 9
        private const val CHANNELS = 10

        // Settle thresholds per channel, about a quarter pixel (or 0.05 deg) at the largest size.
        private val SETTLE_EPS = floatArrayOf(
            0.002f, // SQUISH (scale fraction)
            0.02f,  // HOP (24-unit grid)
            0.02f,  // FACE_X
            0.02f,  // FACE_Y
            0.05f,  // TILT (deg)
            0.02f,  // STAR_HOP
            0.05f,  // STAR_ROT (deg)
            0.01f,  // STAR_SCALE
            0.01f,  // PET
            0.005f, // SWAY
        )

        private const val BLINK_DUR_S = 0.135f
        private const val BLINK_MIN_S = 2.6f
        private const val BLINK_MAX_S = 5.8f
        private const val DOUBLE_BLINK_CHANCE = 0.16f
        private const val DOUBLE_BLINK_GAP_S = 0.16f
        private const val SACCADE_MIN_S = 1.6f
        private const val SACCADE_MAX_S = 4.0f
        private const val DELIGHT_DUR_S = 0.95f
        private const val COMBO_DUR_S = 1.25f
        /** Wall-clock window for the triple tap, so idle sleep and dropped frames can't stretch or eat it. */
        private const val COMBO_WINDOW_NS = 1_400_000_000L
        private const val SPARKLE_DUR_S = 0.58f
    }

    private val pos = FloatArray(CHANNELS)
    private val vel = FloatArray(CHANNELS)
    private val target = FloatArray(CHANNELS)

    val squish: Float get() = pos[SQUISH]
    val hop: Float get() = pos[HOP]
    val faceX: Float get() = pos[FACE_X]
    val faceY: Float get() = pos[FACE_Y]
    val tilt: Float get() = pos[TILT]
    val starHop: Float get() = pos[STAR_HOP]
    val starRot: Float get() = pos[STAR_ROT]
    val starScale: Float get() = pos[STAR_SCALE]
    val pet: Float get() = pos[PET]
    val sway: Float get() = pos[SWAY]

    private var rngState: Long = ((System.nanoTime() xor System.identityHashCode(this).toLong()) and 0xFFFFFFFFL).let {
        if (it == 0L) 19790525L else it
    }

    var clock = 0f
    var blinkClose = 0f
    private var blinkTimer = 2.4f
    private var blinkPhase = -1f
    private var doubleBlinkPending = false

    private var saccadeTimer = 1.8f
    private var saccadeX = 0f
    private var saccadeY = 0f

    var delightTimer = 0f
    var comboTimer = 0f
    var sparkleProgress = 1f
    private var starSpinTarget = 0f
    private var tapComboCount = 0
    private var lastTapNs = 0L

    var holding = false
    var holdGazeX = 0f
    var holdGazeY = 0f

    init {
        check(SETTLE_EPS.size == CHANNELS) { "SETTLE_EPS needs one threshold per channel" }
        resetToCalm()
    }

    fun resetToCalm() {
        for (i in 0 until CHANNELS) {
            pos[i] = 0f
            vel[i] = 0f
            target[i] = 0f
        }
        clock = 0f
        blinkClose = 0f
        blinkPhase = -1f
        delightTimer = 0f
        comboTimer = 0f
        sparkleProgress = 1f
        starSpinTarget = 0f
        tapComboCount = 0
        lastTapNs = 0L
        holding = false
    }

    private fun nextRand(): Float {
        rngState = (rngState * 1664525L + 1013904223L) and 0xFFFFFFFFL
        return rngState.toFloat() / 4294967296f
    }

    private fun randRange(lo: Float, hi: Float): Float = lo + (hi - lo) * nextRand()

    private fun stepSpring(idx: Int, target: Float, k: Float, zeta: Float, dt: Float) {
        this.target[idx] = target
        val c = 2f * zeta * sqrt(k)
        val p = pos[idx]
        val v = vel[idx]
        val acc = -k * (p - target) - c * v
        val nv = v + acc * dt
        vel[idx] = nv
        pos[idx] = p + nv * dt
    }

    fun onTap(nowNs: Long = System.nanoTime()) {
        holding = false
        if (lastTapNs != 0L && nowNs - lastTapNs <= COMBO_WINDOW_NS) {
            tapComboCount++
        } else {
            tapComboCount = 1
        }
        lastTapNs = nowNs

        val isCombo = tapComboCount >= 3
        if (isCombo) {
            tapComboCount = 0
            comboTimer = COMBO_DUR_S
            delightTimer = COMBO_DUR_S
            vel[SQUISH] = 3.2f
            vel[HOP] = -18f
            vel[STAR_HOP] = -26f
            vel[STAR_SCALE] = 4.2f
            starSpinTarget += 180f
        } else {
            delightTimer = DELIGHT_DUR_S
            vel[SQUISH] = 2.6f
            vel[HOP] = -7f
            vel[STAR_HOP] = -18f
            vel[STAR_SCALE] = 3.0f
            starSpinTarget += 90f
        }
        sparkleProgress = 0f
        blinkPhase = -1f
        blinkClose = 0f
    }

    fun onHoldStart(nx: Float, ny: Float) {
        holding = true
        holdGazeX = nx.coerceIn(-1f, 1f)
        holdGazeY = ny.coerceIn(-1f, 1f)
    }

    fun onHoldMove(nx: Float, ny: Float) {
        holdGazeX = nx.coerceIn(-1f, 1f)
        holdGazeY = ny.coerceIn(-1f, 1f)
    }

    fun onHoldEnd(wasPetted: Boolean) {
        holding = false
        if (wasPetted) {
            delightTimer = DELIGHT_DUR_S * 0.8f
            vel[SQUISH] = -1.6f
            vel[STAR_HOP] = -14f
            vel[STAR_SCALE] = 2.2f
            starSpinTarget += 90f
            sparkleProgress = 0f
        }
    }

    /**
     * True when nothing is moving and no timed expression is running, so the frame loop can sleep
     * until the next blink or glance (or a touch) instead of drawing every frame. Loading keeps its
     * continuous star sway, so it never settles.
     */
    fun isSettled(mood: LumiMood): Boolean {
        if (mood == LumiMood.Loading || holding) return false
        if (delightTimer > 0f || comboTimer > 0f || sparkleProgress < 1f || blinkPhase >= 0f) return false
        for (i in 0 until CHANNELS) {
            val eps = SETTLE_EPS[i]
            if (abs(pos[i] - target[i]) > eps || abs(vel[i]) > eps) return false
        }
        return true
    }

    /** Seconds until the next idle event (blink or glance) is due. */
    fun idleWaitS(): Float = minOf(blinkTimer, saccadeTimer).coerceAtLeast(0f)

    /** Advances the idle timers by time spent asleep, without stepping any spring. */
    fun skipIdle(s: Float) {
        if (s <= 0f) return
        clock += s
        blinkTimer -= s
        saccadeTimer -= s
    }

    fun step(dtRaw: Float, mood: LumiMood) {
        // Springs need the small capped step to stay stable; expression timers follow real time
        // (up to a quarter second) so reactions keep their length when frames drop.
        val dt = dtRaw.coerceIn(0.001f, 0.04f)
        val tdt = dtRaw.coerceIn(0.001f, 0.25f)
        clock += tdt

        if (delightTimer > 0f) delightTimer = (delightTimer - tdt).coerceAtLeast(0f)
        if (comboTimer > 0f) comboTimer = (comboTimer - tdt).coerceAtLeast(0f)
        if (sparkleProgress < 1f) {
            sparkleProgress = (sparkleProgress + tdt / SPARKLE_DUR_S).coerceAtMost(1f)
        }

        // Periodic curiosity glances
        saccadeTimer -= dt
        if (saccadeTimer <= 0f) {
            saccadeTimer = randRange(SACCADE_MIN_S, SACCADE_MAX_S)
            when {
                mood == LumiMood.Loading -> {
                    saccadeX = randRange(-0.45f, 0.45f)
                    saccadeY = randRange(-0.9f, -0.45f)
                }
                mood == LumiMood.Error -> {
                    saccadeX = randRange(-0.35f, 0.35f)
                    saccadeY = randRange(0.15f, 0.45f)
                }
                nextRand() < 0.32f -> {
                    saccadeX = 0f
                    saccadeY = 0f
                }
                else -> {
                    saccadeX = randRange(-0.85f, 0.85f)
                    saccadeY = randRange(-0.55f, 0.25f)
                }
            }
        }

        val targetFaceX = when {
            holding -> holdGazeX
            delightTimer > 0f -> 0f
            else -> saccadeX
        }
        val targetFaceY = when {
            holding -> holdGazeY * 0.65f
            delightTimer > 0f -> -0.25f
            else -> saccadeY
        }
        val targetSquish = if (holding) 0.09f else 0f
        val targetPet = if (holding) 1f else 0f
        val targetTilt = when {
            holding -> holdGazeX * 3.8f
            delightTimer > 0f -> sin(clock * 14f) * 2.4f
            mood == LumiMood.Error -> -1.8f
            else -> saccadeX * 2.4f
        }

        stepSpring(SQUISH, targetSquish, k = 260f, zeta = 0.56f, dt = dt)
        stepSpring(HOP, 0f, k = 220f, zeta = 0.62f, dt = dt)
        stepSpring(FACE_X, targetFaceX, k = 95f, zeta = 0.78f, dt = dt)
        stepSpring(FACE_Y, targetFaceY, k = 95f, zeta = 0.78f, dt = dt)
        stepSpring(TILT, targetTilt, k = 75f, zeta = 0.80f, dt = dt)
        stepSpring(STAR_HOP, 0f, k = 190f, zeta = 0.54f, dt = dt)
        stepSpring(STAR_ROT, starSpinTarget, k = 155f, zeta = 0.64f, dt = dt)
        stepSpring(STAR_SCALE, 0f, k = 210f, zeta = 0.58f, dt = dt)
        stepSpring(PET, targetPet, k = 110f, zeta = 0.85f, dt = dt)
        stepSpring(SWAY, if (mood == LumiMood.Loading) 1f else 0f, k = 30f, zeta = 1f, dt = dt)

        // Wrap star rotation cleanly once settled so float precision stays crisp forever
        if (abs(pos[STAR_ROT] - starSpinTarget) < 0.05f && abs(vel[STAR_ROT]) < 0.05f && starSpinTarget >= 360f) {
            val turns = (starSpinTarget / 360f).toInt() * 360f
            starSpinTarget -= turns
            pos[STAR_ROT] -= turns
            target[STAR_ROT] -= turns
        }

        // Organic randomized blinks (paused during happy arcs / star eyes / petting)
        val suppressBlink = holding || delightTimer > 0f || comboTimer > 0f
        blinkClose = when {
            suppressBlink -> {
                blinkPhase = -1f
                0f
            }
            blinkPhase >= 0f -> {
                blinkPhase += dt
                if (blinkPhase >= BLINK_DUR_S) {
                    blinkPhase = -1f
                    if (doubleBlinkPending) {
                        doubleBlinkPending = false
                        blinkTimer = DOUBLE_BLINK_GAP_S
                    } else {
                        blinkTimer = randRange(BLINK_MIN_S, BLINK_MAX_S)
                        doubleBlinkPending = nextRand() < DOUBLE_BLINK_CHANCE
                    }
                    0f
                } else {
                    val u = blinkPhase / BLINK_DUR_S
                    if (u < 0.42f) {
                        val t = u / 0.42f
                        t * t
                    } else {
                        val inv = 1f - (u - 0.42f) / 0.58f
                        inv * inv
                    }
                }
            }
            else -> {
                blinkTimer -= dt
                if (blinkTimer <= 0f) blinkPhase = 0f
                0f
            }
        }
    }
}

/**
 * Clean smiling Lumi + star mark used across empty, loading, error, profile, party, share,
 * and startup states (while the full animated [VeraLumiStage] / [VeraLumiFlareStage] stays
 * reserved for the pre-video media intro curtain).
 */
@Composable
fun LumiCompanion(
    mood: LumiMood = LumiMood.Idle,
    size: Dp = 112.dp,
    modifier: Modifier = Modifier,
    @Suppress("UNUSED_PARAMETER") beamIntensity: Float = 1f,
    interactive: Boolean = true,
    @Suppress("UNUSED_PARAMETER") gazeOverride: Offset? = null,
) {
    LumiMark(
        size = size,
        tint = VeraTokens.Ivory,
        glintTint = if (mood == LumiMood.Error) VeraTokens.LumiErrorAmber else Dx.Accent,
        eyeCutout = VeraTokens.LumiEye,
        mood = mood,
        interactive = interactive,
        modifier = modifier,
    )
}

/**
 * Compact Wick–Porcelain Lumi with dot eyes, a four-point glint, organic idle
 * life (blinks, curiosity glances, gentle star float), and interactive touch reactions
 * (tap squish + happy arcs + star spin, rapid-tap star-eye cheer combo, press-and-hold petting).
 * Freezes cleanly to its calm static pose when [VeraCalm] / Reduce Motion is enabled.
 */
@Composable
fun LumiMark(
    size: Dp = 20.dp,
    tint: Color = VeraTokens.Ivory,
    glintTint: Color = VeraTokens.BrandAmber,
    eyeCutout: Color = VeraTokens.LumiEye,
    mood: LumiMood = LumiMood.Idle,
    interactive: Boolean = true,
    modifier: Modifier = Modifier,
    /** Its calm pose, whatever the motion setting: a quiet mark beside a message (Home's "Couldn't reach your addons") */
    still: Boolean = false,
) {
    val calm = VeraCalm.current() || still
    val view = LocalView.current
    val physics = remember { LumiMarkPhysics() }
    val frameTick = remember { mutableLongStateOf(0L) }
    val moodNow by rememberUpdatedState(mood)
    val allowTouch by rememberUpdatedState(interactive && !calm)
    // Wakes the sleeping frame loop on a touch or a mood change.
    val wake = remember { Channel<Unit>(Channel.CONFLATED) }

    LaunchedEffect(mood) { wake.trySend(Unit) }

    LaunchedEffect(calm) {
        if (calm) {
            physics.resetToCalm()
            frameTick.longValue = 1L
            return@LaunchedEffect
        }
        physics.resetToCalm()
        var lastNs = 0L
        while (true) {
            if (physics.isSettled(moodNow)) {
                // Still pose already drawn: request no frames until the next blink/glance or a touch.
                lastNs = 0L
                val waitMs = (physics.idleWaitS() * 1000f).toLong().coerceAtLeast(1L)
                // Safe only because isSettled, tryReceive and receive run back to back on the main
                // thread with no suspension between them: keep it that way.
                wake.tryReceive()
                val sleptFrom = System.nanoTime()
                withTimeoutOrNull(waitMs) { wake.receive() }
                physics.skipIdle((System.nanoTime() - sleptFrom) / 1_000_000_000f)
            }
            withInfiniteAnimationFrameNanos { ns ->
                val dt = if (lastNs == 0L) 0.016f else (ns - lastNs) / 1_000_000_000f
                lastNs = ns
                physics.step(dt, moodNow)
                frameTick.longValue = ns
            }
        }
    }

    // Non-blocking gesture handler: yields vertical scrolling immediately if finger moves past touchSlop.
    val touchMod = Modifier.pointerInput(Unit) {
        val slop = viewConfiguration.touchSlop
        val holdMs = viewConfiguration.longPressTimeoutMillis
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            if (!allowTouch) return@awaitEachGesture
            val downPos = down.position
            var lastPos = downPos
            val downTimeMs = System.currentTimeMillis()
            val w = this.size.width.toFloat().coerceAtLeast(1f)
            val h = this.size.height.toFloat().coerceAtLeast(1f)
            fun normX(px: Float) = ((px / w) * 2f - 1f).coerceIn(-1f, 1f)
            fun normY(py: Float) = ((py / h) * 2f - 1f).coerceIn(-1f, 1f)

            var petStarted = false
            var cancelledByDrag = false

            try {
                while (true) {
                    val event = if (!petStarted) {
                        val rem = (holdMs - (System.currentTimeMillis() - downTimeMs)).coerceAtLeast(1L)
                        withTimeoutOrNull(rem) { awaitPointerEvent(PointerEventPass.Main) }
                    } else {
                        awaitPointerEvent(PointerEventPass.Main)
                    }
                    if (event == null) {
                        petStarted = true
                        VeraHaptics.hold(view)
                        physics.onHoldStart(normX(lastPos.x), normY(lastPos.y))
                        wake.trySend(Unit)
                        continue
                    }
                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                    lastPos = change.position
                    val dx = change.position.x - downPos.x
                    val dy = change.position.y - downPos.y
                    val distSq = dx * dx + dy * dy

                    if (petStarted) {
                        physics.onHoldMove(normX(change.position.x), normY(change.position.y))
                        wake.trySend(Unit)
                    }

                    if (!change.pressed) {
                        if (!cancelledByDrag && !change.isConsumed) {
                            if (petStarted) {
                                physics.onHoldEnd(wasPetted = true)
                            } else if (distSq <= slop * slop) {
                                VeraHaptics.press(view)
                                physics.onTap()
                            }
                            wake.trySend(Unit)
                        } else if (petStarted) {
                            physics.onHoldEnd(wasPetted = false)
                        }
                        break
                    }

                    // If user starts scrolling before petting activates, yield cleanly to parent scroll containers.
                    if (!petStarted && distSq > slop * slop) {
                        cancelledByDrag = true
                        break
                    }
                    // A drag past touch slop is a scroll, not petting: drop the petting face at once.
                    if (petStarted && distSq > slop * slop) {
                        physics.onHoldEnd(wasPetted = false)
                        wake.trySend(Unit)
                        cancelledByDrag = true
                        break
                    }
                }
            } finally {
                if (physics.holding) {
                    physics.onHoldEnd(wasPetted = false)
                    wake.trySend(Unit)
                }
            }
        }
    }

    Spacer(
        modifier
            .size(size)
            .clearAndSetSemantics {}
            .then(touchMod)
            .graphicsLayer()
            .drawWithCache {
                val w = this.size.width
                val h = this.size.height
                fun x(v: Float) = v / 24f * w
                fun y(v: Float) = v / 24f * h

                val unit = minOf(w, h) / 180f
                val art = LumiArtwork(tint.toArgb(), glintTint.toArgb(), eyeCutout.toArgb(), widthDp = 136f * unit / density)
                val scratchStar = Path()
                val comboMouth = Path().apply {
                    moveTo(-12f, 3f)
                    lineTo(12f, 3f)
                    cubicTo(12f, 20f, -12f, 20f, -12f, 3f)
                    close()
                }

                onDrawBehind {
                    @Suppress("UNUSED_EXPRESSION")
                    frameTick.longValue

                    if (unit <= 0f) return@onDrawBehind
                    val breathWave = if (calm) 0f else sin(physics.clock * (2.0 * PI / 3.2)).toFloat() * physics.sway
                    val isCombo = !calm && physics.comboTimer > 0f
                    val isHappy = !calm && (physics.delightTimer > 0f || physics.pet > 0.25f)
                    val isError = mood == LumiMood.Error && !isHappy && !isCombo

                    val starFloatY = if (calm) 0f else y(-0.42f * breathWave + physics.starHop.coerceIn(-3.2f, 1.5f))
                    val starBreathScale = if (calm) 1f else (1f + 0.045f * breathWave + physics.starScale * 0.16f).coerceIn(0.84f, 1.32f)
                    val starIdleRot = if (calm) 0f else sin(physics.clock * 1.4f) * 7.5f * physics.sway
                    val breathSX = if (calm) 1f else 1f + 0.015f * breathWave
                    val breathSY = if (calm) 1f else 1f - 0.012f * breathWave
                    val sq = if (calm) 0f else physics.squish.coerceIn(-0.18f, 0.22f)
                    val sxBody = (breathSX + sq).coerceIn(0.86f, 1.20f)
                    val syBody = (breathSY - sq * 0.95f).coerceIn(0.82f, 1.16f)
                    val hopPx = if (calm) 0f else y(physics.hop.coerceIn(-2.4f, 0.6f))
                    val tiltDeg = if (calm) 0f else physics.tilt.coerceIn(-5f, 5f)

                    // The body uses the same 180-unit layout as the splash. Move the star
                    // with the tip during a hop, but let it spin independently of the body.
                    val faceDx = if (calm) 0f else physics.faceX.coerceIn(-1f, 1f) * 7f
                    val faceDy = if (calm) 0f else physics.faceY.coerceIn(-1f, 1f) * 5f
                    translate(left = w / 2, top = h / 2 + 67.5f * unit + hopPx) {
                        rotate(tiltDeg, pivot = Offset.Zero) {
                            scale(unit, unit, pivot = Offset.Zero) {
                                scale(sxBody, syBody, pivot = Offset.Zero) {
                                    drawIntoCanvas { art.drawBody(it.nativeCanvas) }
                                    translate(faceDx, -33f + faceDy) {
                                        if (isCombo) {
                                            val spin = sin(physics.clock * 12f) * 14f
                                            drawMiniStar(scratchStar, Offset(-25f, 0f), 10f, eyeCutout, spin)
                                            drawMiniStar(scratchStar, Offset(25f, 0f), 10f, eyeCutout, -spin)
                                            drawPath(comboMouth, eyeCutout)
                                            clipPath(comboMouth) {
                                                drawOval(VeraTokens.LumiBlush, Offset(-8f, 9f), Size(16f, 9f))
                                            }
                                        } else {
                                            drawIntoCanvas {
                                                art.drawFace(
                                                    it.nativeCanvas,
                                                    lids = if (isHappy) 1f else physics.blinkClose,
                                                    joy = if (isHappy) 1f else 0f,
                                                    frown = isError,
                                                )
                                            }
                                        }
                                    }
                                }
                                val starSize = 0.86f * starBreathScale
                                val starY = minOf(-35.64569f + starFloatY / unit, -37f * starSize - 1f)
                                translate(13f * sxBody - 3.326096f, -81f * syBody + starY) {
                                    rotate(physics.starRot + starIdleRot - 6f, pivot = Offset.Zero) {
                                        scale(starSize, starSize, pivot = Offset.Zero) {
                                            drawIntoCanvas { art.drawStar(it.nativeCanvas) }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Burst micro-sparkles on tap / combo / pet release
                    if (!calm && physics.sparkleProgress < 0.99f) {
                        val p = physics.sparkleProgress
                        val easeOut = 1f - (1f - p) * (1f - p)
                        val sparkAlpha = (1f - p * p).coerceIn(0f, 1f)
                        val sparkR = x(1.45f) * (1f - 0.55f * p)
                        val dx = x(5.8f + 2.6f * easeOut)
                        val dy = y(5.6f - 2.2f * easeOut)
                        val spColor = glintTint.copy(alpha = sparkAlpha * 0.92f)
                        drawMiniStar(scratchStar, Offset(x(12f) - dx, dy), sparkR, spColor, rotationDeg = 25f * p)
                        drawMiniStar(scratchStar, Offset(x(12f) + dx, dy), sparkR * 0.85f, spColor, rotationDeg = -25f * p)
                        if (isCombo) {
                            drawMiniStar(scratchStar, Offset(x(12f), y(1.6f - 1.4f * easeOut)), sparkR * 0.9f, VeraTokens.LumiBeamCore.copy(alpha = sparkAlpha), rotationDeg = 45f * p)
                        }
                    }
                }
            },
    )
}

private fun DrawScope.drawMiniStar(
    scratch: Path,
    center: Offset,
    radius: Float,
    color: Color,
    rotationDeg: Float = 0f,
) {
    rotate(degrees = rotationDeg, pivot = center) {
        val inner = radius * 0.28f
        scratch.rewind()
        scratch.moveTo(center.x, center.y - radius)
        scratch.lineTo(center.x + inner, center.y - inner)
        scratch.lineTo(center.x + radius, center.y)
        scratch.lineTo(center.x + inner, center.y + inner)
        scratch.lineTo(center.x, center.y + radius)
        scratch.lineTo(center.x - inner, center.y + inner)
        scratch.lineTo(center.x - radius, center.y)
        scratch.lineTo(center.x - inner, center.y - inner)
        scratch.close()
        drawPath(scratch, color = color)
    }
}
