package com.notdxbi.dxbi.tv.phone.ui.shared

import android.os.Build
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
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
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
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Interactive 1-minute Japanese-cartoon reactions for the full-screen Lumi pre-video stage
 * (cycles Happy -> Irritated -> Sad on dome pokes, auto-calms to Awe after 4.2s).
 */
enum class LumiStageReaction { Awe, Happy, Irritated, Sad }

/**
 * Zero-allocation 120Hz physics & choreography state for [VeraLumiStage].
 * Passed by reference across `VeraStarting` (MainActivity) -> `PhoneControls` (PlayerActivity)
 * so Lumi continues mid-leap, mid-squish, or mid-reaction across the Activity handoff with zero reset.
 *
 * Uses monotonic [advanceTo] frame timestamps so overlapping windows during Activity handoff or
 * multi-window never double-step the physics.
 */
class LumiStagePhysics(val flareMode: Boolean = false, val spiralMode: Boolean = false) {
    /** True when this physics drives the stage for [style] (`lumi`, `lumi_flare` or `lumi_spiral`). */
    fun matchesStyle(style: String): Boolean = when (style) {
        "lumi_flare" -> flareMode
        "lumi_spiral" -> spiralMode
        "lumi" -> !flareMode && !spiralMode
        else -> false
    }

    companion object {
        /** The physics for a Video loading screen style; Cinema has none, so it gets the classic one. */
        fun forStyle(style: String): LumiStagePhysics =
            LumiStagePhysics(flareMode = style == "lumi_flare", spiralMode = style == "lumi_spiral")

        private const val EYE_X = 0
        private const val EYE_Y = 1
        private const val FACE_X = 2
        private const val FACE_Y = 3
        private const val LEAN_X = 4
        private const val LEAN_ROT = 5
        private const val POKE_SX = 6
        private const val POKE_SY = 7
        private const val FACE_LAG_Y = 8
        private const val BEAM_GAIN = 9
        private const val MOOD_TILT = 10
        private const val CHANNELS = 11

        const val INTRO_DURATION_S = LumiPeek.SETTLED_S
        const val FLARE_T_F25 = 1.05f
        const val FLARE_FPS = 18f
        fun flareFrameToSec(frame: Float): Float = FLARE_T_F25 + (frame - 25f) / FLARE_FPS
        const val FLARE_INTRO_DURATION_S = 4.73f // End of the first settled blink
        const val FLARE_POKE_MIN_S = LumiFlarePose.LAND + 0.20f // Delight fully open
        const val REACTION_CALM_S = 4.2f
        const val REPLAY_DIP_S = 0.18f
        const val BREATH_PERIOD_S = 3.6f

        private const val EYE_K = 180f
        private const val EYE_ZETA = 0.72f
        private const val FACE_K = 65f
        private const val FACE_ZETA = 0.86f
        private const val BODY_K = 28f
        private const val BODY_ZETA = 0.90f
        private const val POKE_K = 220f
        private const val POKE_ZETA = 0.56f
        private const val LAG_K = 140f
        private const val LAG_ZETA = 0.66f
        private const val BEAM_K = 95f
        private const val BEAM_ZETA = 0.92f
        private const val TILT_K = 72f
        private const val TILT_ZETA = 0.88f
    }

    private val pos = FloatArray(CHANNELS)
    private val vel = FloatArray(CHANNELS)

    val eyeX: Float get() = pos[EYE_X]
    val eyeY: Float get() = pos[EYE_Y]
    val faceX: Float get() = pos[FACE_X]
    val faceY: Float get() = pos[FACE_Y]
    val leanX: Float get() = pos[LEAN_X]
    val leanRot: Float get() = pos[LEAN_ROT]
    val pokeSX: Float get() = pos[POKE_SX]
    val pokeSY: Float get() = pos[POKE_SY]
    val faceLagY: Float get() = pos[FACE_LAG_Y]
    val beamGain: Float get() = pos[BEAM_GAIN]
    val moodTiltDeg: Float get() = pos[MOOD_TILT]

    // Smooth cross-fade weights (0..1) for GPU beam layers & cheek/prop tints (zero hard cuts!)
    var normalBeamW: Float = 1f
        private set
    var irritatedBeamW: Float = 0f
        private set
    var sadBeamW: Float = 0f
        private set

    var clock: Float = 0f
        private set
    var introElapsed: Float = 0f
        private set
    var replayDipRemaining: Float = 0f
        private set
    var reaction: LumiStageReaction = LumiStageReaction.Awe
        private set
    /** Last non-Awe reaction kept visible during smooth fade-out back to Awe. */
    var propReaction: LumiStageReaction = LumiStageReaction.Awe
        private set
    var reactionElapsed: Float = 0f
        private set
    var reactionRemain: Float = 0f
        private set
    var reactionBlend: Float = 0f
        private set
    var shakeTimer: Float = 0f
        private set
    var blinkClose: Float = 0f
        private set
    var beamFlicker: Float = 1f
        private set

    // Pointer tracking (normalized -1..1 relative to dome center)
    var pointerActive: Boolean = false
    var pointerX: Float = 0f
    var pointerY: Float = -0.55f

    /** Continuous integrated phase for ambient embers (smoothly reverses into rising heat cinders on Irritated with zero vertical teleport). */
    var emberDriftPhase: Float = 0f
        private set

    /** Dev-gallery-only freeze flag so static mid-flight ember & ignition frames can be inspected deterministically. */
    internal var freezePreview: Boolean = false

    private var lastFrameNs: Long = 0L

    private var rngState: Long = ((System.nanoTime() xor System.identityHashCode(this).toLong()) and 0xFFFFFFFFL).let {
        if (it == 0L) 19880416L else it
    }
    private var saccadeTimer = 1.1f
    private var saccadeX = 0f
    private var saccadeY = -0.62f

    private var blinkTimer = 2.2f
    private var blinkPhase = -1f
    private var doubleBlinkPending = false

    private var flickerTimer = 0.4f
    private var flickerDip = 0f

    init {
        pos[EYE_Y] = -0.94f
        pos[FACE_Y] = -0.66f
        pos[BEAM_GAIN] = 0.02f
    }

    private fun nextRand(): Float {
        rngState = (rngState * 1664525L + 1013904223L) and 0xFFFFFFFFL
        return rngState.toFloat() / 4294967296f
    }

    private fun randRange(lo: Float, hi: Float): Float = lo + (hi - lo) * nextRand()

    private fun stepChannel(idx: Int, target: Float, k: Float, zeta: Float, dt: Float) {
        val c = 2f * zeta * sqrt(k)
        val p = pos[idx]
        val v = vel[idx]
        val acc = -k * (p - target) - c * v
        val nv = v + acc * dt
        vel[idx] = nv
        pos[idx] = p + nv * dt
    }

    private fun moveToward(current: Float, target: Float, maxDelta: Float): Float = when {
        current < target -> (current + maxDelta).coerceAtMost(target)
        current > target -> (current - maxDelta).coerceAtLeast(target)
        else -> target
    }

    /**
     * Monotonic frame clock driver: ignores duplicate or non-increasing frame timestamps so two
     * concurrent Compose roots sharing one physics instance during Activity handoff never double-step.
     */
    fun advanceTo(frameTimeNanos: Long): Boolean {
        if (freezePreview) return false
        if (lastFrameNs == 0L) {
            lastFrameNs = frameTimeNanos
            return false
        }
        if (frameTimeNanos <= lastFrameNs) return false
        val dt = (frameTimeNanos - lastFrameNs) / 1_000_000_000f
        lastFrameNs = frameTimeNanos
        // Match the study’s 80 ms frame cap without exceeding the springs’ 40 ms step.
        if (flareMode && dt > 0.04f) {
            val half = dt.coerceAtMost(0.08f) * 0.5f
            step(half)
            step(half)
        } else {
            step(dt)
        }
        return true
    }

