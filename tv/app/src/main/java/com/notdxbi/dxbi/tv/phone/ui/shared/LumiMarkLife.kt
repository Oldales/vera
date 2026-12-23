package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.math.sqrt

/*
 * What little Lumi does by itself: the looks around, the star it keeps up while something loads, the sigh when
 * something went wrong. The numbers are from the study page (lumi-motion-1223/small), the rules in LumiMarkSpec.lean.
 * Times are ms, lengths artwork units.
 */

private fun ease(t: Float, a: Float, b: Float) = smoothstep((t - a) / (b - a))
private fun peak(t: Float, a: Float, b: Float, c: Float, d: Float) = ease(t, a, b) * (1f - ease(t, c, d))

/** The guide's blink: 60 ms down, 24 ms shut, 106 ms up. */
private fun wink(t: Float, at: Float) = peak(t, at, at + 60f, at + 84f, at + BLINK_MS)
private const val BLINK_MS = 190f

/** A rest of [gap], then where Lumi looks from each moment on (x to the right, y down). It ends at the front. */
internal class LumiMarkLook(
    val gap: Float, private val at: FloatArray, private val x: FloatArray, private val y: FloatArray,
    val blinks: FloatArray, val star: Boolean = false,
) {
    /** The body is the last to come home, 600 ms after the last key. */
    val length = (at.lastOrNull() ?: 300f) + 800f

    fun x(u: Float, wait: Float, ms: Float) = follow(x, u, wait, ms)
    fun y(u: Float, wait: Float, ms: Float) = follow(y, u, wait, ms)

    /** Something that follows the look [wait] ms late and takes [ms] to get there. */
    private fun follow(to: FloatArray, u: Float, wait: Float, ms: Float): Float {
        var v = 0f
        for (i in at.indices) v = lerpF(v, to[i], ease(u, at[i] + wait, at[i] + wait + ms))
        return v
    }

    companion object {
        private fun f(vararg v: Float) = v

        /** No two in a row are alike. */
        val AROUND = listOf(
            LumiMarkLook(1800f, f(0f, 1150f), f(1f, 0f), f(-.55f, 0f), f(1130f)),
            LumiMarkLook(3000f, f(0f, 1000f), f(-.9f, 0f), f(-.35f, 0f), f(30f)),
            LumiMarkLook(2500f, f(0f, 1300f), f(.12f, 0f), f(-1.25f, 0f), f(1290f), star = true),
            LumiMarkLook(4000f, f(), f(), f(), f(0f, 235f)),
            LumiMarkLook(2700f, f(0f, 820f, 1650f), f(-1f, .55f, 0f), f(-.6f, -.45f, 0f), f(800f)),
        )

        /** An empty page: Lumi looks for something. */
        val SEARCH = listOf(
            LumiMarkLook(1500f, f(0f, 950f, 2000f), f(1f, -1f, 0f), f(-.35f, -.35f, 0f), f(940f)),
            LumiMarkLook(3000f, f(0f, 1300f), f(.12f, 0f), f(-1.25f, 0f), f(1290f), star = true),
            LumiMarkLook(2600f, f(0f, 1150f), f(-1f, 0f), f(.35f, 0f), f(1140f)),
            LumiMarkLook(3800f, f(), f(), f(), f(0f, 235f)),
            LumiMarkLook(2400f, f(0f, 900f, 1950f), f(-1f, 1f, 0f), f(-.5f, .2f, 0f), f(890f)),
        )

        fun of(mood: LumiMood) = if (mood == LumiMood.Empty) SEARCH else AROUND
        fun cycle(looks: List<LumiMarkLook>): Float {
            var ms = 0f
            for (i in looks.indices) ms += looks[i].gap + looks[i].length
            return ms
        }
    }
}

/** One moment of it, for [LumiMarkPhysics] to put under the touches. */
internal class LumiMarkAct {
    var faceX = 0f; private set
    var faceY = 0f; private set
    var turn = 0f; private set
    /** The eyes inside the face, ahead of it. */
    var eyeX = 0f; private set
    var eyeY = 0f; private set
    var gazeX = 0f; private set
    var wonder = 0f; private set
    var concern = 0f; private set
    var blink = 0f; private set
    /** Taller or flatter, and wider or narrower. */
    var tall = 0f; private set
    var wide = 0f; private set
    var bend = 0f; private set
    var wick = 0f; private set
    /** The star off its tuft: up, to the side, and round. */
    var starUp = 0f; private set
    var starSide = 0f; private set
    var starTurn = 0f; private set
    var starSpin = 0f; private set
    var starGrow = 0f; private set
    /** True for the one moment in which Lumi starts to look up at its star. */
    var starSeen = false; private set

