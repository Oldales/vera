package com.notdxbi.dxbi.tv

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View

/** Vera: a finger on the bar (`SeekSpec.lean`): the bar follows it, and the video goes there once it lifts */
class SeekDrag {
    /** Where the finger is (0 to 1); null: the bar shows where the video is */
    var at: Float? = null
        private set

    /** Where to jump now; null for nowhere */
    fun touch(action: Int, part: Float): Float? {
        val place = part.coerceIn(0f, 1f)
        when (action) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE -> at = place
            MotionEvent.ACTION_UP -> { at = null; return place }
            MotionEvent.ACTION_CANCEL -> at = null
        }
        return null
    }
}

/** The player's seek bar: what's played in the accent colour, what's loaded in grey, a knob when selected */
class SeekLine(context: Context, attrs: AttributeSet?) : View(context, attrs) {
    private val density = resources.displayMetrics.density
    private val line = Paint(Paint.ANTI_ALIAS_FLAG)
    var accent = Color.parseColor("#E5A93C")
    var played = 0f
        set(value) { field = value.coerceIn(0f, 1f); invalidate() }
    var loaded = 0f
        set(value) { field = value.coerceIn(0f, 1f); invalidate() }
    /** Interior chapter start positions (0..1) cut out of the bar in the same style as the phone's SeekBar. */
    var chapterMarks: FloatArray = FloatArray(0)
        set(value) { field = value; invalidate() }

    override fun onFocusChanged(gainFocus: Boolean, direction: Int, previous: android.graphics.Rect?) {
        super.onFocusChanged(gainFocus, direction, previous)
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val half = (if (isFocused) 3f else 2f) * density
        val mid = height / 2f
        val end = width.toFloat()
        if (chapterMarks.isEmpty() || end <= 0f) {
            fun bar(to: Float, colour: Int) {
                line.color = colour
                canvas.drawRoundRect(0f, mid - half, to, mid + half, half, half, line)
            }
            bar(end, Color.argb(64, 255, 255, 255))
            bar(end * loaded, Color.argb(96, 255, 255, 255))
            bar(end * played, accent)
        } else {
            val gap = 2f * density
            val minStep = (12f * density) / end
            val cuts = ArrayList<Float>(chapterMarks.size + 2)
            cuts += 0f
            for (c in chapterMarks.sortedArray()) {
                val clamped = c.coerceIn(0f, 1f)
                if (clamped - cuts.last() >= minStep && 1f - clamped >= minStep) cuts += clamped
            }
            cuts += 1f
            for (i in 0 until cuts.lastIndex) {
                val a = cuts[i]
                val b = cuts[i + 1]
                val left = end * a
                val right = (end * b - if (b < 1f) gap else 0f).coerceAtLeast(left + 1f)
                val pieceW = right - left
                val r = minOf(half, pieceW / 2f)
                line.color = Color.argb(64, 255, 255, 255)
                canvas.drawRoundRect(left, mid - half, right, mid + half, r, r, line)
                val fb = ((loaded - a) / (b - a)).coerceIn(0f, 1f)
                if (fb > 0f) {
                    line.color = Color.argb(96, 255, 255, 255)
                    canvas.drawRoundRect(left, mid - half, left + pieceW * fb, mid + half, r, r, line)
                }
                val fp = ((played - a) / (b - a)).coerceIn(0f, 1f)
                if (fp > 0f) {
                    line.color = accent
                    canvas.drawRoundRect(left, mid - half, left + pieceW * fp, mid + half, r, r, line)
                }
            }
        }
        if (isFocused) {
            line.color = Color.WHITE
            canvas.drawCircle((end * played).coerceAtLeast(9f * density), mid, 9f * density, line)
        }
    }
}
