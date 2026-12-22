package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * A strong, exact Gaussian backdrop blur, made once on the CPU (works on every Android version, not
 * only 12+ like RenderEffect). The method follows "Limitless Blur":
 *
 * - Gaussians add by variance: total sigma² = downsample + Gaussian + upsample. Each stage's variance is
 *   known, so the small Gaussian on a tiny grid carries only what is left, and most of the budget sits
 *   there, where it is a true Gaussian.
 * - Downsample with a box (variance 1/12 grid px²), blur on a ~48 px wide grid, upsample with a cubic
 *   B-spline (variance 1/3 grid px², all-positive weights, no overshoot and no bilinear blockiness).
 * - Edges: samples outside the picture count as missing, not as repeats of the border pixel (clamping
 *   smears the edge pixel inward). Each pass renormalizes by the weight it found; on a rectangle that is
 *   exactly the 2D coverage division.
 * - Blurs in linear light (bright spots spread like light, not darken), and writes 8-bit output with
 *   random rounding (right on average), so the dark gradients don't band.
 * - Sigma is a fraction of the output width, so the look is the same on any screen size.
 *
 * Pure Kotlin on ARGB IntArrays, so it is tested on the JVM (VeraBackdropBlurTest).
 */
object VeraBackdropBlur {
    /** sigma of the whole blur as a share of the output width */
    const val SIGMA_OF_WIDTH = 0.10f
    /** width of the grid the Gaussian runs on */
    const val GRID_W = 48
    /** the kernel reaches this many sigmas each side */
    const val SIGMAS = 4f
    const val DOWN_VAR = 1f / 12f
    const val UP_VAR = 1f / 3f

    private val toLinear = FloatArray(256) { i ->
        val c = i / 255f
        if (c <= 0.04045f) c / 12.92f else ((c + 0.055f) / 1.055f).pow(2.4f)
    }
    private const val ENC = 4096
    private val toSrgb = FloatArray(ENC + 1) { i ->
        val l = i / ENC.toFloat()
        255f * (if (l <= 0.0031308f) l * 12.92f else 1.055f * l.pow(1f / 2.4f) - 0.055f)
    }

    /** The grid's height for an output of [outW] x [outH]. */
    fun gridH(outW: Int, outH: Int): Int = max(1, (GRID_W * outH.toFloat() / outW).roundToInt())

    /** sigma (grid px) the Gaussian stage must add so the whole chain lands on [SIGMA_OF_WIDTH]. */
    fun gaussSigma(): Float {
        val total = SIGMA_OF_WIDTH * GRID_W
        return sqrt(max(0f, total * total - DOWN_VAR - UP_VAR))
    }

    /**
     * Blur [src] ([sw] x [sh], ARGB) into an opaque [outW] x [outH] picture, centre-cropped to that shape.
     * [dim] and [shade] (a 0..1 multiplier per output row, by row position 0..1) darken the encoded sRGB values,
     * exactly as drawing the picture at that alpha over black, or a black scrim over it, would; baked in
     * before the random rounding so the darkened result doesn't band. [seed] fixes the dither noise.
     */
    fun blur(
        src: IntArray, sw: Int, sh: Int, outW: Int, outH: Int,
        dim: Float = 1f, shade: ((Float) -> Float)? = null, seed: Int = 1,
    ): IntArray {
        val out = IntArray(outW * outH)
        var rng = seed * -0x61c88647 or 1
        rows(src, sw, sh, outW, outH) { y, r, g, b ->
            val rowGain = dim * (shade?.invoke((y + 0.5f) / outH) ?: 1f)
            for (x in 0 until outW) {
                // xorshift noise for the random rounding: one draw per channel, its two 16-bit halves the two
                // uniform numbers whose sum makes the triangular noise
                rng = rng xor (rng shl 13); rng = rng xor (rng ushr 17); rng = rng xor (rng shl 5)
                val n1 = rng
                rng = rng xor (rng shl 13); rng = rng xor (rng ushr 17); rng = rng xor (rng shl 5)
                val n2 = rng
                rng = rng xor (rng shl 13); rng = rng xor (rng ushr 17); rng = rng xor (rng shl 5)
                val n3 = rng
                out[y * outW + x] = (0xFF shl 24) or
                    (encode(r[x], rowGain, n1) shl 16) or (encode(g[x], rowGain, n2) shl 8) or encode(b[x], rowGain, n3)
            }
        }
        return out
    }