    private var onStar = false

    private fun clear() {
        faceX = 0f; faceY = 0f; turn = 0f; eyeX = 0f; eyeY = 0f; gazeX = 0f
        wonder = 0f; concern = 0f; blink = 0f; tall = 0f; wide = 0f; bend = 0f; wick = 0f
        starUp = 0f; starSide = 0f; starTurn = 0f; starSpin = 0f; starGrow = 0f; starSeen = false
    }

    /** [ms] runs from when this Lumi showed up. It may be below 0: a rest before the first look. */
    fun sample(mood: LumiMood, ms: Float) {
        clear()
        when (mood) {
            LumiMood.Loading -> juggle(ms.coerceAtLeast(0f))
            LumiMood.Error -> sigh(ms.coerceAtLeast(0f))
            else -> look(mood, ms)
        }
    }

    private fun look(mood: LumiMood, ms: Float) {
        val looks = LumiMarkLook.of(mood)
        val i = indexAt(looks, ms)
        val look = looks[i]
        val u = since
        val party = mood == LumiMood.Party
        val seen = u >= 0f && look.star && !party
        starSeen = seen && !onStar
        onStar = seen
        if (u < 0f) return
        for (b in look.blinks) blink = maxOf(blink, wink(u, b))
        // A party has enough going on: only the blinks.
        if (party) return
        val empty = mood == LumiMood.Empty
        val ex = look.x(u, 0f, 95f)
        val ey = look.y(u, 0f, 95f)
        val fx = look.x(u, 75f, 270f)
        val fy = look.y(u, 75f, 270f)
        val bx = look.x(u, 170f, 430f)
        faceX = fx * if (empty) 6.2f else 4.9f
        faceY = fy * if (empty) 3.19f else 2.9f
        turn = bx * if (empty) 4.3f else 2.4f
        gazeX = .727f * fx
        eyeX = 3.4f * (ex - fx) + 1.5f * fx
        eyeY = 2.8f * (ey - fy) + 1.1f * fy
        if (look.star) tall = .013f * (-look.y(u, 170f, 430f)).coerceAtLeast(0f)
        if (empty) wonder = .96f * hypot(fx, fy).coerceAtMost(1f)
    }

    /** Lumi keeps the star up: side, side, side, and every fourth goes all the way round. */
    private fun juggle(ms: Float) {
        val n = (ms / TOSS_MS).toInt() % TOSS_SIDE.size
        val u = ms % TOSS_MS
        val side = TOSS_SIDE[n]
        val round = n == TOSS_SIDE.lastIndex
        val q = ((u - 190f) / 700f).coerceIn(0f, 1f)
        fun up(wait: Float, take: Float) = ease(u, 150f + wait, 150f + wait + take) * (1f - ease(u, 820f + wait, 820f + wait + take))
        val e = up(0f, 95f)
        val f = up(70f, 260f)
        starUp = TOSS_UP[n] * 4f * q * (1f - q)
        starSide = 3.2f * side * sin(PI.toFloat() * q)
        if (round && q < 1f) starSpin = 360f * smoothstep(q) * side
        if (round) wonder = .9f * peak(u, 250f, 430f, 640f, 860f)
        val crouch = peak(u, 0f, 150f, 165f, 260f)
        val rise = peak(u, 175f, 270f, 300f, 470f)
        val land = peak(u, 885f, 960f, 980f, 1190f)
        tall = -.034f * crouch + .022f * rise - .040f * land
        wide = .026f * crouch - .014f * rise + .031f * land
        wick = 1.6f * land
        faceX = 2.4f * side * f
        faceY = -3f * f + 1.6f * peak(u, 920f, 1010f, 1030f, 1230f)
        turn = 1.9f * side * up(150f, 360f)
        eyeX = side * (2.2f * (e - f) + f)
        eyeY = -3f * (e - f) - 1.4f * f
        gazeX = .3f * side * f
        if (n % 2 == 1) blink = wink(u, 1240f)
    }

