package com.notdxbi.dxbi.tv.phone.ui.cast

import android.content.Context
import android.text.format.DateFormat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.playback.CastUiState
import kotlinx.coroutines.delay
import java.util.Date
import kotlin.math.abs
import kotlin.math.roundToInt

private const val PIECE_GAP = 3f
private const val VOLUME_EVERY_MS = 120L

private fun wallTime(context: Context, ms: Long) = DateFormat.getTimeFormat(context).format(Date(ms))

/**
 * A bar a finger can put anywhere: it takes the finger as it lands, so a tap and a drag are the same thing. [onHold] gets
 * each place in 0..1 of the width, [onLetGo] the last one; null when the gesture was taken away.
 */
private fun Modifier.castDrag(enabled: Boolean, onHold: (Float) -> Unit, onLetGo: (Float?) -> Unit): Modifier =
    if (!enabled) this else pointerInput(Unit) {
        awaitEachGesture {
            val down = awaitFirstDown()
            down.consume()
            fun at(x: Float) = (x / size.width).coerceIn(0f, 1f)
            var last = at(down.position.x)
            onHold(last)
            while (true) {
                val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id }
                if (change == null) {
                    onLetGo(null)
                    break
                }
                if (!change.pressed) {
                    onLetGo(last)
                    break
                }
                if (change.position != change.previousPosition) {
                    last = at(change.position.x)
                    onHold(last)
                }
                change.consume()
            }
        }
    }

private fun DrawScope.bar(from: Float, to: Float, h: Float, color: Color) {
    if (to > from) drawRoundRect(color, Offset(from, (size.height - h) / 2), Size(to - from, h), CornerRadius(h / 2))
}

private fun DrawScope.knob(x: Float, d: Float, color: Color) {
    val c = Offset(x, size.height / 2)
    drawCircle(Color.Black.copy(alpha = .22f), d / 2 + 2.dp.toPx(), c + Offset(0f, 1.dp.toPx()))
    drawCircle(color, d / 2, c)
}

/** The two times, what is between them, and the bar cut where the intro and the credits are */
@Composable
internal fun CastSeek(s: CastUiState, sizes: CastSizes, positionMs: Long, enabled: Boolean, onSeek: (Long) -> Unit) {
    val context = LocalContext.current
    val view = LocalView.current
    val clock = LocalCastClock.current
    val length by rememberUpdatedState(s.durationMs)
    val seek by rememberUpdatedState(onSeek)
    // (where a finger let go stays until the video is there: it would jump back for a moment)
    var held by remember { mutableStateOf<Float?>(null) }
    var dragging by remember { mutableStateOf(false) }
    val can = enabled && s.durationMs > 0
    LaunchedEffect(can) { if (!can) { held = null; dragging = false } }
    val holdMs = held?.let { CastRules.holdMs(CastRules.landing(it, s.durationMs), positionMs) }
    LaunchedEffect(held, dragging, holdMs) {
        if (dragging || holdMs == null) return@LaunchedEffect
        delay(holdMs)
        held = null
    }
    val grown = animateFloatAsState(if (dragging) 1f else 0f, tween(VeraMotion.Dur.Press, easing = VeraMotion.Standard), label = "seek")
    val shownMs = held?.let { CastRules.landing(it, s.durationMs) } ?: positionMs
    val at = held ?: CastRules.fraction(positionMs, s.durationMs)
    val now by rememberUpdatedState(positionMs)

    val source = remember { MutableInteractionSource() }
    val focused = source.collectIsFocusedAsState()
    Column(
        Modifier.fillMaxWidth().castDrag(can, onHold = {
            if (!dragging) VeraHaptics.tick(view)
            dragging = true
            held = it
        }, onLetGo = {
            if (it != null) seek(CastRules.landing(it, length)) else held = null
            dragging = false
        }).castKeys(can) { step -> seek(CastRules.jump(now, step * CastRules.JUMP_MS, length)) }
            .focusable(can, source)
            .clearAndSetSemantics {
                contentDescription = "Position"
                stateDescription = CastRules.spoken(shownMs, s.durationMs)
                if (!can) disabled() else {
                    progressBarRangeInfo = ProgressBarRangeInfo(at, 0f..1f)
                    setProgress { seek(CastRules.landing(it, length)); true }
                    customActions = listOf(
                        CustomAccessibilityAction("Back 10 seconds") { seek(CastRules.jump(now, -CastRules.JUMP_MS, length)); true },
                        CustomAccessibilityAction("Forward 10 seconds") { seek(CastRules.jump(now, CastRules.JUMP_MS, length)); true },
                    )
                }
            },
    ) {
        val middle = CastRules.middle(s, positionMs, clock.wallMs()) { wallTime(context, it) }
        // (over a time at either end the bubble takes its place)
        val near = if (sizes.roomy) .42f else .24f
        fun clear(far: Float) = 1f - grown.value * (1f - ((far - near + .06f) / .06f).coerceIn(0f, 1f))
        CastTimes(
            CastRules.clock(shownMs), middle, if (s.durationMs > 0) CastRules.clock(s.durationMs) else "", sizes.roomy,
            { 1f - grown.value }, { clear(at) }, { clear(1f - at) },
        )
        BoxWithConstraints(Modifier.fillMaxWidth().height(sizes.seekHit), Alignment.CenterStart) {
            val pieces = remember(s.skips, s.creditsAtMs, s.durationMs, maxWidth) { CastRules.pieces(s, maxWidth.value) }
            Spacer(
                Modifier.fillMaxWidth().height(sizes.seekHit).drawWithContent {
                    val h = (4 + 2 * grown.value).dp.toPx()
                    val gap = PIECE_GAP.dp.toPx() / 2
                    val x = at * size.width
                    pieces.forEachIndexed { i, piece ->
                        val from = piece.from * size.width + if (i == 0) 0f else gap
                        val to = piece.to * size.width - if (i == pieces.lastIndex) 0f else gap
                        bar(from, to, h, if (piece.marked) VeraTokens.BrandAmber.copy(alpha = .26f) else Color.White.copy(alpha = .16f))
                        // (cut by the place, not shortened: a short piece would be thinner than the bar)
                        if (x > from) clipRect(right = x) { this@drawWithContent.bar(from, to, h, VeraTokens.BrandAmber) }
                    }
                    if (s.durationMs > 0) knob(x, (12 + 6 * grown.value).dp.toPx(), VeraTokens.BrandAmber)
                    if (focused.value) drawRoundRect(VeraTokens.Ivory, cornerRadius = CornerRadius(VeraRadius.Small.toPx()), style = Stroke(VeraSize.ring.toPx()))
                },
            )
            CastBubble(CastRules.clock(shownMs), at) { grown.value }
        }
    }
}

