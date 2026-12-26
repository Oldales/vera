package com.notdxbi.dxbi.tv.phone.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.roundToInt
import kotlin.math.sin

class VeraPosterDedupTest {
    // --- VeraPosterDedup tests ---

    private fun rgb(r: Int, g: Int, b: Int): Int {
        val cr = r.coerceIn(0, 255)
        val cg = g.coerceIn(0, 255)
        val cb = b.coerceIn(0, 255)
        return (0xFF shl 24) or (cr shl 16) or (cg shl 8) or cb
    }

    private fun makeRichPoster(w: Int, h: Int): IntArray {
        val pixels = IntArray(w * h)
        for (y in 0 until h) {
            for (x in 0 until w) {
                val u = x.toDouble() / w
                val v = y.toDouble() / h
                val base = 128.0 + 70.0 * sin(u * 5.0 + v * 2.0) + 40.0 * sin(v * 9.0)
                val r = (base + 25.0 * u).roundToInt()
                val g = (base - 15.0 * v).roundToInt()
                val b = (base + 30.0 * (1.0 - u)).roundToInt()
                pixels[y * w + x] = rgb(r, g, b)
            }
        }
        return pixels
    }

    @Test
    fun posterDedupMatchesIdenticalGradedAndCroppedCopiesAndRejectsDifferent() {
        val w = 92
        val h = 138
        val orig = makeRichPoster(w, h)
        val origViews = VeraPosterDedup.computeViews(orig, w, h)
        assertNotNull(origViews)
        assertEquals(37, origViews!!.size)

        // Identical
        assertTrue(VeraPosterDedup.areSame(origViews, VeraPosterDedup.computeViews(orig.copyOf(), w, h)))

        // Brightness & contrast shifted copy
        val graded = IntArray(orig.size) { i ->
            val p = orig[i]
            val r = (((p ushr 16) and 0xFF) * 0.65 + 45).roundToInt()
            val g = (((p ushr 8) and 0xFF) * 0.65 + 45).roundToInt()
            val b = ((p and 0xFF) * 0.65 + 45).roundToInt()
            rgb(r, g, b)
        }
        assertTrue(VeraPosterDedup.areSame(origViews, VeraPosterDedup.computeViews(graded, w, h)))

        // Center-cropped ~80% copy (74x110 taken from center of orig)
        val cw = (w * 0.80).roundToInt()
        val ch = (h * 0.80).roundToInt()
        val xOff = (w - cw) / 2
        val yOff = (h - ch) / 2
        val cropped = IntArray(cw * ch)
        for (y in 0 until ch) {
            for (x in 0 until cw) {
                cropped[y * cw + x] = orig[(yOff + y) * w + (xOff + x)]
            }
        }
        val cropViews = VeraPosterDedup.computeViews(cropped, cw, ch)
        assertTrue(VeraPosterDedup.areSame(origViews, cropViews))

        // Completely different pattern (inverted / orthogonal high-freq grid)
        val different = IntArray(w * h)
        for (y in 0 until h) {
            for (x in 0 until w) {
                val checker = if ((x / 6 + y / 6) % 2 == 0) 220 else 30
                val wave = (128 + 90 * sin(x * 0.45 - y * 0.35)).roundToInt()
                val v = (checker + wave) / 2
                different[y * w + x] = rgb(v, 255 - v, v)
            }
        }
        val diffViews = VeraPosterDedup.computeViews(different, w, h)
        assertFalse(VeraPosterDedup.areSame(origViews, diffViews))

        // Invalid dimensions / null checks
        assertNull(VeraPosterDedup.computeViews(IntArray(0), 0, 10))
        assertNull(VeraPosterDedup.computeViews(IntArray(10), 4, 4))
        assertFalse(VeraPosterDedup.areSame(null, origViews))
        assertFalse(VeraPosterDedup.areSame(origViews, emptyList()))
    }
}