    /** The eyes drop first, a breath in, a long one out, the tuft droops. The next one goes the other way. */
    private fun sigh(ms: Float) {
        val side = if ((ms / SIGH_MS).toInt() % 2 == 1) 1f else -1f
        val u = ms % SIGH_MS - SIGH_AT
        val e = peak(u, 0f, 110f, 3000f, 3110f)
        val f = peak(u, 90f, 420f, 3080f, 3420f)
        val b = peak(u, 170f, 620f, 3150f, SIGH_END - SIGH_AT)
        val inn = peak(u, 250f, 800f, 850f, 1250f)
        val out = peak(u, 850f, 1700f, 2500f, 3400f)
        concern = .62f + .38f * f
        tall = .016f * inn - .034f * out
        wide = -.008f * inn + .024f * out
        wick = 3.4f * out
        faceX = 1.6f * .62f + side * 3f * f
        faceY = 1.7f * .62f + 2.4f * f + 1.2f * (out - inn)
        turn = -2.35f * .62f + side * 2.4f * b
        eyeX = side * (3f * (e - f) + 1.2f * f)
        eyeY = 2.6f * (e - f) + f
        bend = -1.2f * side * b
        blink = maxOf(wink(u, 2960f), wink(u, SIGH_BLINK - SIGH_AT))
    }

    /** How long nothing moves from [ms] on, in ms. */
    fun restMs(mood: LumiMood, ms: Float): Float = when (mood) {
        LumiMood.Loading -> 0f
        LumiMood.Error -> {
            val t = ms % SIGH_MS
            when {
                t < SIGH_AT -> SIGH_AT - t
                t < SIGH_END -> 0f
                t < SIGH_BLINK -> SIGH_BLINK - t
                t < SIGH_BLINK + BLINK_MS -> 0f
                else -> SIGH_MS + SIGH_AT - t
            }
        }
        else -> {
            val looks = LumiMarkLook.of(mood)
            val look = looks[indexAt(looks, ms)]
            // (a party only blinks, so it needs no frames before and after that)
            val from = if (mood == LumiMood.Party) look.blinks.first() else 0f
            val to = if (mood == LumiMood.Party) look.blinks.last() + BLINK_MS else look.length
            when {
                since < from -> from - since
                since < to -> 0f
                else -> look.length - since
            }
        }
    }

    // How far into the look [indexAt] found, below 0 while it still rests.
    private var since = 0f

    private fun indexAt(looks: List<LumiMarkLook>, ms: Float): Int {
        var u = if (ms < 0f) ms else ms % LumiMarkLook.cycle(looks)
        for (i in looks.indices) {
            val n = looks[i].gap + looks[i].length
            if (u < n || i == looks.lastIndex) {
                since = u - looks[i].gap
                return i
            }
            u -= n
        }
        return 0
    }

    /** The loops as they are on the TV: one glance to the right, a sway while it loads, a slow frown. */
    fun simple(mood: LumiMood, t: Float) {
        clear()
        val empty = mood == LumiMood.Empty
        val curious = mood != LumiMood.Error && mood != LumiMood.Loading && mood != LumiMood.Party
        val glance = if (curious) peak(t, 1720f, 2040f, 2800f, 3280f) else 0f
        val lean = if (curious) peak(t, 1860f, 2200f, 2880f, GLANCE_END) else 0f
        val sway = if (mood == LumiMood.Loading) .5f - .5f * cos(2f * PI.toFloat() * t / 3200f) else 0f
        concern = if (mood == LumiMood.Error) .62f + .38f * peak(t, 760f, 1260f, 2090f, 2770f) else 0f
        wonder = when {
            empty -> glance * .96f
            mood == LumiMood.Loading -> peak(t, 670f, 1140f, 1670f, 2110f)
            else -> 0f
        }
        blink = peak(t, 2400f, 2472f, 2480f, 2590f)
        turn = lean * (if (empty) 4.3f else 2.2f) - concern * 2.35f
        faceX = glance * (if (empty) 6.2f else 4.9f) + 1.6f * concern + sway * 2.3f
        faceY = -2.7f * glance - 3.6f * sway + 1.7f * concern
        gazeX = glance * (.04f / .055f)
        tall = -.016f * sway
        wide = .008f * sway
        bend = lean * .8f + sway * 1.4f
        wick = -.9f * sway
        starUp = 4.8f * sway
        starTurn = 8f * sway
        starGrow = .02f * sway
    }

    companion object {
        const val GLANCE_END = 3440f
        const val TOSS_MS = 1500f
        const val SIGH_MS = 6800f
        private const val SIGH_AT = 700f
        private const val SIGH_END = 4350f
        private const val SIGH_BLINK = 5600f
        private val TOSS_UP = floatArrayOf(5f, 6f, 5f, 7.5f)
        private val TOSS_SIDE = floatArrayOf(-1f, 1f, .6f, -1f)
    }
}