/** Left and right move a bar the keyboard is on */
private fun Modifier.castKeys(enabled: Boolean, step: (Int) -> Unit): Modifier = if (!enabled) this else onKeyEvent {
    if (it.type != KeyEventType.KeyDown) return@onKeyEvent false
    when (it.key) {
        Key.DirectionLeft -> { step(-1); true }
        Key.DirectionRight -> { step(1); true }
        else -> false
    }
}

@Composable
private fun CastTimes(now: String, middle: String, length: String, roomy: Boolean, middleAlpha: () -> Float, nowAlpha: () -> Float, lengthAlpha: () -> Float) {
    val place = @Composable {
        Text(now, Modifier.graphicsLayer { alpha = nowAlpha() }, color = VeraTokens.TextPrimary, style = castStyle(13f, FontWeight.Medium, digits = true), maxLines = 1)
    }
    val between = @Composable { m: Modifier ->
        Text(middle, m.graphicsLayer { alpha = middleAlpha() }, color = VeraTokens.TextTertiary, style = castStyle(12.5f, digits = true), maxLines = 1)
    }
    val whole = @Composable {
        Text(length, Modifier.graphicsLayer { alpha = lengthAlpha() }, color = VeraTokens.TextSecondary, style = castStyle(13f, digits = true), maxLines = 1, textAlign = TextAlign.End)
    }
    if (roomy) Column(Modifier.fillMaxWidth().padding(bottom = 6.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { place(); whole() }
        between(Modifier)
    }
    // (the middle one in the middle of the bar, whatever is beside it)
    else Box(Modifier.fillMaxWidth().heightIn(min = 18.dp)) {
        Box(Modifier.align(Alignment.CenterStart)) { place() }
        between(Modifier.align(Alignment.Center))
        Box(Modifier.align(Alignment.CenterEnd)) { whole() }
    }
}

/** Where letting go lands, over the finger */
@Composable
private fun CastBubble(words: String, at: Float, shown: () -> Float) {
    Box(
        Modifier.layout { measurable, constraints ->
            val p = measurable.measure(constraints.copy(minWidth = 0, minHeight = 0))
            layout(constraints.maxWidth, 0) {
                p.placeWithLayer((at.coerceIn(.08f, .92f) * constraints.maxWidth - p.width / 2f).roundToInt(), -p.height - 15.dp.roundToPx()) { alpha = shown() }
            }
        }.shadow(6.dp, androidx.compose.foundation.shape.RoundedCornerShape(VeraRadius.Small)).clip(androidx.compose.foundation.shape.RoundedCornerShape(VeraRadius.Small))
            .drawBehind {
                drawRect(Dx.Surface)
                drawRect(VeraTokens.BarRimMid, size = Size(size.width, 1.dp.toPx()))
            }
            .padding(horizontal = 10.dp, vertical = VeraSpace.xs),
    ) { Text(words, color = VeraTokens.TextPrimary, style = castStyle(13f, FontWeight.Bold, digits = true), maxLines = 1) }
}

/**
 * The TV's own volume. The finger's place stays until the TV says the same: it answers a moment later, and the bar would
 * jump back and forth meanwhile.
 */
@Composable
internal fun CastVolume(s: CastUiState, roomy: Boolean, enabled: Boolean, onVolume: (Double) -> Unit, onMuted: (Boolean) -> Unit) {
    val view = LocalView.current
    val can = enabled && s.volume != null
    val said = if (s.muted) 0f else (s.volume ?: 0.0).toFloat().coerceIn(0f, 1f)
    val muted by rememberUpdatedState(s.muted)
    val send by rememberUpdatedState(onVolume)
    val mute by rememberUpdatedState(onMuted)
    var asked by remember { mutableStateOf<Float?>(null) }
    var dragging by remember { mutableStateOf(false) }
    var sentAt by remember { mutableLongStateOf(0L) }
    val clock = LocalCastClock.current
    LaunchedEffect(asked, dragging, said) {
        val a = asked
        if (dragging || a == null) return@LaunchedEffect
        if (abs(a - said) > .015f) delay(CastRules.HELD_MS)
        asked = null
    }
    val grown = animateFloatAsState(if (dragging) 1f else 0f, tween(VeraMotion.Dur.Press, easing = VeraMotion.Standard), label = "volume")
    val at = asked ?: said
    fun ask(to: Float) {
        if (muted) mute(false)
        send(to.toDouble())
        sentAt = clock.nowMs()
    }
    val source = remember { MutableInteractionSource() }
    val focused = source.collectIsFocusedAsState()
    Row(
        Modifier.fillMaxWidth().graphicsLayer { alpha = if (s.volume == null && enabled) .36f else 1f }.heightIn(min = VeraSize.touch),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val ink = lerp(VeraTokens.TextTertiary, VeraTokens.TextPrimary, grown.value)
        // (its icon starts where the bars above do: the touch around it reaches out into the margin)
        CastIconButton(
            if (at <= 0f) VeraUiIcons.VolumeOff else VeraUiIcons.VolumeUp, if (s.muted) "Turn the sound on" else "Mute the TV",
            Modifier.castReach((-17).dp), tint = ink, enabled = can,
        ) { mute(!s.muted) }
        Spacer(Modifier.widthIn(min = 6.dp))
        Spacer(
            Modifier.weight(1f).height(VeraSize.touch).castDrag(can, onHold = {
                if (!dragging) VeraHaptics.tick(view)
                dragging = true
                asked = it
                if (clock.nowMs() - sentAt >= VOLUME_EVERY_MS) ask(it)
            }, onLetGo = {
                if (it != null) ask(it)
                dragging = false
            }).castKeys(can) { step -> (at + step * .05f).coerceIn(0f, 1f).let { asked = it; ask(it) } }
                .focusable(can, source)
                .clearAndSetSemantics {
                    contentDescription = "TV volume"
                    stateDescription = CastRules.percent(s.volume, s.muted).ifEmpty { "Not known" }
                    if (!can) disabled() else {
                        progressBarRangeInfo = ProgressBarRangeInfo(at, 0f..1f, steps = 19)
                        setProgress { asked = it.coerceIn(0f, 1f); ask(it.coerceIn(0f, 1f)); true }
                    }
                }
                .drawWithContent {
                    val h = (3 + 2 * grown.value).dp.toPx()
                    bar(0f, size.width, h, Color.White.copy(alpha = .12f))
                    if (at > 0f) bar(0f, at * size.width, h, VeraTokens.Ivory.copy(alpha = .54f + .32f * grown.value))
                    knob(at * size.width, (10 + 6 * grown.value).dp.toPx(), lerp(VeraTokens.TextSecondary, VeraTokens.Ivory, grown.value))
                    if (focused.value) drawRoundRect(
                        VeraTokens.Ivory, Offset(-4.dp.toPx(), size.height / 2 - 14.dp.toPx()), Size(size.width + 8.dp.toPx(), 28.dp.toPx()),
                        CornerRadius(VeraRadius.Small.toPx()), style = Stroke(VeraSize.ring.toPx()),
                    )
                },
        )
        Text(
            if (s.volume == null) "" else "${(at * 100).roundToInt()}%",
            Modifier.widthIn(min = if (roomy) 74.dp else 40.dp).clearAndSetSemantics {}, color = ink,
            style = castStyle(12.5f, FontWeight.Medium, digits = true), maxLines = 1, textAlign = TextAlign.End,
        )
    }
}

/** Moved by [x] with the room it takes: what comes after it moves along */
private fun Modifier.castReach(x: Dp): Modifier = layout { measurable, constraints ->
    val p = measurable.measure(constraints)
    layout(p.width + x.roundToPx(), p.height) { p.place(x.roundToPx(), 0) }
}
