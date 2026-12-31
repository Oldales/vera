package com.notdxbi.dxbi.tv.phone.ui.story

import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.StorySlide
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cbrt
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

// The colours of a slide about one title, or one person, come from the artwork. A slide keeps how light and how strong each of
// its own colours is (in OKLCH, where that is what the eye sees) and takes only the hue, so what can be read on it stays so.

/** The two strongest hues of a picture, in degrees. A picture of one colour has it twice */
internal data class StoryHues(val main: Float, val second: Float) {
    fun turned() = StoryHues(second, main)
}

/** What a slide takes from the artwork, and whether its ground is a light one */
internal data class StoryLook(val hues: StoryHues, val light: Boolean)

/** The colours of a slide in that look: what was light on a dark ground gets dark on a light one, and the other way around */
internal fun StoryInk.hued(hues: StoryHues, light: Boolean): StoryInk {
    val own = Oklch.of(ground)
    val same = light == own.l > LIGHT
    val under = when {
        !same -> if (light) Oklch(.85f, .16f, hues.main) else Oklch(.36f, .13f, hues.main)
        light -> own.copy(l = min(own.l, .87f), c = max(own.c, .11f), h = hues.main)
        else -> own.copy(h = hues.main)
    }.color()
    fun over(color: Int, hue: Float, least: Double): Int {
        val was = Oklch.of(color)
        var now = if (same) was.copy(h = hue) else was.copy(l = if (light) .47f else .85f, h = hue)
        // (the same lightness isn't quite the same contrast in every hue)
        while (storyContrast(now.color(), under) < least && now.l in .06f..<.98f) now = now.copy(l = now.l + if (light) -.02f else .02f)
        return now.color()
    }
    // (a yellow dark enough for a light ground is brown)
    val accent = if (light && hues.second in YELLOW_FROM..YELLOW_TO) hues.main else hues.second
    return StoryInk(under, if (light) over(DARK, hues.main, 9.0) else if (same) text else CREAM, over(key, accent, 3.4), over(gold, accent, 1.8))
}

/** [color] in the hue of the artwork, as light and as strong as it was */
internal fun Int.hued(hue: Float?): Int = if (hue == null) this else Oklch.of(this).copy(h = hue).color()

/**
 * The slides that take theirs from the artwork, with the titles it can come from. The others are about the whole year and keep
 * their own.
 */
internal fun storyArtwork(slide: StorySlide): List<StatsTitle> = when (slide) {
    is StorySlide.Top -> listOf(slide.title)
    is StorySlide.Binge -> listOf(slide.title)
    is StorySlide.Oldest -> listOf(slide.title)
    is StorySlide.Changed -> listOf(slide.title)
    is StorySlide.Left -> listOf(slide.title)
    is StorySlide.Actor -> slide.titles
    is StorySlide.Director -> slide.titles
    else -> emptyList()
}

/**
 * The look of each slide: of its titles the first whose colour isn't the one beside it, else that artwork's other colour. When
 * there is no other, the ground is dark beside a light one and light beside a dark one, so two slides in a row never look the
 * same. A yellow is always light: a dark one is only mud. One without a colour (black and white, or it didn't load) isn't here.
 */
internal fun storyLooks(slides: List<StorySlide>, of: (StatsTitle) -> StoryHues?): Map<StorySlide, StoryLook> {
    val all = LinkedHashMap<StorySlide, StoryLook>()
    var before: Ground? = null
    slides.forEachIndexed { i, slide ->
        val found = storyArtwork(slide).mapNotNull(of)
        val after = slides.getOrNull(i + 1)?.takeIf { storyArtwork(it).isEmpty() }?.let(::ownGround)
        val beside = listOfNotNull(before, after)
        fun fits(hues: StoryHues) = beside.none { apart(hues.main, it.hue) < NEAR }
        val hues = found.firstOrNull(::fits) ?: found.map { it.turned() }.firstOrNull(::fits) ?: found.firstOrNull()
        before = if (hues == null) ownGround(slide) else {
            val same = beside.firstOrNull { apart(hues.main, it.hue) < NEAR }
            val light = hues.main in YELLOW_FROM..YELLOW_TO || (if (same != null) !same.light else ownGround(slide).light)
            all[slide] = StoryLook(hues, light)
            Ground(hues.main, light)
        }
    }
    return all
}

private class Ground(val hue: Float, val light: Boolean)

/** Without artwork, as the slides have it themselves (for ChangedArt: what it turns into) */
private fun ownGround(slide: StorySlide) = when (slide) {
    is StorySlide.Year -> Ground(33f, false)
    is StorySlide.Hours -> Ground(85f, true)
    is StorySlide.Week -> Ground(168f, false)
    is StorySlide.Clock -> Ground(275f, false)
    is StorySlide.Top -> Ground(82f, true)
    is StorySlide.Binge -> Ground(2f, true)
    is StorySlide.Genres -> Ground(247f, true)
    is StorySlide.Oldest -> Ground(266f, false)
    is StorySlide.Changed -> Ground(77f, true)
    is StorySlide.Left -> Ground(118f, true)
    is StorySlide.Actor -> Ground(195f, false)
    is StorySlide.Director -> Ground(294f, false)
    is StorySlide.End -> Ground(286f, false)
}

