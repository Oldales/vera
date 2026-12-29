package com.notdxbi.dxbi.tv.phone.ui.detail

import com.notdxbi.dxbi.tv.phone.Title
import kotlin.math.sqrt

// The title page's hero (VeraFilmPage.kt), kept free of Compose for the JVM tests (VeraHeroTest.kt).

/** One of About's textless posters, best first, and a small copy to compare with the card's (VeraHeroPick.kt) */
data class VeraHeroCandidate(val url: String, val thumb: String)

/**
 * Whether the hero opens tall, a choice kept while the page is open. With About known (fetched while the card was
 * on screen, or on an earlier visit): tall only for a textless poster, else the backdrop's short frame (a poster with
 * words would show the title twice under the logo). About still coming: tall when the card has a poster to show
 * meanwhile. With nothing else to show, tall.
 */
internal fun veraHeroPortrait(wide: Boolean, titleWide: Boolean, poster: String?, background: String?, about: VeraAbout?): Boolean = when {
    wide || titleWide -> false
    about != null -> about.heroPoster != null || background == null
    else -> poster != null || background == null
}

/** The art under the hero, best first: tall, the card's poster (shown while the textless one loads); short, the backdrop */
internal fun veraHeroBase(portrait: Boolean, t: Title): List<String> =
    if (portrait) listOfNotNull(t.poster?.takeUnless { it == t.background }, t.art, t.backdrop)
    else listOfNotNull(t.background, t.backdrop, t.art)

private val tmdbImageFile = Regex("^https://image\\.tmdb\\.org/t/p/[a-z0-9]+/([A-Za-z0-9_.-]+)$")

/** The TMDB filename portion of [url] (ignoring size like `w342` vs `w780`), or null for non-TMDB URLs. */
internal fun veraTmdbImageFile(url: String?): String? =
    url?.let { tmdbImageFile.find(it)?.groupValues?.get(1) }

/** True when [a] and [b] are TMDB image URLs pointing to the exact same file (any size). */
internal fun veraSameTmdbImage(a: String?, b: String?): Boolean {
    val fa = veraTmdbImageFile(a) ?: return false
    val fb = veraTmdbImageFile(b) ?: return false
    return fa == fb
}

/**
 * First hero candidate that isn't already known to be the exact same TMDB file as [card],
 * so speculative prefetching downloads the candidate likely to win instead of a guaranteed duplicate.
 */
internal fun veraFirstDistinctHeroCandidate(card: String?, candidates: List<VeraHeroCandidate>): VeraHeroCandidate? =
    candidates.firstOrNull { !veraSameTmdbImage(card, it.url) } ?: candidates.firstOrNull()

/** Pure decision outcome for [veraResolveHeroChoice]. */
internal data class VeraHeroChoice(val url: String?, val decided: Boolean)

/**
 * Pure hero-candidate selection rule (`PrefetchQueueSpec.provisional_wide_prefix_is_first_in_full`):
 * - When [provisional] is true (wide-TMDB-only list while TVDB is still pending), only a candidate
 *   actually compared and found distinct (`!sameArt`) may win and be cached; if all wide candidates
 *   matched the card (or any earlier comparison failed), returns `VeraHeroChoice(null, decided = false)`
 *   so nothing is cached to disk and TVDB posters get their turn.
 * - When [provisional] is false (final list), falls back to the first candidate if all matched.
 */
internal fun veraResolveHeroChoice(
    firstDistinctUrl: String?,
    fallbackUrl: String?,
    allPriorCompared: Boolean,
    provisional: Boolean,
): VeraHeroChoice = if (provisional) {
    if (firstDistinctUrl != null && allPriorCompared) {
        VeraHeroChoice(firstDistinctUrl, decided = true)
    } else {
        VeraHeroChoice(null, decided = false)
    }
} else {
    val picked = firstDistinctUrl ?: fallbackUrl
    VeraHeroChoice(picked, decided = allPriorCompared && picked != null)
}

/** Whether a TMDB poster has words on it (its title, mostly), as About's TMDB images say; null: not known */
internal fun veraPosterWorded(url: String?, about: VeraAbout?): Boolean? {
    val file = veraTmdbImageFile(url) ?: return null
    return about?.posterText?.get(file)
}

/** Where Jev found the faces on a hero poster, as fractions of its height from the top (VeraHeroFrame.kt) */
data class VeraHeroFace(val top: Float, val bottom: Float)

// (a face box can run down the whole figure: its top is what Jev gets right; at most this much counts as the face)
private const val FACE_MAX = 0.2f
// (where the face's middle goes in the frame: in its upper part, clear of the logo at the bottom)
private const val FACE_AT = 0.38f
// (room kept above the top of the face)
private const val FACE_MARGIN = 0.04f

/**
 * The hero's vertical alignment (-1: the poster's top, 1: its bottom) for a poster of [imageAspect] (height / width)
 * cropped to a frame of [frameAspect]: with [face] known, the faces sit in the frame's upper part with room above them;
 * without, [fallback].
 */
