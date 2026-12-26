package com.notdxbi.dxbi.tv.phone.ui.shared

import android.content.Context
import android.database.ContentObserver
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.progressSemantics
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEvent
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.node.CompositionLocalConsumerModifierNode
import androidx.compose.ui.node.LayoutModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.PointerInputModifierNode
import androidx.compose.ui.node.currentValueOf
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Vera: shared motion constants across Android phone surfaces so springs,
 * fades, reduced-motion checks, haptics, press feedback, and viewer-scoped
 * async scopes follow one consistent feel.
 */
object VeraMotion {
    /**
     * The five durations phone transitions use (DESIGN.md §7), plus the reduced-motion
     * cross-fade. Under [VeraCalm] callers keep their own path: snap (0) or [Calm].
     * Endless loops (shimmer, spinners, breathing) keep their own periods.
     */
    object Dur {
        /** Touch-down dips and the quickest fades. */
        const val Press = 100
        /** Anything leaving the screen: always faster than it came in. */
        const val Exit = 150
        /** Toggles, chips, tabs, small reveals and fades. */
        const val Ui = 200
        /** Sheets, page steps, Search's header and grid moves (search-grid v2 mockup: 320 ms). */
        const val Move = 320
        /** Slow ambient washes and big settles. */
        const val Slow = 480
        /** Reduced motion: a plain opacity cross-fade. */
        const val Calm = 120
        /** A tap that ended before the press dip showed: just the rest of the dip, half a [Press]. */
        const val Catch = Press / 2
        /** Home's billboard tint following the shown title: an ambient wash, slower than [Slow]. */
        const val Tint = 700
        /** A mood title sliding off as it goes to Browse (main quest phase 2). */
        const val SlideOff = 180
        /** Browse fading in after a mood title slid off. */
        const val Arrive = 260
        /** A mood title's first-open nudge, there and back. */
        const val Nudge = 240
        /** Detail's rating logos replacing their placeholder tiles, all in one crossfade (main quest phase 3, D9). */
        const val Reveal = 120
        /** The longest Detail waits for every rating source before showing what has answered (D9). */
        const val RatingsWait = com.notdxbi.dxbi.tv.phone.ui.detail.RatingsReveal.WAIT_MS.toInt()
        /** After Detail's Try again (#24): a failure still standing this long counts as the new answer, should the
         *  sources fail again too quickly for the page to see them asking. */
        const val RefetchSettle = 800
    }

    /** DESIGN.md §7 canonical ease-out curve for entrances, sheets, and focus reveals. */
    val EaseOut = CubicBezierEasing(0.16f, 1f, 0.3f, 1f)
    /** Material 3's standard curve: things moving between two places on screen */
    val Standard = CubicBezierEasing(.2f, 0f, 0f, 1f)
    /** Material 3's emphasized decelerate: things arriving */
    val Decelerate = CubicBezierEasing(.05f, .7f, .1f, 1f)
    /** Material 3's emphasized accelerate: things leaving */
    val Accelerate = CubicBezierEasing(.3f, 0f, .8f, .15f)

    /** Critically damped press springs (zeta = 1.0: zero bounce on UI chrome per DESIGN.md §7). */
    val pressSpring = spring<Float>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 820f)
    val buttonDown = tween<Float>(VeraMotion.Dur.Press, easing = EaseOut)
    val buttonReturn = spring<Float>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 780f)
    /** Critically damped UI chrome springs (zeta = 1.0: zero bounce across tabs, pills, sheets, switches per DESIGN.md §7). */
    val dropletSpring = spring<Float>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 480f)
    val dropletDpSpring = spring<Dp>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 480f)
    val dropletIntOffsetSpring = spring<IntOffset>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 480f)
    /** Non-bouncy fluid color spring for tabs, pills, switches, and badges */
    val liquidColorSpec: FiniteAnimationSpec<Color> = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 460f)
    /** Smooth filmic color-grade morph for ambient detail backdrop washes */
    val cinemaGradeSpec: FiniteAnimationSpec<Color> = tween(VeraMotion.Dur.Slow, easing = EaseOut)
    /** Calmer ease-in-out ambient tint crossfade on Home's billboard ([Dur.Tint]) */
    val billboardTintSpec: FiniteAnimationSpec<Color> = tween(Dur.Tint, easing = CubicBezierEasing(0.42f, 0f, 0.58f, 1f))

    val sheetSpring = spring<Float>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 440f)
    val navSpring = spring<Float>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 520f)
    val softSpring = spring<Float>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 360f)

    val billboardFade: FiniteAnimationSpec<Float> = tween(VeraMotion.Dur.Move, easing = EaseOut)
    val barTintSpec: FiniteAnimationSpec<Color> = tween(VeraMotion.Dur.Ui, easing = Standard)

    fun <T> fluid(): FiniteAnimationSpec<T> =
        spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 420f)
}

