package com.notdxbi.dxbi.tv.phone.ui.shared

import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableFloatState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.changedToDown
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChangeIgnoreConsumed
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs
import com.notdxbi.dxbi.tv.phone.ui.home.veraCardStep

/** Where the card coming in starts, [step] on: [back], where it had got to if still on its way out, unless that's the wrong side */
internal fun veraCardStart(back: Float?, step: Int, width: Int): Float =
    if (back != null && back * step > 0f) back else step * width / 7f

/**
 * The finger's sideways speed as it lets go: the let go is a sample too, so a finger that stopped before lifting
 * (no moves come while it's still) has no speed left, rather than the speed of its last move before the stop.
 */
internal fun veraLetGoSpeed(speed: VelocityTracker, upMillis: Long, up: Offset): Float {
    speed.addPosition(upMillis, up)
    return speed.calculateVelocity().x
}

/**
 * Vera: the sideways swipe of Home's billboard and Search's Spotlight, one for both. The card on screen follows the
 * finger, stretching like a drop. Let go past the line (or thrown) it carries on the way it was going and the next
 * one comes in behind it; let go before it, it springs back.
 */
@Stable
internal class VeraCardSwipe(private val scope: CoroutineScope, val swipePx: Float, val flickPx: Float) {
    /** where the card on screen is, off its place */
    private val x = mutableFloatStateOf(0f)
    /** the cards on their way out, each where it has got to */
    private val leaving = mutableStateMapOf<Any, MutableFloatState>()
    private var settling: Job? = null
    private var grabbedAt = 0f
    var width = 0

    fun xOf(card: Any): Float = leaving[card]?.floatValue ?: x.floatValue

    /** A finger took the card: from wherever it is, still moving or not */
    fun grab() {
        settling?.cancel()
        grabbedAt = x.floatValue
    }

    fun drag(dx: Float) { x.floatValue = grabbedAt + rubber(dx) }

    /** Back to its place, with the finger's speed */
    fun settle(velocity: Float = 0f) = run(VeraMotion.dropletSpring, velocity)

    /** The card changes from [from] to [to], [step] on (1 or -1). Called with the change itself, so both show in the same frame. */
    fun go(from: Any, to: Any, step: Int, velocity: Float, calm: Boolean) {
        settling?.cancel()
        if (calm || width == 0) {
            x.floatValue = 0f
            return
        }
        // (only the one left)
        if (from == to) {
            settle(velocity.coerceIn(-width * 2f, width * 2f))
            return
        }
        val speed = velocity.coerceIn(-width * 4f, width * 4f)
        val start = x.floatValue
        // (one still on its way out that is wanted again turns round where it is)
        val back = leaving.remove(to)
        val out = mutableFloatStateOf(start)
        leaving[from] = out
        scope.launch {
            animate(start, start - step * width / 8f, speed, VeraMotion.softSpring) { v, _ -> out.floatValue = v }
            // (faded out by then)
            delay(200)
            if (leaving[from] === out) leaving.remove(from)
        }
        x.floatValue = veraCardStart(back?.floatValue, step, width)
        run(VeraMotion.navSpring, speed)
    }

    private fun run(spec: AnimationSpec<Float>, velocity: Float) {
        settling?.cancel()
        if (x.floatValue == 0f && velocity == 0f) return
        settling = scope.launch { animate(x.floatValue, 0f, velocity, spec) { v, _ -> x.floatValue = v } }
    }

    private fun rubber(raw: Float): Float {
        val a = abs(raw)
        val sign = if (raw < 0f) -1f else 1f
        return sign * (1f - 1f / (1f + a / (swipePx * 2.2f))) * swipePx * 1.15f
    }

    companion object {
        /**
         * The change itself. The cards move and fade in [veraSwipedCard]'s one layer: a fade here would be a still layer
         * around the moving card and cut it square at its slot's edge (so would SizeTransform's clip).
         */
        fun change(): ContentTransform = ContentTransform(
            EnterTransition.None,
            ExitTransition.None,
            sizeTransform = SizeTransform(clip = false),
        )
    }
}

@Composable
internal fun rememberVeraCardSwipe(): VeraCardSwipe {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    return remember(density) {
        with(density) { VeraCardSwipe(scope, swipePx = 48.dp.toPx(), flickPx = 600.dp.toPx()) }
    }
}

/** One of the cards (an AnimatedContent slot): where the swipe has it, and the cross-fade as it comes or goes */
@Composable
internal fun Modifier.veraSwipedCard(swipe: VeraCardSwipe, card: Any, slot: AnimatedVisibilityScope, calm: Boolean): Modifier {
    val shown = slot.transition.animateFloat(
        transitionSpec = {
            when {
                calm -> snap()
                targetState == EnterExitState.Visible -> VeraMotion.billboardFade
                else -> tween(VeraMotion.Dur.Ui, easing = VeraMotion.Standard)
            }
        },
        label = "swiped card",
    ) { if (it == EnterExitState.Visible) 1f else 0f }
    // (while the cards change both are on screen, one over the other: neither takes a tap until the new one has
    // settled, so a tap meant for one can't land on the other's button, Play under More Info)
    val settled = { slot.transition.currentState == EnterExitState.Visible && slot.transition.targetState == EnterExitState.Visible }
    return pointerInput(slot) {
        awaitPointerEventScope {
            while (true) {
                val ev = awaitPointerEvent(PointerEventPass.Initial)
                if (!settled()) ev.changes.forEach { if (it.changedToDown()) it.consume() }
            }
        }
    }.graphicsLayer {
        val dx = swipe.xOf(card)
        alpha = shown.value
        translationX = dx
        val s = 1f - 0.024f * (abs(dx) / (swipe.swipePx * 1.2f)).coerceIn(0f, 1f)
        scaleX = s
        scaleY = s
    }
}

