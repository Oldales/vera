package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.LinearEasing
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * A poster growing into its title page and going back into its place: every number of it, without any drawing
 * (VeraTitlePage.kt draws it). Lengths are dp, times ms, speeds dp a ms. The rules between the page and the back stack
 * are proved in vera/proofs/TitleFlightSpec.lean.
 */

/** Everything that moves */
internal enum class FlightValue {
    /** The page's place and width; its height is [K] times its width, its corners [R] */
    X, Y, W, K, R,
    /** 0: the picture has the poster's shape, 1: the shape of the page's top picture */
    Grown,
    /** The poster over the page's own picture */
    Poster,
    Logo,
    /** The facts, the buttons and all under them, and how far below their place they are */
    Facts, Rise,
    /** How dark the screen under the page is */
    Dim,
    /** The tab bar of the screen under the page */
    Tab,
    /** The page itself: 0 when it isn't there */
    Card,
}

private val Geometry = listOf(FlightValue.X, FlightValue.Y, FlightValue.W, FlightValue.K, FlightValue.R, FlightValue.Grown)

/** Where a poster is on the screen, and its corners */
internal data class FlightSlot(val x: Float, val y: Float, val w: Float, val h: Float, val r: Float) {
    val k get() = h / w
}

/**
 * Values that move, each on its own delay, time and curve, always from where it is now: a tap or a drag can interrupt
 * any move without a jump.
 */
internal class FlightMoves {
    private class Move(
        val to: Float,
        val at: Float,
        val dur: Float,
        val ease: Easing,
        /** Not 0: a spring with no bounce of its own, [off] from its end at first, moving at [speed] */
        val omega: Float = 0f,
        val off: Float = 0f,
        val speed: Float = 0f,
    ) {
        var from = Float.NaN
    }

    private val now = FloatArray(FlightValue.entries.size)
    private val moves = arrayOfNulls<Move>(now.size)
    var clock = 0f
        private set

    operator fun get(v: FlightValue) = now[v.ordinal]

    fun set(v: FlightValue, value: Float) {
        now[v.ordinal] = value
        moves[v.ordinal] = null
    }

    fun to(v: FlightValue, value: Float, delay: Int, dur: Int, ease: Easing = VeraMotion.Standard) {
        moves[v.ordinal] = Move(value, clock + delay, dur.toFloat(), ease)
    }

    fun spring(v: FlightValue, value: Float, response: Int, speed: Float = 0f) {
        moves[v.ordinal] = Move(value, clock, 0f, LinearEasing, omegaOf(response), now[v.ordinal] - value, speed)
    }

    fun moving(v: FlightValue) = moves[v.ordinal] != null
    val busy get() = moves.any { it != null }

    fun step(ms: Float) {
        clock += ms
        for (i in moves.indices) {
            val m = moves[i] ?: continue
            if (clock < m.at) continue
            val t = clock - m.at
            if (m.omega > 0f) {
                val b = m.speed + m.omega * m.off
                val e = exp(-m.omega * t)
                val d = (m.off + b * t) * e
                val pace = abs((b - m.omega * (m.off + b * t)) * e)
                val near = if (i <= FlightValue.W.ordinal || i == FlightValue.R.ordinal) .4f else .002f
                if (t > 0f && abs(d) < near && pace < .01f) set(FlightValue.entries[i], m.to) else now[i] = m.to + d
                continue
            }
            if (m.from.isNaN()) m.from = now[i]
            val p = if (m.dur > 0f) min(1f, t / m.dur) else 1f
            now[i] = m.from + (m.to - m.from) * (if (p >= 1f) 1f else m.ease.transform(p))
            if (p >= 1f) moves[i] = null
        }
    }

    companion object {
        fun omegaOf(response: Int) = (2 * PI / response).toFloat()
    }
}

/** How a page follows a pull */
internal object TitlePull {
    /** The first part of the pull only moves the page: nothing shrinks yet */
    const val START = 56f
    const val HALF = 260f
    const val MOST = .42f
    /** Leaves when the pull, carried on at its speed for [CARRY] ms, is past this */
    const val LEAVE = 110f
    const val CARRY = 250f
    const val SLOP = 8f
    private const val FASTEST = 2.2f

