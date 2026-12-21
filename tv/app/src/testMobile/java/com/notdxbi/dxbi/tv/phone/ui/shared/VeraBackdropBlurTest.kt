package com.notdxbi.dxbi.tv.phone.ui.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class VeraBackdropBlurTest {
    private val w = 480
    private val h = 1070 // grid 48 x 107: one grid cell = 10 x 10 output px

    private fun moments(plane: FloatArray, alongX: Boolean): Pair<Double, Double> {
        var sum = 0.0; var m1 = 0.0; var m2 = 0.0
        for (y in 0 until h) for (x in 0 until w) {
            val v = plane[y * w + x].toDouble()
            val p = (if (alongX) x else y).toDouble()
            sum += v; m1 += v * p; m2 += v * p * p
        }
        val mean = m1 / sum
        return mean to (m2 / sum - mean * mean)
    }

    @Test
    fun wholeChainLandsOnTheTargetVariance() {
        // a white grid cell in the middle: the box downsample turns it into one grid sample exactly
        val src = IntArray(w * h) { 0xFF000000.toInt() }
        for (y in 530 until 540) for (x in 240 until 250) src[y * w + x] = 0xFFFFFFFF.toInt()
        val (r, _, _) = VeraBackdropBlur.blurLinear(src, w, h, w, h)
        val sigma = VeraBackdropBlur.SIGMA_OF_WIDTH * w // 48 px
        val (mx, vx) = moments(r, alongX = true)
        val (my, vy) = moments(r, alongX = false)
        assertEquals(244.5, mx, 0.5)
        assertEquals(534.5, my, 0.5)
        // downsample (1/12) + Gaussian + B-spline upsample (1/3) = sigma², within 1%
        assertEquals(1.0, vx / (sigma * sigma), 0.01)
        assertEquals(1.0, vy / (sigma * sigma), 0.01)
    }

    @Test
    fun flatPictureStaysFlatUpToTheEdges() {
        val src = IntArray(w * h) { 0xFF808080.toInt() }
        val (r, _, _) = VeraBackdropBlur.blurLinear(src, w, h, w, h)
        val want = r[(h / 2) * w + w / 2]
        for (i in r.indices) assertEquals("pixel $i", want, r[i], 1e-4f)
    }

    @Test
    fun edgePixelIsNotSmearedInward() {
        // a bright border column: clamping would repeat it across the whole outer half of the kernel
        val src = IntArray(w * h) { 0xFF000000.toInt() }
        for (y in 0 until h) src[y * w] = 0xFFFFFFFF.toInt()
        val (r, _, _) = VeraBackdropBlur.blurLinear(src, w, h, w, h)
        val edge = r[(h / 2) * w]
        // the column is a tenth of a grid cell; renormalized half kernel gives ~0.1 / 6.5; clamped would be > 0.05
        assertTrue("edge $edge", edge < 0.025f)
        assertTrue("edge $edge", edge > 0.005f)
    }

    @Test
    fun randomRoundingIsRightOnAverage() {
        val src = IntArray(w * h) { 0xFF202020.toInt() }
        val dim = 0.37f
        val out = VeraBackdropBlur.blur(src, w, h, w, h, dim = dim)
        // dim darkens the sRGB value, as alpha over black does
        val want = 0x20 * dim.toDouble()
        val greens = out.map { (it ushr 8) and 255 }
        val mean = greens.average()
        assertEquals(want, mean, 0.05)
        // triangular noise spans two codes: the codes around the value show, nothing further away
        val codes = greens.toSet()
        assertEquals((kotlin.math.floor(want - 0.5).toInt()..kotlin.math.floor(want + 1.5).toInt()).toSet(), codes)
    }

    @Test
    fun grainIsTheSameOnACodeAndBetweenCodes() {
        // plain random rounding leaves a value sitting on a code with no grain and one between codes with full
        // grain (contours in a slow gradient); triangular noise gives the same 0.5-code grain at both
        val src = IntArray(w * h) { 0xFF404040.toInt() }
        for (target in listOf(16.0, 16.5)) {
            val greens = VeraBackdropBlur.blur(src, w, h, w, h, dim = (target / 0x40).toFloat()).map { (it ushr 8) and 255 }
            val mean = greens.average()
            val sd = kotlin.math.sqrt(greens.sumOf { (it - mean) * (it - mean) } / greens.size)
            assertEquals("mean at $target", target, mean, 0.02)
            assertEquals("grain at $target", 0.5, sd, 0.03)
        }
    }

    @Test
    fun blackStaysBlack() {
        val out = VeraBackdropBlur.blur(IntArray(w * h) { 0xFF000000.toInt() }, w, h, w, h)
        assertTrue(out.all { it == 0xFF000000.toInt() })
    }

    @Test
    fun cropsToTheOutputShape() {
        // a wide source (left half red, right half blue): the centre crop keeps both halves around the middle
        val sw = 1600; val sh = 900
        val src = IntArray(sw * sh) { i -> if (i % sw < sw / 2) 0xFFFF0000.toInt() else 0xFF0000FF.toInt() }
        val (r, _, b) = VeraBackdropBlur.blurLinear(src, sw, sh, w, h)
        val row = (h / 2) * w
        assertTrue(r[row] > b[row])
        assertTrue(b[row + w - 1] > r[row + w - 1])
        assertEquals(r[row + w / 2 - 1], b[row + w / 2], 0.02f)
    }
}
