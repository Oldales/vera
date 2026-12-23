package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sign
import kotlin.math.sqrt

/*
 * What Lumi does on the loading screens besides its entrance and its moods: the star has weight, a still finger pets,
 * and a long wait makes Lumi sleepy. LumiStagePhysics owns one of each, so all of it survives the handover from the
 * start screen to the player. Rules in LumiTouchSpec.lean. Lengths are artwork units (the body is 136 wide).
 */

private fun ease(t: Float, a: Float, b: Float) = smoothstep((t - a) / (b - a))
private fun pulse(t: Float, a: Float, b: Float, c: Float, d: Float) = ease(t, a, b) * (1f - ease(t, c, d))

/** What the stage should pass on as a vibration, with the next frame. */
internal enum class LumiBuzz { None, Press, Tick, Hold }

/** The star on its tuft. It leans when the tuft moves, and a tap throws it up for one full turn. */
internal class LumiStar {
    /** Degrees the star leans about its lower tip. */
    var swing = 0f
        private set
    /** How far it is off the tuft, and how far to the side. */
    var lift = 0f
        private set
    var side = 0f
        private set
    var spin = 0f
        private set

    private var swingV = 0f
    private var liftV = 0f
    private var turn = 1f
    private var turnLeft = 0f
    private var sideFrom = 0f
    private var sideTo = 0f
    private var air = 0f
    private var flying = false
    private var sinceCatch = FAR
    private var tuftX = Float.NaN
    private var tuftV = 0f
    private var tuftH = 0f

    /** Thrown by a tap and not caught yet. */
    val thrown: Boolean get() = flying

    /** True for the one step in which a throw comes home. */
    var caught = false
        private set

    /** How close to the star's middle a finger counts. A flying star is harder to hit, so it gets more room. */
    val reach: Float get() = if (thrown) FLYING_REACH else REACH

    /** Lumi's mouth falls open while the star is up (0..1). */
    var gasp = 0f
        private set

    /** The guide's Delight once it is caught. */
    var cheer = 0f
        private set

    /** [away] is how far right of the star's middle the finger landed: it turns away from the finger. */
    fun tap(away: Float): Boolean {
        if (lift > TOP) return false
        liftV = liftV.coerceAtLeast(0f) * 0.25f + if (lift > 4f) 330f else 420f
        turn = if (away < 0f) 1f else -1f
        // It lands upright: one full turn, or what is left of this one with at least half a turn to go.
        turnLeft = 360f - (turn * spin).mod(360f)
        if (turnLeft < 180f) turnLeft += 360f
        air = 0f
        flying = true
        sideFrom = side
        sideTo = 7f * turn
        return true
    }

    fun nudge(push: Float = 70f) {
        swingV += push
    }

    /**
     * [x] and [h] are where the finger, the lean and the mood have put the tuft: the entrance is scripted and stays
     * exact. Returns how hard the star just landed (0..1).
     */
    fun step(dt: Float, x: Float, h: Float, seated: Boolean): Float {
        if (tuftX.isNaN()) {
            tuftX = x
            tuftH = h
        }
        caught = false
        val vx = (x - tuftX) / dt
        val vh = (h - tuftH) / dt
        tuftX = x
        tuftH = h
        swingV += -2.5f * (vx - tuftV) - (74f * swing + 2f * 0.17f * 8.6f * swingV) * dt
        tuftV = vx
        swing = (swing + swingV * dt).coerceIn(-30f, 30f)
        sinceCatch = (sinceCatch + dt * 1000f).coerceAtMost(FAR)
        // Thrown again, Lumi stops beaming to watch, but never within one frame.
        cheer = maxOf(if (thrown) 0f else pulse(sinceCatch, 40f, 225f, 560f, 825f), cheer - dt / CHEER_DROP_S)
        val keep = exp(-dt * 16f)
        if (!seated) {
            // The stage moves it now. What a touch left over fades instead of dropping out.
            land()
            lift = if (lift < 0.05f) 0f else lift * keep
            liftV = 0f
            spin *= keep
            side *= keep
            gasp = moveToward(gasp, 0f, dt / GASP_S)
            return 0f
        }
        gasp = moveToward(gasp, if (thrown) (lift / 14f).coerceIn(0f, 1f) else 0f, dt / GASP_S)
        if (thrown) {
            // The tuft moves too, so what is left of the turn is shared out over the time that is left.
            val left = maxOf(dt, (liftV + sqrt(liftV * liftV + 2f * GRAVITY * lift)) / GRAVITY)
            val now = turnLeft * dt / left
            spin += turn * now
            turnLeft -= now
            air += dt
            val p = (air / (air + left - dt)).coerceIn(0f, 1f)
            side = lerpF(sideFrom, 0f, smoothstep(p)) + sideTo * sin(PI.toFloat() * p)
        } else {
            spin *= keep
            side *= keep
        }
        val before = lift
        var landed = 0f
        liftV -= GRAVITY * dt
        lift += (liftV - vh) * dt
        if (lift <= 0f) {
            val impact = vh - liftV
            lift = 0f
            liftV = vh.coerceIn(0f, 170f)
            if (before > 0f && impact > 70f) {
                landed = (impact / 330f).coerceAtMost(1f)
                liftV += impact * 0.24f
            }
            // However softly it comes down, a throw is over once it is back on the tuft.
            if (before > 0f && thrown) {
                land()
                sinceCatch = 0f
                caught = true
            }
        }
        return landed
    }

