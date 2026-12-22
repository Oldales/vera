package com.notdxbi.dxbi.tv.phone.ui.detail

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

// What a title's page does with a dark logo (VeraTitleInk.kt), kept free of Android for the JVM tests
// (VeraTitleInkTest.kt). Proved in vera/proofs/TitleLogoSpec.lean.

/** How a title's logo is shown on its page */
internal enum class VeraLogoLook {
    /** The addon's logo in its own colours */
    AsIs,

    /** Another logo of the title, a white one */
    White,

    /** The addon's logo, painted white */
    Painted,

    /** The title in white words */
    Written,
}

internal fun veraLogoLook(dark: Boolean, white: Boolean, edged: Boolean, paints: Boolean): VeraLogoLook = when {
    !dark -> VeraLogoLook.AsIs
    white -> VeraLogoLook.White
    edged -> VeraLogoLook.AsIs
    paints -> VeraLogoLook.Painted
    else -> VeraLogoLook.Written
}

/**
 * A logo's ink, measured on a small copy without its clear margins. [light]: the share of it that is near white.
 * [strong]: the share painting leaves at half or more. [outline]: its edges against nothing, for its size, whatever
 * its shape: a disc is 9. [inner]: its edges between two colours inside the ink, next to those against nothing.
 * [lum]: how bright it is on average. [apart]: it is two or more shapes, none of them a speck.
 */
internal data class VeraLogoInk(
    val light: Float,
    val strong: Float,
    val outline: Float,
    val inner: Float,
    val lum: Float,
    val apart: Boolean,
) {
    /** Too dark to read over a title's art */
    val dark: Boolean get() = lum < .10f

    /**
     * Its letters are drawn by a second colour (Spider-Verse's red on black): they read as they are, and painted would
     * become one white blob. Measured on 79 dark logos of popular titles: these start at .20 (NCIS), plain ones stay
     * under .11.
     */
    val edged: Boolean get() = inner >= .15f

    /**
     * It has letters, not only a plate: a disc, a box or a pill is 9 to 12, a star 16, the plainest wordmark among
     * the popular titles (Hen) 22. A bold title of two letters (IT, F1) is under that too, but no plate comes in two.
     */
    private val letters: Boolean get() = outline >= 18f || apart

    /**
     * Its shape alone still spells the title, and is drawn firmly enough to be seen once painted (the thinnest
     * strokes among those logos leave .53 of it strong)
     */
    val paints: Boolean get() = letters && strong >= .3f

    /** How the logo itself is shown, being dark and with no white one in hand */
    val own: VeraLogoLook get() = veraLogoLook(dark = true, white = false, edged = edged, paints = paints)

    /** A white logo: nearly all of it near white (gold and yellow are bright too, but not white), and letters */
    val white: Boolean get() = light >= .85f && letters

    companion object {
        /** A picture with nothing drawn in it */
        val NONE = VeraLogoInk(0f, 0f, 0f, 0f, lum = 1f, apart = false)
    }
}

/** The width a logo is measured at */
internal const val VERA_INK_WIDTH = 160

private const val SOLID = 128

/** The alpha [veraPaintWhite] leaves at half */
private const val STRONG = 176

/** Near white: no colour channel under this */
private const val NEAR_WHITE = 190

/** [px] (ARGB, [w] × [h], row by row, clear margins trimmed) measured; null when nothing is drawn */
internal fun veraLogoInk(px: IntArray, w: Int, h: Int): VeraLogoInk? {
    val lum = FloatArray(w * h) { i -> if ((px[i] ushr 24) >= SOLID) veraLinearLum(px[i]) else -1f }
    var solid = 0
    var light = 0
    var strong = 0
    var sum = 0f
    for (l in lum) if (l >= 0f) sum += l
    for (c in px) if ((c ushr 24) >= SOLID) {
        solid++
        if ((c ushr 24) >= STRONG) strong++
        if (minOf((c shr 16) and 255, (c shr 8) and 255, c and 255) >= NEAR_WHITE) light++
    }
    if (solid == 0) return null
    var inner = 0
    var outer = 0
    fun at(x: Int, y: Int) = if (x in 0 until w && y in 0 until h) lum[y * w + x] else -1f
    fun edge(a: Float, b: Float) {
        if (a < 0f && b < 0f) return
        if (a < 0f || b < 0f) outer++
        else if ((maxOf(a, b) + .05f) / (minOf(a, b) + .05f) >= 3f) inner++
    }
    // (two apart: an edge between two colours is softened over the pixel in the middle. From outside the picture:
    // letters touch its sides)
    for (y in -2 until h) for (x in -2 until w) {
        val a = at(x, y)
        edge(a, at(x + 2, y))
        edge(a, at(x, y + 2))
    }
    val n = solid.toFloat()
    return VeraLogoInk(
        light / n, strong / n, outer / kotlin.math.sqrt(n), inner / outer.toFloat(),
        lum = sum / n, apart = veraInkApart(lum, w, h, solid),
    )
}

