package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import kotlin.math.roundToInt

/**
 * Picking titles in the tab bar (main quest phase 4, Round 2, Settings → Library → Selecting titles: Tab bar). While
 * [on], [VeraBar]'s pill shows ✕ and the count in place of its tabs and its circle is Confirm. Library publishes its
 * picking here and takes it back when it leaves; [count] stays as it was after [hide], for the leave motion.
 */
object VeraSelectBar {
    var on by mutableStateOf(false)
        private set
    var count by mutableIntStateOf(0)
        private set
    private var cancel: () -> Unit = {}
    private var confirm: () -> Unit = {}

    fun show(count: Int, onCancel: () -> Unit, onConfirm: () -> Unit) {
        this.count = count
        cancel = onCancel
        confirm = onConfirm
        on = true
    }

    fun hide() { on = false }

    internal fun cancelNow() { if (on) cancel() }
    internal fun confirmNow() { if (on && count > 0) confirm() }
}

/** What TalkBack says for the count: "3 titles selected", "No titles selected" */
fun veraSelectedWords(n: Int) = when (n) {
    0 -> "No titles selected"
    1 -> "1 title selected"
    else -> "$n titles selected"
}

/**
 * Where the bar is in its swap (R2c), from [VeraSelectBar.on]: the start (320 ms) and the leave (300 ms) each have their
 * own staggered timeline; with Remove animations on it's one 120 ms cross-fade.
 */
internal class SelectBarLook(
    /** the tabs and the lens: opacity and lift (dp, up is negative) */
    val tabs: Float, val tabsDy: Float,
    /** the profile picture: opacity and scale */
    val avatar: Float, val avatarScale: Float,
    /** Confirm's circle: opacity and scale */
    val confirm: Float, val confirmScale: Float,
    /** ✕ and the count: opacity and drop (dp, down is positive) */
    val words: Float, val wordsDy: Float,
    /** how much of the check is drawn, left to right */
    val check: Float,
) {
    /** anything of the selection on the bar (it takes the bar's touches only while [VeraSelectBar.on]) */
    val showing get() = confirm > 0f || words > 0f
}

private fun seg(ms: Float, from: Float, to: Float) = ((ms - from) / (to - from)).coerceIn(0f, 1f)

/** The bar's look at [p] (0 = tabs, 1 = picking) on the way in, or on the way out when [leaving] */
internal fun selectBarLook(p: Float, leaving: Boolean, calm: Boolean): SelectBarLook {
    val lift = VeraSpace.sm.value
    if (calm) return SelectBarLook(1f - p, 0f, 1f - p, 1f, p, 1f, p, 0f, 1f)
    val out = VeraMotion.Accelerate
    val into = VeraMotion.EaseOut
    return if (!leaving) {
        val ms = p * SELECT_BAR_START
        val gone = out.transform(seg(ms, 0f, VeraMotion.Dur.Exit.toFloat()))
        val c = into.transform(seg(ms, 50f, 250f))
        val w = into.transform(seg(ms, 100f, 300f))
        SelectBarLook(
            tabs = 1f - gone, tabsDy = -lift * gone,
            avatar = 1f - gone, avatarScale = 1f - .4f * gone,
            confirm = c, confirmScale = CONFIRM_FROM + (1f - CONFIRM_FROM) * c,
            words = w, wordsDy = lift * (1f - w),
            check = into.transform(seg(ms, 120f, 320f)),
        )
    } else {
        val ms = (1f - p) * SELECT_BAR_LEAVE
        val gone = out.transform(seg(ms, 0f, VeraMotion.Dur.Exit.toFloat()))
        val back = into.transform(seg(ms, 100f, 300f))
        SelectBarLook(
            tabs = back, tabsDy = -lift * (1f - back),
            avatar = back, avatarScale = .8f + .2f * back,
            confirm = 1f - gone, confirmScale = 1f - (1f - CONFIRM_FROM) * gone,
            words = 1f - gone, wordsDy = lift * gone,
            check = 1f,
        )
    }
}

/** R2c's start and leave (ms) */
private const val SELECT_BAR_START = 320
private const val SELECT_BAR_LEAVE = 300
/** Confirm grows from 40 dp (the picture's size) to the bar's 58 */
private const val CONFIRM_FROM = .69f

/** Runs the swap: [p] and whether it's on the way out */
@Composable
internal fun rememberSelectBarLook(): SelectBarLook {
    val on = VeraSelectBar.on
    val calm = VeraCalm.current()
    val p = remember { Animatable(0f) }
    var leaving by remember { mutableStateOf(false) }
    LaunchedEffect(on) {
        if (on) {
            leaving = false
            val ms = if (calm) VeraMotion.Dur.Calm else SELECT_BAR_START
            p.animateTo(1f, tween(((1f - p.value) * ms).roundToInt(), easing = LinearEasing))
        } else if (p.value > 0f) {
            leaving = true
            val ms = if (calm) VeraMotion.Dur.Calm else SELECT_BAR_LEAVE
            p.animateTo(0f, tween((p.value * ms).roundToInt(), easing = LinearEasing))
            leaving = false
        }
    }
    return selectBarLook(p.value, leaving, calm)
}

/**
 * The selection on the bar (R2b): ✕ (24 dp, 48 dp touch, its middle 29 dp in from the pill's left end) and "3 selected"
 * (Inter 600 16, tabular numbers, 58 dp in) where the tabs were, and Confirm on the circle: an ivory 58 dp circle with an
 * ink check (26 dp, 2.4 stroke). With none ticked it reads "Select titles" and Confirm keeps the glass, its check at 45%
 * ivory, and does nothing. [pillLeft] and [circleLeft] are in px from the bar's left; [size] is the bar's height.
 */