/**
 * Minimal Projection Darkroom optical loading arc replacing generic Material spinners on cinema surfaces.
 * Zero-recomposition draw-phase animation, inset half-stroke so edges never clip, full TalkBack
 * indeterminate progress semantics, and a calm opacity pulse (zero spin) under VeraCalm.
 */
@Composable
fun VeraCinemaArc(
    modifier: Modifier = Modifier,
    size: Dp = 26.dp,
    strokeWidth: Dp = 2.dp,
    color: Color = VeraTokens.BrandAmber,
    trackColor: Color = VeraTokens.FillStrong,
) {
    val calm = VeraCalm.current()
    val transition = rememberInfiniteTransition(label = "veraCinemaArc")
    val angleState = if (!calm) {
        transition.animateFloat(
            initialValue = 0f,
            targetValue = 360f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 920, easing = LinearEasing),
                repeatMode = RepeatMode.Restart,
            ),
            label = "veraCinemaArcAngle",
        )
    } else null
    val calmAlphaState = if (calm) {
        transition.animateFloat(
            initialValue = 0.42f,
            targetValue = 0.88f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 1100, easing = VeraMotion.Standard),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "veraCinemaArcCalmPulse",
        )
    } else null

    Spacer(
        modifier
            .size(size)
            .progressSemantics()
            .drawWithCache {
                val strokePx = strokeWidth.toPx()
                val inset = strokePx / 2f
                val arcTopLeft = Offset(inset, inset)
                val arcSize = Size((this.size.width - strokePx).coerceAtLeast(0f), (this.size.height - strokePx).coerceAtLeast(0f))
                val stroke = Stroke(width = strokePx, cap = StrokeCap.Round)
                onDrawBehind {
                    val alpha = calmAlphaState?.value ?: 1f
                    drawArc(
                        color = trackColor,
                        startAngle = 0f,
                        sweepAngle = 360f,
                        useCenter = false,
                        topLeft = arcTopLeft,
                        size = arcSize,
                        style = stroke,
                    )
                    drawArc(
                        color = color.copy(alpha = color.alpha * alpha),
                        startAngle = angleState?.value ?: -90f,
                        sweepAngle = if (calm) 115f else 96f,
                        useCenter = false,
                        topLeft = arcTopLeft,
                        size = arcSize,
                        style = stroke,
                    )
                }
            },
    )
}

/** A screen or page one step deeper ([forward]) arriving, or the one before it coming back: the app's pushed screens,
 * Settings' sections and the player's sheet all step the same way. It overlaps [veraStepOut], so there's no dark dip. */
internal fun veraStepIn(forward: Boolean): EnterTransition =
    slideInHorizontally(tween(VeraMotion.Dur.Move, easing = VeraMotion.Decelerate)) { if (forward) it / 7 else -it / 7 } +
        fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.Decelerate))

/** The screen or page stepped away from: a shorter glide the other way while it fades */
internal fun veraStepOut(forward: Boolean): ExitTransition =
    slideOutHorizontally(tween(VeraMotion.Dur.Ui, easing = VeraMotion.Standard)) { if (forward) -it / 10 else it / 10 } +
        fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate))

/**
 * Live reduced-motion detector backed by Android's ANIMATOR_DURATION_SCALE setting
 * with a ContentObserver, so toggling animations off/on in Accessibility or Developer
 * Options updates running screens immediately.
 */
object VeraCalm {
    private val state = mutableStateOf<Boolean?>(null)
    @Volatile private var registered = false

    private fun read(context: Context): Boolean = runCatching {
        Settings.Global.getFloat(
            context.contentResolver,
            Settings.Global.ANIMATOR_DURATION_SCALE,
            1f,
        ) == 0f
    }.getOrDefault(false)