/** Whether the ink (0 and up in [lum]) is two shapes or more that each hold a tenth of it: a dot or a (TM) isn't one */
private fun veraInkApart(lum: FloatArray, w: Int, h: Int, solid: Int): Boolean {
    val seen = BooleanArray(w * h)
    val stack = IntArray(w * h)
    var shapes = 0
    for (start in lum.indices) {
        if (seen[start] || lum[start] < 0f) continue
        var top = 0
        var size = 0
        fun push(i: Int) {
            if (seen[i] || lum[i] < 0f) return
            seen[i] = true
            stack[top++] = i
        }
        push(start)
        while (top > 0) {
            val i = stack[--top]
            size++
            val x = i % w
            if (x > 0) push(i - 1)
            if (x < w - 1) push(i + 1)
            if (i >= w) push(i - w)
            if (i < w * (h - 1)) push(i + w)
        }
        if (size * 10 >= solid && ++shapes == 2) return true
    }
    return false
}

private val linear = FloatArray(256) { c ->
    val v = c / 255f
    if (v <= .04045f) v / 12.92f else Math.pow(((v + .055f) / 1.055f).toDouble(), 2.4).toFloat()
}

private fun veraLinearLum(c: Int): Float =
    .2126f * linear[(c shr 16) and 255] + .7152f * linear[(c shr 8) and 255] + .0722f * linear[c and 255]

/**
 * Paints a logo white (a colour matrix). Its faint pixels go: many logos carry a soft dark shadow, which painted
 * along would be a white glow. What's drawn at 3/8 or less is dropped, full ink stays full, edges stay smooth.
 */
internal val veraPaintWhite: FloatArray = floatArrayOf(
    0f, 0f, 0f, 0f, 255f,
    0f, 0f, 0f, 0f, 255f,
    0f, 0f, 0f, 0f, 255f,
    0f, 0f, 0f, 1.6f, -.6f * 255f,
)

/** TMDB's own copy of one of its logos: the page draws it bigger than the 500 px copy it's chosen by */
internal fun veraFullLogo(url: String): String = url.replace("/t/p/w500/", "/t/p/original/")

/** The first white one of [logos] ([url], or null), and whether every logo that could have been it was [seen] */
internal data class VeraWhiteSearch(val url: String?, val seen: Boolean)

/**
 * Looks for a white logo in [logos], best first and two at a time, no further than the first pair with one.
 * Null [logos]: TMDB didn't answer. [measure] is null for a picture that didn't load.
 */
internal suspend fun veraFindWhite(logos: List<String>?, measure: suspend (String) -> VeraLogoInk?): VeraWhiteSearch {
    var seen = logos != null
    for (pair in logos.orEmpty().chunked(2)) {
        val inks = coroutineScope { pair.map { u -> async { measure(u) } }.awaitAll() }
        if (inks.any { it == null }) seen = false
        pair.indices.firstOrNull { inks[it]?.white == true }?.let { return VeraWhiteSearch(veraFullLogo(pair[it]), true) }
    }
    return VeraWhiteSearch(null, seen)
}

/** What was decided for a dark logo: [url] is the white one's, [own] what stands in without it (or should it not load) */
internal data class VeraLogoChoice(val own: VeraLogoLook, val url: String? = null) {
    val look: VeraLogoLook
        get() = veraLogoLook(dark = true, white = url != null, edged = own == VeraLogoLook.AsIs, paints = own == VeraLogoLook.Painted)

    fun withoutWhite() = VeraLogoChoice(own)

    fun saved(at: Long): String = "$at|${own.name}|${url.orEmpty()}"

    companion object {

        /** [raw] as [saved] wrote it; null when it isn't, or is older than [ttlMs] */
        fun read(raw: String?, now: Long, ttlMs: Long): VeraLogoChoice? {
            val p = raw?.split('|', limit = 3)?.takeIf { it.size == 3 } ?: return null
            val at = p[0].toLongOrNull() ?: return null
            if (now - at !in 0..ttlMs) return null
            val own = VeraLogoLook.entries.firstOrNull { it.name == p[1] && it != VeraLogoLook.White } ?: return null
            return VeraLogoChoice(own, p[2].takeIf { it.startsWith("https://") })
        }
    }
}
