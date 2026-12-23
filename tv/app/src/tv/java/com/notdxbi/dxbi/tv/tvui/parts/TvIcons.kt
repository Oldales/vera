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

    val Seen by lazy { drawn("Seen", "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z", circle(12.0f, 12.0f, 3.0f)) }
    val Info by lazy { drawn("Info", circle(12.0f, 12.0f, 9.0f), "M12 11v6", "M12 7.6v.2") }
    val Play by lazy { drawn("Play", Line("M7 4.5v15l13-7.5z", solid = true, width = 0f)) }
    val Pause by lazy { drawn("Pause", bold("M8 5v14M16 5v14")) }
    val Next by lazy { drawn("Next", solid("M6 5v14l10-7z"), "M19 5v14") }
    val Check by lazy { drawn("Check", "M5 12.5l4.5 4.5L19 7.5") }
    val Hide by lazy { drawn("Hide", "M3 3l18 18", "M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 8.5 4.5 9.5 6-.5.8-1.6 2.3-3.2 3.6M6.5 7.5C4.6 8.8 3.2 10.8 2.5 12c1 1.5 4.5 6 9.5 6 1.5 0 2.9-.4 4.1-1", "M9.9 9.9a3 3 0 0 0 4.2 4.2") }
    val Trailer by lazy { drawn("Trailer", box(3.0f, 5.0f, 18.0f, 14.0f, 2.5f), "M10 9.3v5.4l4.6-2.7z") }
    val Streams by lazy { drawn("Streams", "M9 6h11M9 12h11M9 18h11", "M4.5 6h.01M4.5 12h.01M4.5 18h.01") }
    val Mic by lazy { drawn("Mic", box(9.0f, 3.0f, 6.0f, 11.0f, 3.0f), "M5 11a7 7 0 0 0 14 0M12 18v3") }
    val Filter by lazy { drawn("Filter", "M4 6h16M7 12h10M10 18h4") }
    val Chevron by lazy { drawn("Chevron", "M9 6l6 6-6 6") }
    val Undo by lazy { drawn("Undo", "M8 5L4 9l4 4", "M4 9h10a5 5 0 0 1 0 10h-3") }
    val Category by lazy { drawn("Category", "M3 11V4h7l10 10-7 7z", "M7.500 8.500v.1") }
    val Close by lazy { drawn("Close", "M6 6l12 12M18 6L6 18") }
    val More by lazy { drawn("More", solid(circle(12.0f, 5.0f, 1.6f)), solid(circle(12.0f, 12.0f, 1.6f)), solid(circle(12.0f, 19.0f, 1.6f))) }
    val Sort by lazy { drawn("Sort", "M7 5v14M4 16l3 3 3-3M13 7h7M13 12h5M13 17h3") }
    val Clock by lazy { drawn("Clock", circle(12.0f, 12.0f, 8.5f), "M12 7.500V12l3 2") }
    val Qr by lazy { drawn("Qr", box(4.0f, 4.0f, 6.0f, 6.0f, 1.0f), box(14.0f, 4.0f, 6.0f, 6.0f, 1.0f), box(4.0f, 14.0f, 6.0f, 6.0f, 1.0f), "M14 14h2v2M20 14v6h-6v-2") }
    val Search by lazy { drawn("Search", circle(11.0f, 11.0f, 7.0f), "M20 20l-4-4") }
    val Home by lazy { drawn("Home", "M4 11l8-7 8 7", "M6 9.5V20h12V9.5") }
    val Library by lazy { drawn("Library", box(4.0f, 4.0f, 4.5f, 16.0f, 1.2f), box(10.5f, 4.0f, 4.5f, 16.0f, 1.2f), "M17.2 4.8l3.3 14.6") }
    val Look by lazy { drawn("Look", "M12 3a9 9 0 1 0 0 18c1.6 0 2-1 1.6-2.2-.5-1.5.4-2.8 2-2.8H18a3 3 0 0 0 3-3.2C20.700 6.900 16.800 3 12 3z", "M7.500 11.500v.1M11 7.500v.1M15.500 8.500v.1") }
    val Star by lazy { drawn("Star", "M12 4l2.5 5 5.5.8-4 3.9.9 5.5L12 16.6 7.1 19.2l.9-5.5-4-3.9 5.5-.8z") }
    val Addon by lazy { drawn("Addon", "M9 3h6v4a2 2 0 1 0 4 0h2v6h-3a2 2 0 1 0 0 4h3v4H3V7h6V3z") }
    val Key by lazy { drawn("Key", circle(8.0f, 14.0f, 4.0f), "M11 11l8-8M16 6l3 3") }
    val Globe by lazy { drawn("Globe", circle(12.0f, 12.0f, 9.0f), "M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18") }
    val Stats by lazy { drawn("Stats", "M5 20V11M12 20V4M19 20v-7") }
    val Share by lazy { drawn("Share", circle(6.0f, 12.0f, 2.6f), circle(17.5f, 6.0f, 2.6f), circle(17.5f, 18.0f, 2.6f), "M8.3 10.8l6.9-3.6M8.3 13.2l6.9 3.6") }
    val Update by lazy { drawn("Update", "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5") }
    val SignOut by lazy { drawn("SignOut", "M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10") }
    val Subtitles by lazy { drawn("Subtitles", box(3.0f, 5.0f, 18.0f, 14.0f, 2.0f), "M7 11h4M13 11h4M7 15h7") }
    val Tv by lazy { drawn("Tv", box(3.0f, 5.0f, 18.0f, 12.0f, 2.0f), "M8 21h8") }
    val Edit by lazy { drawn("Edit", "M4 20h4L19 9l-4-4L4 16z") }
    val Up by lazy { drawn("Up", "M12 19V5M6 11l6-6 6 6") }
    val Down by lazy { drawn("Down", "M12 5v14M6 13l6 6 6-6") }
    val Move by lazy { drawn("Move", "M8 4v16M4 8l4-4 4 4M16 20V4M12 16l4 4 4-4") }
    val Saved by lazy { drawn("Saved", solid("M6 4h12v17l-6-4-6 4z")) }
    val Like by lazy { drawn("Like", "M7 10v10H4V10z", "M7 10l4-7a2 2 0 0 1 3 2l-1 5h6a2 2 0 0 1 2 2.3l-1.4 7A2 2 0 0 1 17.6 21H7") }

    private class Line(val path: String, val solid: Boolean = false, val width: Float = 1.8f)

    private fun solid(path: String) = Line(path, solid = true)
    private fun bold(path: String) = Line(path, width = 3.4f)
    private fun circle(x: Float, y: Float, r: Float) = "M${x + r} ${y}a$r $r 0 1 0 ${-2 * r} 0a$r $r 0 1 0 ${2 * r} 0z"
    private fun box(x: Float, y: Float, w: Float, h: Float, r: Float) =
        "M${x + r} ${y}h${w - 2 * r}a$r $r 0 0 1 $r ${r}v${h - 2 * r}a$r $r 0 0 1 ${-r} ${r}h${2 * r - w}a$r $r 0 0 1 ${-r} ${-r}v${2 * r - h}a$r $r 0 0 1 $r ${-r}z"

    /** [lines]: paths, stroked unless [solid] */
    private fun drawn(name: String, vararg lines: Any): ImageVector =
        ImageVector.Builder("Tv.$name", 24.dp, 24.dp, 24f, 24f).apply {
            lines.forEach {
                val line = it as? Line ?: Line(it as String)
                addPath(
                    addPathNodes(line.path), fill = if (line.solid) SolidColor(Color.White) else null, stroke = SolidColor(Color.White), strokeLineWidth = line.width,
                    strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round,
                )
            }
        }.build()
}