@Composable
internal fun SelectBarLayer(look: SelectBarLook, pillLeft: Float, circleLeft: Float, size: androidx.compose.ui.unit.Dp, hasCircle: Boolean) {
    val on = VeraSelectBar.on
    val count = VeraSelectBar.count
    val view = LocalView.current
    val density = LocalDensity.current
    val calm = VeraCalm.current()
    val wordsDy = with(density) { look.wordsDy.dp.toPx() }
    Box(Modifier.fillMaxSize()) {
        // ✕
        Box(
            Modifier.offset { IntOffset((pillLeft + with(density) { (X_MIDDLE - VeraSize.touch / 2).toPx() }).roundToInt(), 0) }
                .width(VeraSize.touch).fillMaxHeight()
                .graphicsLayer { alpha = look.words; translationY = wordsDy }
                .clickable(enabled = on, role = Role.Button, interactionSource = remember { MutableInteractionSource() }, indication = null) {
                    VeraHaptics.tick(view)
                    VeraSelectBar.cancelNow()
                }
                .clearAndSetSemantics {
                    if (on) {
                        role = Role.Button
                        contentDescription = "Cancel selection"
                        onClick("Cancel selection") { VeraSelectBar.cancelNow(); true }
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            Icon(VeraUiIcons.Close, contentDescription = null, tint = Dx.Text, modifier = Modifier.size(X_ICON))
        }
        // the count: "Select titles", "3 selected" (its digits roll, up as it grows and down as it shrinks)
        Row(
            Modifier.offset { IntOffset((pillLeft + with(density) { WORDS_LEFT.toPx() }).roundToInt(), 0) }.fillMaxHeight()
                .graphicsLayer { alpha = look.words; translationY = wordsDy }
                .clearAndSetSemantics {
                    if (on) {
                        contentDescription = veraSelectedWords(count)
                        liveRegion = LiveRegionMode.Polite
                    }
                },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val style = TextStyle(fontFamily = com.notdxbi.dxbi.tv.phone.ui.VeraUi, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, fontFeatureSettings = "tnum", color = Dx.Text)
            AnimatedContent(
                targetState = count,
                transitionSpec = {
                    val up = targetState > initialState
                    val lift = with(density) { VeraSpace.sm.roundToPx() }
                    if (calm) fadeIn(tween(VeraMotion.Dur.Calm)) togetherWith fadeOut(tween(VeraMotion.Dur.Calm))
                    else (fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) + slideInVertically(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) { if (up) lift else -lift }) togetherWith
                        (fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)) + slideOutVertically(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)) { if (up) -lift else lift })
                },
                contentKey = { if (it == 0) "none" else "some:$it" },
                label = "select bar count",
            ) { n ->
                Text(if (n == 0) "Select titles" else "$n selected", style = style, maxLines = 1)
            }
        }
        // Confirm, on the circle
        if (hasCircle) {
            val lit by animateFloatAsState(
                if (count > 0) 1f else 0f,
                if (calm) tween(VeraMotion.Dur.Calm) else tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut),
                label = "select bar confirm",
            )
            val stroke = with(density) { CHECK_STROKE.toPx() }
            val words = if (count == 1) "Add 1 title to a category" else if (count > 1) "Add $count titles to a category" else "Add to a category"
            Box(
                Modifier.offset { IntOffset(circleLeft.roundToInt(), 0) }.size(size)
                    .graphicsLayer { alpha = look.confirm; scaleX = look.confirmScale; scaleY = look.confirmScale }
                    .veraPress(0.96f, enabled = on && count > 0)
                    .clickable(enabled = on && count > 0, role = Role.Button, interactionSource = remember { MutableInteractionSource() }, indication = null) {
                        VeraHaptics.confirm(view)
                        VeraSelectBar.confirmNow()
                    }
                    .clearAndSetSemantics {
                        if (on) {
                            role = Role.Button
                            contentDescription = words
                            if (count > 0) onClick(words) { VeraSelectBar.confirmNow(); true } else disabled()
                        }
                    },
                contentAlignment = Alignment.Center,
            ) {
                Canvas(Modifier.fillMaxSize()) {
                    if (lit > 0f) drawCircle(VeraTokens.Ivory.copy(alpha = lit), this.size.minDimension / 2f, center)
                    // the check: a 24-unit tick drawn in a 26 dp box in the middle, trimmed from its left end
                    val box = CHECK.toPx()
                    val o = Offset(center.x - box / 2f, center.y - box / 2f)
                    val u = box / 24f
                    val path = Path().apply {
                        moveTo(o.x + 4.5f * u, o.y + 12.5f * u)
                        lineTo(o.x + 9.5f * u, o.y + 17.5f * u)
                        lineTo(o.x + 19.5f * u, o.y + 7f * u)
                    }
                    val drawn = if (look.check >= 1f) path else Path().also { out ->
                        val m = PathMeasure()
                        m.setPath(path, false)
                        m.getSegment(0f, m.length * look.check, out, true)
                    }
                    val ink = lerp(VeraTokens.Ivory.copy(alpha = LIBRARY_OFF_ALPHA), VeraTokens.OnLight, lit)
                    if (look.check > 0f) drawPath(drawn, ink, style = Stroke(stroke, cap = StrokeCap.Round, join = StrokeJoin.Round))
                }
            }
        }
    }
}

/** ✕'s middle, in from the pill's left end, and where the count starts (R2b: x 49 and 78 on a pill at x 20) */
private val X_MIDDLE = 29.dp
private val X_ICON = 24.dp
private val WORDS_LEFT = 58.dp
/** Confirm's check: 26 dp, a 2.4 dp line */
private val CHECK = 26.dp
private val CHECK_STROKE = 2.4.dp
/** A control that does nothing now: 45%, as a disabled Settings button */
private const val LIBRARY_OFF_ALPHA = .45f