    /** Freezes cleanly to the calm static Awe pose (DESIGN.md §7 VeraCalm). */
    fun resetToCalm() {
        for (i in 0 until CHANNELS) {
            pos[i] = 0f
            vel[i] = 0f
        }
        pos[EYE_Y] = -0.50f
        pos[FACE_Y] = -0.32f
        pos[BEAM_GAIN] = LumiSpec.CALM_BEAM_FACTOR
        normalBeamW = 1f
        irritatedBeamW = 0f
        sadBeamW = 0f
        introElapsed = when {
            flareMode -> FLARE_INTRO_DURATION_S + 0.5f
            spiralMode -> LumiSpiralChoreo.REST_S
            else -> INTRO_DURATION_S + 0.5f
        }
        replayDipRemaining = 0f
        reaction = LumiStageReaction.Awe
        propReaction = LumiStageReaction.Awe
        reactionElapsed = 0f
        reactionRemain = 0f
        reactionBlend = 0f
        shakeTimer = 0f
        blinkClose = 0f
        blinkPhase = -1f
        beamFlicker = 1f
        pointerActive = false
        freezePreview = false
        emberDriftPhase = 2.2f
        lastFrameNs = 0L
    }

    /** Smoothly dips Lumi down over 180ms before replaying Peek and Catch (no 1-frame teleport). */
    fun replayIntro() {
        // In dev-gallery frozen intro previews (:curtain-ember / :curtain-ignite), tapping the beam resumes seamlessly in place (zero 1-frame jump).
        if (freezePreview) {
            freezePreview = false
            lastFrameNs = 0L
            return
        }
        if (replayDipRemaining > 0f || introElapsed < 0.35f) return
        // Lumi spiral: wait for the star to come home so it never snaps back onto the tuft.
        if (spiralMode && LumiSpiralChoreo.starAway(introElapsed)) return
        replayDipRemaining = REPLAY_DIP_S
        reaction = LumiStageReaction.Awe
        reactionRemain = 0f
        shakeTimer = 0f
    }

    /** Tactile mochi poke on Lumi's dome: squishes spring & cycles Happy -> Irritated -> Sad -> Happy. */
    fun pokeDome() {
        // Ignore pokes during the opening peek/anticipation/leap (or flare sequence) or replay dip so Lumi never teleports mid-intro.
        val minIntro = if (flareMode) FLARE_POKE_MIN_S else 0.74f
        if (replayDipRemaining > 0f || introElapsed < minIntro) return
        reaction = when (reaction) {
            LumiStageReaction.Awe -> LumiStageReaction.Happy
            LumiStageReaction.Happy -> LumiStageReaction.Irritated
            LumiStageReaction.Irritated -> LumiStageReaction.Sad
            LumiStageReaction.Sad -> LumiStageReaction.Happy
        }
        propReaction = reaction
        reactionElapsed = 0f
        reactionRemain = REACTION_CALM_S
        reactionBlend = 0f
        when (reaction) {
            LumiStageReaction.Happy -> {
                vel[POKE_SX] = 2.6f
                vel[POKE_SY] = -2.4f
                vel[FACE_LAG_Y] = 1.9f
                shakeTimer = 0f
            }
            LumiStageReaction.Irritated -> {
                vel[POKE_SX] = 3.2f
                vel[POKE_SY] = -2.0f
                vel[FACE_LAG_Y] = 1.4f
                shakeTimer = 0.42f
            }
            LumiStageReaction.Sad -> {
                vel[POKE_SX] = 1.8f
                vel[POKE_SY] = -2.8f
                vel[FACE_LAG_Y] = 2.2f
                shakeTimer = 0.24f
            }
            LumiStageReaction.Awe -> Unit
        }
    }

    /** Helper for tests & dev gallery previews to jump directly into a settled reaction state. */
    internal fun setPreviewState(target: LumiStageReaction, elapsedSec: Float = 0.85f) {
        introElapsed = when {
            flareMode -> FLARE_INTRO_DURATION_S + 1.0f
            spiralMode -> LumiSpiralChoreo.REST_S
            else -> INTRO_DURATION_S + 1.0f
        }
        replayDipRemaining = 0f
        reaction = target
        propReaction = target
        reactionElapsed = elapsedSec
        reactionRemain = if (target == LumiStageReaction.Awe) 0f else REACTION_CALM_S
        reactionBlend = if (target == LumiStageReaction.Awe) 0f else 1f
        normalBeamW = if (target == LumiStageReaction.Awe || target == LumiStageReaction.Happy) 1f else 0f
        irritatedBeamW = if (target == LumiStageReaction.Irritated) 1f else 0f
        sadBeamW = if (target == LumiStageReaction.Sad) 1f else 0f
        pos[BEAM_GAIN] = when (target) {
            LumiStageReaction.Happy -> 1.10f
            LumiStageReaction.Irritated -> 0.96f
            LumiStageReaction.Sad -> 0.44f
            LumiStageReaction.Awe -> 1.0f
        }
        pos[MOOD_TILT] = if (target == LumiStageReaction.Sad) -2.0f else 0f
        vel[MOOD_TILT] = 0f
        clock = 2.2f
        emberDriftPhase = 2.2f
        freezePreview = false
    }

    /** Dev-gallery-only helper to inspect a specific intro beat (e.g. hovering spark at 0.24s or opening star at 1.02s). */
    internal fun setIntroPreviewTime(introSec: Float) {
        resetToCalm()
        val sec = introSec.coerceAtLeast(0f)
        introElapsed = sec
        clock = sec
        emberDriftPhase = sec
        pos[EYE_X] = 0f
        pos[EYE_Y] = sparkTrackEyeY(sec)
        pos[FACE_X] = 0f
        pos[FACE_Y] = pos[EYE_Y] * 0.7f
        pos[FACE_LAG_Y] = introFaceLagTarget(sec)
        pos[BEAM_GAIN] = introBeamGainTarget(sec)
        freezePreview = true
    }