    private fun land() {
        if (!thrown) return
        flying = false
        spin %= 360f
        if (abs(spin) > 180f) spin -= 360f * sign(spin)
    }

    fun reset() {
        toStart()
        cheer = 0f
        gasp = 0f
    }

    /** For a scene that starts over without its star. The smile it left fades by itself. */
    fun toStart() {
        swing = 0f
        lift = 0f
        side = 0f
        spin = 0f
        swingV = 0f
        liftV = 0f
        flying = false
        sinceCatch = FAR
        tuftX = Float.NaN
        tuftV = 0f
    }

    companion object {
        private const val GRAVITY = 1500f
        private const val FAR = 10_000f
        const val TOP = 78f
        private const val CHEER_DROP_S = 0.12f
        private const val GASP_S = 0.07f
        private const val REACH = 34f
        private const val FLYING_REACH = 48f
    }
}

/** Petting, on Little Lumi's times (LumiMarkMotion.kt), and the guide's Giggle for quick strokes. */
internal class LumiPetting {
    var on = false
        private set
    /** Where the hand is across the body, -1..1, a little behind the finger. */
    var hand = 0f
        private set
    var stroke = 0f
        private set
    /** Eyes shut and content, unless Lumi is laughing. */
    var settled = 0f
        private set
    var giggle = 0f
        private set
    var laugh = 0f
        private set

    private var finger = 0f
    private var held = 0f
    private var since = FAR
    private var rewarded = false
    private var way = 0f
    private var clock = 0f
    private var turned = -FAR
    private var turnedBefore = -FAR
    private var laughing = -1f

    /** Delight once the hand is gone. */
    var cheer = 0f
        private set

    fun start(nx: Float) {
        on = true
        held = 0f
        rewarded = false
        hand = nx
        finger = nx
        way = 0f
        turned = -FAR
        turnedBefore = -FAR
    }

    /** True when this stroke is the one that starts the giggle. */
    fun move(nx: Float): Boolean {
        val d = nx - finger
        if (abs(d) <= 0.05f) return false
        finger = nx
        if (sign(d) == way) return false
        way = sign(d)
        // The third change of direction in 1.3 s tickles.
        val tickles = laughing < 0f && clock - turnedBefore < 1300f
        turnedBefore = turned
        turned = clock
        if (tickles) laughing = 0f
        return tickles
    }

    fun end(reward: Boolean) {
        if (!on) return
        on = false
        since = 0f
        rewarded = reward
    }