internal fun veraHeroBias(face: VeraHeroFace?, imageAspect: Float, frameAspect: Float, fallback: Float): Float {
    if (face == null || imageAspect <= 0f || frameAspect <= 0f) return fallback
    val visible = frameAspect / imageAspect
    if (visible >= 0.99f) return fallback
    val crop = 1f - visible
    val top = face.top.coerceIn(0f, 1f)
    val bottom = face.bottom.coerceIn(top, minOf(1f, top + FACE_MAX))
    val wanted = (top + bottom) / 2f - FACE_AT * visible
    val offset = minOf(wanted, top - FACE_MARGIN).coerceIn(0f, crop)
    return 2f * offset / crop - 1f
}

/**
 * Jev's answer to VeraHeroFrame's question: the face box when it's sure there's a face (else none, and the hero keeps
 * its usual crop). Null: no usable answer (asked again next time).
 */
internal fun veraHeroFaceFrom(answers: org.json.JSONObject?): Result<VeraHeroFace?>? {
    val has = answers?.optJSONObject("hasFace")?.optDouble("noul", Double.NaN) ?: return null
    if (has.isNaN()) return null
    if (has < 0.6) return Result.success(null)
    val box = answers.optJSONObject("face")?.optJSONObject("box") ?: return null
    val top = box.optDouble("top", Double.NaN)
    val bottom = box.optDouble("bottom", Double.NaN)
    if (top.isNaN() || bottom.isNaN() || top < 0.0 || bottom > 1.0 || bottom <= top) return null
    return Result.success(VeraHeroFace(top.toFloat(), bottom.toFloat()))
}

/**
 * Whether two posters are the same artwork (the card's poster and a textless copy of it, recoloured or recropped a
 * little), for the title page to show a different picture in its hero (VeraHeroPick.kt). Pure Kotlin for the JVM
 * tests (VeraHeroSimilarityTest.kt).
 *
 * The middle of each poster (5–75 % down: a title is usually printed above or below it) is shrunk to 20 × 30 grey
 * pixels, its histogram equalized (so a regrade doesn't count), and the two compared by normalized correlation at
 * the best of a few pixels' shift (so a slightly different crop doesn't either). Measured on TMDB's textless
 * posters for six titles (48 posters) against their Cinemeta cards: the same artwork scored 0.70–0.94 (a darker
 * or regraded copy included), different pictures 0.61 at most. [SAME_ART] sits between. A much closer crop of the
 * same photo (0.56) counts as different: comparing zoomed-in middles too caught it but also took a different
 * poster for the same, so it isn't done.
 */
internal object VeraHeroSimilarity {
    const val SAME_ART = 0.65f
    private const val W = 20
    private const val H = 30
    private const val TOP = 0.05f
    private const val BOTTOM = 0.75f
    private const val SHIFT = 2

    /** Whether two posters' [signature]s are the same artwork */
    fun sameArt(a: FloatArray, b: FloatArray): Boolean = similarity(a, b) >= SAME_ART

    /** [argb] (row by row, [width] × [height]): the poster's middle, ready for [similarity] */
    fun signature(argb: IntArray, width: Int, height: Int): FloatArray? {
        if (width <= 0 || height <= 0 || argb.size < width * height) return null
        val by0 = (height * TOP).toInt()
        val bandH = ((height * BOTTOM).toInt() - by0).coerceAtLeast(1)
        val x0 = 0
        val cropW = width
        val grey = FloatArray(W * H)
        // (each cell the average of the pixels it covers)
        for (cy in 0 until H) {
            val sy0 = by0 + cy * bandH / H
            val sy1 = (by0 + (cy + 1) * bandH / H).coerceAtLeast(sy0 + 1).coerceAtMost(height)
            for (cx in 0 until W) {
                val sx0 = x0 + cx * cropW / W
                val sx1 = (x0 + (cx + 1) * cropW / W).coerceAtLeast(sx0 + 1).coerceAtMost(width)
                var sum = 0f
                var n = 0
                for (y in sy0 until sy1) for (x in sx0 until sx1) {
                    val p = argb[y * width + x]
                    sum += .299f * ((p shr 16) and 255) + .587f * ((p shr 8) and 255) + .114f * (p and 255)
                    n++
                }
                grey[cy * W + cx] = if (n > 0) sum / n else 0f
            }
        }
        return normalize(equalize(grey))
    }