    fun step(dtRaw: Float) {
        val dt = dtRaw.coerceIn(0.001f, 0.04f)
        clock += dt

        // Smooth 180ms dip-down before restarting Beat 1 on beam-tap replay (exact t=0f continuity: zero pixel pop!)
        if (replayDipRemaining > 0f) {
            replayDipRemaining = (replayDipRemaining - dt).coerceAtLeast(0f)
            if (replayDipRemaining <= 0f) {
                introElapsed = 0f
                vel[POKE_SX] = 0f
                vel[POKE_SY] = 0f
                pos[POKE_SX] = 0f
                pos[POKE_SY] = 0f
                pos[FACE_LAG_Y] = 0f
                vel[FACE_LAG_Y] = 0f
            }
        } else {
            introElapsed += dt
        }

        if (reaction != LumiStageReaction.Awe) {
            reactionElapsed += dt
            reactionRemain -= dt
            reactionBlend = (reactionBlend + dt / 0.18f).coerceIn(0f, 1f)
            if (reactionRemain <= 0f) {
                reaction = LumiStageReaction.Awe
                reactionRemain = 0f
            }
        } else {
            if (propReaction != LumiStageReaction.Awe) {
                // Keep props drifting smoothly while fading out instead of freezing mid-air
                reactionElapsed += dt
            }
            reactionBlend = (reactionBlend - dt / 0.24f).coerceIn(0f, 1f)
            if (reactionBlend <= 0.001f) {
                propReaction = LumiStageReaction.Awe
                reactionElapsed = 0f
            }
        }

        // Smoothly cross-fade GPU beam color weights over ~240ms (zero hard color cuts!)
        val wRate = dt / 0.24f
        normalBeamW = moveToward(normalBeamW, if (reaction == LumiStageReaction.Awe || reaction == LumiStageReaction.Happy) 1f else 0f, wRate)
        irritatedBeamW = moveToward(irritatedBeamW, if (reaction == LumiStageReaction.Irritated) 1f else 0f, wRate)
        sadBeamW = moveToward(sadBeamW, if (reaction == LumiStageReaction.Sad) 1f else 0f, wRate)
        // Continuous integrated ember drift (falls downward in Awe/Happy/Sad, smoothly decelerates & rises on Irritated)
        emberDriftPhase += dt * (1f - 1.75f * irritatedBeamW)

        if (shakeTimer > 0f) shakeTimer = (shakeTimer - dt).coerceAtLeast(0f)

        // Autonomous saccades when no finger is tracking
        saccadeTimer -= dt
        if (saccadeTimer <= 0f) {
            saccadeTimer = randRange(0.75f, 2.25f)
            when (reaction) {
                LumiStageReaction.Sad -> {
                    saccadeX = randRange(-0.24f, 0.24f)
                    saccadeY = randRange(0.32f, 0.62f)
                }
                LumiStageReaction.Irritated -> {
                    saccadeX = randRange(-0.45f, 0.45f)
                    saccadeY = randRange(-0.12f, 0.14f)
                }
                else -> {
                    saccadeX = randRange(-0.48f, 0.48f)
                    saccadeY = if (flareMode) randRange(-0.96f, -0.64f) else randRange(-0.82f, -0.34f)
                }
            }
        }

        val tx: Float
        val ty: Float
        val trackWindow = if (flareMode) 3.84f else 0.50f
        if (pointerActive && reaction != LumiStageReaction.Sad) {
            tx = pointerX.coerceIn(-1f, 1f)
            ty = pointerY.coerceIn(-1f, 0.68f)
        } else if (!spiralMode && replayDipRemaining <= 0f && introElapsed < trackWindow) {
            // Track the descending golden orb (and star landing in flareMode)
            tx = 0f
            ty = sparkTrackEyeY(introElapsed)
        } else {
            tx = saccadeX
            ty = saccadeY
        }

        stepChannel(EYE_X, tx, EYE_K, EYE_ZETA, dt)
        stepChannel(EYE_Y, ty, EYE_K, EYE_ZETA, dt)
        stepChannel(FACE_X, tx, FACE_K, FACE_ZETA, dt)
        stepChannel(FACE_Y, ty, FACE_K, FACE_ZETA, dt)
        stepChannel(LEAN_X, tx, BODY_K, BODY_ZETA, dt)
        stepChannel(LEAN_ROT, tx, BODY_K, BODY_ZETA, dt)

        // Mochi squash/stretch springs
        val sadSX = if (reaction == LumiStageReaction.Sad) 0.055f else 0f
        val sadSY = if (reaction == LumiStageReaction.Sad) -0.065f else 0f
        stepChannel(POKE_SX, sadSX, POKE_K, POKE_ZETA, dt)
        stepChannel(POKE_SY, sadSY, POKE_K, POKE_ZETA, dt)

        // 4-frame lagged face follow-through relative to intro vertical body motion
        val targetLag = if (replayDipRemaining > 0f) 0f else introFaceLagTarget(introElapsed)
        stepChannel(FACE_LAG_Y, targetLag, LAG_K, LAG_ZETA, dt)

        // Critically damped mood & waiting tilt spring (eliminates 1-frame rotation jump on Sad -> Awe / replay / 6s wait sway!)
        val targetTiltDeg = when {
            replayDipRemaining > 0f -> 0f
            reaction == LumiStageReaction.Happy -> sin(clock * 5.2f) * 2.2f
            reaction == LumiStageReaction.Sad -> -2.0f
            reaction == LumiStageReaction.Awe && introElapsed > 6.0f -> sin((introElapsed - 6.0f) * 0.85f) * 2.4f
            else -> 0f
        }
        stepChannel(MOOD_TILT, targetTiltDeg, TILT_K, TILT_ZETA, dt)

        // Beam flicker for Irritated mood (warm copper buzz)
        if (reaction == LumiStageReaction.Irritated) {
            if (flickerDip > 0f) {
                flickerDip = (flickerDip - dt).coerceAtLeast(0f)
                beamFlicker = if (flickerDip > 0f) 0.80f else 1f
            } else {
                flickerTimer -= dt
                if (flickerTimer <= 0f) {
                    flickerDip = randRange(0.05f, 0.11f)
                    flickerTimer = randRange(0.22f, 0.68f)
                }
                beamFlicker = 1f
            }
        } else {
            beamFlicker = 1f
        }

        // Smooth filament-damped beam brightness spring (eliminates 2.3x brightness pop on Sad -> Awe!)
        // Lumi spiral keeps an even light: no intro overshoot and no dark replay dip.
        val introBeamTarget = if (spiralMode) {
            1f
        } else if (replayDipRemaining > 0f) {
            lerpF(0.02f, 1.0f, replayDipRemaining / REPLAY_DIP_S)
        } else {
            introBeamGainTarget(introElapsed)
        }
        val moodBeamTarget = when (reaction) {
            LumiStageReaction.Happy -> 1.10f
            LumiStageReaction.Irritated -> 0.96f * beamFlicker
            LumiStageReaction.Sad -> 0.44f
            LumiStageReaction.Awe -> 1.0f
        }
        stepChannel(BEAM_GAIN, introBeamTarget * moodBeamTarget, BEAM_K, BEAM_ZETA, dt)

        // Natural single & double eyelid blinks (paused during anticipation squash or happy squint)
        if (reaction == LumiStageReaction.Happy || (flareMode && introElapsed < FLARE_INTRO_DURATION_S) ||
            (replayDipRemaining <= 0f && introElapsed in 0.26f..0.50f)
        ) {
            blinkClose = 0f
            blinkPhase = -1f
        } else if (blinkPhase >= 0f) {
            blinkPhase += dt
            val half = 0.070f
            blinkClose = when {
                blinkPhase < half -> smoothstep(blinkPhase / half)
                blinkPhase < half * 2f -> smoothstep(1f - (blinkPhase - half) / half)
                else -> {
                    blinkPhase = -1f
                    if (doubleBlinkPending) {
                        doubleBlinkPending = false
                        blinkTimer = 0.13f
                    } else {
                        blinkTimer = randRange(2.2f, 5.2f)
                    }
                    0f
                }
            }
        } else {
            blinkTimer -= dt
            if (blinkTimer <= 0f) {
                blinkPhase = 0f
                doubleBlinkPending = nextRand() < 0.18f
            }
            blinkClose = 0f
        }
    }

    private fun introBeamGainTarget(t: Float): Float {
        if (flareMode) {
            val f = 25f + (t - FLARE_T_F25) * FLARE_FPS
            val beamSettleStart = flareFrameToSec(68f)
            val beamSettleEnd = beamSettleStart + 0.42f
            return when {
                t < FLARE_T_F25 -> lerpF(0.02f, 0.05f, easeOutCubic((t / FLARE_T_F25).coerceIn(0f, 1f)))
                f < 37f -> lerpF(0.05f, 0.12f, smoothstep((f - 25f) / 12f))
                f < 58f -> lerpF(0.12f, 0.42f, smoothstep((f - 37f) / 21f))
                f < 68f -> lerpF(0.42f, 1.16f, easeOutCubic((f - 58f) / 10f))
                t < beamSettleEnd -> lerpF(1.16f, 1.0f, smoothstep((t - beamSettleStart) / 0.42f))
                else -> 1f
            }
        }
        return when {
            t < 0.28f -> lerpF(0.02f, 0.05f, easeOutCubic(t / 0.28f))
            t < 0.48f -> lerpF(0.05f, 0.08f, smoothstep((t - 0.28f) / 0.20f))
            t < 0.74f -> lerpF(0.08f, 1.14f, easeOutCubic((t - 0.48f) / 0.26f))
            t < INTRO_DURATION_S -> lerpF(1.14f, 1.0f, smoothstep((t - 0.74f) / (INTRO_DURATION_S - 0.74f)))
            else -> 1f
        }
    }