    /** The page's size after a pull of [d] */
    fun size(d: Float): Float {
        val e = max(0f, d - START)
        return 1f - MOST * e * e / (e * e + HALF * HALF)
    }

    /** The pull that makes it [size] */
    fun pulled(size: Float): Float {
        val q = min(.95f, (1f - size) / MOST)
        return if (q <= 0f) START else START + HALF * sqrt(q / (1f - q))
    }

    fun leaves(pull: Float, speed: Float) = pull + speed * CARRY > LEAVE

    fun capped(speed: Float) = if (speed.isFinite()) speed.coerceIn(-FASTEST, FASTEST) else 0f

    /** The speed a page [off] its place may bring back to it: as much as it can take without passing it */
    fun soft(speed: Float, off: Float, omega: Float): Float =
        if (!speed.isFinite()) 0f else if (off > 0f) max(-omega * off, min(0f, speed)) else min(-omega * off, max(0f, speed))
}

/** The finger's last moves, for its speed as it lets go (the last ~80 ms) */
internal class FlightTrail {
    private val points = ArrayDeque<Triple<Float, Float, Long>>()

    fun add(x: Float, y: Float, time: Long) {
        points.addLast(Triple(x, y, time))
        while (points.size > 2 && time - points.first().third > WINDOW) points.removeFirst()
    }

    /** At [time], the moment it let go: a finger that had stopped has no speed */
    fun speed(time: Long): Pair<Float, Float> {
        val end = points.lastOrNull() ?: return 0f to 0f
        val first = points.indexOfFirst { time - it.third <= WINDOW }
        if (first < 0) return 0f to 0f
        // (a busy phone can hand over the lift alone: the move before it says whether the finger was still going)
        val start = points[if (first == points.lastIndex) max(0, first - 1) else first]
        val t = (time - start.third).toFloat()
        return if (t > 0f) (end.first - start.first) / t to (end.second - start.second) / t else 0f to 0f
    }

    private companion object { const val WINDOW = 80L }
}

internal enum class FlightPhase {
    /** The page covers the screen */
    Rest,
    /** Growing out of its poster, or coming back to full after a pull */
    Opening,
    /** In the hand */
    Held,
    /** On its way out */
    Closing,
    /** Gone: the row's own poster has taken over */
    Landed,
}

internal class TitleFlight(var width: Float, var height: Float) {
    val at = FlightMoves()
    var phase = FlightPhase.Rest
        private set
    /** Where its poster is; null: it steps in and, leaving, shrinks a little and fades */
    var slot: FlightSlot? = null
        private set
    /** Grew out of a poster (or is doing it) */
    var grew = false
        private set
    /** The page's top picture isn't there yet: the poster stands in for it, its foot shaded under the logo (its title is often printed there) */
    var waiting = false
        private set
    private var calm = false
    private var openedAt = 0f
    /** Closing, with its way out known (Home has been laid out under it) */
    private var flying = false
    private var grip: Grip? = null

    private class Grip(
        val x: Float, val y: Float, val side: Boolean,
        /** The point held, on the page at full size */
        val ax: Float, val ay: Float,
        val lead: Float, val fit: Float, val loose: Float,
        /** How dark the screen under it was, and when */
        val dimWas: Float, val since: Float,
    ) {
        val trail = FlightTrail()
        var dim = dimWas
        var pull = 0f
    }

    init { rest() }

    private fun set(v: FlightValue, value: Float) = at.set(v, value)
    private fun to(v: FlightValue, value: Float, delay: Int, dur: Int, ease: Easing = VeraMotion.Standard) = at.to(v, value, delay, dur, ease)

    private fun full(v: FlightValue) = when (v) {
        FlightValue.W -> width
        FlightValue.K -> height / width
        FlightValue.Grown -> 1f
        else -> 0f
    }

    private fun home(v: FlightValue, s: FlightSlot) = when (v) {
        FlightValue.X -> s.x
        FlightValue.Y -> s.y
        FlightValue.W -> s.w
        FlightValue.K -> s.k
        FlightValue.R -> s.r
        else -> 0f
    }

