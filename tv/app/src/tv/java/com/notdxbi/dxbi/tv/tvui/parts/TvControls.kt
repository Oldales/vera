package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorProducer
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvTarget
import com.notdxbi.dxbi.tv.tvui.focus.TvTouch
import com.notdxbi.dxbi.tv.tvui.px

/** The ring around what the remote is on: outside the control, there at once. Drawn inside the control's own scale. */
internal fun Modifier.tvRing(on: State<Boolean>, corner: Dp? = null, width: Dp = 2.dp, gap: Dp = 2.dp) = drawBehind {
    if (!on.value) return@drawBehind
    val out = gap.toPx() + width.toPx() / 2
    val box = Size(size.width + out * 2, size.height + out * 2)
    val round = corner?.let { it.toPx() + out } ?: (box.height / 2)
    drawRoundRect(TvColour.Ivory, Offset(-out, -out), box, CornerRadius(minOf(round, box.height / 2)), Stroke(width.toPx()))
}

/** A rounded fill whose colour is read as it's drawn; no [corner]: a pill */
internal fun Modifier.tvFill(colour: State<Color>, corner: Dp? = null) = tvFill({ colour.value }, corner)

internal fun Modifier.tvFill(colour: ColorProducer, corner: Dp? = null) = drawBehind {
    val fill = colour()
    if (fill.alpha > 0f) drawRoundRect(fill, cornerRadius = CornerRadius(corner?.toPx() ?: (size.minDimension / 2)))
}

@Composable
internal fun tvScale(touch: TvTouch, on: Float = 1.06f): State<Float> = animateFloatAsState(
    if (touch.down.value) .96f else if (touch.on.value) on else 1f,
    tween(if (VeraCalm.current()) 0 else LIFT_MS, easing = VeraMotion.EaseOut), label = "tvScale",
)

@Composable
internal fun tvColour(to: Color): State<Color> =
    animateColorAsState(to, tween(if (VeraCalm.current()) 0 else COLOUR_MS, easing = VeraMotion.EaseOut), label = "tvColour")

/** How far a control that turns ivory has turned. Its words change at once, halfway: turning along, they'd be as grey as what's behind them. */
@Composable
internal fun tvTurn(on: Boolean): State<Float> =
    animateFloatAsState(if (on) 1f else 0f, tween(if (VeraCalm.current()) 0 else COLOUR_MS, easing = VeraMotion.EaseOut), label = "tvTurn")

private fun State<Float>.back(rest: Color) = lerp(rest, TvColour.Ivory, value)
private fun State<Float>.ink(rest: Color, on: Color = TvColour.Ink) = if (value < .5f) rest else on

internal fun Modifier.tvScaled(scale: State<Float>) = graphicsLayer {
    scaleX = scale.value
    scaleY = scale.value
}

/** An icon whose colour is read as it's drawn */
@Composable
internal fun TvIcon(icon: ImageVector, size: Dp, colour: ColorProducer, modifier: Modifier = Modifier) {
    val painter = rememberVectorPainter(icon)
    Box(modifier.size(size).drawBehind { with(painter) { draw(this@drawBehind.size, colorFilter = ColorFilter.tint(colour())) } })
}