/**
 * The finger's side of it, on the cards' own place. [onHeld]: a drag, or a hold from 180 ms, pauses the cards' turning;
 * [onHoldEnd]: a hold long enough to be one ended (its tap is eaten); [onStep]: swiped to the next (1) or the one
 * before (-1), with the finger's speed.
 */
@Composable
internal fun Modifier.veraCardSwipe(
    swipe: VeraCardSwipe,
    enabled: Boolean,
    calm: Boolean,
    onHeld: (Boolean) -> Unit,
    onHoldEnd: () -> Unit,
    onStep: (step: Int, velocity: Float) -> Unit,
): Modifier {
    val view = LocalView.current
    val touchSlop = LocalViewConfiguration.current.touchSlop
    val enabledNow by rememberUpdatedState(enabled)
    val calmNow by rememberUpdatedState(calm)
    val heldNow by rememberUpdatedState(onHeld)
    val holdEndNow by rememberUpdatedState(onHoldEnd)
    val stepNow by rememberUpdatedState(onStep)
    return this.onSizeChanged { swipe.width = it.width }.pointerInput(swipe) {
        try {
            coroutineScope {
                awaitPointerEventScope {
                    while (true) {
                        val firstEv = awaitPointerEvent(PointerEventPass.Initial)
                        if (firstEv.type != PointerEventType.Press || !enabledNow) continue
                        val down = firstEv.changes.firstOrNull { it.pressed && !it.previousPressed } ?: continue
                        val downPos = down.position
                        val speed = VelocityTracker()
                        speed.addPosition(down.uptimeMillis, down.position)
                        var totalDx = 0f
                        // (how far the finger went: its place in the card hardly changes once the list scrolls with it)
                        var dy = 0f
                        var draggingH = false
                        var crossed = false
                        var cancelled = false
                        var pausedForHold = false
                        var holdAt = 0L
                        val holdJob = launch {
                            delay(180L)
                            pausedForHold = true
                            holdAt = SystemClock.uptimeMillis()
                            heldNow(true)
                        }
                        fun moved() {
                            if (!calmNow) swipe.drag(totalDx)
                            val nowCrossed = abs(totalDx) >= swipe.swipePx
                            if (nowCrossed != crossed) {
                                crossed = nowCrossed
                                VeraHaptics.threshold(view, nowCrossed)
                            }
                        }
                        while (true) {
                            val ev = awaitPointerEvent(PointerEventPass.Initial)
                            val c = ev.changes.firstOrNull { it.id == down.id }
                            if (c == null || !c.pressed) {
                                holdJob.cancel()
                                if (draggingH) {
                                    // (an up already consumed is Android taking the touch away, not a let go)
                                    val taken = c == null || c.isConsumed
                                    c?.consume()
                                    val v = if (taken) 0f else veraLetGoSpeed(speed, c!!.uptimeMillis, c.position)
                                    val step = if (taken || !enabledNow) 0 else veraCardStep(totalDx, v, swipe.swipePx, swipe.flickPx)
                                    if (step != 0) {
                                        VeraHaptics.segment(view)
                                        stepNow(step, v)
                                    } else if (!calmNow) swipe.settle(v.coerceIn(-swipe.width * 2f, swipe.width * 2f))
                                } else if (!cancelled && pausedForHold && SystemClock.uptimeMillis() - holdAt >= 170L) {
                                    c?.consume()
                                    holdEndNow()
                                }
                                heldNow(false)
                                break
                            }
                            speed.addPosition(c.uptimeMillis, c.position)
                            if (draggingH) {
                                totalDx = c.position.x - downPos.x
                                moved()
                                c.consume()
                            } else if (!cancelled) {
                                val dx = c.position.x - downPos.x
                                dy += c.positionChangeIgnoreConsumed().y
                                if (abs(dx) > touchSlop && abs(dx) > abs(dy) * 1.2f) {
                                    draggingH = true
                                    holdJob.cancel()
                                    // (or the timer turns the card under the finger)
                                    heldNow(true)
                                    if (!calmNow) swipe.grab()
                                    totalDx = dx
                                    moved()
                                    c.consume()
                                } else if (abs(dy) >= touchSlop) {
                                    cancelled = true
                                    holdJob.cancel()
                                    heldNow(false)
                                }
                            }
                        }
                    }
                }
            }
        } finally {
            // (the card's place went away mid-touch: its let go never came)
            heldNow(false)
            swipe.settle()
        }
    }
}
