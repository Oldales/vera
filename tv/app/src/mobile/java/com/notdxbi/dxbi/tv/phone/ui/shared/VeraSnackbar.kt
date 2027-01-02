package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarData
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import kotlin.math.ceil
import kotlinx.coroutines.delay

/** One line of words makes it a pill, more a soft card: the same corners for both */
private val NoticeShape = RoundedCornerShape(24.dp)

/** A line of words stays readable on a tablet */
private val NoticeMost = 480.dp

/** How long a notice stays, before Android's own "Time to take action" setting makes it longer */
private fun noticeMs(duration: SnackbarDuration): Long = when (duration) {
    SnackbarDuration.Short -> 4_000L
    SnackbarDuration.Long -> 10_000L
    SnackbarDuration.Indefinite -> Long.MAX_VALUE
}

/**
 * Where a page's notices sit: right over the tab bar (or the cast's bar on top of it), else over the bottom edge.
 * [barSpace] is the room the page keeps for those bars (`LocalBarSpace`), which over the tab bar is more than the bar takes.
 */
@Composable
internal fun Modifier.veraNoticeRoom(barSpace: Dp): Modifier {
    val config = LocalConfiguration.current
    return when {
        barSpace <= 0.dp -> windowInsetsPadding(WindowInsets.navigationBars)
        config.screenWidthDp > config.screenHeightDp -> padding(bottom = barSpace)
        else -> padding(bottom = (barSpace - VeraBarSpace + veraBarHeight(LocalDensity.current.fontScale)).coerceAtLeast(0.dp))
    }
}

/**
 * Vera's notices (DESIGN.md section 5): a solid pill as wide as its words, in the middle over the bar. Drawn here and not
 * by Material's SnackbarHost, which is as wide as the screen and grows out of its own middle. Its margins are its own.
 */
@Composable
fun VeraSnackbarHost(state: SnackbarHostState, modifier: Modifier = Modifier) {
    val now = state.currentSnackbarData
    val accessibility = LocalAccessibilityManager.current
    LaunchedEffect(now) {
        if (now == null) return@LaunchedEffect
        val ms = noticeMs(now.visuals.duration)
        delay(accessibility?.calculateRecommendedTimeoutMillis(ms, containsIcons = false, containsText = true, containsControls = now.visuals.actionLabel != null) ?: ms)
        now.dismiss()
    }
    val calm = VeraCalm.current()
    AnimatedContent(
        now,
        modifier,
        transitionSpec = {
            val comes = when {
                calm -> EnterTransition.None
                // (the next one takes the place of the one that's there, once its words are all but gone: only the first rises)
                initialState != null -> fadeIn(tween(VeraMotion.Dur.Exit, delayMillis = VeraMotion.Dur.Press, easing = VeraMotion.EaseOut))
                else -> fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) +
                    slideInVertically(tween(VeraMotion.Dur.Move, easing = VeraMotion.EaseOut)) { it / 3 }
            }
            val goes = if (calm) ExitTransition.None else fadeOut(tween(if (targetState != null) VeraMotion.Dur.Press else VeraMotion.Dur.Exit))
            (comes togetherWith goes) using null
        },
        contentAlignment = Alignment.BottomCenter,
        label = "veraNotice",
    ) { shown -> if (shown != null) VeraNoticePill(shown, here = transition.currentState == EnterExitState.Visible) }
}

/** [here]: it's all on the screen. While one takes another's place, a press meant for the old one's Undo lands on the new one's */
@Composable
private fun VeraNoticePill(data: SnackbarData, here: Boolean) {
    val view = LocalView.current
    val ready by rememberUpdatedState(here)
    val label = data.visuals.actionLabel
    Row(
        // (the margins are inside what fades: a see-through layer cuts a shadow off at its edge)
        Modifier
            .padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = VeraSpace.lg, bottom = VeraSpace.md)
            .widthIn(max = NoticeMost)
            .shadow(14.dp, NoticeShape)
            .background(Dx.Raised, NoticeShape)
            .border(1.dp, veraCinemaRimBrush, NoticeShape)
            // (a tap on the words isn't one on what's under them)
            .pointerInput(Unit) {}
            .semantics {
                liveRegion = LiveRegionMode.Polite
                dismiss { data.dismiss(); true }
            }
            .heightIn(min = VeraSize.touch)
            .padding(start = VeraSpace.xl, end = if (label == null) VeraSpace.xl else VeraSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val style = MaterialTheme.typography.bodyMedium.copy(
            lineBreak = LineBreak.Heading,
            fontWeight = FontWeight.Medium,
            textAlign = if (label == null) TextAlign.Center else TextAlign.Start,
        )
        val measurer = rememberTextMeasurer()
        Text(
            data.visuals.message,
            Modifier.weight(1f, fill = false).padding(vertical = VeraSpace.md).layout { words, room ->
                // (words on more lines ask for all the width there is, however short the lines come out)
                val lines = measurer.measure(data.visuals.message, style, constraints = Constraints(maxWidth = room.maxWidth))
                val widest = (0 until lines.lineCount).maxOf { lines.getLineRight(it) - lines.getLineLeft(it) }
                val wide = (ceil(widest).toInt() + 1).coerceAtMost(room.maxWidth)
                val placed = words.measure(room.copy(minWidth = wide, maxWidth = wide))
                layout(placed.width, placed.height) { placed.place(0, 0) }
            },
            color = Dx.Text,
            style = style,
        )
        if (label != null) Box(
            Modifier
                .heightIn(min = VeraSize.touch)
                // (a press that begins too early counts for nothing, to its end. Not `enabled`: a button that's turned on
                // with the finger on it takes the finger's going for a tap)
                .pointerInput(Unit) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                        if (ready) return@awaitEachGesture
                        down.consume()
                        do {
                            val event = awaitPointerEvent(PointerEventPass.Initial)
                            event.changes.forEach { it.consume() }
                        } while (event.changes.any { it.pressed })
                    }
                }
                .veraPress(0.94f)
                .clickable(
                    role = Role.Button,
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                ) {
                    VeraHaptics.tick(view)
                    data.performAction()
                }
                .padding(horizontal = VeraSpace.lg),
            contentAlignment = Alignment.Center,
        ) {
            Text(label, color = VeraTokens.Ivory, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
        }
    }
}