    /** The blur in linear light, before encoding: red, green and blue planes of [outW] x [outH]. */
    internal fun blurLinear(src: IntArray, sw: Int, sh: Int, outW: Int, outH: Int): Triple<FloatArray, FloatArray, FloatArray> {
        val outR = FloatArray(outW * outH); val outG = FloatArray(outW * outH); val outB = FloatArray(outW * outH)
        rows(src, sw, sh, outW, outH) { y, r, g, b ->
            r.copyInto(outR, y * outW); g.copyInto(outG, y * outW); b.copyInto(outB, y * outW)
        }
        return Triple(outR, outG, outB)
    }

    /**
     * The whole chain, handing each finished output row (linear red, green, blue; the arrays are reused) to
     * [emit] in order, so a full-screen output never holds full-size float planes.
     */
    private inline fun rows(
        src: IntArray, sw: Int, sh: Int, outW: Int, outH: Int,
        emit: (y: Int, r: FloatArray, g: FloatArray, b: FloatArray) -> Unit,
    ) {
        require(sw > 0 && sh > 0 && outW > 0 && outH > 0 && src.size >= sw * sh)
        val gw = GRID_W
        val gh = gridH(outW, outH)
        // centre crop of the source with the output's shape
        val outAspect = outW.toFloat() / outH
        val cropW: Float
        val cropH: Float
        if (sw.toFloat() / sh > outAspect) { cropH = sh.toFloat(); cropW = sh * outAspect } else { cropW = sw.toFloat(); cropH = sw / outAspect }
        val cx0 = (sw - cropW) / 2f
        val cy0 = (sh - cropH) / 2f

        // 1) area downsample to the grid, in linear light (box: variance 1/12 grid px²)
        val n = gw * gh
        val r = FloatArray(n); val g = FloatArray(n); val b = FloatArray(n)
        val fx = cropW / gw
        val fy = cropH / gh
        for (y in 0 until gh) {
            val sy0 = cy0 + y * fy
            val sy1 = sy0 + fy
            for (x in 0 until gw) {
                val sx0 = cx0 + x * fx
                val sx1 = sx0 + fx
                var ar = 0f; var ag = 0f; var ab = 0f; var aw = 0f
                var yy = floor(sy0).toInt()
                while (yy < ceil(sy1).toInt()) {
                    val wy = min(sy1, yy + 1f) - max(sy0, yy.toFloat())
                    val ry = yy.coerceIn(0, sh - 1) * sw
                    var xx = floor(sx0).toInt()
                    while (xx < ceil(sx1).toInt()) {
                        val w = wy * (min(sx1, xx + 1f) - max(sx0, xx.toFloat()))
                        if (w > 0f) {
                            val p = src[ry + xx.coerceIn(0, sw - 1)]
                            ar += w * toLinear[(p ushr 16) and 255]
                            ag += w * toLinear[(p ushr 8) and 255]
                            ab += w * toLinear[p and 255]
                            aw += w
                        }
                        xx++
                    }
                    yy++
                }
                val i = y * gw + x
                if (aw > 0f) { r[i] = ar / aw; g[i] = ag / aw; b[i] = ab / aw }
            }
        }

        // 2) separable Gaussian on the grid, missing samples outside, renormalized
        val sigma = gaussSigma()
        val reach = ceil(SIGMAS * sigma).toInt()
        val k = FloatArray(2 * reach + 1) { i -> val d = (i - reach).toFloat(); exp(-d * d / (2f * sigma * sigma)) }
        val tr = FloatArray(n); val tg = FloatArray(n); val tb = FloatArray(n)
        for (y in 0 until gh) for (x in 0 until gw) {
            var ar = 0f; var ag = 0f; var ab = 0f; var aw = 0f
            for (j in max(0, x - reach)..min(gw - 1, x + reach)) {
                val w = k[j - x + reach]; val i = y * gw + j
                ar += w * r[i]; ag += w * g[i]; ab += w * b[i]; aw += w
            }
            val i = y * gw + x
            tr[i] = ar / aw; tg[i] = ag / aw; tb[i] = ab / aw
        }
        for (y in 0 until gh) for (x in 0 until gw) {
            var ar = 0f; var ag = 0f; var ab = 0f; var aw = 0f
            for (j in max(0, y - reach)..min(gh - 1, y + reach)) {
                val w = k[j - y + reach]; val i = j * gw + x
                ar += w * tr[i]; ag += w * tg[i]; ab += w * tb[i]; aw += w
            }
            val i = y * gw + x
            r[i] = ar / aw; g[i] = ag / aw; b[i] = ab / aw
        }

        // 3) cubic B-spline upsample, separable: rows first (grid rows x out columns), then columns
        val hr = FloatArray(gh * outW); val hg = FloatArray(gh * outW); val hb = FloatArray(gh * outW)
        val wx = FloatArray(4 * outW); val ix = IntArray(outW)
        splineTaps(gw, outW, wx, ix)
        for (y in 0 until gh) for (x in 0 until outW) {
            var ar = 0f; var ag = 0f; var ab = 0f
            for (t in 0 until 4) {
                val w = wx[4 * x + t]
                if (w == 0f) continue
                val i = y * gw + ix[x] + t
                ar += w * r[i]; ag += w * g[i]; ab += w * b[i]
            }
            val o = y * outW + x
            hr[o] = ar; hg[o] = ag; hb[o] = ab
        }
        val wy = FloatArray(4 * outH); val iy = IntArray(outH)
        splineTaps(gh, outH, wy, iy)
        val rowR = FloatArray(outW); val rowG = FloatArray(outW); val rowB = FloatArray(outW)
        for (y in 0 until outH) {
            for (x in 0 until outW) {
                var ar = 0f; var ag = 0f; var ab = 0f
                for (t in 0 until 4) {
                    val w = wy[4 * y + t]
                    if (w == 0f) continue
                    val i = (iy[y] + t) * outW + x
                    ar += w * hr[i]; ag += w * hg[i]; ab += w * hb[i]
                }
                rowR[x] = ar; rowG[x] = ag; rowB[x] = ab
            }
            emit(y, rowR, rowG, rowB)
        }
    }