    /** At full size, all of it shown */
    private fun rest() {
        Geometry.forEach { set(it, full(it)) }
        set(FlightValue.Card, 1f)
        set(FlightValue.Dim, 1f)
        set(FlightValue.Tab, 0f)
        set(FlightValue.Facts, 1f)
        set(FlightValue.Rise, 0f)
        if (!waiting && !at.moving(FlightValue.Poster)) set(FlightValue.Poster, 0f)
        if (!at.moving(FlightValue.Logo)) set(FlightValue.Logo, 1f)
    }

    /** The screen changed its size (a rotation, a split window): a page at rest just fills the new one */
    fun resize(w: Float, h: Float) {
        if (w <= 0f || h <= 0f || (w == width && h == height)) return
        width = w
        height = h
        if (phase == FlightPhase.Rest || phase == FlightPhase.Opening) { phase = FlightPhase.Rest; rest() }
    }

    /** Opens out of [from]; [FlightPhase.Rest] is reached once it covers the screen */
    fun open(from: FlightSlot, calm: Boolean) {
        this.calm = calm
        grew = true
        waiting = true
        slot = from
        openedAt = at.clock
        phase = FlightPhase.Opening
        set(FlightValue.Poster, 1f)
        set(FlightValue.Logo, 0f)
        set(FlightValue.Tab, 1f)
        if (calm) {
            Geometry.forEach { set(it, full(it)) }
            set(FlightValue.Logo, 1f)
            set(FlightValue.Facts, 1f)
            set(FlightValue.Rise, 0f)
            // (with Android's animations off the screen under it goes at once: fading in would be over black)
            set(FlightValue.Dim, 1f)
            set(FlightValue.Card, 1f)
            set(FlightValue.Tab, 0f)
            return
        }
        Geometry.forEach { set(it, home(it, from)) }
        set(FlightValue.Card, 1f)
        set(FlightValue.Facts, 0f)
        set(FlightValue.Rise, RISE)
        set(FlightValue.Dim, 0f)
        Geometry.forEach { to(it, full(it), 0, GROW) }
        to(FlightValue.Dim, 1f, 0, 120)
        to(FlightValue.Tab, 0f, 0, 120, VeraMotion.Accelerate)
        to(FlightValue.Facts, 1f, 64, 160, VeraMotion.EaseOut)
        to(FlightValue.Rise, 0f, 64, 192, VeraMotion.EaseOut)
        to(FlightValue.Logo, 1f, NAME, 160, LinearEasing)
    }

    /** The page's top picture is drawn (or there won't be one): the poster makes way for it */
    fun pictureReady() {
        if (!waiting) return
        waiting = false
        if (phase == FlightPhase.Closing || phase == FlightPhase.Landed) return
        if (calm) {
            to(FlightValue.Poster, 0f, 0, CALM, LinearEasing)
            return
        }
        val gone = (at.clock - openedAt).toInt()
        if (gone <= 32) to(FlightValue.Poster, 0f, 32 - gone, 120, LinearEasing)
        else to(FlightValue.Poster, 0f, 0, LATE, LinearEasing)
    }

    /** Leaving: the logo and the facts go at once, the page itself once [fly] says where to */
    fun beginClose(calm: Boolean) {
        if (phase == FlightPhase.Closing || phase == FlightPhase.Landed) return
        this.calm = calm
        phase = FlightPhase.Closing
        flying = false
        grip = null
        // (it was still growing: it waits where it is)
        Geometry.forEach { set(it, at[it]) }
        if (calm) return
        to(FlightValue.Logo, 0f, 0, 80)
        to(FlightValue.Facts, 0f, 0, 80)
    }