/** The finger on little Lumi, and what hangs loose on it. It stops asking for frames once this is [still]. */
internal class LumiMarkSprings {
    /** Wider, taller, and the lean away from the finger. */
    val wide = LumiSpring(240f, .42f)
    val tall = LumiSpring(240f, .42f)
    val lean = LumiSpring(190f, .45f)
    val tuft = LumiTuft()
    /** The star about the tip it rests on, and how far it is off it. */
    var swing = 0f
        private set
    var lift = 0f
        private set

    private var clock = 0f
    private var swingV = 0f
    private var liftV = 0f
    private var tipX = Float.NaN
    private var tipH = 0f
    private var tipV = 0f

    fun nudge(push: Float) { swingV += push }

    /** [push]: where the finger is, -1 to 1, or NaN for none. */
    fun press(dt: Float, push: Float) {
        val on = !push.isNaN()
        val h = dt.coerceAtMost(.04f)
        wide.step(h, if (on) .075f else 0f)
        tall.step(h, if (on) -.105f else 0f)
        lean.step(h, if (on) -5f * push else 0f)
    }

    /** The crown's middle is at [headX], [headY] in the frame being drawn, [dt] after the one before. */
    fun trail(dt: Float, headX: Float, headY: Float) {
        clock += dt
        tuft.follow(clock, headX, headY, .8f)
    }

    /**
     * The tuft's tip is at [x], [height] above the ground in the same frame. The cheer moves the star itself
     * ([cheer]). While Lumi rests ([resting]) the swing dies down sooner: nothing sleeps before the star does.
     */
    fun carryStar(dt: Float, x: Float, height: Float, cheer: Boolean, resting: Boolean) {
        if (tipX.isNaN()) {
            tipX = x
            tipH = height
        }
        val vx = (x - tipX) / dt
        val vh = (height - tipH) / dt
        tipX = x
        tipH = height
        swingV -= 1.5f * (vx - tipV)
        tipV = vx
        val steps = (dt * 90f).toInt() + 1
        val h = dt / steps
        val drag = 2f * 8.6f * if (resting) .5f else .17f
        repeat(steps) {
            swingV -= (74f * swing + drag * swingV) * h
            swing = (swing + swingV * h).coerceIn(-22f, 22f)
            if (cheer) return@repeat
            val before = lift
            liftV -= 640f * h
            lift += (liftV - vh) * h
            if (lift >= HIGHEST) {
                // Fast taps don't pile up: from here it falls with Lumi.
                lift = HIGHEST
                liftV = minOf(liftV, vh)
            } else if (lift <= 0f) {
                val hit = vh - liftV
                lift = 0f
                liftV = vh.coerceIn(0f, 120f)
                if (before > 0f && hit > 38f) {
                    // It comes down a moment after Lumi, with a little weight.
                    liftV += hit * .24f
                    tall.v -= (hit / 110f).coerceAtMost(1.1f)
                    wide.v += (hit / 150f).coerceAtMost(.8f)
                }
            }
        }
        if (cheer) {
            val keep = exp(-dt * 12.6f)
            swing *= keep
            swingV *= keep
            lift *= keep
            liftV = 0f
        }
    }

    val still: Boolean
        get() = wide.near(.002f) && tall.near(.002f) && lean.near(.1f) && tuft.still && lift < .1f &&
            swing in -.5f..0.5f && swingV in -4.3f..4.3f

    /** Nothing moves while Lumi sleeps. What is left by then is too small to see. */
    fun rest() {
        wide.rest()
        tall.rest()
        lean.rest()
        tuft.reset()
        clock = 0f
        swing = 0f
        swingV = 0f
        lift = 0f
        liftV = 0f
        tipX = Float.NaN
        tipV = 0f
    }

    companion object {
        /** The furthest the star gets off the tuft by itself. */
        const val HIGHEST = 12f
    }
}

internal class LumiSpring(private val stiffness: Float, damping: Float) {
    private val drag = 2f * damping * sqrt(stiffness)
    var x = 0f
    var v = 0f

    fun step(dt: Float, to: Float = 0f) {
        v -= (stiffness * (x - to) + drag * v) * dt
        x += v * dt
    }

    fun near(size: Float) = abs(x) < size && abs(v) < size * sqrt(stiffness)

    fun rest() {
        x = 0f
        v = 0f
    }
}
