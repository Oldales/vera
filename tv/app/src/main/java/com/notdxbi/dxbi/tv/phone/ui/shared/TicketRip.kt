package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * A stream's ticket and how it rips (vera/proofs/TicketRipSpec.lean): lengths in dp, times in ms from the rip's start.
 * All of it is worked out from the time alone, so the player's loading screen goes on with it where the app's left off.
 *
 * The half you keep is what pulls: it lifts and turns away about the spot that is tearing, a gap opens hole by hole, it
 * snaps, and flies on with the speed it had. The stub flicks back and drops behind it.
 */
object TicketRip {
    /** The stub's width: the line of holes is here */
    const val STUB = 66f
    const val LEAST = 96f
    const val CORNER = 9f
    /** The half circles where the line meets the edges */
    const val NOTCH = 7f
    const val HOLE = 1.75f
    const val STEP = 6.6f

    /** The paper gives a little first */
    const val GIVE = 55f
    const val TEAR = 235f
    /** From the snap to rest */
    const val LAND = 470f
    const val FALL = 460f
    /** The room starts to go dark, and is */
    const val DARK_FROM = TEAR - 30f
    const val DARK = DARK_FROM + 300f
    /** "Starting…" under the ticket */
    const val WORDS_FROM = TEAR + 330f
    const val WORDS = 220f
    const val SHEEN_FROM = TEAR + LAND + 60f
    const val SHEEN = 620f
    const val OVER = SHEEN_FROM + SHEEN

    /** The longest the pictures are waited for: without them the loading screen just fades in. (The first after a start takes three times as long as the next.) */
    const val STILL_MOST = 400L
    /** The longest the list's sheet stays after a tap */
    const val SHEET_MOST = 700L

    private const val TURN = .14f
    /** How far the eye is from the paper */
    private const val EYE = 640f

    fun holes(h: Float): Int = ((h * 10).roundToInt() - 300) / 66 + 1
    fun holeY(k: Int, h: Float): Float = (h - (holes(h) - 1) * STEP) / 2 + k * STEP

    /** Between two holes the paper gives way a little to either side: [y] from [from] to [to], [x] off the line */
    class Bit(val from: Float, val to: Float, val x: FloatArray) {
        fun y(j: Int) = from + (to - from) * (j + 1) / (x.size + 1)
    }

    /** A fibre left standing: from ([x], [y]) by ([dx], [dy]), to the kept half's side when [dx] is below 0 */
    class Hair(val x: Float, val y: Float, val dx: Float, val dy: Float)

    /** The ragged line a ticket tears along, the same for both halves */
    class Tear(val h: Float, seed: Int) {
        val bits: List<Bit>
        val hairs: List<Hair>

        init {
            val r = dice(77 + seed * 991)
            val n = holes(h)
            bits = List(n + 1) { k ->
                val lean = (r() - .5f) * 3
                Bit(if (k > 0) holeY(k - 1, h) + HOLE else NOTCH, if (k < n) holeY(k, h) - HOLE else h - NOTCH,
                    FloatArray(5) { sin((it + 1) / 6f * PI.toFloat()) * lean + (r() - .5f) * .8f })
            }
            hairs = List(26) {
                val s = bits[(r() * bits.size).toInt()]
                val j = (r() * 5).toInt()
                val side = if (r() < .5f) -1 else 1
                Hair(STUB + s.x[j], s.y(j), side * (1 + r() * 2.2f), (r() - .5f) * 2.4f)
            }
        }
    }

    /** The same throws for the same [seed], so a ticket always tears the same way */
    fun dice(seed: Int): () -> Float {
        var s = seed.toUInt()
        return { s = s * 1664525u + 1013904223u; (s.toDouble() / 4294967296.0).toFloat() }
    }

    fun hold(v: Float) = v.coerceIn(0f, 1f)
    fun soft(v: Float) = hold(v).let { it * it * (3 - 2 * it) }
    private fun mix(a: Float, b: Float, k: Float) = a + (b - a) * k