    private fun sparkTrackEyeY(t: Float): Float {
        if (flareMode) return LumiFlarePose.gaze(t)
        return when {
            t < 0.28f -> lerpF(-0.94f, -0.58f, easeOutCubic((t / 0.28f).coerceIn(0f, 1f)))
            else -> lerpF(-0.58f, -0.68f, smoothstep(((t - 0.28f) / 0.20f).coerceIn(0f, 1f)))
        }
    }

    private fun introFaceLagTarget(t: Float): Float {
        if (flareMode || spiralMode) return 0f
        return when {
            t < 0.28f -> 0.18f * (1f - t / 0.28f)
            t < 0.48f -> -0.16f * smoothstep((t - 0.28f) / 0.20f)
            t < 0.74f -> 0.26f * sin(((t - 0.48f) / 0.26f) * PI.toFloat())
            else -> 0f
        }
    }
}

internal fun smoothstep(t: Float): Float {
    val c = t.coerceIn(0f, 1f)
    return c * c * (3f - 2f * c)
}

internal fun easeOutBack(t: Float): Float {
    val c = t.coerceIn(0f, 1f)
    val c1 = 1.70158f
    val c3 = c1 + 1f
    val m = c - 1f
    return 1f + c3 * m * m * m + c1 * m * m
}

internal fun easeOutCubic(t: Float): Float {
    val c = 1f - t.coerceIn(0f, 1f)
    return 1f - c * c * c
}

internal fun lerpF(a: Float, b: Float, t: Float): Float = a + (b - a) * t

/**
 * The "Lumi" loading screen. Peek and Catch leads into live touch reactions.
 * - Replay dips below the frame over 180 ms. Three cached beam layers crossfade with mood.
 * - Live 120Hz touch/drag 2.5D eye/face/dome parallax with leak-proof pointer cleanup.
 * - Body- & face-attached cartoon props (hearts, unified steam clouds, anger mark, teardrops, gloom lines).
 * - Zero per-frame allocations (`drawWithCache` + non-capturing draw helpers) and isolated GPU layers.
 */
