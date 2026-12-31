package com.notdxbi.dxbi.tv.phone.ui.story

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

// The story's measures and movements, from the approved mockup (round 6). A scene is 412 × 860 units, times are ms.

internal const val STORY_W = 412f
internal const val STORY_H = 860f
/** What everything keeps to its sides, and what is left */
internal const val STORY_SIDE = 24f
internal const val STORY_IN = STORY_W - 2 * STORY_SIDE
internal const val PI_F = Math.PI.toFloat()

internal fun unit(v: Float) = v.coerceIn(0f, 1f)
/** How much of [ms] has gone by at [t], from [at] on */
internal fun part(t: Float, at: Float, ms: Float) = unit((t - at) / ms)
internal fun mix(a: Float, b: Float, p: Float) = a + (b - a) * p
internal fun out(p: Float) = 1f - (1f - p).pow(4)
internal fun io(p: Float) = if (p < .5f) 8f * p.pow(4) else 1f - (2f - 2f * p).pow(4) / 2f
/** Goes a little too far, and comes back */
internal fun back(p: Float) = 1f + 2.1f * (p - 1f).pow(3) + 1.1f * (p - 1f).pow(2)
internal fun ease(p: Float) = unit(p).let { it * it * (3f - 2f * it) }
internal fun ease(t: Float, from: Float, to: Float) = ease((t - from) / (to - from))
internal fun pulse(t: Float, a: Float, b: Float, c: Float, d: Float) = ease(t, a, b) * (1f - ease(t, c, d))
/** A knock, dying away */
internal fun ring(t: Float, beat: Float, dies: Float) = if (t <= 0f) 0f else sin(t / beat) * exp(-t / dies)

/** The same number for the same [i], anywhere between 0 and 1 */
internal fun hash(i: Float): Float = (sin(i * 127.1 + 11.7) * 43758.5453).let { (it - floor(it)).toFloat() }
internal fun hash(i: Int): Float = hash(i.toFloat())

internal fun mixColor(a: Int, b: Int, p: Float): Int {
    if (p <= 0f) return a
    if (p >= 1f) return b
    fun at(shift: Int) = mix((a shr shift and 255).toFloat(), (b shr shift and 255).toFloat(), p).toInt() shl shift
    return at(24) or at(16) or at(8) or at(0)
}

private fun light(color: Int): Double {
    fun of(shift: Int, share: Double) = (color shr shift and 255).let { it / 255.0 }.let { if (it <= .03928) it / 12.92 else ((it + .055) / 1.055).pow(2.4) } * share
    return of(16, .2126) + of(8, .7152) + of(0, .0722)
}

/** Whether a star of [color] can be told from [ground] */
internal fun starShows(color: Int, ground: Int): Boolean = storyContrast(color, ground) > 1.75

/** WCAG's, 1 to 21 */
internal fun storyContrast(a: Int, b: Int): Double = light(a).let { x -> light(b).let { y -> (max(x, y) + .05) / (min(x, y) + .05) } }

/**
 * One block of the year. Every slide has the same ones, somewhere else. [x] and [y] are its middle.
 *
 * Its picture is a piece ([px], [py], [pw] × [ph]) of a box of [bw] × [bh] that the whole picture fills, so neighbours show
 * one picture together.
 */
internal class Block {
    var x = 0f
    var y = 0f
    var w = 0f
    var h = 0f
    var r = 3f
    var a = 1f
    var rot = 0f
    var color = 0
    /** How much of the picture shows over the colour */
    var im = 0f
    var pic: StoryPic? = null
    var bw = 1f
    var bh = 1f
    var fx = .5f
    var fy = .3f
    var px = 0f
    var py = 0f
    var pw = 1f
    var ph = 1f
    /** The picture is only on this share of it, at the right, and runs out of the colour */
    var share = 1f
    var words: Pair<String, String>? = null
    /** An edge in the ground's colour around it */
    var halo = 0f
    /** Over the others */
    var front = false

    fun set(o: Block): Block = apply {
        x = o.x; y = o.y; w = o.w; h = o.h; r = o.r; a = o.a; rot = o.rot; color = o.color; im = o.im
        picture(o)
        words = o.words; halo = o.halo; front = o.front
    }

