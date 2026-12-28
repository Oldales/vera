package com.notdxbi.dxbi.tv

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.View

/** What stands at the end of a row of the TV player's menus: a switch, or the arrow of a row that opens something. [lit]: it's on, or open.
 *  The row says so in words ([View.setContentDescription]). */
@SuppressLint("ViewConstructor")
internal class PanelMark(context: Context, private val kind: Kind, private val lit: Boolean) : View(context) {
    enum class Kind { SWITCH, VERSIONS, ONWARD }

    /** The remote is on its row, which is white then */
    var focused = false
        set(value) { field = value; invalidate() }

    private val dp = context.resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeCap = Paint.Cap.ROUND; strokeWidth = 1.8f * dp }

    override fun onMeasure(widthSpec: Int, heightSpec: Int) = setMeasuredDimension(((if (kind == Kind.SWITCH) 34 else 20) * dp).toInt(), (20 * dp).toInt())

    override fun onDraw(canvas: Canvas) {
        val middle = height / 2f
        if (kind == Kind.SWITCH) {
            paint.color = if (lit) (if (focused) INK else IVORY) else if (focused) Color.argb(70, 0, 0, 0) else Color.argb(60, 255, 255, 255)
            canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), middle, middle, paint)
            paint.color = if (lit && !focused) INK else if (lit || focused) Color.WHITE else Color.argb(200, 255, 255, 255)
            canvas.drawCircle(if (lit) width - middle else middle, middle, middle - 3 * dp, paint)
            return
        }
        paint.color = if (focused) Color.argb(170, 0, 0, 0) else Color.argb(170, 255, 255, 255)
        val x = width - 6 * dp
        canvas.save()
        if (kind == Kind.VERSIONS) canvas.rotate(if (lit) -90f else 90f, x, middle)
        canvas.drawLine(x - 2.2f * dp, middle - 4.5f * dp, x + 2.2f * dp, middle, paint)
        canvas.drawLine(x + 2.2f * dp, middle, x - 2.2f * dp, middle + 4.5f * dp, paint)
        canvas.restore()
    }

    private companion object {
        const val IVORY = 0xFFF4F1EA.toInt()
        const val INK = 0xFF14141A.toInt()
    }
}