    private fun ensure(context: Context) {
        val app = context.applicationContext ?: context
        if (state.value == null) state.value = read(app)
        if (!registered) {
            synchronized(this) {
                if (!registered) {
                    registered = true
                    runCatching {
                        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
                            override fun onChange(selfChange: Boolean) {
                                state.value = read(app)
                            }
                        }
                        app.contentResolver.registerContentObserver(
                            Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),
                            false,
                            observer,
                        )
                    }
                    state.value = read(app)
                }
            }
        }
    }

    fun isOn(context: Context): Boolean {
        ensure(context)
        return state.value == true
    }

    @Composable
    fun current(): Boolean {
        ensure(LocalContext.current)
        return state.value == true
    }
}

/**
 * A list row that fades in when added, slides to its new place when the list changes and fades out when
 * removed (Downloads, Addons; Library's grid has the grid's own below): the same timing everywhere, still under
 * reduced motion
 */
@Composable
fun androidx.compose.foundation.lazy.LazyItemScope.veraItem(): Modifier =
    if (VeraCalm.current()) Modifier
    else Modifier.animateItem(
        fadeInSpec = tween(VeraMotion.Dur.Exit, easing = VeraMotion.Decelerate),
        placementSpec = VeraMotion.dropletIntOffsetSpring,
        fadeOutSpec = tween(VeraMotion.Dur.Press, easing = VeraMotion.Accelerate),
    )

/** [veraItem] for a grid's cells (Library's wall) */
@Composable
fun androidx.compose.foundation.lazy.grid.LazyGridItemScope.veraItem(): Modifier =
    if (VeraCalm.current()) Modifier
    else Modifier.animateItem(
        fadeInSpec = tween(VeraMotion.Dur.Exit, easing = VeraMotion.Decelerate),
        placementSpec = VeraMotion.dropletIntOffsetSpring,
        fadeOutSpec = tween(VeraMotion.Dur.Press, easing = VeraMotion.Accelerate),
    )

/** Unified tactile feedback helpers using Android platform constants. */
object VeraHaptics {
    fun tick(view: View) {
        view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
    }

    fun press(view: View) {
        val code = if (Build.VERSION.SDK_INT >= 27) HapticFeedbackConstants.KEYBOARD_PRESS else HapticFeedbackConstants.VIRTUAL_KEY
        view.performHapticFeedback(code)
    }

    fun confirm(view: View) {
        val code = if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.CONTEXT_CLICK
        view.performHapticFeedback(code)
    }

    fun hold(view: View) {
        view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    }

    fun segment(view: View) {
        val code = if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.SEGMENT_TICK else HapticFeedbackConstants.CONTEXT_CLICK
        view.performHapticFeedback(code)
    }

    fun threshold(view: View, active: Boolean = true) {
        val code = if (Build.VERSION.SDK_INT >= 34) {
            if (active) HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE else HapticFeedbackConstants.GESTURE_THRESHOLD_DEACTIVATE
        } else {
            if (active) HapticFeedbackConstants.CONTEXT_CLICK else HapticFeedbackConstants.CLOCK_TICK
        }
        view.performHapticFeedback(code)
    }
}

/**
 * Returns a [CoroutineScope] bound to both the composition and the active [viewerId],
 * cancelling stale profile work automatically the moment the viewer switches.
 */
@Composable
fun rememberViewerScope(viewerId: String?): CoroutineScope {
    val parent = rememberCoroutineScope()
    val scoped = remember(viewerId, parent) {
        CoroutineScope(parent.coroutineContext + SupervisorJob(parent.coroutineContext[Job]))
    }
    DisposableEffect(scoped) {
        onDispose { scoped.cancel() }
    }
    return scoped
}

/**
 * Scroll-safe press scale feedback rendered strictly in the graphics layer phase.
 * Place before .clip / .background on interactive cards so the whole surface scales
 * on press without causing recomposition or interfering with clicks and list scrolls.
 */
fun Modifier.veraPress(scale: Float = 0.96f, enabled: Boolean = true): Modifier =
    this.then(VeraPressElement(scale, enabled))