    /** How far the tear has run, 0 to 1: slowly first, then faster and faster */
    fun run(ms: Float): Float = hold((ms - GIVE) / (TEAR - GIVE)).pow(1.7f)

    /** When the tear passes hole [k] */
    fun passes(k: Int, h: Float): Float = GIVE + hold((holeY(k, h) - NOTCH) / (h - NOTCH)).pow(1 / 1.7f) * (TEAR - GIVE)

    /** The half you keep while it is still held by the stub: [y] is the spot that tears */
    class Pull(val y: Float, val f: Float, val turn: Float, val dx: Float, val dy: Float, val lift: Float)

    fun pull(ms: Float, w: Float, h: Float): Pull {
        val f = run(ms)
        val y = NOTCH + f * (h - NOTCH)
        val a = TURN * f.pow(1.1f)
        val rx = (STUB + w) / 2 - STUB
        val ry = h / 2 - y
        return Pull(y, f, a, cos(a) * rx - sin(a) * ry - rx + 3 * f, sin(a) * rx + cos(a) * ry - ry - 3 * f, 17 * f)
    }

    /** To rest at [to] without passing it on its own, keeping the speed [v] it came with; how far, and how fast */
    private fun glide(p: Float, v: Float, to: Float, w: Float, s: Float): Pair<Float, Float> {
        val a = p - to
        val b = v + w * a
        val e = exp(-w * s)
        return to + (a + b * s) * e to (b - w * (a + b * s)) * e
    }

    /** How a half lies: bent along a line through the spot that tears, then turned and moved as a whole about its middle */
    class Pose(
        val midX: Float, val midY: Float, val tip: Float, val torn: Float, val side: Float, val slant: Float, val rad: Float,
        val bend: Float, val open: Float = 0f, val warp: Float = 0f,
        val x: Float, val y: Float, val z: Float, val spinX: Float, val spinY: Float, val spinZ: Float,
        val fade: Float = 1f, val dim: Float = 1f,
    )

    /** The stub at [ms]; null once it has dropped out of sight */
    fun stub(ms: Float, w: Float, h: Float): Pose? {
        if (ms >= TEAR + FALL) return null
        val p = pull(min(ms, TEAR), w, h)
        val off = ms >= TEAR
        val s = max(0f, ms - TEAR) / 1000
        val g = 2300f
        val k = 2.2f
        val e = (1 - exp(-k * s)) / k
        val ring = exp(-s * 13) * cos(s * 34)
        return Pose(
            STUB / 2, h / 2, p.y, if (off) ALL else p.y, -1f, .42f, 58f,
            bend = if (off) .1f + .62f * ring else .72f * p.f.pow(.7f), open = -.19f * p.f * (if (off) exp(-s * 10) else 1f),
            x = -150 * e, y = -95 * e + g / k * (s - e), z = if (off) 40 * (1 - exp(-s * 7)) else 0f,
            spinX = 4.2f * e, spinY = -2.6f * e, spinZ = -3.1f * e,
            fade = 1 - soft((ms - TEAR - FALL + 170) / 170), dim = mix(1f, .7f, soft(s / .3f)),
        )
    }