    /** To its poster at [home], or, with none on the screen, a little smaller and away */
    fun fly(home: FlightSlot?, speed: Pair<Float, Float>? = null) {
        if (phase != FlightPhase.Closing) return
        flying = true
        slot = home
        if (calm) {
            to(FlightValue.Card, 0f, 0, CALM, LinearEasing)
            to(FlightValue.Tab, 1f, 0, CALM, LinearEasing)
            to(FlightValue.Dim, 0f, 0, CALM, LinearEasing)
            return
        }
        if (home == null) {
            val w = at[FlightValue.W]
            to(FlightValue.X, at[FlightValue.X] + w * (1f - GONE) / 2f, 0, 160)
            to(FlightValue.Y, at[FlightValue.Y] + w * at[FlightValue.K] * (1f - GONE) / 2f, 0, 160)
            to(FlightValue.W, w * GONE, 0, 160)
            to(FlightValue.R, 24f, 0, 160)
            to(FlightValue.Card, 0f, 0, 120, VeraMotion.Accelerate)
            to(FlightValue.Dim, 0f, 0, 160)
            to(FlightValue.Tab, 1f, 48, 160, VeraMotion.Decelerate)
            return
        }
        if (speed != null) {
            Geometry.forEach { v ->
                val s = when (v) { FlightValue.X -> speed.first; FlightValue.Y -> speed.second; else -> 0f }
                at.spring(v, home(v, home), LEAVE_RESPONSE, TitlePull.capped(s))
            }
            to(FlightValue.Poster, 1f, 16, 120, LinearEasing)
            to(FlightValue.Dim, 0f, 0, 192)
        } else {
            Geometry.forEach { to(it, home(it, home), 0, SHRINK) }
            to(FlightValue.Poster, 1f, 16, 104, LinearEasing)
            to(FlightValue.Dim, 0f, 0, 160)
        }
        to(FlightValue.Tab, 1f, 80, 160, VeraMotion.Decelerate)
    }

    /** The page is left now: a touch elsewhere, or Back again, while it was on its way */
    fun cut() {
        if (phase == FlightPhase.Closing) land()
    }

    private fun land() {
        phase = FlightPhase.Landed
        set(FlightValue.Card, 0f)
        set(FlightValue.Tab, 1f)
        set(FlightValue.Dim, 0f)
    }

    /**
     * At rest at once. Landed, but another screen was opened over it: it isn't left, and is whole again under that one.
     * Or still opening as Back held takes it off with the pages under it: there is no flight left to end.
     */
    fun stay() {
        if (phase != FlightPhase.Landed && phase != FlightPhase.Opening) return
        waiting = false
        set(FlightValue.Poster, 0f)
        set(FlightValue.Logo, 1f)
        phase = FlightPhase.Rest
        rest()
    }

    /** On its way out, and big enough to take hold of at [x], [y] */
    fun catches(x: Float, y: Float): Boolean =
        phase == FlightPhase.Closing && !calm && !(flying && slot == null) && at[FlightValue.W] > SMALLEST_CATCH && covers(x, y)

    /** [x], [y] is on the page as it is now */
    fun covers(x: Float, y: Float): Boolean {
        val left = at[FlightValue.X]
        val top = at[FlightValue.Y]
        return x > left && x < left + at[FlightValue.W] && y > top && y < top + at[FlightValue.W] * at[FlightValue.K]
    }

    /**
     * The page is now in the hand, from wherever it was; [side]: Android's back swipe from the screen's side. Not without
     * a place to hold it at (a Back from a button has none: NaN)
     */
    fun grab(x: Float, y: Float, side: Boolean, time: Long) {
        if (phase == FlightPhase.Held || phase == FlightPhase.Landed || !x.isFinite() || !y.isFinite()) return
        val size = at[FlightValue.W] / width
        if (phase == FlightPhase.Closing) {
            to(FlightValue.Logo, 1f, 0, 120, LinearEasing)
            to(FlightValue.Facts, 1f, 0, 120, LinearEasing)
            to(FlightValue.Poster, if (waiting) 1f else 0f, 0, 120, LinearEasing)
            set(FlightValue.Rise, 0f)
        }
        phase = FlightPhase.Held
        flying = false
        // (caught small on its way home: it counts as pulled a fair way, and grows back into its size as it is pushed up)
        val lead = min(200f, if (size > .999f) max(0f, at[FlightValue.Y]) else TitlePull.pulled(size))
        grip = Grip(
            x, y, side,
            ax = (x - at[FlightValue.X]) / size,
            ay = (y - at[FlightValue.Y]) / size,
            lead = lead,
            fit = size / TitlePull.size(lead),
            // (sideways it stays put at full size, and is free once 12 % smaller)
            loose = max(.01f, min(.12f, (1f - size).takeIf { it > 0f } ?: .12f)),
            dimWas = at[FlightValue.Dim],
            since = at.clock,
        ).also { it.trail.add(x, y, time) }
        for (v in listOf(FlightValue.X, FlightValue.Y, FlightValue.W, FlightValue.R, FlightValue.Dim)) set(v, at[v])
        set(FlightValue.Card, 1f)
        to(FlightValue.K, height / width, 0, 160, VeraMotion.EaseOut)
        to(FlightValue.Grown, 1f, 0, 160, VeraMotion.EaseOut)
        to(FlightValue.Tab, 0f, 0, 80, LinearEasing)
    }

