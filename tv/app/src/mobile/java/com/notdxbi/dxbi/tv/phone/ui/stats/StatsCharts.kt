package com.notdxbi.dxbi.tv.phone.ui.stats

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.StatsBars
import com.notdxbi.dxbi.tv.phone.ui.StatsChartDay
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens

// The charts of the Stats page: the approved mockup's, in its sizes. Nothing on them moves.

/** Last year's bars, beside this year's in the accent */
internal val StatsBefore = Color(0xFF6C6C78)
private val GridLine = Color.White.copy(alpha = .07f)
private val GroundLine = Color.White.copy(alpha = .16f)

/** 11/14. Large text makes it a fifth bigger at most: the same numbers are in the words around the chart */
@Composable
private fun chartStyle(color: Color): TextStyle {
    val scale = LocalDensity.current.fontScale
    return MaterialTheme.typography.labelSmall.copy(
        color = color, fontWeight = FontWeight.Medium, fontSize = 11.sp * (scale.coerceAtMost(1.2f) / scale), letterSpacing = 0.sp,
    )
}

/** A bar that stands on [ground], round at its top */
private fun DrawScope.bar(x: Float, ground: Float, width: Float, height: Float, round: Float, color: Color) {
    if (height <= 0f) return
    val r = CornerRadius(minOf(round, width / 2, height))
    drawPath(Path().apply { addRoundRect(RoundRect(x, ground - height, x + width, ground, topLeftCornerRadius = r, topRightCornerRadius = r)) }, color)
}

/** [text] with its middle at [y]; [align] -1: it starts at [x], 0: it's around it, 1: it ends there */
private fun DrawScope.word(measurer: TextMeasurer, text: String, style: TextStyle, x: Float, y: Float, align: Int) {
    val laid = measurer.measure(text, style, softWrap = false, maxLines = 1)
    val left = when (align) { -1 -> x; 1 -> x - laid.size.width; else -> x - laid.size.width / 2f }
    drawText(laid, topLeft = Offset(left.coerceIn(0f, (size.width - laid.size.width).coerceAtLeast(0f)), y - laid.size.height / 2f))
}

/**
 * The last 30 days, each beside the same day a year before. A tap or a finger drawn over it picks a day ([onPick]): the
 * others dim, and the line above the chart says it.
 */
@Composable
internal fun StatsDaysChart(days: List<StatsChartDay>, picked: Int?, onPick: (Int?) -> Unit, modifier: Modifier = Modifier) {
    val measurer = rememberTextMeasurer()
    val ink = chartStyle(Dx.Muted)
    val hours = remember(days) { StatsBars.hours(days) }
    val ticks = remember(days) { listOf(0, 10, 20).filter { it < days.size - 5 }.map { it to StatsWords.tickDate(days[it].day) } }
    val now = Dx.Accent
    val view = LocalView.current
    val at by rememberUpdatedState(picked)
    val pick by rememberUpdatedState { to: Int? ->
        if (to != at) {
            VeraHaptics.segment(view)
            onPick(to)
        }
    }
    val said = remember(days) {
        val most = StatsBars.highest(days.map { it.seconds })
        "Hours watched on each of the last 30 days" + (most?.let { ". Most on ${StatsWords.shortDate(days[it].day)}, ${StatsWords.time(days[it].seconds)}" } ?: "")
    }
    Canvas(
        modifier.fillMaxWidth().height(150.dp)
            // (a tap on the picked day lets it go)
            .pointerInput(days) {
                detectTapGestures { p -> pick(StatsBars.dayAt(p.x, AXIS.toPx(), size.width.toFloat(), days.size).takeIf { it != at }) }
            }
            .pointerInput(days) {
                fun day(x: Float) = StatsBars.dayAt(x, AXIS.toPx(), size.width.toFloat(), days.size)
                detectHorizontalDragGestures(onDragStart = { pick(day(it.x)) }) { change, _ ->
                    change.consume()
                    pick(day(change.position.x))
                }
            }
            .semantics {
                contentDescription = said
                customActions = listOf(
                    CustomAccessibilityAction("Day before") { pick(((at ?: days.size) - 1).coerceAtLeast(0)); true },
                    CustomAccessibilityAction("Day after") { pick(((at ?: -1) + 1).coerceAtMost(days.size - 1)); true },
                )
            },
    ) {
        val ground = 128.dp.toPx()
        val left = AXIS.toPx()
        val top = hours.last() * 3600f
        for (h in hours) {
            val y = ground - h * 3600f / top * ground
            drawLine(if (h == 0) GroundLine else GridLine, Offset(left, y), Offset(size.width, y), 1.dp.toPx())
            word(measurer, "${h}h", ink, 0f, y, -1)
        }
        val step = (size.width - left) / days.size
        val width = step * .396f
        val gap = step * .12f
        days.forEachIndexed { i, day ->
            val x = left + i * step + (step - 2 * width - gap) / 2
            val dim = if (picked == null || picked == i) 1f else .35f
            fun high(seconds: Long) = if (seconds <= 0) 0f else maxOf(seconds / top * ground, 3.dp.toPx())
            bar(x, ground, width, high(day.before), 2.dp.toPx(), StatsBefore.copy(alpha = dim))
            bar(x + width + gap, ground, width, high(day.seconds), 2.dp.toPx(), now.copy(alpha = dim))
        }
        val under = ground + 14.dp.toPx()
        for ((i, name) in ticks) word(measurer, name, ink, left + i * step + step / 2, under, if (i == 0) -1 else 0)
        word(measurer, "Today", ink, size.width, under, 1)
    }
}

