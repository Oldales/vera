package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sqrt

/** Little Lumi uses the model-sheet hop. All event ages are in ms.
 * Sleeping advances only the ambient clock, never a tap that just woke the frame loop. */
internal class LumiMarkPhysics(
    initialMood: LumiMood = LumiMood.Idle,
    private val appearance: LumiAppearance = LumiAppearance.Default,
) {
    private val hat = appearance.accessory
    private val top = 67.5f + appearance.artworkWidth * .5f - 2f
    private fun ease(t: Float, a: Float, b: Float) = smoothstep((t - a) / (b - a))
    private fun pulse(t: Float, a: Float, b: Float, c: Float, d: Float) =
        ease(t, a, b) * (1f - ease(t, c, d))

    private var ambient = 0f
    private var tapAge = 1250f
    private var holdAge = 0f
    private var releaseAge = 900f
    private var hand = 0f
    private var handTarget = 0f
    private var petReward = false
    private var taps = 0
    private var lastTapNs = 0L
    var holding = false
        private set
    var comboTimer = 0f
        private set

    // Preserve the original cheer's spring impulses and damping independently of the body.
    private class Spring(private val stiffness: Float, damping: Float) {
        private val drag = 2f * damping * sqrt(stiffness)
        var x = 0f
        var v = 0f
        fun step(dt: Float) {
            v -= (stiffness * x + drag * v) * dt
            x += v * dt
        }
    }
    private val spin = Spring(155f, .64f)
    private val bounce = Spring(190f, .54f)
    private val pop = Spring(210f, .58f)

    private companion object {
        const val GLANCE_END = 3440f
    }

    val pose = LumiSpiralChoreo.Pose()
    private val hop = LumiSpiralChoreo.Pose()
    var faceX = 0f
    var settled = 0f
    var concern = 0f
    var spark = 0f
    var sparkProgress = 1f
    var eyeSpin = 0f
    private var previousY = 0f
    private var previousRound = 0f
    private var previousDrop = 0f
    private var previousJoy = 0f

    init { sample(initialMood) }

    fun onTap(nowNs: Long = System.nanoTime()) {
        holding = false
        releaseAge = 900f
        taps = if (nowNs - lastTapNs <= 1_400_000_000L) taps + 1 else 1
        lastTapNs = nowNs
        hop()
        if (taps == 3) {
            taps = 0
            comboTimer = 1.25f
            spin.x -= 180f
            bounce.v = -26f
            pop.v = 4.2f
        }
    }

    /** One hop: a tap's, or a hello (TV: a move to another face). */
    fun hop() {
        // A second one can arrive in flight. Ease back into anticipation from that height.
        previousY = pose.bodyDy
        previousRound = pose.round
        previousDrop = pose.drop
        previousJoy = pose.joy
        tapAge = 0f
    }

    fun onHoldStart(nx: Float) {
        holding = true
        holdAge = 0f
        releaseAge = 900f
        hand = nx
        handTarget = nx
    }

    fun onHoldMove(nx: Float) { handTarget = nx }

    fun onHoldEnd(wasPetted: Boolean) {
        holding = false
        releaseAge = 0f
        petReward = wasPetted
    }

    private fun glances(mood: LumiMood) =
        mood != LumiMood.Error && mood != LumiMood.Loading && mood != LumiMood.Party

    private fun period(mood: LumiMood) = when (mood) {
        LumiMood.Loading -> 3200f
        LumiMood.Error -> 3970f
        else -> 4200f
    }

    // Sleep between the scripted glance, blink and one-off Party greeting.
    fun idleWaitS(mood: LumiMood): Float {
        if (holding || releaseAge < 900f || tapAge < 950f || comboTimer > 0f || mood == LumiMood.Loading) return 0f
        if (mood == LumiMood.Party && ambient < 1300f) return 0f
        val period = period(mood)
        val t = ambient % period
        val start = when (mood) {
            LumiMood.Error -> 760f
            LumiMood.Party -> 2400f
            else -> 1720f
        }
        val end = when (mood) {
            LumiMood.Error -> 2770f
            LumiMood.Party -> 2590f
            else -> GLANCE_END
        }
        return when {
            t < start -> (start - t) / 1000f
            t < end -> 0f
            else -> (period - t + start) / 1000f
        }
    }

    fun skipIdle(s: Float) { ambient += s.coerceAtLeast(0f) * 1000f }

    fun step(dtRaw: Float, mood: LumiMood) {
        val dt = dtRaw.coerceIn(.001f, .25f)
        ambient += dt * 1000f
        tapAge += dt * 1000f
        if (holding) {
            holdAge += dt * 1000f
            hand = lerpF(hand, handTarget, 1f - exp(-dt * 15f))
        } else releaseAge += dt * 1000f
        if (comboTimer > 0f) {
            comboTimer = (comboTimer - dt).coerceAtLeast(0f)
            // Come down from the cheer upright: the next glance, which tilts Lumi, waits for the next idle loop.
            if (comboTimer == 0f && glances(mood)) ambient = GLANCE_END
            val h = dt.coerceAtMost(.04f)
            spin.step(h)
            bounce.step(h)
            pop.step(h)
        }
        sample(mood)
    }

    private fun sample(mood: LumiMood) = with(pose) {
        val t = ambient % period(mood)
        val combo = comboTimer > 0f
        val party = mood == LumiMood.Party && ambient < 1300f && tapAge >= 950f && !holding
        val ms = when {
            combo -> (1.25f - comboTimer) * 1000f
            party -> ambient - 380f
            else -> tapAge
        }
        val lift = when {
            combo -> 1f
            party -> .56f
            tapAge < 950f -> .71f
            else -> 0f
        }
        sampleSpiralHop(150f + ms * (if (combo) 1.1f else 1.27f), hop, appearance.bodySize)
        hopMs = hop.hopMs
        hopStrength = lift
        hatMotion = hop.hatMotion * lift
        val blend = ease(if (combo) ms else tapAge, 0f, 115f)
        val stroke = ease(holdAge, 0f, 340f) * (if (holding) 1f else 1f - ease(releaseAge, 0f, 310f))
        settled = ease(holdAge, 70f, 380f) * (if (holding) 1f else 1f - ease(releaseAge, 15f, 270f))
        val release = petReward && releaseAge < 900f
        val press = if (release) sin(releaseAge / 46f) * exp(-releaseAge / 145f) *
            (1f - ease(releaseAge, 580f, 870f)) else 0f
        val giggle = if (combo) {
            val beat = sin(2f * PI.toFloat() * ((ms - 445f) / 470f).coerceIn(0f, 1f))
            pulse(ms, 310f, 454f, 905f, 1180f) * beat * beat
        } else 0f
        val delight = when {
            combo -> pulse(ms, 108f, 240f, 955f, 1190f)
            lift > 0f -> pulse(ms, 108f, 240f, 615f, 875f)
            release -> pulse(releaseAge, 40f, 270f, 450f, 740f)
            else -> 0f
        }
        joy = lerpF(previousJoy, delight, blend) * (1f - settled)
        val quiet = (1f - maxOf(joy, stroke, settled)) * (if (combo) 0f else 1f)
        val empty = mood == LumiMood.Empty
        val curious = glances(mood)
        val glance = if (curious) quiet * pulse(t, 1720f, 2040f, 2800f, 3280f) else 0f
        val turn = if (curious) quiet * pulse(t, 1860f, 2200f, 2880f, GLANCE_END) else 0f
        val look = if (mood == LumiMood.Loading) quiet * (.5f - .5f * cos(2f * PI.toFloat() * t / 3200f)) else 0f
        concern = if (mood == LumiMood.Error) quiet * (.62f + .38f * pulse(t, 760f, 1260f, 2090f, 2770f)) else 0f
        wonder = when {
            empty -> glance * .96f
            mood == LumiMood.Loading -> quiet * pulse(t, 670f, 1140f, 1670f, 2110f)
            else -> 0f
        }
        val blink = quiet * pulse(t, 2400f, 2472f, 2480f, 2590f)
        lids = maxOf(blink, settled, maxOf(joy, hop.lids * .52f * lift))
        leanDeg = 3.4f * hand * stroke + turn * (if (empty) 4.3f else 2.2f) - concern * 2.35f + lift * hop.flick * 1.4f
        sy = 1f + (hop.sy - 1f) * lift - .048f * stroke + .018f * giggle - .016f * look - .006f * concern
        sx = (1f + (hop.sx - 1f) * lift * .88f) * (1f + .025f * stroke - .009f * giggle + .008f * look)
        faceX = glance * (if (empty) 6.2f else 4.9f) + 4.2f * hand * stroke + 1.6f * concern + look * 2.3f
        faceY = hop.faceY * lift - 2.7f * glance + 1.9f * stroke - 3.6f * look + 1.7f * concern - 1.4f * joy - giggle
        gazeX = glance * (.04f / .055f)
        bend = hop.bend * lift * .52f + 1.65f * hand * stroke + press * 1.6f + turn * .8f + look * 1.4f
        wickDy = hop.wickDy * lift * .47f + 2.5f * stroke - 1.6f * press - .9f * look
        flick = hop.flick * .43f * lift
        round = lerpF(previousRound, hop.round * .85f * lift, blend)
        drop = lerpF(previousDrop, hop.drop * .52f * lift, blend)
        puff = 1f + (hop.puff - 1f) * lift + .29f * stroke
        cheeks = maxOf(hop.cheeks * lift, .47f * stroke, .24f * joy)
        bodyDy = lerpF(previousY, -hop.clearance * .38f * lift - drop * sy, blend)

        val flex = if (lift > 0f) pulse(ms, 87f, 240f, 360f, 530f) else 0f
        val tip = (-81f + wickDy - hat.liftAt(sy)) * sy
        if (combo) {
            starAngle = 174f + spin.x
            starSize = .86f * (1f + pop.x * .16f).coerceIn(.84f, 1.32f)
            starX = (13f + bend) * sx - 3.326096f
            // The soft hop goes higher than the old spring body. Fit both points
            // inside the slot even on a retrigger at the top of the flight.
            val gap = (4.2f - 7.5f * bounce.x).coerceAtLeast(1f)
            starSize = minOf(starSize, (top + bodyDy + tip - gap) / 74f)
            starY = tip - gap - 37f * starSize
            eyeSpin = sin(ambient * .012f) * 14f
            sparkProgress = (ms / 580f).coerceIn(0f, 1f)
            spark = 0f
        } else {
            starAngle = -6f + flex * 15f + look * 8f + 3f * press + 3f * hand * stroke
            starSize = .86f * (1f - .18f * flex + .02f * look - .035f * stroke)
            val gap = 4.2f + 2.6f * flex + 4.8f * look + 1.8f * press
            starSize = minOf(starSize, (top + bodyDy + tip - gap) / 74f)
            val radius = 37f * starSize
            starX = (13f + bend) * sx + radius * sin(starAngle * PI.toFloat() / 180f) * .7f - 1f + flex * 1.5f
            starY = tip - radius - gap
            val age = if (release) releaseAge - 50f else ms - 284f
            sparkProgress = (age / 420f).coerceIn(0f, 1f)
            spark = pulse(age, 0f, 110f, 190f, 420f) * (if (party) 7f else 5.6f)
        }
    }
}