    /**
     * linear 0..1 to an sRGB byte scaled by [gain], rounded at random so it is right on average. Triangular
     * noise (two uniform numbers from [bits], summed, spanning 2 codes) makes the grain the same strength
     * at every value: plain random rounding has none where a value sits on a code and full grain between
     * codes, which shows as faint contours in a slow gradient. Within half a code of black or white it
     * falls back to plain random rounding, which can't step past 0 or 255, so black stays black and both
     * ends stay right on average without clamping.
     */
    private fun encode(lin: Float, gain: Float, bits: Int): Int {
        val f = lin.coerceIn(0f, 1f) * ENC
        val i = f.toInt().coerceAtMost(ENC - 1)
        val v = (toSrgb[i] + (toSrgb[i + 1] - toSrgb[i]) * (f - i)) * gain
        val u1 = (bits and 0xFFFF) / 65536f
        val u2 = (bits ushr 16) / 65536f
        val r = if (v < 0.5f || v > 254.5f) v + u1 else v + u1 + u2 - 0.5f
        return floor(r).toInt().coerceIn(0, 255)
    }

    /**
     * Cubic B-spline weights from a [n]-sample axis to [m] outputs (pixel centres aligned). Taps outside
     * 0..n-1 get weight 0 and the rest is renormalized (edges: missing, not clamped).
     */
    private fun splineTaps(n: Int, m: Int, w: FloatArray, start: IntArray) {
        val scale = n.toFloat() / m
        for (o in 0 until m) {
            val u = (o + 0.5f) * scale - 0.5f
            val base = floor(u).toInt()
            val t = u - base
            val s0 = base - 1
            val raw = floatArrayOf(
                (1 - t) * (1 - t) * (1 - t) / 6f,
                (3 * t * t * t - 6 * t * t + 4) / 6f,
                (-3 * t * t * t + 3 * t * t + 3 * t + 1) / 6f,
                t * t * t / 6f,
            )
            // shift the 4-tap window inside 0..n-1 where possible; zero any tap still outside
            val st = s0.coerceIn(0, max(0, n - 4))
            var sum = 0f
            for (q in 0 until 4) w[4 * o + q] = 0f
            for (q in 0 until 4) {
                val idx = s0 + q
                if (idx < 0 || idx >= n) continue
                val slot = idx - st
                if (slot !in 0..3) continue
                w[4 * o + slot] += raw[q]
                sum += raw[q]
            }
            if (sum > 0f) for (q in 0 until 4) w[4 * o + q] /= sum
            start[o] = st
        }
    }
}