    fun step(dt: Float) {
        val ms = dt * 1000f
        clock += ms
        if (on) {
            held += ms
            hand = lerpF(hand, finger, 1f - exp(-dt * 15f))
        } else {
            since = (since + ms).coerceAtMost(FAR)
        }
        // A hand that comes back early lets the smile go gently.
        cheer = maxOf(if (!on && rewarded) pulse(since, 40f, 270f, 450f, 740f) else 0f, cheer - dt / 0.12f)
        stroke = ease(held, 0f, 340f) * (if (on) 1f else 1f - ease(since, 0f, 310f))
        // In over 210 ms, two laughs in 420, out over 245. It goes on for as long as the strokes do.
        if (laughing >= 0f) {
            val before = laughing
            laughing += ms
            // Only as the second laugh ends: once it is fading out, it fades out.
            if (before <= 630f && laughing > 630f && on && clock - turned < 550f) laughing -= 420f
            if (laughing > 875f) laughing = -1f
        }
        giggle = if (laughing < 0f) 0f else ease(laughing, 0f, 210f) * (1f - ease(laughing, 630f, 875f))
        val beat = sin(2f * PI.toFloat() * ((laughing - 210f) / 420f).coerceIn(0f, 1f))
        laugh = giggle * beat * beat
        settled = ease(held, 70f, 380f) * (if (on) 1f else 1f - ease(since, 15f, 270f)) * (1f - giggle)
    }

    fun reset() {
        on = false
        held = 0f
        since = FAR
        rewarded = false
        cheer = 0f
        laughing = -1f
        stroke = 0f
        settled = 0f
        giggle = 0f
        laugh = 0f
        hand = 0f
    }

    private companion object {
        const val FAR = 100_000f
    }
}

/** A long quiet wait: two glances up at the star, a yawn, heavy lids, then a doze. Any touch wakes Lumi. */
internal class LumiNap {
    private var quietMs = 0f
    private var nextGlance = GLANCE
    private var glanced = FAR
    private var woken = FAR

    /** The guide's heavy lids and its yawn (0..1). The jaw comes last. */
    var sleepy = 0f
        private set
    var yawn = 0f
        private set
    var doze = 0f
        private set

    val glancing: Boolean get() = glanced < 1500f
    var look = 0f
        private set
    val asleep: Boolean get() = sleepy > 0.25f || doze > 0.1f
    /** The guide's Startled. */
    val startled: Float get() = pulse(woken, 0f, 105f, 320f, 690f)

    /** A touch. True when it woke Lumi, which is then all that touch does. */
    fun disturb(): Boolean {
        val woke = asleep
        quietMs = 0f
        nextGlance = GLANCE
        glanced = FAR
        if (woke) woken = 0f
        return woke
    }

    /** Lumi looks up at its star now. */
    fun glance() { glanced = 0f }

    /** True when a glance starts: it nudges the star. */
    fun step(dt: Float, quiet: Boolean): Boolean {
        val ms = dt * 1000f
        glanced = (glanced + ms).coerceAtMost(FAR)
        woken = (woken + ms).coerceAtMost(FAR)
        quietMs = if (quiet) quietMs + ms else 0f
        val drowse = ease(quietMs, DOZE - 1700f, DOZE - 1180f)
        // Lids and jaw follow the script on the way in, and never drop out faster than the wake-up.
        val out = ms / 120f
        sleepy = maxOf(pulse(quietMs, YAWN, YAWN + 520f, YAWN + 1500f, YAWN + 1980f), 0.86f * drowse, sleepy - out)
        yawn = maxOf(ease(quietMs, YAWN + 291f, YAWN + 520f) * (1f - ease(quietMs, YAWN + 1500f, YAWN + 1980f)), yawn - out)
        doze = maxOf(ease(quietMs, DOZE, DOZE + 440f), doze - out)
        look = maxOf(pulse(glanced, 0f, 240f, 1100f, 1500f), look - out)
        if (!quiet || quietMs < nextGlance || quietMs > YAWN - 1300f) return false
        glanced = 0f
        nextGlance += 4600f
        return true
    }

    fun reset() {
        disturb()
        woken = FAR
        sleepy = 0f
        yawn = 0f
        doze = 0f
        look = 0f
    }

    companion object {
        const val GLANCE = 3400f
        const val YAWN = 10_500f
        const val DOZE = 15_500f
        private const val FAR = 10_000f
    }
}

/** Lumi ducks out as the video starts: a glad little pop, then down and off the screen, inside the curtain's own fade. */
internal object LumiGoodbye {
    const val MS = 180
    fun joy(ms: Float) = smoothstep(ms / 70f)
    fun pop(ms: Float) = smoothstep(ms / 62f) * (1f - smoothstep((ms - 62f) / 70f))

    /** 0..1 of the way out. It speeds up, as a drop does. */
    fun duck(ms: Float): Float {
        val p = ((ms - 58f) / (MS - 58f)).coerceIn(0f, 1f)
        return p * p
    }
}