    /** The half you keep at [ms], on its way to ([toX], [toY]) from where the list had it. [again]: it had no stub left */
    fun kept(ms: Float, w: Float, h: Float, toX: Float, toY: Float, again: Boolean): Pose {
        val midX = (STUB + w) / 2
        val off = again || ms >= TEAR
        val p = pull(min(ms, TEAR), w, h)
        if (!off) return Pose(midX, h / 2, p.y, p.y, 1f, .5f, 88f, bend = .5f * p.f.pow(.8f), warp = -3 * p.f, x = p.dx, y = p.dy, z = p.lift, spinX = 0f, spinY = 0f, spinZ = p.turn)
        val s = max(0f, ms - TEAR) / 1000
        val was = pull(TEAR - 4, w, h)
        val from = if (again) null else p
        fun speed(now: Float, before: Float) = if (again) 0f else (now - before) * 250
        val (gx, vx) = glide(from?.dx ?: 0f, speed(p.dx, was.dx), toX, 13f, s)
        val (gy, vy) = glide(from?.dy ?: 0f, speed(p.dy, was.dy), toY, 13f, s)
        val gz = glide(from?.lift ?: 0f, if (again) 0f else 120f, 0f, 11f, s).first
        // (whatever is left of the way and the swing goes in the last moments: at rest it lies flat, just there)
        val home = soft((ms - TEAR - LAND + 140) / 140)
        val still = 1 - home
        val ring = if (again) 0f else exp(-s * 9) * cos(s * 30)
        val a = from?.turn ?: 0f
        val swing = exp(-s * 9) * (a * cos(s * 9) + (speed(p.turn, was.turn) * .25f + a * 9) / 9 * sin(s * 9)) * still
        // (the air takes hold of it as it comes loose, not all at once)
        val loose = soft(s / .06f)
        fun lag(v: Float) = (v * .00042f).coerceIn(-.3f, .3f) * still * loose
        return Pose(
            midX, h / 2, if (again) NOTCH else p.y, ALL, 1f, .5f, 88f,
            bend = if (again) 0f else .5f * max(0f, ring) * still, warp = (mix(if (again) 0f else -3f, -9 * ring + min(11f, hypot(vx, vy) * .012f), loose)) * still,
            x = mix(gx, toX, home), y = mix(gy, toY, home), z = gz * still, spinX = lag(vy), spinY = -lag(vx), spinZ = swing,
        )
    }

    /** The film's name takes the place of what was printed, through blank paper: 0 to 1 */
    fun named(ms: Float) = hold((ms - TEAR - 40) / 230)

    /** Torn all the way down */
    private const val ALL = 999f

    /** A speck where a fibre gave: at ([x], [y]) on the ticket, [size] and [turn], as strong as [alpha] */
    class Speck(val x: Float, val y: Float, val size: Float, val turn: Float, val alpha: Float)

    private class Thrown(val at: Float, val y: Float, val vx: Float, val vy: Float, val size: Float, val turn: Float, val life: Float)

    /** The specks of one ticket */
    class Dust(h: Float, seed: Int) {
        private val all = dice(seed + 31).let { r ->
            (0 until holes(h)).mapNotNull { k ->
                if (r() >= .75f) null
                else Thrown(passes(k, h), holeY(k, h), 30 + (r() - .5f) * 190, -60 - r() * 120, .6f + r() * .9f, r() * 3, .16f + r() * .2f)
            }
        }

        fun at(ms: Float): List<Speck> = all.mapNotNull { q ->
            val t = (ms - q.at) / 1000
            if (t < 0 || t >= q.life) null
            else Speck(STUB + 1 + q.vx * (1 - exp(-4 * t)) / 4, q.y + q.vy * t + 450 * t * t, q.size, q.turn + 12 * t, min(1f, (q.life - t) * 8) * .85f)
        }
    }

    /**
     * One half as a net of points, [ACROSS] by [DOWN]: laid out over [x0] to [x0]+[wide] of the ticket and from [y0] over [tall],
     * put on the screen by [lay]. One net is used over and over, so a frame makes nothing new.
     */
    class Net(private val x0: Float, private val y0: Float, private val wide: Float, private val tall: Float, private val h: Float) {
        private val v = FloatArray(POINTS * 3)
        /** Where each point is on the screen, x then y, in px */
        val at = FloatArray(POINTS * 2)
        /** The same for its shadow on what lies under it, before that is spread */
        val shade = FloatArray(POINTS * 2)
        /** How high it is, in dp */
        val high = FloatArray(POINTS)
        /** How much light it gets: 1 lying flat; below 0: its back, and as much below */
        val light = FloatArray(POINTS)

        fun y(i: Int) = y0 + tall * (i / (ACROSS + 1)) / DOWN

