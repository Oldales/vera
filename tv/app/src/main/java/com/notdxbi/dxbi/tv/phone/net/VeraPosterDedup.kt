package com.notdxbi.dxbi.tv.phone.net

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.sqrt

/**
 * Perceptual poster deduplication matching `dxbi.plugin.js` (`look` / `same`):
 * reduces luminance to 16x24 mean-normalized unit-std grids for the full poster plus 36 crops,
 * treating two posters as the same image when the minimum mean absolute difference is < 0.35.
 */
object VeraPosterDedup {
    private const val GRID_W = 16
    private const val GRID_H = 24
    private const val CELLS = GRID_W * GRID_H
    private const val SAME_THRESHOLD = 0.35f

    private val CROP_SCALES = doubleArrayOf(0.95, 0.85, 0.78, 0.7)
    private val CROP_FACTORS = doubleArrayOf(0.0, 0.5, 1.0)

    fun computeViews(argbPixels: IntArray, width: Int, height: Int): List<FloatArray>? {
        if (width <= 0 || height <= 0) return null
        val totalPixelsLong = width.toLong() * height.toLong()
        if (totalPixelsLong <= 0L || totalPixelsLong > argbPixels.size.toLong()) return null
        val totalPixels = totalPixelsLong.toInt()

        val stride = width + 1
        val sat = DoubleArray(stride * (height + 1))
        for (y in 0 until height) {
            val srcRow = y * width
            val satPrev = y * stride
            val satCurr = (y + 1) * stride
            var rowSum = 0.0
            for (x in 0 until width) {
                val argb = argbPixels[srcRow + x]
                val r = (argb ushr 16) and 0xFF
                val g = (argb ushr 8) and 0xFF
                val b = argb and 0xFF
                rowSum += (r * 0.299f + g * 0.587f + b * 0.114f).toDouble()
                sat[satCurr + x + 1] = sat[satPrev + x + 1] + rowSum
            }
        }

        val w = width.toDouble()
        val h = height.toDouble()
        val views = ArrayList<FloatArray>(1 + CROP_SCALES.size * CROP_FACTORS.size * CROP_FACTORS.size)
        views.add(grab(sat, width, height, 0.0, 0.0, w, h))
        for (s in CROP_SCALES) {
            val sw = w * s
            val sh = h * s
            val dx = w - sw
            val dy = h - sh
            for (fx in CROP_FACTORS) {
                for (fy in CROP_FACTORS) {
                    views.add(grab(sat, width, height, dx * fx, dy * fy, sw, sh))
                }
            }
        }
        return views
    }

    fun areSame(a: List<FloatArray>?, b: List<FloatArray>?): Boolean {
        if (a.isNullOrEmpty() || b.isNullOrEmpty()) return false
        val a0 = a[0]
        val b0 = b[0]
        for (v in b) {
            if (apart(a0, v) < SAME_THRESHOLD) return true
        }
        for (v in a) {
            if (apart(b0, v) < SAME_THRESHOLD) return true
        }
        return false
    }

    fun viewsFromBitmap(bitmap: Bitmap): List<FloatArray>? {
        val w = bitmap.width
        val h = bitmap.height
        if (w <= 0 || h <= 0) return null
        val src = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && bitmap.config == Bitmap.Config.HARDWARE) {
            bitmap.copy(Bitmap.Config.ARGB_8888, false) ?: return null
        } else {
            bitmap
        }
        return try {
            val pixels = IntArray(w * h)
            src.getPixels(pixels, 0, w, 0, 0, w, h)
            computeViews(pixels, w, h)
        } finally {
            if (src !== bitmap) src.recycle()
        }
    }

    fun viewsFromBytes(bytes: ByteArray): List<FloatArray>? {
        if (bytes.isEmpty()) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        var sample = 1
        val bw = bounds.outWidth
        val bh = bounds.outHeight
        if (bw > 0 && bh > 0) {
            while (bw / (sample * 2) >= 128 && bh / (sample * 2) >= 192) {
                sample *= 2
            }
        }
        val opts = BitmapFactory.Options().apply {
            inPreferredConfig = Bitmap.Config.ARGB_8888
            inSampleSize = sample
        }
        val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
        return try {
            viewsFromBitmap(bmp)
        } finally {
            bmp.recycle()
        }
    }

    private fun grab(
        sat: DoubleArray,
        width: Int,
        height: Int,
        sx: Double,
        sy: Double,
        sw: Double,
        sh: Double,
    ): FloatArray {
        val raw = DoubleArray(CELLS)
        val stride = width + 1
        var meanSum = 0.0
        var idx = 0
        for (cy in 0 until GRID_H) {
            val y0 = floor(sy + (cy * sh) / GRID_H).toInt().coerceAtLeast(0)
            val y1 = minOf(maxOf(y0 + 1, floor(sy + ((cy + 1) * sh) / GRID_H).toInt()), height)
            val row0 = y0 * stride
            val row1 = y1 * stride
            val dy = y1 - y0
            for (cx in 0 until GRID_W) {
                val x0 = floor(sx + (cx * sw) / GRID_W).toInt().coerceAtLeast(0)
                val x1 = minOf(maxOf(x0 + 1, floor(sx + ((cx + 1) * sw) / GRID_W).toInt()), width)
                val count = dy * (x1 - x0)
                val cell = if (count > 0) {
                    (sat[row1 + x1] - sat[row0 + x1] - sat[row1 + x0] + sat[row0 + x0]) / count
                } else {
                    0.0
                }
                raw[idx++] = cell
                meanSum += cell
            }
        }
        val mean = meanSum / CELLS
        var varSum = 0.0
        for (i in 0 until CELLS) {
            val diff = raw[i] - mean
            varSum += diff * diff
        }
        val rawSd = sqrt(varSum / CELLS)
        val sd = if (rawSd == 0.0 || rawSd.isNaN()) 1.0 else rawSd
        val out = FloatArray(CELLS)
        for (i in 0 until CELLS) {
            out[i] = ((raw[i] - mean) / sd).toFloat()
        }
        return out
    }

    private fun apart(a: FloatArray, b: FloatArray): Float {
        if (a.size != b.size || a.isEmpty()) return Float.POSITIVE_INFINITY
        var sum = 0.0
        for (i in a.indices) {
            sum += abs(a[i] - b[i])
        }
        return (sum / a.size).toFloat()
    }
}