    fun hold(x: Float, y: Float, time: Long) {
        val g = grip?.takeIf { x.isFinite() && y.isFinite() } ?: return
        g.trail.add(x, y, time)
        val dx = x - g.x
        val dy = y - g.y
        if (g.side) {
            // (from the right edge the page leans the other way)
            val t = min(1f, abs(dx) / 260f)
            val q = t * t * (3f - 2f * t)
            val size = 1f - .16f * q
            set(FlightValue.W, width * size)
            set(FlightValue.X, (width - width * size) / 2f + (if (dx < 0f) -22f else 22f) * q)
            set(FlightValue.Y, (height - height * size) / 2f + (dy / 300f).coerceIn(-1f, 1f) * 26f * q)
            set(FlightValue.R, CORNER * q)
            g.dim = 1f - .45f * q
            dims()
            return
        }
        val d = dy + g.lead
        g.pull = d
        val size = TitlePull.size(d) * (1f - (1f - g.fit) * max(0f, 1f - abs(dy) / 80f))
        set(FlightValue.W, width * size)
        set(FlightValue.X, (x - g.ax * size) * min(1f, (1f - size) / g.loose))
        set(FlightValue.Y, if (d > 0f) y - g.ay * size else 0f)
        set(FlightValue.R, CORNER * min(1f, max(0f, d) / 50f))
        g.dim = 1f - .7f * min(1f, max(0f, d) / 320f)
        dims()
    }

    /** Caught on its way home, the screen under it was nearly light again: it darkens softly */
    private fun dims() {
        val g = grip ?: return
        set(FlightValue.Dim, g.dim + (g.dimWas - g.dim) * (1f - min(1f, (at.clock - g.since) / CATCH)))
    }

    /** The finger's speed at [time] */
    fun speed(time: Long): Pair<Float, Float> = grip?.trail?.speed(time) ?: (0f to 0f)

    /** Whether letting go of the pull now, at [speedY], leaves the page */
    fun leaves(speedY: Float) = phase == FlightPhase.Held && TitlePull.leaves(grip?.pull ?: 0f, speedY)

    /** Not far enough: back up to full, never past it */
    fun comeBack(calm: Boolean, speed: Pair<Float, Float> = 0f to 0f) {
        if (phase != FlightPhase.Held) return
        grip = null
        phase = FlightPhase.Opening
        if (calm) {
            Geometry.forEach { to(it, full(it), 0, CALM, LinearEasing) }
            to(FlightValue.Dim, 1f, 0, CALM, LinearEasing)
            return
        }
        val omega = FlightMoves.omegaOf(RETURN_RESPONSE)
        Geometry.forEach { v ->
            val s = when (v) { FlightValue.X -> speed.first; FlightValue.Y -> speed.second; else -> 0f }
            at.spring(v, full(v), RETURN_RESPONSE, TitlePull.soft(s, at[v] - full(v), omega))
        }
        at.spring(FlightValue.Dim, 1f, RETURN_RESPONSE)
    }

    /** Moves it on by [ms]; true while there is more to come */
    fun step(ms: Float): Boolean {
        at.step(ms)
        if (phase == FlightPhase.Held) dims()
        val still = Geometry.none(at::moving) && !at.moving(FlightValue.Card)
        if (still) when (phase) {
            FlightPhase.Opening -> { phase = FlightPhase.Rest; rest() }
            FlightPhase.Closing -> if (flying) land()
            else -> {}
        }
        return at.busy
    }

    companion object {
        const val GROW = 256
        const val SHRINK = 208
        const val LATE = 160
        /** When the logo comes in, whether the page's picture is there or not */
        const val NAME = 112
        const val CALM = VeraMotion.Dur.Calm
        const val RISE = 12f
        const val CORNER = 28f
        const val GONE = .92f
        const val LEAVE_RESPONSE = 272
        const val RETURN_RESPONSE = 240
        const val SMALLEST_CATCH = 130f
        const val CATCH = 160f
    }
}