    /** How alike two posters' middles are: 1 the same, around 0 unrelated (the best of a few pixels' shift) */
    fun similarity(a: FloatArray, b: FloatArray): Float {
        var best = -1f
        for (dy in -SHIFT..SHIFT) {
            val yaOff = maxOf(0, dy)
            val ybOff = maxOf(0, -dy)
            val rows = H - maxOf(yaOff, ybOff)
            if (rows <= 0) continue
            for (dx in -SHIFT..SHIFT) {
                val xaOff = maxOf(0, dx)
                val xbOff = maxOf(0, -dx)
                val cols = W - maxOf(xaOff, xbOff)
                if (cols <= 0) continue
                val n = rows * cols
                var sumA = 0.0
                var sumB = 0.0
                for (r in 0 until rows) {
                    val rowA = (r + yaOff) * W + xaOff
                    val rowB = (r + ybOff) * W + xbOff
                    for (c in 0 until cols) {
                        sumA += a[rowA + c]
                        sumB += b[rowB + c]
                    }
                }
                val ma = (sumA / n).toFloat()
                val mb = (sumB / n).toFloat()
                var num = 0f
                var da = 0f
                var db = 0f
                for (r in 0 until rows) {
                    val rowA = (r + yaOff) * W + xaOff
                    val rowB = (r + ybOff) * W + xbOff
                    for (c in 0 until cols) {
                        val x = a[rowA + c] - ma
                        val y = b[rowB + c] - mb
                        num += x * y
                        da += x * x
                        db += y * y
                    }
                }
                val corr = num / (sqrt(da * db).coerceAtLeast(1e-6f))
                if (corr > best) best = corr
            }
        }
        return best
    }

    // (by whole grey levels, as an 8-bit picture's histogram is: a flat area stays flat instead of its rounding
    // differences being spread over the whole range)
    private fun equalize(v: FloatArray): FloatArray {
        val level = IntArray(v.size) { v[it].toInt().coerceIn(0, 255) }
        val count = IntArray(256)
        for (l in level) count[l]++
        val rank = FloatArray(256)
        var below = 0
        for (l in 0 until 256) {
            rank[l] = (below + (count[l] - 1) / 2f) / (v.size - 1).coerceAtLeast(1)
            below += count[l]
        }
        return FloatArray(v.size) { rank[level[it]] }
    }

    private fun normalize(v: FloatArray): FloatArray {
        if (v.isEmpty()) return FloatArray(0)
        var sum = 0.0
        for (x in v) sum += x
        val mean = (sum / v.size).toFloat()
        var varSum = 0.0
        for (x in v) {
            val d = x - mean
            varSum += d * d
        }
        val sd = sqrt(varSum / v.size).toFloat().coerceAtLeast(1e-6f)
        return FloatArray(v.size) { (v[it] - mean) / sd }
    }
}

// (fainter than this is a shadow's last wisp or the encoder's noise: not part of the logo)
private const val INK_ALPHA = 8

/**
 * Shared inward edge-scan over rows provided by [rowAt]: scans from top/bottom until the first ink row, then
 * inward from left/right over `[top..bottom]`. Returns `[left, top, right, bottom]` (right/bottom exclusive),
 * or null when empty or when every margin is under 2% of the smaller dimension.
 */
internal inline fun veraInkBoundsByRow(w: Int, h: Int, rowAt: (y: Int) -> IntArray): IntArray? {
    if (w <= 0 || h <= 0) return null
    var top = -1
    for (y in 0 until h) {
        val row = rowAt(y)
        for (x in 0 until w) {
            if ((row[x] ushr 24) > INK_ALPHA) {
                top = y
                break
            }
        }
        if (top >= 0) break
    }
    if (top < 0) return null
    var bottom = top
    for (y in h - 1 downTo top + 1) {
        val row = rowAt(y)
        var found = false
        for (x in 0 until w) {
            if ((row[x] ushr 24) > INK_ALPHA) {
                bottom = y
                found = true
                break
            }
        }
        if (found) break
    }
    var left = w
    var right = -1
    for (y in top..bottom) {
        val row = rowAt(y)
        var x = 0
        while (x < left && x < w) {
            if ((row[x] ushr 24) > INK_ALPHA) {
                left = x
                break
            }
            x++
        }
        var rx = w - 1
        while (rx > right && rx >= 0) {
            if ((row[rx] ushr 24) > INK_ALPHA) {
                right = rx
                break
            }
            rx--
        }
        if (left == 0 && right == w - 1) break
    }
    if (right < 0) return null
    val out = intArrayOf(left, top, right + 1, bottom + 1)
    val spare = maxOf(left, top, w - out[2], h - out[3])
    if (spare * 50 < minOf(w, h)) return null
    return out
}

/**
 * Where [px] (ARGB, [w] × [h], row by row) has anything drawn: left, top, right, bottom (the last two exclusive).
 * Null when nothing is (or a margin too thin to be worth a copy: under 2% of the picture all round).
 * Kept free of Android for the JVM tests (VeraLogoTrimTest.kt).
 */
internal fun veraInkBounds(px: IntArray, w: Int, h: Int): IntArray? {
    val row = IntArray(w)
    return veraInkBoundsByRow(w, h) { y ->
        System.arraycopy(px, y * w, row, 0, w)
        row
    }
}
