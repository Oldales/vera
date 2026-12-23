package com.notdxbi.dxbi.tv.phone.ui.shared

import android.os.Build
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tanh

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
        private const val PUSH_ROT = 11
        private const val PUSH_X = 12
        private const val CHANNELS = 13

        const val INTRO_DURATION_S = LumiPeek.SETTLED_S
        const val FLARE_T_F25 = 1.05f
        const val FLARE_FPS = 18f
        fun flareFrameToSec(frame: Float): Float = FLARE_T_F25 + (frame - 25f) / FLARE_FPS
        const val FLARE_INTRO_DURATION_S = 4.73f // End of the first settled blink
        const val FLARE_POKE_MIN_S = LumiFlarePose.LAND + 0.20f // Delight fully open
        const val PEEK_POKE_MIN_S = 0.74f // Off the ground, past the top of its jump
        const val REACTION_CALM_S = 4.2f

        /** A finger held still this long pets, instead of poking when it lifts. */
        const val PET_HOLD_S = 0.40f
        const val REPLAY_DIP_S = 0.18f
        const val BREATH_PERIOD_S = 3.6f

        /** Lumi's own breath: in, out for longer, then a short rest. Slower under a hand. */
        private const val AIR_S = 3.8f
        private const val AIR_PETTED_S = 5.4f

        /** The smile is over, and Lumi looks up at the star it caught. */
        private const val FLARE_LOOK_S = 3.95f
        private const val PEEK_LOOK_S = 1.95f

        private const val TOUCH_EASE_S = 0.24f

        // The guide's blink: quick down, a short hold, a slower lift.
        private const val BLINK_SHUT_S = 0.060f
        private const val BLINK_LIFT_S = 0.084f
        private const val BLINK_END_S = 0.190f

        // The eyes jump, the face follows, the body turns last.
        private const val EYE_K = 460f
        private const val EYE_ZETA = 0.86f
        private const val FACE_K = 65f
        private const val FACE_ZETA = 0.86f
        private const val BODY_K = 28f
        private const val BODY_ZETA = 0.90f
        // Soft: a press rings once or twice before it settles.
        private const val POKE_K = 220f
        private const val POKE_ZETA = 0.40f
        private const val PUSH_K = 190f
        private const val PUSH_ROT_ZETA = 0.42f
        private const val PUSH_X_ZETA = 0.50f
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

    internal val star = LumiStar()

    /** How much the star belongs to Lumi (1) and not to the air. The stages stop writing it as the screen leaves. */
    internal var starStays = 1f
    internal val petting = LumiPetting()
    internal val nap = LumiNap()
    internal val tuft = LumiTuft()
    private val eyes = LumiEyes()
    private var looked = false
    private var breath = 0f

    /** Off where Lumi is being dressed: nobody picks eyes for a sleeping Lumi. */
    internal var naps = true

    // One finger on the body: where it landed (-1..1 across), how far it has pulled, in artwork units.
    private var pressed = false
    private var pressAge = 0f
    private var pressX = 0f
    private var pulled = false
    private var pullX = 0f
    private var pullY = 0f
    private var woke = false
    private var early = false
    private var buzz = LumiBuzz.None

    private val pokeMinS: Float get() = if (flareMode) FLARE_POKE_MIN_S else PEEK_POKE_MIN_S

    /** The star rests on the tuft and may be moved by it. */
    private val starSeated: Boolean get() = when {
        spiralMode -> !LumiSpiralChoreo.starAway(introElapsed)
        flareMode -> introElapsed > LumiFlarePose.LAND + LumiFlarePose.HOP_END
        else -> introElapsed > INTRO_DURATION_S
    }

    /** The star is on the tuft, or was thrown from it: a tap there is meant for the star, and never starts the scene over. */
    internal val starThere: Boolean get() = when {
        spiralMode -> !LumiSpiralChoreo.starAway(introElapsed)
        flareMode -> introElapsed >= LumiFlarePose.LAND
        else -> introElapsed >= LumiPeek.CAUGHT_S
    }

    /** In the Spiral, not while the star is on its loop. */
    internal val mayReplay: Boolean get() = !(spiralMode && LumiSpiralChoreo.starAway(introElapsed))

    /** A tap on the star throws it. In the Spiral it must be home again before the star's own loop (LumiTouchSpec). */
    internal val starReady: Boolean get() = replayDipRemaining <= 0f && when {
        spiralMode -> LumiSpiralChoreo.starTappable(introElapsed)
        flareMode -> introElapsed >= LumiFlarePose.LAND + LumiFlarePose.HOP_END + 0.05f
        else -> introElapsed > INTRO_DURATION_S
    }

    // What the finger, the star and the nap add to the drawn pose. All of it is still at rest.
    private val nod: Float get() = nap.doze * (0.5f - 0.5f * cos(clock * 2f * PI.toFloat() / 4.6f))
    internal val playSX: Float get() = (1f + pokeSX) *
        (1f + 0.025f * petting.stroke + 0.011f * nap.sleepy + 0.020f * nod - 0.015f * nap.startled - 0.010f * petting.laugh)
    internal val playSY: Float get() = (1f + pokeSY) *
        (1f - 0.048f * petting.stroke - 0.022f * nap.sleepy - 0.030f * nod + 0.030f * nap.startled + 0.022f * petting.laugh +
            0.012f * nap.look)
    internal val playLean: Float get() = pos[PUSH_ROT] + 3.4f * petting.hand * petting.stroke + 3.2f * nap.sleepy + 1.6f * nod
    internal val playX: Float get() = pos[PUSH_X]
    internal val playFaceX: Float get() = 4.2f * petting.hand * petting.stroke
    internal val playFaceY: Float get() = 1.9f * petting.stroke + 2.5f * nap.sleepy - 2.5f * nap.startled -
        petting.giggle - petting.laugh
    internal val playWick: Float get() = 2.5f * petting.stroke

    /**
     * Where the eyes sit inside the face, in artwork units: ahead of it on the way, then a little further out.
     * [live] is how far Lumi's own movement has taken over from an entrance whose eyes are [lead] ahead.
     */
    internal fun eyeDx(live: Float, lead: Float = 0f): Float =
        LumiEyes.limitX((7.5f * (eyeX - faceX) + 1.2f * eyeX + eyes.dartX) * live + lead * (1f - live))
    internal fun eyeDy(live: Float, lead: Float = 0f): Float =
        LumiEyes.limitY((6f * (eyeY - faceY) + 0.9f * (eyeY + 0.7f) + eyes.dartY) * live + lead * (1f - live))

    /** 0 full of air, 1 empty, as it was [late] seconds ago. Deeper under a hand. */
    internal fun empty(late: Float = 0f): Float {
        val q = (breath - late / AIR_S).mod(1f)
        val full = if (q < 0.40f) smoothstep(q / 0.40f) else 1f - smoothstep((q - 0.40f) / 0.52f)
        return (1f - full)
    }
    internal val depth: Float get() = 1f + 0.35f * petting.stroke
    /** How far the breath has the face down (or up), a moment after the chest. */
    internal val airOfFace: Float get() = (empty(0.20f) - 0.5f) * depth

    // Smooth cross-fade weights (0..1) for GPU beam layers & cheek tints (zero hard cuts!)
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
    var reactionRemain: Float = 0f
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

    /** 0..1: a finger or a mood brings Lumi's own movement in before the entrance is over, eased so nothing jumps. */
    private var touched = 0f

    /** How far Lumi's own movement has taken over from an entrance that hands over at [scripted] (0..1). */
    internal fun live(scripted: Float): Float = maxOf(scripted, smoothstep(touched))

    /** The guide's Happy, Irritated and Sad faces, eased in and out. */
    internal val mood = LumiMoodFace()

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
    /** Where Lumi looks by itself, side to side. */
    internal var saccadeX = 0f
        private set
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
        reactionRemain = 0f
        touched = 0f
        pressed = false
        buzz = LumiBuzz.None
        star.reset()
        petting.reset()
        nap.reset()
        tuft.reset()
        eyes.reset()
        looked = false
        mood.set(LumiStageReaction.Awe)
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
        if (!mayReplay) return
        replayDipRemaining = REPLAY_DIP_S
        reaction = LumiStageReaction.Awe
        reactionRemain = 0f
        shakeTimer = 0f
    }

    private fun kick(sx: Float, sy: Float) {
        vel[POKE_SX] += sx
        vel[POKE_SY] += sy
    }

    /** The vibration this frame asks for, once. */
    internal fun takeBuzz(): LumiBuzz = buzz.also { buzz = LumiBuzz.None }

    /** A finger lands on the body, [nx] of the way across (-1..1): Lumi gives under it at once. */
    internal fun pressBody(nx: Float) {
        woke = wake()
        if (replayDipRemaining > 0f) return
        pressed = true
        pressAge = 0f
        pressX = nx
        pulled = false
        pullX = 0f
        pullY = 0f
        // Lightly during the entrance, which stays in charge, and brings nothing else however late the finger lifts.
        early = introElapsed < pokeMinS
        if (early) kick(0.8f, -1.1f) else kick(1.3f, -1.7f)
        buzz = LumiBuzz.Press
    }

    /** The finger is now [nx] across the body, and has gone [dx], [dy] units since it landed. */
    internal fun dragBody(nx: Float, dx: Float, dy: Float, moved: Boolean) {
        // A touch from the entrance only squashes, and one that woke Lumi only wakes it.
        if (!pressed || early || woke) return
        if (moved) pulled = true
        pullX = dx
        pullY = dy
        if (petting.on) {
            if (petting.move(nx)) buzz = LumiBuzz.Tick
        } else {
            pressX = nx
        }
    }

    /**
     * One touch has one outcome (LumiTouchSpec). [lifted] is false when the finger was taken away, or the screen changed
     * hands under it. [heldMs] is the finger's own clock: a hold that a slow frame kept from petting is still no poke.
     */
    internal fun releaseBody(lifted: Boolean, heldMs: Long = 0L) {
        if (!pressed) return
        pressed = false
        if (petting.on) {
            petting.end(reward = lifted)
            if (lifted) kick(0f, 0.7f)
        } else if (lifted && !pulled && !woke && !early && heldMs < PET_HOLD_S * 1000f) {
            pokeDome()
        } else if (lifted && pulled) {
            buzz = LumiBuzz.Tick
        }
    }

    /** A tap on the star, [away] to the right of its middle. */
    internal fun tapStar(away: Float) {
        if (wake()) return
        if (!starReady) {
            // Too close to the Spiral's own loop to throw it: it only sways.
            if (starSeated && replayDipRemaining <= 0f) star.nudge()
            return
        }
        if (!star.tap(away)) return
        kick(0.6f, -0.9f)
        buzz = LumiBuzz.Press
    }

    /** Any touch ends the nap. True when Lumi was asleep. */
    internal fun wake(): Boolean {
        val asleep = nap.disturb()
        if (asleep) kick(-1f, 1.5f)
        return asleep
    }

    /** A poke cycles Happy -> Irritated -> Sad -> Happy. The finger has squashed Lumi already: letting go springs it up. */
    fun pokeDome() {
        // Ignore pokes during the opening peek/anticipation/leap (or flare sequence) or replay dip so Lumi never teleports mid-intro.
        if (replayDipRemaining > 0f || introElapsed < pokeMinS) return
        reaction = when (reaction) {
            LumiStageReaction.Awe -> LumiStageReaction.Happy
            LumiStageReaction.Happy -> LumiStageReaction.Irritated
            LumiStageReaction.Irritated -> LumiStageReaction.Sad
            LumiStageReaction.Sad -> LumiStageReaction.Happy
        }
        reactionRemain = REACTION_CALM_S
        when (reaction) {
            LumiStageReaction.Happy -> {
                kick(-0.9f, 1.2f)
                vel[FACE_LAG_Y] = 1.9f
                shakeTimer = 0f
            }
            LumiStageReaction.Irritated -> {
                kick(-0.9f, 1.2f)
                vel[FACE_LAG_Y] = 1.4f
                shakeTimer = 0.42f
            }
            LumiStageReaction.Sad -> {
                kick(-0.35f, 0.4f)
                vel[FACE_LAG_Y] = 2.2f
                shakeTimer = 0.24f
            }
            LumiStageReaction.Awe -> Unit
        }
    }

    /** Helper for tests & dev gallery previews to jump directly into a settled reaction state. */
    internal fun setPreviewState(target: LumiStageReaction) {
        introElapsed = when {
            flareMode -> FLARE_INTRO_DURATION_S + 1.0f
            spiralMode -> LumiSpiralChoreo.REST_S
            else -> INTRO_DURATION_S + 1.0f
        }
        replayDipRemaining = 0f
        reaction = target
        reactionRemain = if (target == LumiStageReaction.Awe) 0f else REACTION_CALM_S
        touched = if (target == LumiStageReaction.Awe) 0f else 1f
        mood.set(target)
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
                looked = false
                // The springs settle by themselves. In the Spiral the star is in plain sight on the tuft, so it does too.
                if (!spiralMode) star.toStart()
            }
        } else {
            introElapsed = if (spiralMode && petting.on) LumiSpiralChoreo.waitHome(introElapsed, dt) else introElapsed + dt
        }

        if (reaction != LumiStageReaction.Awe) {
            reactionRemain -= dt
            if (reactionRemain <= 0f) {
                reaction = LumiStageReaction.Awe
                reactionRemain = 0f
            }
        }

        if (pressed) {
            pressAge += dt
            if (!petting.on && !pulled && !woke && !early && pressAge >= PET_HOLD_S && replayDipRemaining <= 0f) {
                petting.start(pressX)
                buzz = LumiBuzz.Hold
                // A gentle hand calms a cross or a sad Lumi.
                reaction = LumiStageReaction.Awe
                reactionRemain = 0f
                shakeTimer = 0f
            }
        }
        petting.step(dt)
        breath = (breath + dt / lerpF(AIR_S, AIR_PETTED_S, petting.stroke)).mod(1f)
        if (eyes.step(dt)) eyes.aim(nextRand(), nextRand(), nextRand())

        mood.step(reaction, dt)
        val busy = pointerActive || reaction != LumiStageReaction.Awe || petting.on || star.thrown
        touched = moveToward(touched, if (busy) 1f else 0f, dt / TOUCH_EASE_S)

        // Smoothly cross-fade GPU beam color weights over ~240ms (zero hard color cuts!)
        val wRate = dt / 0.24f
        normalBeamW = moveToward(normalBeamW, if (reaction == LumiStageReaction.Awe || reaction == LumiStageReaction.Happy) 1f else 0f, wRate)
        irritatedBeamW = moveToward(irritatedBeamW, if (reaction == LumiStageReaction.Irritated) 1f else 0f, wRate)
        sadBeamW = moveToward(sadBeamW, if (reaction == LumiStageReaction.Sad) 1f else 0f, wRate)
        // Continuous integrated ember drift (falls downward in Awe/Happy/Sad, smoothly decelerates & rises on Irritated)
        emberDriftPhase += dt * (1f - 1.75f * irritatedBeamW)

        if (shakeTimer > 0f) shakeTimer = (shakeTimer - dt).coerceAtLeast(0f)

        // Autonomous saccades when no finger is tracking
        var bigLook = false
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
                    val was = saccadeX
                    saccadeX = randRange(-0.48f, 0.48f)
                    bigLook = reaction == LumiStageReaction.Awe && abs(saccadeX - was) > 0.5f
                    saccadeY = if (flareMode) randRange(-0.96f, -0.64f) else randRange(-0.82f, -0.34f)
                }
            }
        }

        val tx: Float
        val ty: Float
        val trackWindow = if (flareMode) 3.84f else 0.50f
        if (star.thrown && reaction != LumiStageReaction.Sad) {
            // Eyes on the star until it lands.
            tx = 0.12f + star.side * 0.03f
            ty = -1.25f
        } else if (pointerActive && reaction != LumiStageReaction.Sad) {
            tx = pointerX.coerceIn(-1f, 1f)
            ty = pointerY.coerceIn(-1f, 0.68f)
        } else if (!spiralMode && replayDipRemaining <= 0f && introElapsed < trackWindow) {
            // Track the descending golden orb (and star landing in flareMode)
            tx = 0f
            ty = sparkTrackEyeY(introElapsed)
        } else if (nap.glancing && reaction == LumiStageReaction.Awe) {
            tx = 0.16f
            ty = -1.25f
        } else if (nap.doze > 0.05f || nap.sleepy > 0.3f) {
            tx = -0.1f
            ty = -0.15f
        } else {
            tx = saccadeX
            ty = saccadeY
            // A big look across comes with a blink. The entrance keeps its own.
            if (bigLook && blinkPhase < 0f && introElapsed > (if (flareMode) FLARE_INTRO_DURATION_S else INTRO_DURATION_S)) {
                blinkPhase = 0f
            }
        }

        // The eyes are quick: on a slow frame they take smaller steps, or they would shake.
        val eyeSteps = 1 + (dt / 0.018f).toInt()
        repeat(eyeSteps) {
            stepChannel(EYE_X, tx, EYE_K, EYE_ZETA, dt / eyeSteps)
            stepChannel(EYE_Y, ty, EYE_K, EYE_ZETA, dt / eyeSteps)
        }
        stepChannel(FACE_X, tx, FACE_K, FACE_ZETA, dt)
        stepChannel(FACE_Y, ty, FACE_K, FACE_ZETA, dt)
        stepChannel(LEAN_X, tx, BODY_K, BODY_ZETA, dt)
        stepChannel(LEAN_ROT, tx, BODY_K, BODY_ZETA, dt)

        // Mochi squash/stretch springs
        val moodSX = when (reaction) {
            LumiStageReaction.Sad -> 0.055f
            LumiStageReaction.Irritated -> 0.006f
            else -> 0f
        }
        val moodSY = when (reaction) {
            LumiStageReaction.Sad -> -0.065f
            LumiStageReaction.Irritated -> -0.012f
            else -> 0f
        }
        var pushSX = 0f
        var pushSY = 0f
        var pushRot = 0f
        var pushX = 0f
        if (pressed && !petting.on) {
            val light = if (early) 0.6f else 1f
            if (pulled) {
                // Held and pulled, Lumi stretches after the finger like dough, less and less the further it goes.
                val pull = tanh(-pullY / 70f)
                val turn = tanh(pullX / 70f)
                pushSY = (if (pull > 0f) 0.17f else 0.13f) * pull
                pushSX = -(if (pull > 0f) 0.09f else 0.12f) * pull
                pushRot = 7f * turn
                pushX = 5f * turn
            } else {
                val give = light * if (reaction == LumiStageReaction.Sad) 0.6f else 1f
                pushSY = -0.115f * give
                pushSX = 0.082f * give
                pushRot = -7f * pressX * light
                pushX = -5.5f * pressX * light
            }
        }
        stepChannel(POKE_SX, moodSX + pushSX, POKE_K, POKE_ZETA, dt)
        stepChannel(POKE_SY, moodSY + pushSY, POKE_K, POKE_ZETA, dt)
        stepChannel(PUSH_ROT, pushRot, PUSH_K, PUSH_ROT_ZETA, dt)
        stepChannel(PUSH_X, pushX, PUSH_K, PUSH_X_ZETA, dt)

        // 4-frame lagged face follow-through relative to intro vertical body motion
        val targetLag = if (replayDipRemaining > 0f) 0f else introFaceLagTarget(introElapsed)
        stepChannel(FACE_LAG_Y, targetLag, LAG_K, LAG_ZETA, dt)

        // Critically damped mood & waiting tilt spring (eliminates 1-frame rotation jump on Sad -> Awe / replay / 6s wait sway!)
        val targetTiltDeg = when {
            replayDipRemaining > 0f -> 0f
            reaction == LumiStageReaction.Happy -> sin(clock * 5.2f) * 2.2f
            reaction == LumiStageReaction.Sad -> -2.0f
            reaction == LumiStageReaction.Awe && introElapsed > 6.0f -> sin((introElapsed - 6.0f) * 0.85f) * 2.4f *
                (1f - nap.doze) * (1f - petting.settled)
            else -> 0f
        }
        stepChannel(MOOD_TILT, targetTiltDeg, TILT_K, TILT_ZETA, dt)

        // The Spiral never falls quiet: its star loops for as long as the wait lasts.
        val quiet = naps && !spiralMode && introElapsed > (if (flareMode) 4.2f else 2.2f) && !pointerActive && !pressed &&
            !star.thrown && !petting.on && reaction == LumiStageReaction.Awe && replayDipRemaining <= 0f
        if (nap.step(dt, quiet)) star.nudge()
        // The smile over, Lumi looks up at the star it just caught.
        val lookAt = if (flareMode) FLARE_LOOK_S else PEEK_LOOK_S
        if (naps && !spiralMode && !looked && introElapsed >= lookAt && replayDipRemaining <= 0f) {
            looked = true
            if (introElapsed < lookAt + 1f && !pointerActive && !pressed && reaction == LumiStageReaction.Awe) {
                nap.glance()
                star.nudge(40f)
            }
        }

        // Where the finger, the lean and the mood have put the tuft. The star follows, and lands with weight.
        val lean = (leanRot * 2.8f + playLean + moodTiltDeg) * (PI.toFloat() / 180f)
        val landed = star.step(dt, leanX * 5.1f + playX + 81f * sin(lean), 81f * playSY, starSeated)
        if (landed > 0f) kick(1.1f * landed, -1.5f * landed)
        if (star.caught) buzz = LumiBuzz.Tick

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

        // Natural single & double eyelid blinks (paused during anticipation squash). None starts in Happy, whose eyes
        // are shut already, but one under way finishes under the arcs instead of popping open.
        if ((flareMode && introElapsed < FLARE_INTRO_DURATION_S) ||
            (replayDipRemaining <= 0f && introElapsed in 0.26f..0.50f)
        ) {
            blinkClose = 0f
            blinkPhase = -1f
        } else if (blinkPhase >= 0f) {
            blinkPhase += dt
            blinkClose = when {
                blinkPhase < BLINK_END_S -> smoothstep(blinkPhase / BLINK_SHUT_S) *
                    (1f - smoothstep((blinkPhase - BLINK_LIFT_S) / (BLINK_END_S - BLINK_LIFT_S)))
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
            blinkClose = 0f
            if (reaction != LumiStageReaction.Happy) {
                blinkTimer -= dt
                if (blinkTimer <= 0f) {
                    blinkPhase = 0f
                    doubleBlinkPending = nextRand() < 0.18f
                }
            }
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
    exit: LumiExit = LumiStays,
) {
    val frameTick = remember { mutableLongStateOf(0L) }
    val hit = remember { LumiHit() }

    LumiStageFrames(physics, calm, frameTick)
    val touchMod = if (calm) Modifier else Modifier.lumiTouch(physics, hit, consumeDrag)

    Box(modifier.fillMaxSize().clearAndSetSemantics {}.then(touchMod)) {
        val beam = {
            val elapsed = if (calm) LumiPeek.SETTLED_S else physics.introElapsed
            val intensity = 0.65f + 0.35f * apertureIntensity.coerceIn(0.45f, 1f)
            lerpF(LumiPeek.beam(elapsed), 0.04f, physics.peekDip(calm)) * intensity * curtainFade(exit.now())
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

        // Layer B: Isolated GPU layer for sharp character rig and spark
        // (graphicsLayer() prevents 120Hz redraws from re-recording the parent's title/status/Back button!)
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

                    // Responsive plush dome scale lifted cleanly above bottom gesture bar in portrait & compact in landscape
                    val domeW = minOf(w * 0.74f, h * if (isLandscape) 0.42f else 0.44f, 348.dp.toPx()).coerceAtLeast(148.dp.toPx()).coerceAtMost(h * 0.56f)
                        .coerceAtMost(w * 130f / appearance.artworkWidth)
                    val art = LumiStageArt(appearance, domeW, cx, h, density)
                    val domeH = art.bodyHeight
                    val baseY = art.baseY
                    val u = domeW / 320f // canonical local design unit (320 = dome width)

                    hit.x = cx
                    hit.top = baseY - domeH
                    hit.rx = domeW * 0.5f
                    hit.ry = domeH
                    hit.unit = art.unit
                    hit.replayTop = h * if (isLandscape) 0.34f else 0.25f
                    hit.replayReach = w * 0.36f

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
                        val free = if (calm || physics.freezePreview) 0f else physics.live(smoothstep((t - 1.575f) / 0.245f))
                        val shake = sin(physics.clock * 58f) * 6.5f * (physics.shakeTimer / 0.42f).coerceIn(0f, 1f)
                        val leaving = exit.now() * LumiGoodbye.MS
                        val pop = LumiGoodbye.pop(leaving)
                        val air = if (calm) 0f else physics.empty() * physics.depth * free
                        peek.sample(
                            t * 1000f, physics.peekDip(calm),
                            shift = free * (physics.leanX * 12f + shake) * u / art.unit + physics.playX,
                            tilt = (free * (physics.leanRot * 2.8f + physics.moodTiltDeg)).coerceIn(-8f, 8f) + physics.playLean,
                            extraSX = if (calm) 1f else (1f + 0.014f * air) * physics.playSX * (1f - 0.040f * pop),
                            extraSY = if (calm) 1f else (1f - 0.022f * air) * physics.playSY * (1f + 0.075f * pop),
                            press = physics.playWick, play = physics.star,
                            face = if (calm) 0f else 1.5f * physics.airOfFace * free,
                            tuft = if (calm) null else physics.tuft, clock = physics.clock,
                        )
                        // Down past the bottom edge, star and all.
                        val duck = LumiGoodbye.duck(leaving) * 160f * art.unit
                        val p = peek.pose
                        val totalSX = p.sx
                        val totalSY = p.sy
                        val rotDeg = p.leanDeg
                        val leanXPx = p.bodyDx * art.unit
                        val introOffsetY = p.bodyDy * art.unit + duck

                        // Update live dome hit bounds to match current transformed silhouette
                        hit.x = cx + leanXPx
                        hit.top = baseY - domeH * totalSY + introOffsetY
                        hit.rx = domeW * 0.5f * totalSX
                        hit.ry = domeH * totalSY
                        hit.starX = cx + p.starX * art.unit
                        hit.starY = baseY + p.starY * art.unit
                        hit.starR = if (!calm && physics.starThere) physics.star.reach * art.unit else 0f

                        translate(left = leanXPx, top = introOffsetY) {
                            rotate(degrees = rotDeg, pivot = pivot) {
                                scale(scaleX = totalSX, scaleY = totalSY, pivot = pivot) {

                                    art.drawBodyPose(drawContext.canvas.nativeCanvas, p, calm)
                                    val faceDx = (p.gazeX * 7f + physics.playFaceX) * art.unit + free * physics.faceX * 15f * u
                                    val faceDy = (p.gazeY + p.faceY) * art.unit +
                                        free * (physics.faceY * 10f * (1f - physics.mood.sad.lift) + physics.faceLagY * 14f) * u +
                                        (if (calm) 0f else (physics.mood.drop + physics.playFaceY) * art.unit)

                                    translate(left = faceDx, top = appearance.faceOffsetY(faceDy, art.unit)) {
                                        art.drawStageFace(
                                            drawContext.canvas.nativeCanvas, if (calm) null else physics,
                                            p.cheeks, p.lids, p.joy, p.wonder,
                                            blink = physics.blinkClose * free, gazeX = p.gazeX, bye = LumiGoodbye.joy(leaving),
                                            eyeDx = if (calm) 0f else physics.eyeDx(free, peek.leadX),
                                            eyeDy = if (calm) 0f else physics.eyeDy(free, peek.leadY),
                                        )
                                        if (appearance.hasGlasses) {
                                            art.drawGlasses(drawContext.canvas.nativeCanvas)
                                        }
                                    }

                                }
                            }
                        }
                        // A star still on its way in fades with the screen instead of ducking with Lumi.
                        if (leaving <= 0f) physics.starStays = peek.open
                        val starAlpha = peek.alpha * lerpF(curtainFade(exit.now()), 1f, physics.starStays)
                        if (starAlpha > 0f) {
                            // A star in the air has further to fall, and is home as Lumi goes.
                            val fall = LumiGoodbye.duck(leaving) * physics.star.lift * art.unit
                            translate(cx + p.starX * art.unit, baseY + p.starY * art.unit + duck + fall) {
                                drawCircle(glow, glowR, Offset.Zero, peek.glow * curtainFade(exit.now()))
                                val native = drawContext.canvas.nativeCanvas
                                val save = native.save()
                                native.rotate(p.starAngle)
                                val size = art.unit * LumiPeek.STAR_SCALE
                                native.scale(size, size)
                                spark.draw(native, peek.open, starAlpha)
                                native.restoreToCount(save)
                            }
                        }
                    }
                },
        )
        }
    }
}

internal fun moveToward(current: Float, target: Float, maxDelta: Float): Float = when {
    current < target -> (current + maxDelta).coerceAtMost(target)
    current > target -> (current - maxDelta).coerceAtLeast(target)
    else -> target
}

/** How far the curtain has left, 0..1. Its own type, so that asking every frame makes no object. */
fun interface LumiExit {
    fun now(): Float
}

internal val LumiStays = LumiExit { 0f }

/** The curtain's own fade, for the stage's light: [exit] runs 0..1 while the curtain leaves. */
internal fun curtainFade(exit: Float): Float = if (exit <= 0f) 1f else 1f - VeraMotion.EaseOut.transform(exit.coerceAtMost(1f))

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
