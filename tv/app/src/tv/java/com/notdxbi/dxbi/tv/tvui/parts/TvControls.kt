package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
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
    hold: (() -> Unit)? = null,
) {
    TvTarget(id, press, modifier, hold = hold, first = first, label = text) { touch ->
        val on by touch.on
        val scale = tvScale(touch)
        val back = tvColour(if (primary) TvColour.Ivory else if (on) TvColour.Lift else TvColour.Raised2)
        val ink = tvColour(if (primary) TvColour.Ink else if (on) TvColour.Ivory else TvColour.Text)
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

/** One line of a menu, a panel or a list: it turns ivory instead of taking a ring. */
@Composable
internal fun TvLine(
    id: String,
    text: String,
    press: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    sub: String? = null,
    value: String? = null,
    menu: Boolean = false,
    first: Boolean = false,
    hold: (() -> Unit)? = null,
) {
    TvTarget(id, press, modifier.fillMaxWidth(), hold = hold, first = first, label = listOfNotNull(text, sub, value).joinToString(", "), align = Alignment.CenterStart) { touch ->
        val on by touch.on
        val turn = tvTurn(on)
        Row(
            Modifier.tvFill({ turn.back(TvColour.Ivory.copy(alpha = 0f)) }, if (sub != null) 18.dp else null).fillMaxWidth().heightIn(min = if (menu) 64.px else 68.px)
                .padding(horizontal = if (menu) 18.px else 28.px, vertical = if (menu) 8.px else 10.px),
            horizontalArrangement = Arrangement.spacedBy(20.px),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (icon != null) TvIcon(icon, 30.px, { turn.ink(TvColour.Text3, TvColour.Ink2) })
            Column(Modifier.weight(1f)) {
                TvText(text, TvType.ui(if (menu) 24 else 25, FontWeight.Medium), colour = { turn.ink(TvColour.Text) }, maxLines = 1)
                if (sub != null) TvText(sub, TvType.ui(20), colour = { turn.ink(TvColour.Text2, TvColour.Ink2) }, maxLines = 2)
            }
            if (value != null) TvText(value, TvType.ui(22), colour = { turn.ink(TvColour.Text2, TvColour.Ink2) }, maxLines = 1)
        }
    }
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
        val turn = tvTurn(on)
        val back = tvColour(if (lit) TvColour.Lift else rest)
        val ink = tvColour(if (lit) TvColour.Ivory else TvColour.Text2)
        Box(Modifier.tvFill({ turn.back(back.value) }).fillMaxWidth().height(66.px), contentAlignment = Alignment.Center) {
            if (icon != null) TvIcon(icon, 30.px, { turn.ink(ink.value) })
            if (text != null) TvText(text, TvType.ui(if (wide) 22 else 27, FontWeight.Medium), colour = { turn.ink(ink.value) }, maxLines = 1)
        }
    }
}

private const val LIFT_MS = 200
private const val COLOUR_MS = 160