@Composable
internal fun TvButton(
    id: String,
    text: String,
    press: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    primary: Boolean = false,
    small: Boolean = false,
    first: Boolean = false,
    // (at least this wide, for one whose words change: what's beside it stays put)
    wide: Dp = Dp.Unspecified,
    // (one of several, and the one that's on: ivory)
    selected: Boolean = false,
    hold: (() -> Unit)? = null,
) {
    TvTarget(id, press, modifier, hold = hold, selected = selected, first = first, label = text) { touch ->
        val on by touch.on
        val scale = tvScale(touch)
        val ivory = primary || selected
        val back = tvColour(if (ivory) TvColour.Ivory else if (on) TvColour.Lift else TvColour.Raised2)
        val ink = tvColour(if (ivory) TvColour.Ink else if (on) TvColour.Ivory else TvColour.Text)
        Row(
            Modifier.tvScaled(scale).tvRing(touch.on).tvFill(back).height(if (small) 56.px else 68.px).widthIn(min = wide).padding(horizontal = if (small) 24.px else 32.px),
            horizontalArrangement = Arrangement.spacedBy(14.px, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (icon != null) TvIcon(icon, if (small) 24.px else 28.px, { ink.value }, Modifier.tvIconLift(on))
            TvText(text, if (small) TvType.Small else TvType.Button, colour = { ink.value }, maxLines = 1)
        }
    }
}

/** The icon of a control grows a little more than the control does */
@Composable
internal fun Modifier.tvIconLift(on: Boolean): Modifier =
    tvScaled(animateFloatAsState(if (on) 1.12f else 1f, tween(if (VeraCalm.current()) 0 else LIFT_MS, easing = VeraMotion.EaseOut), label = "tvIcon"))

/** Where a [TvLine] is, and so its size */
internal enum class TvLineIn(val height: Int, val side: Int, val above: Int, val gap: Int, val size: Int) {
    PANEL(68, 28, 10, 20, 25), MENU(64, 18, 8, 20, 24), HOLD(62, 26, 6, 24, 25),
}

/** One line of a menu, a panel or a list: it turns ivory instead of taking a ring. [mark]: at its end (a tick). [bad]: destructive. [dim]: hidden. [lifted]: picked up to move. */
@Composable
internal fun TvLine(
    id: String,
    text: String,
    press: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    sub: String? = null,
    value: String? = null,
    mark: ImageVector? = null,
    place: TvLineIn = TvLineIn.PANEL,
    selected: Boolean = false,
    first: Boolean = false,
    bad: Boolean = false,
    dim: Boolean = false,
    lifted: Boolean = false,
    hold: (() -> Unit)? = null,
) {
    TvTarget(id, press, modifier.fillMaxWidth(), hold = hold, selected = selected, first = first, label = listOfNotNull(text, sub, value).joinToString(", "), align = Alignment.CenterStart) { touch ->
        val turn = tvTurn(touch.on.value && !lifted)
        val corner = if (sub != null) 18.dp else null
        val restTitle = when {
            bad -> TvColour.Bad
            dim -> TvColour.Text3
            else -> TvColour.Text
        }
        val restIcon = when {
            lifted -> TvColour.Ivory
            bad -> TvColour.Bad
            else -> TvColour.Text3
        }
        Row(
            Modifier.tvFill({ if (lifted) TvColour.Lift else turn.back(TvColour.Ivory.copy(alpha = 0f)) }, corner)
                .then(if (lifted) Modifier.tvRing(touch.on, corner = corner, gap = (-2).dp) else Modifier)
                .fillMaxWidth().heightIn(min = place.height.px)
                .padding(horizontal = place.side.px, vertical = place.above.px),
            horizontalArrangement = Arrangement.spacedBy(place.gap.px),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (icon != null) TvIcon(icon, 30.px, { if (lifted) TvColour.Ivory else turn.ink(restIcon, TvColour.Ink2) })
            Column(Modifier.weight(1f)) {
                TvText(text, TvType.ui(place.size, FontWeight.Medium), colour = { if (lifted) TvColour.Text else turn.ink(restTitle) }, maxLines = 1)
                if (sub != null) TvText(sub, TvType.ui(20), colour = { if (lifted) TvColour.Text2 else turn.ink(TvColour.Text2, TvColour.Ink2) }, maxLines = 2)
            }
            if (value != null) TvText(value, TvType.ui(22), colour = { if (lifted) TvColour.Text2 else turn.ink(TvColour.Text2, TvColour.Ink2) }, maxLines = 1)
            if (mark != null) TvIcon(mark, 30.px, { if (lifted) TvColour.Ivory else turn.ink(TvColour.Text3, TvColour.Ink2) })
        }
    }
}

/** A round button; its [name] shows under it while the ring is on it, unless it's only [named] to a screen reader. [lit]: what it does is on. */
@Composable
internal fun TvCircle(id: String, icon: ImageVector, name: String, press: () -> Unit, modifier: Modifier = Modifier, lit: Boolean = false, first: Boolean = false, hold: (() -> Unit)? = null, named: Boolean = true) {
    TvTarget(id, press, modifier.size(68.px), hold = hold, first = first, selected = lit, label = name) { touch ->
        val on by touch.on
        val back = tvColour(if (on) TvColour.Lift else TvColour.Raised2)
        val ink = tvColour(if (on || lit) TvColour.Ivory else TvColour.Text)
        val shown = animateFloatAsState(if (on && named) 1f else 0f, tween(if (VeraCalm.current()) 0 else COLOUR_MS, easing = VeraMotion.EaseOut), label = "tvCircle")
        // (its name isn't part of its size: beside it is the next button, not the name's end)
        Box(Modifier.tvScaled(tvScale(touch)), contentAlignment = Alignment.Center) {
            Box(Modifier.size(68.px).tvRing(touch.on).tvFill(back), contentAlignment = Alignment.Center) { TvIcon(icon, 30.px, { ink.value }, Modifier.tvIconLift(on)) }
            if (named) TvText(name, TvType.ui(20), TvColour.Text2, Modifier.graphicsLayer { alpha = shown.value }.wrapContentSize(unbounded = true).offset(y = 64.px), maxLines = 1)
        }
    }
}

/** What a filter can be: not asked for, asked for, or kept out */
internal enum class TvPicked { NO, YES, OUT }

@Composable
internal fun TvChip(id: String, text: String, press: () -> Unit, modifier: Modifier = Modifier, picked: TvPicked = TvPicked.NO, icon: ImageVector? = null, first: Boolean = false, hold: (() -> Unit)? = null, height: Int = 54) {
    TvTarget(id, press, modifier, hold = hold, selected = picked == TvPicked.YES, first = first, label = if (picked == TvPicked.OUT) "$text, left out" else text) { touch ->
        val on by touch.on
        val yes = picked == TvPicked.YES
        val out = picked == TvPicked.OUT
        val back = tvColour(if (yes) TvColour.Ivory else if (on) TvColour.Lift else if (out) TvColour.Raised.copy(alpha = 0f) else TvColour.Raised)
        val ink = tvColour(if (yes) TvColour.Ink else if (on) TvColour.Ivory else if (out) TvColour.Text3 else TvColour.Text)
        Row(
            Modifier.tvScaled(tvScale(touch)).tvRing(touch.on).tvFill(back).then(if (out) Modifier.border(2.px, TvColour.Strong, RoundedCornerShape(50)) else Modifier)
                .height(height.px).padding(horizontal = 24.px),
            horizontalArrangement = Arrangement.spacedBy(10.px), verticalAlignment = Alignment.CenterVertically,
        ) {
            val shown = if (yes) TvIcons.Check else icon
            if (shown != null) TvIcon(shown, 22.px, { ink.value }, Modifier.tvIconLift(on))
            val style = TvType.ui(22, if (yes) FontWeight.SemiBold else FontWeight.Medium)
            TvText(text, if (out) style.copy(textDecoration = TextDecoration.LineThrough) else style, colour = { ink.value }, maxLines = 1)
        }
    }
}

/** One line of the list at the left of a page (Settings, History): ivory under the ring, raised where the page is. */
@Composable
internal fun TvRail(id: String, text: String, press: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null, value: String? = null, selected: Boolean = false, landed: (() -> Unit)? = null) {
    TvTarget(id, press, modifier.fillMaxWidth().padding(bottom = 2.px), selected = selected, landed = landed, label = listOfNotNull(text, value).joinToString(", "), align = Alignment.CenterStart) { touch ->
        val turn = tvTurn(touch.on.value)
        Row(
            Modifier.tvFill({ turn.back(if (selected) TvColour.Raised else TvColour.Ivory.copy(alpha = 0f)) }).fillMaxWidth().height(62.px).padding(horizontal = 26.px),
            horizontalArrangement = Arrangement.spacedBy(20.px), verticalAlignment = Alignment.CenterVertically,
        ) {
            val ink = { turn.ink(if (selected) TvColour.Text else TvColour.Text2) }
            if (icon != null) TvIcon(icon, 30.px, ink)
            TvText(text, TvType.ui(24, if (selected) FontWeight.SemiBold else FontWeight.Medium), Modifier.weight(1f), colour = ink, maxLines = 1)
            if (value != null) TvText(value, TvType.ui(20), colour = { turn.ink(TvColour.Text3, TvColour.Ink2) }, maxLines = 1)
        }
    }
}

/**
 * One setting: its name, what it does ([sub]), and its [value] or its switch ([on]). [more]: OK opens something. [line]: a
 * hairline above it, for every one but the first. [enabled]: false, it's greyed, and OK is the caller's to explain.
 */
@Composable
internal fun TvSetting(
    id: String,
    text: String,
    press: () -> Unit,
    modifier: Modifier = Modifier,
    sub: String? = null,
    value: String? = null,
    on: Boolean? = null,
    icon: ImageVector? = null,
    more: Boolean = value != null,
    line: Boolean = true,
    enabled: Boolean = true,
    hold: (() -> Unit)? = null,
) {
    val said = listOfNotNull(text, sub, value, on?.let { if (it) "On" else "Off" }).joinToString(", ")
    TvTarget(id, press, modifier.fillMaxWidth(), hold = hold, label = said, align = Alignment.CenterStart) { touch ->
        val back = tvColour(if (touch.on.value) TvColour.Raised2 else TvColour.Raised2.copy(alpha = 0f))
        Row(
            Modifier.drawBehind {
                val at = Offset(30.px.toPx(), 0f)
                val hairline = Size(size.width - 60.px.toPx(), 1.px.toPx())
                if (!touch.on.value) { if (line) drawRect(TvColour.Hairline, at, hairline) }
                // (the one under it too: that's the next setting's, and this one is drawn over it)
                else drawRect(TvColour.Ground, at.copy(y = size.height), hairline)
            }
                .tvFill(back, 28.px).tvRing(touch.on, corner = 28.px, gap = (-2).dp).fillMaxWidth().heightIn(min = 84.px)
                .graphicsLayer { alpha = if (enabled) 1f else .45f }.padding(horizontal = 30.px, vertical = 14.px),
            horizontalArrangement = Arrangement.spacedBy(28.px), verticalAlignment = Alignment.CenterVertically,
        ) {
            if (icon != null) TvIcon(icon, 30.px, { TvColour.Text3 })
            Column(Modifier.weight(1f)) {
                TvText(text, TvType.ui(25, FontWeight.Medium), maxLines = 1)
                if (sub != null) TvText(sub, TvType.ui(21), TvColour.Text2, Modifier.padding(top = 2.px), maxLines = 2)
            }
            if (value != null) TvText(value, TvType.ui(23), TvColour.Text2, maxLines = 1)
            if (on != null) TvSwitch(on) else if (more) TvIcon(TvIcons.Chevron, 30.px, { TvColour.Text })
        }
    }
}

@Composable
private fun TvSwitch(on: Boolean) {
    val calm = VeraCalm.current()
    val at = animateFloatAsState(if (on) 1f else 0f, tween(if (calm) 0 else COLOUR_MS, easing = VeraMotion.EaseOut), label = "tvSwitch")
    Box(Modifier.size(68.px, 38.px).drawBehind {
        drawRoundRect(lerp(SwitchOff, TvColour.Ivory, at.value), cornerRadius = CornerRadius(size.height / 2))
        val round = 14.px.toPx()
        val from = 5.px.toPx() + round
        drawCircle(lerp(KnobOff, TvColour.Ink, at.value), round, Offset(from + (size.width - from * 2) * at.value, size.height / 2))
    })
}

/** A key of the on-screen keyboards: it turns ivory, no ring. [wide]: takes the room of several, in smaller words. */
@Composable
internal fun TvKey(
    id: String,
    press: () -> Unit,
    modifier: Modifier = Modifier,
    text: String? = null,
    icon: ImageVector? = null,
    wide: Boolean = false,
    fill: Color = if (wide) TvColour.Soft else Color.Transparent,
    lit: Boolean = false,
    label: String? = null,
    first: Boolean = false,
    hold: (() -> Unit)? = null,
) {
    TvTarget(id, press, modifier, hold = hold, label = label ?: text, selected = lit, first = first) { touch ->
        val on by touch.on
        // (from its own colour with no strength, not from black)
        val rest = if (fill == Color.Transparent) TvColour.Ivory.copy(alpha = 0f) else fill
        val scale = tvScale(touch, if (wide) 1.04f else 1.10f)
        val turn = tvTurn(on)
        val back = tvColour(if (lit) TvColour.Lift else rest)
        val ink = tvColour(if (lit) TvColour.Ivory else TvColour.Text2)
        Row(
            Modifier.tvScaled(scale).tvFill({ turn.back(back.value) }).fillMaxWidth().height(66.px),
            horizontalArrangement = Arrangement.spacedBy(12.px, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (icon != null) TvIcon(icon, 30.px, { turn.ink(ink.value) })
            if (text != null) TvText(text, TvType.ui(if (wide) 22 else 27, FontWeight.Medium), colour = { turn.ink(ink.value) }, maxLines = 1)
        }
    }
}

private val SwitchOff = Color(0xFF3A3A43)
private val KnobOff = Color(0xFFD6D6DC)
private const val LIFT_MS = 200
private const val COLOUR_MS = 160
