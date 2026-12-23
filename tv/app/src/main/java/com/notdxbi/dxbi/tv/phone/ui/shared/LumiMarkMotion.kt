package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin

/** Little Lumi uses the model-sheet hop. All event ages are in ms.
 * Sleeping advances only the ambient clock, never a tap that just woke the frame loop.
 * [lively]: the phone's looks, tosses and sighs, a body that gives under the finger, and a loose tuft and star
 * (LumiMarkLife.kt). The TV keeps the simple loops. */
internal class LumiMarkPhysics(
    initialMood: LumiMood = LumiMood.Idle,
    private val appearance: LumiAppearance = LumiAppearance.Default,
    private val lively: Boolean = true,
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
    private val spin = LumiSpring(155f, .64f)
    private val bounce = LumiSpring(190f, .54f)
    private val pop = LumiSpring(210f, .58f)

    private val act = LumiMarkAct()
    private val springs = LumiMarkSprings()
    /** Where the finger is on it, -1 to 1, or NaN for none. */
    private var finger = Float.NaN
    private var pressedHop = false
    // The hop's shape as it was drawn, and as it was when the next tap came in.
    private val drawn = FloatArray(SHAPE)
    private val was = FloatArray(SHAPE)
    /** A cheer takes over from the loose tuft and star and from what Lumi does by itself, and gives them back after. */
    private var loose = 1f
    private var looseBefore = 1f
    private var sinceCheer = SETTLED_MS
    /** The tossed star's turn. A touch breaks it off, and the star goes the short way back to upright. */
    private var turn = 0f
    private var mayTurn = true

    private companion object {
        const val SHAPE = 11
        /** From the end of a cheer to the next look, on the phone and the TV. */
        const val UPRIGHT_MS = 2480f
        /** How long Lumi takes to go back to what it was doing after a cheer. */
        const val SETTLED_MS = 300f
    }

    val pose = LumiSpiralChoreo.Pose()
    private val hop = LumiSpiralChoreo.Pose()
    var faceX = 0f
    var settled = 0f
    var concern = 0f
    var spark = 0f
    var sparkProgress = 1f
    var eyeSpin = 0f
    /** The eyes inside the face. */
    var eyeDx = 0f
        private set
    var eyeDy = 0f
        private set
    private var previousY = 0f
    private var previousRound = 0f
    private var previousDrop = 0f
    private var previousJoy = 0f

    init { sample(initialMood) }

    /** A finger lands: the body gives and leans away from it. What the touch means is decided later. */
    fun onPress(nx: Float) { finger = nx }

    fun onRelease() { finger = Float.NaN }

    fun onTap(nowNs: Long = System.nanoTime()) {
        holding = false
        releaseAge = 900f
        taps = if (nowNs - lastTapNs <= 1_400_000_000L) taps + 1 else 1
        lastTapNs = nowNs
        hop()
        if (taps == 3) {
            taps = 0
            comboTimer = 1.25f
            looseBefore = loose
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
        drawn.copyInto(was)
        // Pressed first, Lumi has its crouch behind it and leaves sooner.
        pressedHop = lively && !finger.isNaN()
        finger = Float.NaN
        tapAge = 0f
    }

    fun onHoldStart(nx: Float) {
        finger = Float.NaN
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
        if (lively) return if (!finger.isNaN() || !springs.still || sinceCheer < SETTLED_MS) 0f else act.restMs(mood, ambient) / 1000f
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
            else -> LumiMarkAct.GLANCE_END
        }
        return when {
            t < start -> (start - t) / 1000f
            t < end -> 0f
            else -> (period - t + start) / 1000f
        }
    }

    fun skipIdle(s: Float) {
        ambient += s.coerceAtLeast(0f) * 1000f
        springs.rest()
    }

    fun step(dtRaw: Float, mood: LumiMood) {
        val dt = dtRaw.coerceIn(.001f, .25f)
        ambient += dt * 1000f
        tapAge += dt * 1000f
        if (holding) {
            holdAge += dt * 1000f
            hand = lerpF(hand, handTarget, 1f - exp(-dt * 15f))
        } else releaseAge += dt * 1000f
        sinceCheer = (sinceCheer + dt * 1000f).coerceAtMost(SETTLED_MS)
        if (comboTimer > 0f) {
            comboTimer = (comboTimer - dt).coerceAtLeast(0f)
            // Come down from the cheer upright: the next glance, which tilts Lumi, waits for the next idle loop.
            if (comboTimer == 0f && glances(mood)) {
                ambient = if (lively) LumiMarkLook.of(mood).first().gap - UPRIGHT_MS else LumiMarkAct.GLANCE_END
            }
            if (comboTimer == 0f && lively) {
                sinceCheer = 0f
                if (mood == LumiMood.Loading || mood == LumiMood.Error) ambient = 0f
                // A tap during the cheer has been cheered: no half a hop after it.
                tapAge = 1250f
            }
            val h = dt.coerceAtMost(.04f)
            spin.step(h)
            bounce.step(h)
            pop.step(h)
        }
        if (lively) springs.press(dt, finger)
        sample(mood, dt)
    }

    private fun turnStar(dt: Float, quiet: Float) {
        if (mayTurn && act.starSpin != 0f && quiet > .98f) {
            turn = act.starSpin
            return
        }
        // Broken off, it waits for the next toss that turns.
        mayTurn = act.starSpin == 0f
        if (turn > 180f) turn -= 360f else if (turn < -180f) turn += 360f
        turn *= exp(-dt * 7f)
    }

    /** A tap in mid-hop takes the shape Lumi has then into the new hop. [rest] is that shape on the ground. */
    private fun carry(i: Int, now: Float, rest: Float, lift: Float, blend: Float): Float {
        if (!lively) return now
        val value = if (lift > 0f) lerpF(was[i] / lift + rest, now, blend) else now
        drawn[i] = (value - rest) * lift
        return value
    }

    private fun sample(mood: LumiMood, dt: Float = 0f) = with(pose) {
        val combo = comboTimer > 0f
        val party = mood == LumiMood.Party && ambient < 1300f && tapAge >= 950f && !holding
        val ms = when {
            combo -> (1.25f - comboTimer) * 1000f
            party -> ambient - 380f
            pressedHop -> tapAge + 62f * ease(tapAge, 0f, 90f)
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
        val blend = ease(if (combo) ms else tapAge, 0f, 115f)
        hop.sx = carry(0, hop.sx, 1f, lift, blend)
        hop.sy = carry(1, hop.sy, 1f, lift, blend)
        hop.faceY = carry(2, hop.faceY, 0f, lift, blend)
        hop.bend = carry(3, hop.bend, 0f, lift, blend)
        hop.wickDy = carry(4, hop.wickDy, 0f, lift, blend)
        hop.flick = carry(5, hop.flick, 0f, lift, blend)
        hop.lids = carry(6, hop.lids, 0f, lift, blend)
        hop.puff = carry(7, hop.puff, 1f, lift, blend)
        hop.cheeks = carry(8, hop.cheeks, 0f, lift, blend)
        hop.hatMotion = carry(9, hop.hatMotion, 0f, lift, blend)
        hatMotion = hop.hatMotion * lift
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
        // (one that starts in or just after another takes over only what was given back)
        loose = when {
            !combo -> ease(sinceCheer, 0f, SETTLED_MS)
            lively -> looseBefore * (1f - blend)
            else -> 0f
        }
        val quiet = (1f - maxOf(joy, stroke, settled)) * loose
        // What Lumi does by itself gives way to every touch.
        if (lively) act.sample(mood, ambient) else act.simple(mood, ambient % period(mood))
        if (act.starSeen) springs.nudge(45f)
        concern = quiet * act.concern
        wonder = quiet * act.wonder
        lids = maxOf(quiet * act.blink, settled, maxOf(joy, hop.lids * .52f * lift))
        leanDeg = 3.4f * hand * stroke + quiet * act.turn + lift * hop.flick * 1.4f + springs.lean.x
        sy = 1f + (hop.sy - 1f) * lift - .048f * stroke + .018f * giggle + quiet * act.tall - .006f * concern
        sx = (1f + (hop.sx - 1f) * lift * .88f) * (1f + .025f * stroke - .009f * giggle + quiet * act.wide)
        if (lively) {
            sy = (sy * (1f + springs.tall.x)).coerceIn(.72f, 1.24f)
            sx = (sx * (1f + springs.wide.x)).coerceIn(.82f, 1.24f)
        }
        faceX = quiet * act.faceX + 4.2f * hand * stroke
        faceY = hop.faceY * lift + quiet * act.faceY + 1.9f * stroke - 1.4f * joy - giggle
        gazeX = quiet * act.gazeX
        eyeDx = LumiEyes.limitX(quiet * act.eyeX)
        eyeDy = LumiEyes.limitY(quiet * act.eyeY)
        bend = hop.bend * lift * .52f + 1.65f * hand * stroke + press * 1.6f + quiet * act.bend
        wickDy = hop.wickDy * lift * .47f + 2.5f * stroke - 1.6f * press + quiet * act.wick
        flick = hop.flick * .43f * lift
        round = lerpF(previousRound, hop.round * .85f * lift, blend)
        drop = lerpF(previousDrop, hop.drop * .52f * lift, blend)
        puff = 1f + (hop.puff - 1f) * lift + .29f * stroke
        cheeks = maxOf(hop.cheeks * lift, .47f * stroke, .24f * joy)
        bodyDy = lerpF(previousY, -hop.clearance * .38f * lift - drop * sy, blend)

        val flex = carry(10, if (lift > 0f) pulse(ms, 87f, 240f, 360f, 530f) else 0f, 0f, 1f, blend)
        val headX = 81f * sy * sin(leanDeg * PI.toFloat() / 180f)
        if (lively && dt > 0f && !hat.coversWick) springs.trail(dt, headX, bodyDy - 81f * sy)
        bend += springs.tuft.x * loose
        wickDy += springs.tuft.y * loose
        val tip = (-81f + wickDy - hat.liftAt(sy)) * sy
        if (lively && dt > 0f) {
            springs.carryStar(
                dt, headX + springs.tuft.x * .6f * loose, -(tip + bodyDy), cheer = combo,
                resting = tapAge >= 950f && !holding && act.restMs(mood, ambient) > 0f,
            )
            turnStar(dt, quiet)
        }
        val swing = springs.swing * loose
        val hang = springs.lift * loose
        if (combo) {
            starAngle = 174f + spin.x + swing + turn
            starSize = .86f * (1f + pop.x * .16f).coerceIn(.84f, 1.32f)
            starX = (13f + bend) * sx - 3.326096f
            // The soft hop goes higher than the old spring body. Fit both points
            // inside the slot even on a retrigger at the top of the flight.
            val gap = (4.2f - 7.5f * bounce.x).coerceAtLeast(1f) + hang + quiet * act.starUp
            starSize = minOf(starSize, (top + bodyDy + tip - gap) / 74f)
            starY = tip - gap - 37f * starSize
            // Where it leaned and flew before the cheer.
            if (lively) {
                starX += 37f * starSize * (sin((swing - 6f) * PI.toFloat() / 180f) - sin(-6f * PI.toFloat() / 180f)) +
                    quiet * act.starSide
            }
            eyeSpin = sin(ambient * .012f) * 14f
            sparkProgress = (ms / 580f).coerceIn(0f, 1f)
            spark = 0f
        } else {
            val leaning = -6f + flex * 15f + quiet * act.starTurn + 3f * press + 3f * hand * stroke + swing
            starAngle = leaning
            starSize = .86f * (1f - .18f * flex + quiet * act.starGrow - .035f * stroke)
            val gap = 4.2f + 2.6f * flex + quiet * act.starUp + 1.8f * press + hang
            starSize = minOf(starSize, (top + bodyDy + tip - gap) / 74f)
            val radius = 37f * starSize
            val aside = radius * sin(leaning * PI.toFloat() / 180f)
            // A loose star leans about the tip it stands on.
            starX = (13f + bend) * sx + (if (lively) aside else aside * .7f - 1f) + flex * 1.5f + quiet * act.starSide
            starY = tip - radius - gap
            starAngle += turn
            val age = if (release) releaseAge - 50f else ms - 284f
            sparkProgress = (age / 420f).coerceIn(0f, 1f)
            spark = pulse(age, 0f, 110f, 190f, 420f) * (if (party) 7f else 5.6f)
        }
    }
}
