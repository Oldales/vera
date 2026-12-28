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

    override fun onFocusChanged(gainFocus: Boolean, direction: Int, previous: android.graphics.Rect?) {
        super.onFocusChanged(gainFocus, direction, previous)
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val half = (if (isFocused) 3f else 2f) * density
        val mid = height / 2f
        val end = width.toFloat()
        fun bar(to: Float, colour: Int) {
            line.color = colour
            canvas.drawRoundRect(0f, mid - half, to, mid + half, half, half, line)
        }
        bar(end, Color.argb(64, 255, 255, 255))
        bar(end * loaded, Color.argb(96, 255, 255, 255))
        bar(end * played, accent)
        if (isFocused) {
            line.color = Color.WHITE
            canvas.drawCircle((end * played).coerceAtLeast(9f * density), mid, 9f * density, line)
        }
    }
}
