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

// The colours of a slide about one title, or one person, come from the artwork. The ground is a calm one, so the artwork stays the
// strongest thing on the slide; the headline's colour is the picture's other colour. Lightness and strength (in OKLCH, where that is
// what the eye sees) are always the same, so what can be read in one hue can be read in all.

/** The two hues of a picture, in degrees: one for the ground and one for the headline. A picture of one colour has it twice */
internal data class StoryHues(val ground: Float, val accent: Float) {
    fun turned() = StoryHues(accent, ground)
}

/** What a slide takes from the artwork, and whether its ground is a light one */
internal data class StoryLook(val hues: StoryHues, val light: Boolean) {
    val ink: StoryInk by lazy {
        val ground = when {
            light -> Oklch(.915f, if (brown(hues.ground)) .038f else .03f, hues.ground)
            brown(hues.ground) -> Oklch(.26f, .03f, hues.ground)
            else -> Oklch(.3f, .05f, hues.ground)
        }.color()
        // (the same lightness isn't quite the same contrast in every hue)
        var accent = if (light) Oklch(.48f, .125f, whenDark(hues.accent)) else Oklch(.83f, .105f, whenLight(hues.accent))
        while (storyContrast(accent.color(), ground) < 4.0 && accent.l in .1f..<.98f) accent = accent.copy(l = accent.l + if (light) -.02f else .02f)
        val key = accent.color()
        StoryInk(ground, if (light) Oklch(.21f, .03f, hues.ground).color() else CREAM, key, key)
    }
}

/** A dark yellow is brown and a dark lime is olive: next to artwork they look like mud, so they go to rust and to green */
private fun whenDark(hue: Float) = when (hue) {
    in 45f..<105f -> 45f
    in 105f..<145f -> 150f
    else -> hue
}

/** A light orange is salmon: gold is what it looks like in a film */
private fun whenLight(hue: Float) = if (hue in 30f..75f) 75f else hue

private fun brown(hue: Float) = hue in 15f..140f

/** [color] in the hue of the artwork: as light as it was, and calm */
internal fun Int.hued(hue: Float?): Int = if (hue == null) this else Oklch.of(this).let { it.copy(c = min(it.c, .06f), h = hue) }.color()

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
 * The look of each slide: of its titles' colours the ones that differ most from the slides beside it. Light and dark take turns, a
 * dark ground is brown only when there's nothing else, and the title a slide is about most goes first. A slide whose artwork has no
 * colour (black and white, or it didn't load) isn't here.
 */
internal fun storyLooks(slides: List<StorySlide>, of: (StatsTitle) -> StoryHues?): Map<StorySlide, StoryLook> {
    val all = LinkedHashMap<StorySlide, StoryLook>()
    val before = ArrayList<Ground>()
    slides.forEachIndexed { i, slide ->
        val found = storyArtwork(slide).mapNotNull(of)
        val after = slides.getOrNull(i + 1)?.takeIf { storyArtwork(it).isEmpty() && it !is StorySlide.End }?.let(::ownGround)
        fun fits(look: StoryLook): Float {
            val here = Ground(look.hues.ground, look.light)
            return here.from(before.lastOrNull()) + here.from(after) + before.getOrNull(i - 2).let { if (it == null) 0f else apart(here.hue, it.hue) * .5f } -
                (if (!look.light && brown(here.hue)) 1.1f else 0f) - found.indexOfFirst { it == look.hues || it.turned() == look.hues } * .03f
        }
        // (a change of mind goes from dark to light by itself)
        val lights = if (slide is StorySlide.Changed) listOf(true) else listOf(ownGround(slide).light, !ownGround(slide).light)
        val look = found.flatMap { listOf(it, it.turned()) }.flatMap { hues -> lights.map { StoryLook(hues, it) } }.maxByOrNull(::fits)
        if (look != null) all[slide] = look
        before += if (look == null) ownGround(slide) else Ground(look.hues.ground, look.light)
    }
    return all
}

private class Ground(val hue: Float, val light: Boolean) {
    fun from(o: Ground?) = if (o == null) 0f else apart(hue, o.hue) + if (light != o.light) 1.2f else 0f
}

/** How different two grounds' hues are: 0 to 1 */
private fun apart(a: Float, b: Float) = min(between(a, b), 60f) / 60f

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

/**
 * The two hues of a picture's [dots] (ARGB): its strongest colour, and the one there is most of beside that. The cooler of the two is
 * for the ground, as in most posters. null: it has no colour to speak of
 */
internal fun pictureHues(dots: IntArray): StoryHues? {
    val strong = Hues()
    val most = Hues()
    val every = max(1, dots.size / 6_000)
    var seen = 0
    for (i in dots.indices step every) {
        if (dots[i] ushr 24 < 128) continue
        seen++
        val dot = Oklch.of(dots[i])
        if (dot.c < .02f || dot.l !in .12f..<.97f) continue
        most.add(dot.h, dot.c)
        // (skin is in most posters: here a colour counts for how strong it is, more than for how much there is of it)
        if (dot.c >= .045f && dot.l > .16f) strong.add(dot.h, dot.c * dot.c * dot.c)
    }
    if (seen == 0 || strong.count < seen * .03f) return null
    val one = strong.top { true } ?: return null
    val other = most.top { between(it, one) >= 45f }?.takeIf { most.around(it) >= most.all * .1f } ?: one
    return if (between(other, WARM) > between(one, WARM)) StoryHues(other, one) else StoryHues(one, other)
}

/** How much there is of each hue, in steps of 15 degrees */
private class Hues {
    private val weight = FloatArray(BINS)
    private val x = FloatArray(BINS)
    private val y = FloatArray(BINS)
    var count = 0
        private set
    val all get() = weight.sum()

    fun add(hue: Float, w: Float) {
        val bin = bin(hue)
        count++
        weight[bin] += w
        x[bin] += w * cos(hue.rad)
        y[bin] += w * sin(hue.rad)
    }

    private fun bin(hue: Float) = (hue / 360f * BINS).toInt().coerceIn(0, BINS - 1)
    private fun near(bin: Int) = listOf((bin + BINS - 1) % BINS, bin, (bin + 1) % BINS)
    private fun around(bin: Int) = near(bin).let { (a, b, c) -> weight[a] * .5f + weight[b] + weight[c] * .5f }
    private fun hue(bin: Int) = near(bin).let { all -> atan2(all.sumOf { y[it].toDouble() }, all.sumOf { x[it].toDouble() }).toFloat().deg }
    fun around(hue: Float) = around(bin(hue))
    fun top(fits: (Float) -> Boolean): Float? = weight.indices.filter { weight[it] > 0f && fits(hue(it)) }.maxByOrNull(::around)?.let(::hue)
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
private fun between(a: Float, b: Float) = (abs(a - b) % 360f).let { min(it, 360f - it) }

private const val BINS = 24
/** The middle of the warm hues */
private const val WARM = 55f