    fun picture(o: Block) {
        pic = o.pic; bw = o.bw; bh = o.bh; fx = o.fx; fy = o.fy; px = o.px; py = o.py; pw = o.pw; ph = o.ph; share = o.share
    }

    /** The piece at [x], [y] of [w] × [h] in [frame] */
    fun cut(frame: Frame, x: Float = 0f, y: Float = 0f, w: Float = frame.w, h: Float = frame.h): Block = apply {
        pic = frame.pic; bw = frame.w; bh = frame.h; fx = frame.fx; fy = frame.fy
        px = x; py = y; pw = max(w, .01f); ph = max(h, .01f)
    }
}

/** A box a picture fills. [fx], [fy]: which part stays when it's too wide or too high */
internal class Frame(val pic: StoryPic?, val w: Float, val h: Float, val fx: Float = .5f, val fy: Float = .3f)

internal fun block(x: Float, y: Float, w: Float, h: Float, color: Int, r: Float = 3f) = Block().also {
    it.x = x; it.y = y; it.w = w; it.h = h; it.color = color; it.r = r
}
/** The same from its top left */
internal fun box(x: Float, y: Float, w: Float, h: Float, color: Int, r: Float = 3f) = block(x + w / 2, y + h / 2, w, h, color, r)

/** A block turns over to its picture */
internal fun Block.flip(p: Float) {
    if (p <= 0f) return
    im = if (p > .5f) 1f else 0f
    if (p < 1f) w *= max(.03f, abs(cos(io(p) * PI_F)))
}

/** x, y, width, height of a brick, from its top left */
internal class Brick(val x: Float, val y: Float, val w: Float, val h: Float)

/** The figures, five rows of three; a row is two bricks high, a column two cells wide */
private val FONT = listOf(
    "222,202,202,202,222", "020,020,020,020,020", "222,002,222,200,222", "222,002,222,002,222", "202,202,222,002,002",
    "222,200,222,002,222", "222,200,222,202,222", "222,002,002,002,002", "222,202,222,202,222", "222,202,222,002,222",
).map { it.split(',') }

/**
 * The four figures of [year], two over two, as [count] bricks: neighbours in a row melt together until the count is right.
 * (With more blocks than bricks two lie on one spot.)
 */
internal fun figures(year: Int, count: Int, x0: Float, y0: Float, cw: Float, ch: Float, gx: Float, gy: Float): List<Brick> {
    class Run(val x: Float, val y: Float, val cut: MutableList<Int>)
    val runs = mutableListOf<Run>()
    "$year".padStart(4, '0').forEachIndexed { n, figure ->
        val ox = x0 + n % 2 * (6 * cw + gx)
        val oy = y0 + (if (n > 1) 1 else 0) * (10 * ch + gy)
        FONT[figure.digitToInt()].forEachIndexed { r, row ->
            repeat(2) { s ->
                var from = -1
                for (i in 0..6) {
                    val on = i < 6 && row[i / 2] == '2'
                    if (on && from < 0) from = i
                    if (!on && from >= 0) {
                        runs += Run(ox + from * cw, oy + (r * 2 + s) * ch, MutableList(i - from) { 1 })
                        from = -1
                    }
                }
            }
        }
    }
    var over = runs.sumOf { it.cut.size } - count
    var turn = 0
    while (over > 0 && turn < 4000) {
        val run = runs[(hash(turn++ * 3.7f) * runs.size).toInt().coerceAtMost(runs.size - 1)]
        if (run.cut.size < 2) continue
        val j = (hash(turn * 1.3f) * (run.cut.size - 1)).toInt().coerceAtMost(run.cut.size - 2)
        if (run.cut[j] + run.cut[j + 1] >= 5) continue
        run.cut[j] += run.cut.removeAt(j + 1)
        over--
    }
    val bricks = runs.flatMap { run ->
        var x = run.x
        run.cut.map { n -> Brick(x, run.y, n * cw, ch).also { x += n * cw } }
    }
    return List(count) { bricks[it % bricks.size] }
}

/** Whether [color] is a light one, as what's written on a dark ground is */
internal fun storyLight(color: Int): Boolean = light(color) > .5
