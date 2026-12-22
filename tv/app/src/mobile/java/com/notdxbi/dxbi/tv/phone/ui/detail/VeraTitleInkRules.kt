package com.notdxbi.dxbi.tv.phone.ui.detail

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
 * [cover]: how much of its own box it fills. [inner]: its edges between two colours inside the ink, next to its
 * edges against nothing.
 */
internal data class VeraLogoInk(val light: Float, val cover: Float, val inner: Float) {
    /**
     * Its letters are drawn by a second colour (Spider-Verse's red on black): they read as they are, and painted would
     * become one white blob. Measured on 79 dark logos of popular titles: these start at .25 (NCIS), plain ones stay
     * under .12.
     */
    val edged: Boolean get() = inner >= .2f

    /** Its shape alone still spells the title: a filled box starts at .95, the fullest plain wordmark (Hen) is .82 */
    val paints: Boolean get() = cover < .9f

    /** How the logo itself is shown, being dark and with no white one in hand */
    val own: VeraLogoLook get() = veraLogoLook(dark = true, white = false, edged = edged, paints = paints)

    /** A white logo: nearly all of it light, and letters rather than a white box */
    val white: Boolean get() = light >= .85f && cover < .9f
}

/** The width a logo is measured at */
internal const val VERA_INK_WIDTH = 160

private const val SOLID = 128

/** [px] (ARGB, [w] × [h], row by row, clear margins trimmed) measured; null when nothing is drawn */
internal fun veraLogoInk(px: IntArray, w: Int, h: Int): VeraLogoInk? {
    val lum = FloatArray(w * h) { i -> if ((px[i] ushr 24) >= SOLID) veraLinearLum(px[i]) else -1f }
    var solid = 0
    var light = 0
    for (l in lum) if (l >= 0f) {
        solid++
        if (l > .5f) light++
    }
    if (solid == 0) return null
    var inner = 0
    var outer = 0
    fun edge(a: Float, b: Float) {
        if (a < 0f && b < 0f) return
        if (a < 0f || b < 0f) outer++
        else if ((maxOf(a, b) + .05f) / (minOf(a, b) + .05f) >= 3f) inner++
    }
    // (two apart: an edge between two colours is softened over the pixel in the middle)
    for (y in 0 until h) for (x in 0 until w) {
        val a = lum[y * w + x]
        if (x + 2 < w) edge(a, lum[y * w + x + 2])
        if (y + 2 < h) edge(a, lum[(y + 2) * w + x])
    }
    return VeraLogoInk(light / solid.toFloat(), solid / (w * h).toFloat(), inner / maxOf(outer, 1).toFloat())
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

/** What was decided for a dark logo: [url] is the white one's, [own] what stands in without it (or should it not load) */
internal data class VeraLogoChoice(val own: VeraLogoLook, val url: String? = null) {
    val look: VeraLogoLook get() = if (url != null) VeraLogoLook.White else own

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