/** The hours' own room, left of the days */
private val AXIS = 24.dp

/** One bar each. [value] is written over all of them ([everyValue]) or only over the highest, which is the bright one */
@Composable
internal fun StatsBarChart(
    values: List<Long>,
    labels: List<String>,
    tall: Dp,
    /** What TalkBack says of it all; with [onBar] each bar says its own */
    said: String,
    modifier: Modifier = Modifier,
    everyValue: Boolean = values.size <= 7,
    value: (Long) -> String = StatsWords::rounded,
    onBar: ((Int) -> Unit)? = null,
) {
    val measurer = rememberTextMeasurer()
    val ink = chartStyle(Dx.Muted)
    val strong = chartStyle(VeraTokens.TextSecondary)
    val high = remember(values) { StatsBars.highest(values) }
    val color = Dx.Accent
    val many = values.size > 12
    Box(modifier.fillMaxWidth().height(tall + 40.dp).then(if (onBar == null) Modifier.semantics { contentDescription = said } else Modifier)) {
        Canvas(Modifier.matchParentSize()) {
            val most = high?.let { values[it].toFloat() } ?: 1f
            val ground = (tall + 20.dp).toPx()
            val step = size.width / values.size
            val width = minOf(28.dp.toPx(), step - (if (many) 4.dp else 8.dp).toPx())
            values.forEachIndexed { i, v ->
                val x = i * step + (step - width) / 2
                val h = if (v <= 0) 0f else maxOf(v / most * tall.toPx(), 3.dp.toPx())
                bar(x, ground, width, h, 4.dp.toPx(), if (i == high) color else color.copy(alpha = .55f))
                if (v > 0 && (everyValue || i == high)) word(measurer, value(v), strong, x + width / 2, ground - h - 10.dp.toPx(), 0)
                val label = labels.getOrNull(i).orEmpty()
                if (label.isNotEmpty()) word(measurer, label, ink, if (many && i == 0) x else x + width / 2, ground + 12.dp.toPx(), if (many && i == 0) -1 else 0)
            }
            drawLine(GroundLine, Offset(0f, ground), Offset(size.width, ground), 1.dp.toPx())
        }
        if (onBar != null) Row(Modifier.matchParentSize()) {
            values.forEachIndexed { i, v ->
                Box(
                    Modifier.weight(1f).fillMaxHeight()
                        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, role = Role.Button) { onBar(i) }
                        .semantics { contentDescription = "${labels[i]}, ${value(v)}" },
                )
            }
        }
    }
}

/** A genre's line, as long as its time is next to the first one's */
@Composable
internal fun StatsBarLine(part: Float, modifier: Modifier = Modifier) {
    val color = Dx.Accent
    Canvas(modifier.height(8.dp).clearAndSetSemantics {}) {
        val r = CornerRadius(4.dp.toPx())
        drawPath(Path().apply { addRoundRect(RoundRect(0f, 0f, size.width * part.coerceIn(.02f, 1f), size.height, topRightCornerRadius = r, bottomRightCornerRadius = r)) }, color)
    }
}