/** The strongest hues of a picture's [dots] (ARGB). null: it has no colour to speak of */
internal fun pictureHues(dots: IntArray): StoryHues? {
    val weight = FloatArray(BINS)
    val x = FloatArray(BINS)
    val y = FloatArray(BINS)
    var strong = 0
    val every = max(1, dots.size / 6_000)
    var seen = 0
    for (i in dots.indices step every) {
        if (dots[i] ushr 24 < 128) continue
        seen++
        val dot = Oklch.of(dots[i])
        if (dot.c < .045f || dot.l !in .16f..<.97f) continue
        strong++
        // (skin is in most posters: a colour counts for how strong it is, more than for how much there is of it)
        val w = dot.c * dot.c * dot.c
        val bin = (dot.h / 360f * BINS).toInt().coerceIn(0, BINS - 1)
        weight[bin] += w
        x[bin] += w * cos(dot.h.rad)
        y[bin] += w * sin(dot.h.rad)
    }
    if (seen == 0 || strong < seen * .03f) return null
    fun around(bin: Int) = weight[(bin + BINS - 1) % BINS] * .5f + weight[bin] + weight[(bin + 1) % BINS] * .5f
    fun hue(bin: Int): Float {
        val near = listOf((bin + BINS - 1) % BINS, bin, (bin + 1) % BINS)
        return atan2(near.sumOf { y[it].toDouble() }, near.sumOf { x[it].toDouble() }).toFloat().deg
    }
    val first = weight.indices.maxBy(::around)
    val main = hue(first)
    val other = weight.indices.filter { weight[it] > 0f && apart(hue(it), main) >= NEAR * 1.5f }.maxByOrNull(::around)
    return StoryHues(main, if (other != null && around(other) > around(first) * .08f) hue(other) else main)
}

/** Björn Ottosson's Oklab, as lightness, strength and hue */
internal data class Oklch(val l: Float, val c: Float, val h: Float) {
    /** As strong as a screen can show it at this lightness */
    fun color(): Int {
        rgb(c)?.let { return it }
        var low = 0f
        var high = c
        repeat(12) { ((low + high) / 2).let { if (rgb(it) != null) low = it else high = it } }
        return rgb(low) ?: if (l > .5f) 0xFFFFFFFF.toInt() else 0xFF000000.toInt()
    }

    private fun rgb(c: Float): Int? {
        val a = c * cos(h.rad)
        val b = c * sin(h.rad)
        val x = (l + .3963377774f * a + .2158037573f * b).pow(3)
        val y = (l - .1055613458f * a - .0638541728f * b).pow(3)
        val z = (l - .0894841775f * a - 1.2914855480f * b).pow(3)
        var all = 255
        for (v in floatArrayOf(4.0767416621f * x - 3.3077115913f * y + .2309699292f * z, -1.2684380046f * x + 2.6097574011f * y - .3413193965f * z, -.0041960863f * x - .7034186147f * y + 1.7076147010f * z)) {
            if (v < -.0015f || v > 1.0015f) return null
            val s = v.coerceIn(0f, 1f).let { if (it <= .0031308f) it * 12.92f else 1.055f * it.pow(1 / 2.4f) - .055f }
            all = all shl 8 or (s * 255 + .5f).toInt().coerceIn(0, 255)
        }
        return all
    }

    companion object {
        fun of(color: Int): Oklch {
            fun part(shift: Int) = (color shr shift and 255).let { LINEAR[it] }
            val r = part(16)
            val g = part(8)
            val b = part(0)
            val x = cbrt(.4122214708f * r + .5363325363f * g + .0514459929f * b)
            val y = cbrt(.2119034982f * r + .6806995451f * g + .1073969566f * b)
            val z = cbrt(.0883024619f * r + .2817188376f * g + .6299787005f * b)
            val u = 1.9779984951f * x - 2.4285922050f * y + .4505937099f * z
            val v = .0259040371f * x + .7827717662f * y - .8086757660f * z
            return Oklch(.2104542553f * x + .7936177850f * y - .0040720468f * z, hypot(u, v), atan2(v, u).deg)
        }

        private val LINEAR = FloatArray(256) { (it / 255f).let { v -> if (v <= .04045f) v / 12.92f else ((v + .055f) / 1.055f).pow(2.4f) } }
    }
}

private val Float.rad get() = this * PI_F / 180f
private val Float.deg get() = (this * 180f / PI_F).let { if (it < 0f) it + 360f else it }
/** Between two hues, the short way around */
private fun apart(a: Float, b: Float) = (abs(a - b) % 360f).let { min(it, 360f - it) }

private const val BINS = 24
/** Closer than this two hues are the same colour */
private const val NEAR = 28f
/** A ground lighter than this has dark words */
private const val LIGHT = .65f
private const val YELLOW_FROM = 68f
private const val YELLOW_TO = 122f