private data class VeraPressElement(
    val pressedScale: Float,
    val enabled: Boolean,
) : ModifierNodeElement<VeraPressNode>() {
    override fun create() = VeraPressNode(pressedScale, enabled)

    override fun update(node: VeraPressNode) {
        node.updateConfig(pressedScale, enabled)
    }

    override fun InspectorInfo.inspectableProperties() {
        name = "veraPress"
        properties["pressedScale"] = pressedScale
        properties["enabled"] = enabled
    }
}

private class VeraPressNode(
    private var pressedScale: Float,
    private var enabled: Boolean,
) : Modifier.Node(), LayoutModifierNode, PointerInputModifierNode, CompositionLocalConsumerModifierNode {
    private var anim = Animatable(1f)
    private var activePointerId: PointerId? = null
    private var downPos = Offset.Zero
    private var pressJob: Job? = null
    private var animJob: Job? = null

    fun updateConfig(scale: Float, isEnabled: Boolean) {
        pressedScale = scale
        enabled = isEnabled
        if (!enabled || scale == 1f) releaseToRest()
    }

    private fun releaseToRest(tap: Boolean = false) {
        pressJob?.cancel()
        pressJob = null
        activePointerId = null
        if (!isAttached) return
        animJob?.cancel()
        val calm = VeraCalm.isOn(currentValueOf(LocalContext))
        // A quick tap can finish before the scroll guard or even the first frame.
        // Complete just the missing part of the dip. Never delay the click itself.
        val minimumDip = 1f - (1f - pressedScale) * .72f
        val catchUp = tap && enabled && !calm && anim.value > minimumDip
        if (!catchUp && anim.value == 1f) return
        animJob = coroutineScope.launch {
            if (catchUp) anim.animateTo(minimumDip, tween(VeraMotion.Dur.Catch, easing = VeraMotion.Decelerate))
            if (calm) anim.snapTo(1f)
            else anim.animateTo(1f, if (tap) VeraMotion.buttonReturn else VeraMotion.pressSpring)
        }
    }

    override fun MeasureScope.measure(measurable: Measurable, constraints: Constraints): MeasureResult {
        val placeable = measurable.measure(constraints)
        return layout(placeable.width, placeable.height) {
            placeable.placeWithLayer(0, 0) {
                val s = anim.value
                scaleX = s
                scaleY = s
            }
        }
    }

    override fun onPointerEvent(pointerEvent: PointerEvent, pass: PointerEventPass, bounds: IntSize) {
        if (pass != PointerEventPass.Initial) return
        if (!enabled || pressedScale == 1f) {
            if (activePointerId != null) releaseToRest()
            return
        }
        val changes = pointerEvent.changes
        when (pointerEvent.type) {
            PointerEventType.Press -> {
                if (activePointerId != null) {
                    releaseToRest()
                    return
                }
                val first = changes.firstOrNull { it.pressed } ?: return
                if (VeraCalm.isOn(currentValueOf(LocalContext))) return
                activePointerId = first.id
                downPos = first.position
                pressJob?.cancel()
                pressJob = coroutineScope.launch {
                    delay(28L)
                    if (activePointerId == first.id && isAttached) {
                        animJob?.cancel()
                        animJob = coroutineScope.launch {
                            anim.animateTo(pressedScale, VeraMotion.buttonDown)
                        }
                    }
                }
            }
            PointerEventType.Move -> {
                val id = activePointerId ?: return
                val change = changes.firstOrNull { it.id == id }
                if (change == null || !change.pressed || change.isConsumed) {
                    releaseToRest()
                    return
                }
                val slop = currentValueOf(LocalViewConfiguration).touchSlop
                if ((change.position - downPos).getDistance() > slop) {
                    releaseToRest()
                }
            }
            PointerEventType.Release, PointerEventType.Exit -> {
                val id = activePointerId ?: return
                val stillDown = changes.any { it.id == id && it.pressed }
                if (!stillDown || pointerEvent.type == PointerEventType.Exit) {
                    val up = changes.firstOrNull { it.id == id }
                    releaseToRest(tap = pointerEvent.type == PointerEventType.Release && up != null &&
                        !up.isConsumed && (up.position - downPos).getDistance() <= currentValueOf(LocalViewConfiguration).touchSlop)
                }
            }
        }
    }

    override fun onCancelPointerInput() {
        releaseToRest()
    }

    override fun onDetach() {
        pressJob?.cancel()
        animJob?.cancel()
        activePointerId = null
        anim = Animatable(1f)
    }
}