@Composable
fun VeraLumiStage(
    physics: LumiStagePhysics,
    apertureIntensity: Float,
    calm: Boolean,
    modifier: Modifier = Modifier,
    appearance: LumiAppearance = VeraLook.lumiAppearance.value,
    consumeDrag: Boolean = false,
) {
    val frameTick = remember { mutableLongStateOf(0L) }
    // Live transformed dome hit ellipse [cx, topY, rx, ry] updated every frame inside onDrawBehind
    val domeHitBounds = remember { FloatArray(4) }

    LaunchedEffect(calm, physics) {
        if (calm) {
            physics.resetToCalm()
            frameTick.longValue = frameTick.longValue + 1L
            return@LaunchedEffect
        }
        while (true) {
            withFrameNanos { nowNs ->
                if (physics.advanceTo(nowNs)) {
                    frameTick.longValue = nowNs
                }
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
                val cx = domeHitBounds[0]
                val topY = domeHitBounds[1]
                val rx = domeHitBounds[2].coerceAtLeast(1f)
                val ry = domeHitBounds[3].coerceAtLeast(1f)
                val downPos = down.position
                var moved = false

                fun updatePointer(p: Offset) {
                    val nx = ((p.x - cx) / (size.width * 0.46f).coerceAtLeast(1f)).coerceIn(-1f, 1f)
                    val ny = ((p.y - (topY + ry * 0.45f)) / (size.height * 0.42f).coerceAtLeast(1f)).coerceIn(-1f, 0.7f)
                    physics.pointerActive = true
                    physics.pointerX = nx
                    physics.pointerY = ny
                }

                try {
                    updatePointer(downPos)
                    while (true) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed) break
                        if (hypot(change.position.x - downPos.x, change.position.y - downPos.y) > slop) {
                            moved = true
                        }
                        if (consumeDrag) change.consume()
                        updatePointer(change.position)
                    }
                } finally {
                    // Always release tracking even if coroutine is cancelled during Activity handoff or timeout
                    physics.pointerActive = false
                }

                if (!moved) {
                    val dx = (downPos.x - cx) / (rx * 1.06f)
                    val dy = (downPos.y - (topY + ry * 0.62f)) / (ry * 0.85f)
                    val insideDome = downPos.y >= topY - ry * 0.06f && (dx * dx + dy * dy) <= 1.05f
                    val isLandscape = size.width > size.height
                    val replayTopLimit = size.height * if (isLandscape) 0.34f else 0.25f
                    if (insideDome) {
                        physics.pokeDome()
                    } else if (downPos.y < topY && downPos.y > replayTopLimit && abs(downPos.x - cx) <= size.width * 0.36f) {
                        physics.replayIntro()
                    }
                }
            }
        }
    }

    Box(modifier.fillMaxSize().clearAndSetSemantics {}.then(touchMod)) {
        val beam = {
            val elapsed = if (calm) LumiPeek.SETTLED_S else physics.introElapsed
            val intensity = 0.65f + 0.35f * apertureIntensity.coerceIn(0.45f, 1f)
            lerpF(LumiPeek.beam(elapsed), 0.04f, physics.peekDip(calm)) * intensity
        }
        // Layer A: 3 static GPU-cached beam layers (Normal, Irritated copper, Sad muted) cross-faded strictly in graphicsLayer
        // — zero per-frame re-blur, smooth 240ms mood tint blends, and soft horizontal falloff on API 24-30 too!
        StageBeamLayer(
            variant = LumiStageReaction.Awe,
            frameTick = frameTick,
            flame = appearance.flame,
            alphaProvider = {
                val base = beam()
                base * if (calm) 1f else physics.normalBeamW
            },
        )
        StageBeamLayer(
            variant = LumiStageReaction.Irritated,
            frameTick = frameTick,
            alphaProvider = {
                if (calm) 0f else beam() * physics.irritatedBeamW
            },
        )
        StageBeamLayer(
            variant = LumiStageReaction.Sad,
            frameTick = frameTick,
            alphaProvider = {
                if (calm) 0f else beam() * physics.sadBeamW
            },
        )

        // Layer B: Isolated GPU layer for sharp character rig, spark, and attached cartoon props
        // (graphicsLayer() prevents 120Hz redraws from re-recording the parent's title/status/Back button!)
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

                    // Responsive plush dome scale lifted cleanly above bottom gesture bar in portrait & compact in landscape
                    val domeW = minOf(w * 0.74f, h * if (isLandscape) 0.42f else 0.44f, 348.dp.toPx()).coerceAtLeast(148.dp.toPx()).coerceAtMost(h * 0.56f)
                        .coerceAtMost(w * 130f / appearance.artworkWidth)
                    val art = LumiStageArt(appearance, domeW, cx, h, density)
                    val domeH = art.bodyHeight
                    val baseY = art.baseY
                    val crownY = art.crownY
                    val u = domeW / 320f // canonical local design unit (320 = dome width)

                    domeHitBounds[0] = cx
                    domeHitBounds[1] = baseY - domeH
                    domeHitBounds[2] = domeW * 0.5f
                    domeHitBounds[3] = domeH

                    val eyeR = art.eyeRadius
                    val leftEyeC = Offset(cx - art.eyeOffset, art.eyeY)
                    val rightEyeC = Offset(cx + art.eyeOffset, art.eyeY)
                    val leftEyeClip = Path().apply {
                        addOval(Rect(leftEyeC.x - eyeR, leftEyeC.y - eyeR, leftEyeC.x + eyeR, leftEyeC.y + eyeR))
                    }
                    val rightEyeClip = Path().apply {
                        addOval(Rect(rightEyeC.x - eyeR, rightEyeC.y - eyeR, rightEyeC.x + eyeR, rightEyeC.y + eyeR))
                    }

                    // Geometry-sliced eyelid clip masks for Irritated (\ /) and Sad (/ \)
                    val angryLeftClip = Path().apply {
                        moveTo(leftEyeC.x - eyeR - 4f * u, leftEyeC.y - 16f * u)
                        lineTo(leftEyeC.x + eyeR + 4f * u, leftEyeC.y + 4f * u)
                        lineTo(leftEyeC.x + eyeR + 4f * u, leftEyeC.y + eyeR + 6f * u)
                        lineTo(leftEyeC.x - eyeR - 4f * u, leftEyeC.y + eyeR + 6f * u)
                        close()
                    }
                    val angryRightClip = Path().apply {
                        moveTo(rightEyeC.x - eyeR - 4f * u, rightEyeC.y + 4f * u)
                        lineTo(rightEyeC.x + eyeR + 4f * u, rightEyeC.y - 16f * u)
                        lineTo(rightEyeC.x + eyeR + 4f * u, rightEyeC.y + eyeR + 6f * u)
                        lineTo(rightEyeC.x - eyeR - 4f * u, rightEyeC.y + eyeR + 6f * u)
                        close()
                    }
                    val sadLeftClip = Path().apply {
                        moveTo(leftEyeC.x - eyeR - 4f * u, leftEyeC.y + 3f * u)
                        lineTo(leftEyeC.x + eyeR + 4f * u, leftEyeC.y - 15f * u)
                        lineTo(leftEyeC.x + eyeR + 4f * u, leftEyeC.y + eyeR + 6f * u)
                        lineTo(leftEyeC.x - eyeR - 4f * u, leftEyeC.y + eyeR + 6f * u)
                        close()
                    }
                    val sadRightClip = Path().apply {
                        moveTo(rightEyeC.x - eyeR - 4f * u, rightEyeC.y - 15f * u)
                        lineTo(rightEyeC.x + eyeR + 4f * u, rightEyeC.y + 3f * u)
                        lineTo(rightEyeC.x + eyeR + 4f * u, rightEyeC.y + eyeR + 6f * u)
                        lineTo(rightEyeC.x - eyeR - 4f * u, rightEyeC.y + eyeR + 6f * u)
                        close()
                    }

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

                    // Pre-cached mouths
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
                    val lidStrokeW = (6.8f * u).coerceAtLeast(2.2f)
                    val mouthStroke = Stroke(width = (6.0f * u).coerceAtLeast(2.0f), cap = StrokeCap.Round, join = StrokeJoin.Round)
                    val angerStrokeW = (4.2f * u).coerceAtLeast(1.6f)
                    val gloomStrokeW = (4.4f * u).coerceAtLeast(1.7f)

                    val peek = LumiPeek(appearance.accessory, appearance.bodySize)
                    val spark = LumiPeekSpark(appearance)
                    val glowR = 26f * art.unit
                    val light = if (isDefaultAmber) Color(0xffedb946) else flamePreset.outer
                    val glow = Brush.radialGradient(
                        listOf(light, light.copy(alpha = 0f)), center = Offset.Zero, radius = glowR,
                    )
                    val pivot = Offset(cx, baseY)

                    onDrawBehind {
                        @Suppress("UNUSED_EXPRESSION")
                        frameTick.longValue

                        val t = if (calm) LumiStagePhysics.INTRO_DURATION_S + 1f else physics.introElapsed
                        val react = if (calm) LumiStageReaction.Awe else physics.reaction
                        val propReact = if (calm) LumiStageReaction.Awe else physics.propReaction
                        val propAlpha = if (calm) 0f else smoothstep(physics.reactionBlend)

                        val free = when {
                            calm || physics.freezePreview -> 0f
                            react != LumiStageReaction.Awe || physics.pointerActive -> 1f
                            else -> smoothstep((t - 1.575f) / 0.245f)
                        }
                        val breath = free * (0.5f - 0.5f * cos(physics.clock * (2.0 * PI / LumiStagePhysics.BREATH_PERIOD_S)).toFloat())
                        val shake = sin(physics.clock * 58f) * 6.5f * (physics.shakeTimer / 0.42f).coerceIn(0f, 1f)
                        val beamAlpha = computeStageBeamAlpha(physics, apertureIntensity, calm)
                        peek.sample(
                            t * 1000f, physics.peekDip(calm),
                            shift = free * (physics.leanX * 12f + shake) * u / art.unit,
                            tilt = free * (physics.leanRot * 2.8f + physics.moodTiltDeg),
                            extraSX = if (calm) 1f else (1f + 0.016f * breath) * (1f + physics.pokeSX),
                            extraSY = if (calm) 1f else (1f - 0.012f * breath) * (1f + physics.pokeSY),
                        )
                        val p = peek.pose
                        val totalSX = p.sx
                        val totalSY = p.sy
                        val rotDeg = p.leanDeg
                        val leanXPx = p.bodyDx * art.unit
                        val introOffsetY = p.bodyDy * art.unit

                        // Update live dome hit bounds to match current transformed silhouette
                        domeHitBounds[0] = cx + leanXPx
                        domeHitBounds[1] = baseY - domeH * totalSY + introOffsetY
                        domeHitBounds[2] = domeW * 0.5f * totalSX
                        domeHitBounds[3] = domeH * totalSY

                        translate(left = leanXPx, top = introOffsetY) {
                            rotate(degrees = rotDeg, pivot = pivot) {
                                scale(scaleX = totalSX, scaleY = totalSY, pivot = pivot) {

                                    art.drawBodyPose(drawContext.canvas.nativeCanvas, p, physics.clock, calm)
                                    val faceDx = p.gazeX * 7f * art.unit + free * physics.faceX * 15f * u
                                    val faceDy = (p.gazeY + p.faceY) * art.unit +
                                        free * (physics.faceY * 10f + physics.faceLagY * 14f) * u
                                    val eyeDx = p.gazeX * art.unit + free * (physics.eyeX - physics.faceX * 0.45f) * 11f * u
                                    val eyeDy = free * (physics.eyeY - physics.faceY * 0.45f) * 8.5f * u

                                    translate(left = faceDx, top = appearance.faceOffsetY(faceDy, art.unit)) {
                                        val useArt = react == LumiStageReaction.Awe || react == LumiStageReaction.Happy
                                        val joy = if (react == LumiStageReaction.Happy) 1f else if (useArt) p.joy else 0f
                                        val lidProgress = maxOf(joy, if (useArt) p.lids else 0f, physics.blinkClose * free)
                                        if (useArt) {
                                            art.drawFacePose(
                                                drawContext.canvas.nativeCanvas, p.cheeks, lidProgress, joy,
                                                p.wonder * (1f - joy), p.gazeX, false,
                                            )
                                        }

                                        if (!useArt || !art.dotEyes) {
                                            if (joy > 0.95f) {
                                                drawPath(happyLeftArc, color = bodyPreset.eyeInk, style = happyStroke)
                                                drawPath(happyRightArc, color = bodyPreset.eyeInk, style = happyStroke)
                                            } else {
                                                val glisten = react == LumiStageReaction.Sad
                                                val leftMoodClip = when (react) {
                                                    LumiStageReaction.Irritated -> angryLeftClip
                                                    LumiStageReaction.Sad -> sadLeftClip
                                                    else -> null
                                                }
                                                val rightMoodClip = when (react) {
                                                    LumiStageReaction.Irritated -> angryRightClip
                                                    LumiStageReaction.Sad -> sadRightClip
                                                    else -> null
                                                }
                                                drawLumiModularEye(
                                                    eyeId = appearance.eyeId, body = bodyPreset, center = leftEyeC, radius = eyeR,
                                                    eyeClip = leftEyeClip, moodClip = leftMoodClip, lookX = eyeDx, lookY = eyeDy,
                                                    lidProgress = lidProgress, glisten = glisten, beamAlpha = beamAlpha, u = u,
                                                    lidStrokeW = lidStrokeW, scratch = scratchPath, overheadRim = false,
                                                )
                                                drawLumiModularEye(
                                                    eyeId = appearance.eyeId, body = bodyPreset, center = rightEyeC, radius = eyeR,
                                                    eyeClip = rightEyeClip, moodClip = rightMoodClip, lookX = eyeDx, lookY = eyeDy,
                                                    lidProgress = lidProgress, glisten = glisten, beamAlpha = beamAlpha, u = u,
                                                    lidStrokeW = lidStrokeW, scratch = scratchPath, overheadRim = false,
                                                )
                                                if (react == LumiStageReaction.Irritated) {
                                                    drawLine(
                                                        bodyPreset.eyeInk,
                                                        Offset(leftEyeC.x - eyeR - 3f * u, leftEyeC.y - 16f * u),
                                                        Offset(leftEyeC.x + eyeR + 2f * u, leftEyeC.y + 4f * u),
                                                        strokeWidth = lidStrokeW,
                                                        cap = StrokeCap.Round,
                                                    )
                                                    drawLine(
                                                        bodyPreset.eyeInk,
                                                        Offset(rightEyeC.x - eyeR - 2f * u, rightEyeC.y + 4f * u),
                                                        Offset(rightEyeC.x + eyeR + 3f * u, rightEyeC.y - 16f * u),
                                                        strokeWidth = lidStrokeW,
                                                        cap = StrokeCap.Round,
                                                    )
                                                } else if (react == LumiStageReaction.Sad) {
                                                    drawLine(
                                                        bodyPreset.eyeInk,
                                                        Offset(leftEyeC.x - eyeR - 3f * u, leftEyeC.y + 3f * u),
                                                        Offset(leftEyeC.x + eyeR + 2f * u, leftEyeC.y - 15f * u),
                                                        strokeWidth = lidStrokeW,
                                                        cap = StrokeCap.Round,
                                                    )
                                                    drawLine(
                                                        bodyPreset.eyeInk,
                                                        Offset(rightEyeC.x - eyeR - 2f * u, rightEyeC.y - 15f * u),
                                                        Offset(rightEyeC.x + eyeR + 3f * u, rightEyeC.y + 3f * u),
                                                        strokeWidth = lidStrokeW,
                                                        cap = StrokeCap.Round,
                                                    )
                                                }
                                            }
                                        }

                                        if (appearance.hasGlasses) {
                                            art.drawGlasses(drawContext.canvas.nativeCanvas)
                                        }

                                        if (!useArt || !art.simpleSmile) {
                                            when (react) {
                                                LumiStageReaction.Happy -> {
                                                    art.drawSmile(drawContext.canvas.nativeCanvas, true)
                                                }
                                                LumiStageReaction.Irritated -> {
                                                    drawPath(mouthIrritated, color = bodyPreset.mouthInk, style = mouthStroke)
                                                }
                                                LumiStageReaction.Sad -> {
                                                    drawPath(mouthSad, color = bodyPreset.mouthInk, style = mouthStroke)
                                                }
                                                LumiStageReaction.Awe -> {
                                                    art.drawSmile(drawContext.canvas.nativeCanvas, joy > 0.5f)
                                                }
                                            }
                                        }

                                        // Face-attached Sad teardrops starting cleanly BELOW the outer-lower eye corners (never overlapping the eye rim!)
                                        if (propReact == LumiStageReaction.Sad && propAlpha > 0.02f) {
                                            val re = physics.reactionElapsed
                                            drawTeardrop(scratchPath, leftEyeC.x - 16f * u, leftEyeC.y + eyeR + 5f * u, re, 0f, u, VeraTokens.LumiGloomBlue, propAlpha)
                                            drawTeardrop(scratchPath, rightEyeC.x + 16f * u, rightEyeC.y + eyeR + 5f * u, re, 0.55f, u, VeraTokens.LumiGloomBlue, propAlpha)
                                        }
                                    }

                                    // Body-attached 1-minute Japanese-cartoon crown props (shake, lean, tilt & squish WITH Lumi!)
                                    if (propReact != LumiStageReaction.Awe && propAlpha > 0.02f) {
                                        val re = physics.reactionElapsed
                                        when (propReact) {
                                            LumiStageReaction.Happy -> {
                                                // Two crisp high-contrast staggered hearts (coral-rose + luminous warm cream-gold)
                                                drawFloatingHeart(scratchPath, cx - 72f * u, crownY - 16f * u, re, 0f, u, VeraTokens.LumiAngerCoral, propAlpha)
                                                drawFloatingHeart(scratchPath, cx + 68f * u, crownY - 24f * u, re, 0.45f, u, VeraTokens.LumiBeamCore, propAlpha)
                                            }
                                            LumiStageReaction.Irritated -> {
                                                // Pulsing 4-corner anime anger mark cleanly clear of dome outline + unified cloud steam puffs
                                                val pulse = 0.88f + 0.16f * sin(physics.clock * 14f)
                                                drawAngerMark(cx + 106f * u, crownY - 22f * u, 12.5f * u * pulse, angerStrokeW, VeraTokens.LumiAngerCoral.copy(alpha = propAlpha))
                                                drawSteamCloud(scratchPath, cx - 90f * u, crownY - 20f * u, re, 0f, -1f, u, VeraTokens.LumiSteam, propAlpha)
                                                drawSteamCloud(scratchPath, cx + 82f * u, crownY - 38f * u, re, 0.38f, 1f, u, VeraTokens.LumiSteam, propAlpha)
                                            }
                                            LumiStageReaction.Sad -> {
                                                // Classic anime vertical slate-blue ||| gloom lines attached above crown
                                                val drop = ((re % 1.4f) / 1.4f)
                                                val gloomAlpha = (0.76f * sin(drop * PI.toFloat()).coerceAtLeast(0.28f)) * propAlpha
                                                val gx = cx + 96f * u
                                                val gy = crownY - 46f * u + drop * 18f * u
                                                for (i in 0 until 3) {
                                                    val lx = gx + i * 11f * u
                                                    val len = (32f - i * 4f) * u
                                                    drawLine(
                                                        VeraTokens.LumiGloomBlue.copy(alpha = gloomAlpha),
                                                        Offset(lx, gy),
                                                        Offset(lx, gy + len),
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
                        if (!art.halo && peek.alpha > 0f) {
                            translate(cx + p.starX * art.unit, baseY + p.starY * art.unit) {
                                drawCircle(glow, glowR, Offset.Zero, peek.glow)
                                val native = drawContext.canvas.nativeCanvas
                                val save = native.save()
                                native.rotate(p.starAngle)
                                val size = art.unit * LumiPeek.STAR_SCALE
                                native.scale(size, size)
                                spark.draw(native, peek.open, peek.alpha)
                                native.restoreToCount(save)
                            }
                        }
                    }
                },
        )
        }
    }
}

private fun LumiStagePhysics.peekDip(calm: Boolean): Float =
    if (calm || replayDipRemaining <= 0f) 0f else smoothstep(1f - replayDipRemaining / LumiStagePhysics.REPLAY_DIP_S)

internal fun computeStageBeamAlpha(physics: LumiStagePhysics, apertureIntensity: Float, calm: Boolean): Float {
    if (calm) return LumiSpec.CALM_BEAM_FACTOR
    val breathWave = 0.5f - 0.5f * cos(physics.clock * (2.0 * PI / LumiStagePhysics.BREATH_PERIOD_S)).toFloat()
    val breathPulse = 0.90f + 0.10f * breathWave
    val stageGain = (apertureIntensity.coerceIn(0.45f, 1f) * 0.35f + 0.65f)
    return (physics.beamGain * breathPulse * stageGain).coerceIn(0f, 1f)
}

/**
 * Static GPU-cached beam variant layer. Blurs once on API 31+ (never per frame) and uses soft
 * horizontal-feathered gradient cones on API 24-30 so every Android version has zero trapezoid banding.
 * Top region ramps softly from darkroom edge so status/title text always passes WCAG AA contrast.
 */
@Composable
internal fun StageBeamLayer(
    variant: LumiStageReaction,
    frameTick: androidx.compose.runtime.MutableLongState,
    alphaProvider: () -> Float,
    flame: LumiFlamePreset = LumiCatalog.flameOf(LumiCatalog.DEFAULT_FLAME),
) {
    val beamPrimary = if (flame.id == LumiCatalog.DEFAULT_FLAME) VeraTokens.BrandAmber else flame.outer
    val beamSecondary = if (flame.id == LumiCatalog.DEFAULT_FLAME) VeraTokens.BrandCopper else flame.rim
    val beamCoreCol = if (flame.id == LumiCatalog.DEFAULT_FLAME) VeraTokens.LumiBeamCore else flame.core

    Box(
        Modifier
            .fillMaxSize()
            .graphicsLayer {
                @Suppress("UNUSED_EXPRESSION")
                frameTick.longValue
                alpha = alphaProvider().coerceIn(0f, 1f)
            },
    ) {
        key(variant, flame.id) {
        Spacer(
            Modifier
                .fillMaxSize()
                .then(if (Build.VERSION.SDK_INT >= 31) Modifier.blur(26.dp, BlurredEdgeTreatment.Unbounded) else Modifier)
                .drawWithCache {
                    val w = size.width
                    val h = size.height
                    val cx = w * 0.5f
                    val isLandscape = w > h
                    val domeW = minOf(w * 0.74f, h * if (isLandscape) 0.42f else 0.44f, 348.dp.toPx()).coerceAtLeast(148.dp.toPx())
                    val domeH = domeW * if (isLandscape) 0.62f else 0.68f
                    val baseY = h + domeH * 0.02f
                    val crownY = baseY - domeH
                    val beamEndY = crownY + domeH * 0.42f

                    val ambient = when (variant) {
                        LumiStageReaction.Irritated -> Brush.radialGradient(
                            0f to VeraTokens.LumiAngerCoral.copy(alpha = 0.19f),
                            0.50f to VeraTokens.BrandCopper.copy(alpha = 0.09f),
                            1f to Color.Transparent,
                            center = Offset(cx, crownY * 0.68f),
                            radius = maxOf(w * 0.60f, h * 0.44f),
                        )
                        LumiStageReaction.Sad -> Brush.radialGradient(
                            0f to VeraTokens.LumiGloomBlue.copy(alpha = 0.15f),
                            0.54f to VeraTokens.LumiErrorCopper.copy(alpha = 0.05f),
                            1f to Color.Transparent,
                            center = Offset(cx, crownY * 0.68f),
                            radius = maxOf(w * 0.56f, h * 0.42f),
                        )
                        else -> Brush.radialGradient(
                            0f to beamPrimary.copy(alpha = 0.23f),
                            0.48f to beamSecondary.copy(alpha = 0.08f),
                            1f to Color.Transparent,
                            center = Offset(cx, crownY * 0.68f),
                            radius = maxOf(w * 0.60f, h * 0.44f),
                        )
                    }

                    // Keep the upper ~18% gently subdued so title & status text sit over a calm darkroom glow (>= 6:1 contrast).
                    val outerBeam = Path().apply {
                        moveTo(cx - domeW * 0.30f, 0f)
                        lineTo(cx + domeW * 0.30f, 0f)
                        lineTo(cx + domeW * 0.52f, beamEndY)
                        lineTo(cx - domeW * 0.52f, beamEndY)
                        close()
                    }
                    val midBeam = Path().apply {
                        moveTo(cx - domeW * 0.21f, 0f)
                        lineTo(cx + domeW * 0.21f, 0f)
                        lineTo(cx + domeW * 0.40f, beamEndY)
                        lineTo(cx - domeW * 0.40f, beamEndY)
                        close()
                    }
                    val coreBeam = Path().apply {
                        moveTo(cx - domeW * 0.12f, 0f)
                        lineTo(cx + domeW * 0.12f, 0f)
                        lineTo(cx + domeW * 0.26f, beamEndY - domeH * 0.06f)
                        lineTo(cx - domeW * 0.26f, beamEndY - domeH * 0.06f)
                        close()
                    }

                    val useSoftwareSoftFallback = Build.VERSION.SDK_INT < 31
                    val softFallbackGlow = if (useSoftwareSoftFallback) {
                        val c = when (variant) {
                            LumiStageReaction.Irritated -> VeraTokens.BrandCopper
                            LumiStageReaction.Sad -> VeraTokens.LumiErrorAmber
                            else -> beamPrimary
                        }
                        // Elliptical radial glow feathered on all 4 sides (zero flat top/side rectangle edges on API 24-30!)
                        Brush.radialGradient(
                            0f to beamCoreCol.copy(alpha = if (variant == LumiStageReaction.Sad) 0.10f else 0.22f),
                            0.42f to c.copy(alpha = if (variant == LumiStageReaction.Sad) 0.12f else 0.22f),
                            0.78f to c.copy(alpha = 0.06f),
                            1f to Color.Transparent,
                            center = Offset(cx, beamEndY * 0.56f),
                            radius = maxOf(domeW * 0.62f, beamEndY * 0.50f),
                        )
                    } else null

                    val outerGrad = when (variant) {
                        LumiStageReaction.Irritated -> Brush.verticalGradient(
                            0f to VeraTokens.BrandCopper.copy(alpha = 0.05f),
                            0.24f to VeraTokens.BrandCopper.copy(alpha = 0.16f),
                            0.72f to VeraTokens.LumiAngerCoral.copy(alpha = 0.08f),
                            1f to Color.Transparent,
                            startY = 0f, endY = beamEndY,
                        )
                        LumiStageReaction.Sad -> Brush.verticalGradient(
                            0f to VeraTokens.LumiErrorAmber.copy(alpha = 0.04f),
                            0.28f to VeraTokens.LumiErrorAmber.copy(alpha = 0.10f),
                            0.76f to VeraTokens.LumiErrorCopper.copy(alpha = 0.04f),
                            1f to Color.Transparent,
                            startY = 0f, endY = beamEndY,
                        )
                        else -> Brush.verticalGradient(
                            0f to beamPrimary.copy(alpha = 0.06f),
                            0.24f to beamPrimary.copy(alpha = 0.15f),
                            0.74f to beamSecondary.copy(alpha = 0.07f),
                            1f to Color.Transparent,
                            startY = 0f, endY = beamEndY,
                        )
                    }
                    val midGrad = when (variant) {
                        LumiStageReaction.Irritated -> Brush.verticalGradient(
                            0f to VeraTokens.LumiBeamCore.copy(alpha = 0.07f),
                            0.28f to VeraTokens.BrandCopper.copy(alpha = 0.24f),
                            0.78f to VeraTokens.LumiAngerCoral.copy(alpha = 0.09f),
                            1f to Color.Transparent,
                            startY = 0f, endY = beamEndY,
                        )
                        LumiStageReaction.Sad -> Brush.verticalGradient(
                            0f to VeraTokens.LumiBeamCore.copy(alpha = 0.05f),
                            0.30f to VeraTokens.LumiErrorAmber.copy(alpha = 0.14f),
                            0.78f to VeraTokens.LumiErrorCopper.copy(alpha = 0.04f),
                            1f to Color.Transparent,
                            startY = 0f, endY = beamEndY,
                        )
                        else -> Brush.verticalGradient(
                            0f to beamCoreCol.copy(alpha = 0.08f),
                            0.28f to beamPrimary.copy(alpha = 0.24f),
                            0.78f to beamSecondary.copy(alpha = 0.08f),
                            1f to Color.Transparent,
                            startY = 0f, endY = beamEndY,
                        )
                    }
                    val coreGrad = Brush.verticalGradient(
                        0f to beamCoreCol.copy(alpha = if (variant == LumiStageReaction.Sad) 0.04f else 0.08f),
                        0.32f to beamCoreCol.copy(alpha = if (variant == LumiStageReaction.Sad) 0.12f else 0.26f),
                        0.62f to beamPrimary.copy(alpha = if (variant == LumiStageReaction.Sad) 0.05f else 0.13f),
                        0.92f to Color.Transparent,
                        startY = 0f, endY = beamEndY,
                    )

                    onDrawBehind {
                        drawRect(brush = ambient)
                        if (softFallbackGlow != null) {
                            drawOval(
                                brush = softFallbackGlow,
                                topLeft = Offset(cx - domeW * 0.62f, beamEndY * 0.06f),
                                size = Size(domeW * 1.24f, beamEndY * 0.94f),
                            )
                        } else {
                            drawPath(outerBeam, brush = outerGrad)
                            drawPath(midBeam, brush = midGrad)
                            drawPath(coreBeam, brush = coreGrad)
                        }
                    }
                },
        )
        }
    }
}

internal fun DrawScope.drawStageStar(scratch: Path, center: Offset, radius: Float, color: Color, rotDeg: Float) {
    val inner = radius * 0.22f
    scratch.rewind()
    scratch.moveTo(center.x, center.y - radius)
    scratch.quadraticTo(center.x + inner * 0.3f, center.y - inner * 0.3f, center.x + radius, center.y)
    scratch.quadraticTo(center.x + inner * 0.3f, center.y + inner * 0.3f, center.x, center.y + radius)
    scratch.quadraticTo(center.x - inner * 0.3f, center.y + inner * 0.3f, center.x - radius, center.y)
    scratch.quadraticTo(center.x - inner * 0.3f, center.y - inner * 0.3f, center.x, center.y - radius)
    scratch.close()
    rotate(rotDeg, pivot = center) { drawPath(scratch, color = color) }
}

internal fun DrawScope.drawFloatingHeart(
    scratch: Path,
    baseX: Float,
    baseY: Float,
    elapsed: Float,
    delay: Float,
    u: Float,
    color: Color,
    masterAlpha: Float,
) {
    val t = elapsed - delay
    if (t < 0f) return
    val cyc = (t % 1.35f) / 1.35f
    val alpha = (sin(cyc * PI.toFloat()) * 0.94f * masterAlpha).coerceIn(0f, 1f)
    val s = (11.5f * u) * (0.76f + 0.34f * sin(cyc * PI.toFloat()))
    val x = baseX + sin(cyc * PI.toFloat() * 2f) * 8f * u
    val y = baseY - cyc * 46f * u
    scratch.rewind()
    scratch.moveTo(x, y + s * 0.65f)
    scratch.cubicTo(x - s * 1.1f, y - s * 0.1f, x - s * 0.85f, y - s * 1.05f, x, y - s * 0.35f)
    scratch.cubicTo(x + s * 0.85f, y - s * 1.05f, x + s * 1.1f, y - s * 0.1f, x, y + s * 0.65f)
    scratch.close()
    drawPath(scratch, color = color.copy(alpha = alpha))
}

internal fun DrawScope.drawAngerMark(cx: Float, cy: Float, r: Float, strokeW: Float, color: Color) {
    val g = r * 0.38f
    drawLine(color, Offset(cx - r, cy - g), Offset(cx - g, cy - g), strokeWidth = strokeW, cap = StrokeCap.Round)
    drawLine(color, Offset(cx - g, cy - g), Offset(cx - g, cy - r), strokeWidth = strokeW, cap = StrokeCap.Round)

    drawLine(color, Offset(cx + g, cy - r), Offset(cx + g, cy - g), strokeWidth = strokeW, cap = StrokeCap.Round)
    drawLine(color, Offset(cx + g, cy - g), Offset(cx + r, cy - g), strokeWidth = strokeW, cap = StrokeCap.Round)

    drawLine(color, Offset(cx - r, cy + g), Offset(cx - g, cy + g), strokeWidth = strokeW, cap = StrokeCap.Round)
    drawLine(color, Offset(cx - g, cy + g), Offset(cx - g, cy + r), strokeWidth = strokeW, cap = StrokeCap.Round)

    drawLine(color, Offset(cx + g, cy + r), Offset(cx + g, cy + g), strokeWidth = strokeW, cap = StrokeCap.Round)
    drawLine(color, Offset(cx + g, cy + g), Offset(cx + r, cy + g), strokeWidth = strokeW, cap = StrokeCap.Round)
}

/** Single unified 3-lobed cartoon steam cloud contour filled once (zero translucent overlap seams). */
internal fun DrawScope.drawSteamCloud(
    scratch: Path,
    baseX: Float,
    baseY: Float,
    elapsed: Float,
    delay: Float,
    driftDir: Float,
    u: Float,
    color: Color,
    masterAlpha: Float,
) {
    val t = elapsed - delay
    if (t < 0f) return
    val cyc = (t % 1.05f) / 1.05f
    val alpha = (sin(cyc * PI.toFloat()) * 0.78f * masterAlpha).coerceIn(0f, 1f)
    val x = baseX + driftDir * cyc * 11f * u
    val y = baseY - cyc * 40f * u
    val s = (9.5f + cyc * 6.5f) * u
    scratch.rewind()
    // Seamless scalloped cloud outline (bottom flat-ish cushion -> left puff -> crown puff -> right puff -> close)
    scratch.moveTo(x - s * 1.15f, y + s * 0.55f)
    scratch.cubicTo(x - s * 1.65f, y + s * 0.55f, x - s * 1.65f, y - s * 0.35f, x - s * 0.88f, y - s * 0.42f)
    scratch.cubicTo(x - s * 0.75f, y - s * 1.25f, x + s * 0.75f, y - s * 1.25f, x + s * 0.88f, y - s * 0.42f)
    scratch.cubicTo(x + s * 1.65f, y - s * 0.35f, x + s * 1.65f, y + s * 0.55f, x + s * 1.15f, y + s * 0.55f)
    scratch.close()
    drawPath(scratch, color = color.copy(alpha = alpha))
}

internal fun DrawScope.drawTeardrop(
    scratch: Path,
    baseX: Float,
    baseY: Float,
    elapsed: Float,
    delay: Float,
    u: Float,
    color: Color,
    masterAlpha: Float,
) {
    val t = elapsed - delay
    if (t < 0f) return
    val cyc = (t % 1.25f) / 1.25f
    val alpha = (sin(cyc * PI.toFloat()) * 0.90f * masterAlpha).coerceIn(0f, 1f)
    val x = baseX
    val y = baseY + cyc * 24f * u
    val r = 5.8f * u
    scratch.rewind()
    scratch.moveTo(x, y - r * 1.4f)
    scratch.cubicTo(x + r, y - r * 0.1f, x + r, y + r, x, y + r)
    scratch.cubicTo(x - r, y + r, x - r, y - r * 0.1f, x, y - r * 1.4f)
    scratch.close()
    drawPath(scratch, color = color.copy(alpha = alpha))
}