        /** [left], [top]: where the ticket's corner is on the screen in dp; [px]: a dp in px */
        fun lay(p: Pose, left: Float, top: Float, px: Float) {
            val cs = cos(p.slant); val ss = sin(p.slant)
            val ux = p.side * cs; val uy = -ss
            val nx = -p.side * ss; val ny = -cs
            val c1 = cos(p.spinX); val s1 = sin(p.spinX)
            val c2 = cos(p.spinY); val s2 = sin(p.spinY)
            val c3 = cos(p.spinZ); val s3 = sin(p.spinZ)
            val cx = p.midX + p.x; val cy = p.midY + p.y
            for (i in 0 until POINTS) {
                val gx = x0 + wide * (i % (ACROSS + 1)) / ACROSS
                val gy = y(i)
                // the V opens about the spot that tears, more the further up
                val o = if (p.open == 0f) 0f else p.open * soft(max(p.tip - gy, 0f) / 60)
                val rx = gx - STUB; val ry = gy - p.tip
                val qx = if (o == 0f) rx else cos(o) * rx - sin(o) * ry
                val qy = if (o == 0f) ry else sin(o) * rx + cos(o) * ry
                // and the sheet rolls over a line through that spot
                val away = qx * nx + qy * ny
                val along = qx * ux + qy * uy
                var g = away
                var z = 0f
                if (away > 0 && p.bend > .001f) {
                    val th = min(away / p.rad, p.bend)
                    val rest = away - p.rad * th
                    g = p.rad * sin(th) + rest * cos(th)
                    z = p.rad * (1 - cos(th)) + rest * sin(th)
                }
                val e = (gx - x0) / wide * 2 - 1
                var x = STUB + ux * along + nx * g - p.midX
                var y = p.tip + uy * along + ny * g - p.midY
                z += p.warp * e * e
                var t = c1 * y - s1 * z; z = s1 * y + c1 * z; y = t
                t = c2 * x - s2 * z; z = s2 * x + c2 * z; x = t
                t = c3 * x - s3 * y; y = s3 * x + c3 * y; x = t
                z += p.z
                v[i * 3] = x; v[i * 3 + 1] = y; v[i * 3 + 2] = z
                val near = 1 / (1 - z / EYE)
                at[i * 2] = (left + cx + x * near) * px
                at[i * 2 + 1] = (top + cy + y * near) * px
                val up = max(z, 0f)
                high[i] = up
                shade[i * 2] = (left + cx + x - .1f * up) * px
                shade[i * 2 + 1] = (top + cy + y + .45f * up + 1) * px
            }
            for (i in 0 until POINTS) light[i] = lit(i)
        }

        private fun lit(i: Int): Float {
            val a = if (i % (ACROSS + 1) == ACROSS) i - 1 else i
            val b = if (i / (ACROSS + 1) == DOWN) i - ACROSS - 1 else i
            fun d(from: Int, by: Int, k: Int) = v[(from + by) * 3 + k] - v[from * 3 + k]
            val ax = d(a, 1, 0); val ay = d(a, 1, 1); val az = d(a, 1, 2)
            val bx = d(b, ACROSS + 1, 0); val by = d(b, ACROSS + 1, 1); val bz = d(b, ACROSS + 1, 2)
            var nx = ay * bz - az * by; var ny = az * bx - ax * bz; var nz = ax * by - ay * bx
            val len = sqrt(nx * nx + ny * ny + nz * nz)
            if (len < 1e-6f) return 1f
            val back = nz < 0
            val k = (if (back) -1 else 1) / len
            nx *= k; ny *= k; nz *= k
            val l = nx * LX + ny * LY + nz * LZ
            return if (back) -mix(.7f, 1f, hold(l * 1.2f)) else max(.6f, 1 + (l - LZ) * (if (l > LZ) .6f else 1.15f))
        }
    }

    const val ACROSS = 30
    const val DOWN = 24
    const val POINTS = (ACROSS + 1) * (DOWN + 1)

    // the light: from the upper left, as long as 1
    private val LONG = sqrt(.42f * .42f + .5f * .5f + .76f * .76f)
    private val LX = -.42f / LONG
    private val LY = -.5f / LONG
    private val LZ = .76f / LONG

    /** Whether two places are the same to the eye */
    internal fun near(a: Float, b: Float, by: Float = .01f) = abs(a - b) <= by
}
