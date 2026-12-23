package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** The TV mockup's own drawings, line for line (24 x 24, 1.8 stroke) */
internal object TvIcons {
    val Party by lazy { drawn("Party", circle(9f, 8f, 3.5f), "M2.5 20a6.5 6.5 0 0 1 13 0", circle(17f, 9f, 2.8f), "M16 14.2a5.5 5.5 0 0 1 5.5 5.8") }
    val Settings by lazy { drawn("Settings", "M4 7h9M19 7h1M4 17h1M11 17h9", circle(16f, 7f, 3f), circle(8f, 17f, 3f)) }
    val Person by lazy { drawn("Person", circle(12f, 8f, 4f), "M4 21a8 8 0 0 1 16 0") }
    val SignIn by lazy { drawn("SignIn", "M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4", "M4 12h11", "M11 8l4 4-4 4") }
    val Add by lazy { drawn("Add", "M12 5v14M5 12h14") }
    val Lock by lazy { drawn("Lock", "M7 11h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z", "M8 11V8a4 4 0 0 1 8 0v3") }

    /** Takes the last letter back */
    val Backspace by lazy { drawn("Backspace", "M21 6H8.5l-5.5 6 5.5 6H21z", "M12 10l4 4m0-4l-4 4") }

    private fun circle(x: Float, y: Float, r: Float) = "M${x + r} ${y}a$r $r 0 1 0 ${-2 * r} 0a$r $r 0 1 0 ${2 * r} 0z"

    private fun drawn(name: String, vararg lines: String): ImageVector =
        ImageVector.Builder("Tv.$name", 24.dp, 24.dp, 24f, 24f).apply {
            lines.forEach {
                addPath(
                    addPathNodes(it), stroke = SolidColor(Color.White), strokeLineWidth = 1.8f,
                    strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round,
                )
            }
        }.build()
}
