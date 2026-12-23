package com.notdxbi.dxbi.tv.tvui

import android.app.ActivityManager
import android.content.Context
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorProducer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.ui.VeraHeading
import com.notdxbi.dxbi.tv.phone.ui.VeraUi
import kotlin.math.roundToInt

/** The TV's colours (DESIGN.md §9) */
internal object TvColour {
    val Ground = Color(0xFF09090B)
    val Soft = Color(0xFF17171C)
    val Surface = Color(0xFF121215)
    val Raised = Color(0xFF1B1B20)
    val Raised2 = Color(0xFF26262D)
    /** What a control turns under the ring */
    val Lift = Color(0xFF34343D)
    val Hairline = Color(0x14FFFFFF)
    val Line = Color(0x24FFFFFF)
    val Strong = Color(0x3DFFFFFF)
    val Text = Color(0xFFF4F4F6)
    val Text2 = Color(0xFFC8C8D0)
    val Text3 = Color(0xFF9E9EA9)
    val Ivory = Color(0xFFF4F1EA)
    val Ink = Color(0xFF09090B)
    /** Small text and icons on ivory */
    val Ink2 = Color(0xFF4A4A52)
    val Amber = Color(0xFFE5A93C)
    val Bad = Color(0xFFFF8080)
    val Dim = Color(0xA6000000)
}

/** Sizes are the approved mockup's, drawn at 1920 x 1080; a TV is 960 dp wide to Android. */
internal val Int.px: Dp get() = (this / 2f).dp
internal val Int.tx: TextUnit get() = (this / 2f).sp

/** The same layout on every TV: the screen is 960 dp wide whatever density it says it has. */
@Composable
internal fun TvCanvas(content: @Composable () -> Unit) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val had = LocalDensity.current
        val density = Density(constraints.maxWidth / 960f, had.fontScale.coerceIn(1f, 1.15f))
        CompositionLocalProvider(LocalDensity provides density, content = content)
    }
}

internal object TvType {
    private val middle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None)

    fun heading(size: Int, spacing: Float = -.02f) = TextStyle(
        fontFamily = VeraHeading, fontWeight = FontWeight.Bold, fontSize = size.tx, lineHeight = 1.1.em,
        letterSpacing = spacing.em, lineHeightStyle = middle,
    )

    fun ui(size: Int, weight: FontWeight = FontWeight.Normal, line: Double = 1.4) = TextStyle(
        fontFamily = VeraUi, fontWeight = weight, fontSize = size.tx, lineHeight = line.em, lineHeightStyle = middle,
        fontFeatureSettings = "tnum",
    )

    val Button = ui(25, FontWeight.SemiBold)
    val Small = ui(22, FontWeight.Medium)
    val Body = ui(24)
}

/** Text whose colour is only read as it's drawn: a colour on its way to another redraws it, nothing more. */
@Composable
internal fun TvText(
    text: String,
    style: TextStyle,
    modifier: Modifier = Modifier,
    colour: ColorProducer = ColorProducer { TvColour.Text },
    align: TextAlign = TextAlign.Unspecified,
    maxLines: Int = Int.MAX_VALUE,
) {
    BasicText(
        text, modifier.then(style.lineBox()), if (align == TextAlign.Unspecified) style else style.copy(textAlign = align),
        overflow = TextOverflow.Ellipsis, maxLines = maxLines, color = colour,
    )
}

@Composable
internal fun TvText(text: String, style: TextStyle, colour: Color, modifier: Modifier = Modifier, align: TextAlign = TextAlign.Unspecified, maxLines: Int = Int.MAX_VALUE) =
    TvText(text, style, modifier, ColorProducer { colour }, align, maxLines)

/**
 * A line is as high as its style says. Compose won't go below the font's own height for the first and last line, so a
 * heading would take a few pixels more than the design gives it, and push down what's under it.
 */
private fun TextStyle.lineBox() = Modifier.layout { measurable, constraints ->
    val text = measurable.measure(constraints)
    val line = lineHeight.value * fontSize.toPx()
    val height = tvLinesHeight(text.height, line)
    layout(text.width, height) { text.place(0, (height - text.height) / 2) }
}

/** The height of a text that came out [measured] high, when its lines should be [line] each */
internal fun tvLinesHeight(measured: Int, line: Float): Int {
    val lines = (measured / line).roundToInt().coerceAtLeast(1)
    val wanted = (lines * line).roundToInt()
    return if (measured > wanted + 1) wanted else measured
}

/** Sticks and TVs with little memory: Lumi stays still, and fewer pictures are kept ready. */
internal fun tvWeak(context: Context): Boolean = weak ?: run {
    val manager = context.getSystemService(ActivityManager::class.java)
    val total = ActivityManager.MemoryInfo().also { manager.getMemoryInfo(it) }.totalMem
    (manager.isLowRamDevice || total < 2560L * 1024 * 1024).also { weak = it }
}

private var weak: Boolean? = null
