package com.notdxbi.dxbi.tv.phone.ui.search

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animate
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import android.view.View
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.floor

/**
 * The Filter/Sort sheets' heights (main quest phase 2, Round 2 §2): they rest at half the window (in whole 8 dp steps,
 * never under the Sort list) and reach at most 70% of it, so the handle and tabs stay where a thumb gets to. Pure, in
 * px, so `SheetReachTest` checks it.
 *
 * Scrolling up grows the sheet first, then the list scrolls; scrolling down takes the list back to its top, then
 * shrinks the sheet ([preScroll]). Let go, it goes to [settle]'s stop: a flick goes on to the next stop, otherwise the
 * nearer one; under rest by more than the close drop, it closes.
 */
internal object SheetReach {
    const val REST_FRACTION = .5f
    const val MAX_FRACTION = .7f

    enum class Stop { Rest, Max, Close }

    fun floorTo(v: Float, step: Float) = if (step <= 0f) v else floor(v / step) * step

    /** (rest, max) for a [window] this tall, heights in whole [step]s, rest never under the Sort list's [sort] */
    fun stops(window: Float, step: Float, sort: Float): Pair<Float, Float> {
        val max = floorTo(window * MAX_FRACTION, step)
        val rest = maxOf(floorTo(window * REST_FRACTION, step), sort).coerceAtMost(max)
        return rest to max
    }

    /**
     * The finger moved [dy] (px, down is +) over the sheet's list: (the sheet's new height, the part of [dy] the
     * sheet took). Up: the sheet grows to [max] first. Down: only once the list is at its top ([listAtTop]).
     */
    fun preScroll(h: Float, dy: Float, max: Float, listAtTop: Boolean): Pair<Float, Float> = when {
        dy < 0f -> {
            val grow = minOf(-dy, (max - h).coerceAtLeast(0f))
            (h + grow) to (0f - grow)
        }
        dy > 0f && listAtTop -> {
            val shrink = minOf(dy, h)
            (h - shrink) to shrink
        }
        else -> h to 0f
    }

    /** The finger moved the handle by [dy]: the sheet follows it 1:1, never past [max] */
    fun drag(h: Float, dy: Float, max: Float) = (h - dy).coerceIn(0f, max)

    /** Where a sheet let go at [h] with [v] (px/s, down is +) goes */
    fun settle(h: Float, v: Float, rest: Float, max: Float, closeDrop: Float, fling: Float): Stop = when {
        h < rest - closeDrop -> Stop.Close
        v > fling -> if (h > rest) Stop.Rest else Stop.Close
        v < -fling -> Stop.Max
        h <= rest -> Stop.Rest
        else -> if (h - rest < max - h) Stop.Rest else Stop.Max
    }

    /** Height after a window resize or rotation: keeps the active stop inside the new [rest]..[max] bounds. */
    fun resize(stop: Stop, rest: Float, max: Float): Float = when (stop) {
        Stop.Max -> max
        Stop.Rest, Stop.Close -> rest
    }.coerceIn(rest, max)
}

/** What a Filter/Sort sheet's content gets: its list's scroll (one for every page) and the drag for its tabs or header */
internal class SearchReachScope(val scroll: ScrollState, val drag: Modifier)

/**
 * A Filter/Sort sheet ([SheetReach]): Material's modal sheet with its own handle and height. [sortHeight]: the Sort list's
 * height, the least it rests at. [onBack]: system Back (Genres closes first). The content fills the height: its list
 * scrolls with [SearchReachScope.scroll]; its tabs (or Genres' header) take [SearchReachScope.drag], as the handle does.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SearchReachSheet(
    sortHeight: Dp,
    onDismiss: () -> Unit,
    onBack: () -> Unit,
    content: @Composable ColumnScope.(SearchReachScope) -> Unit,
) {
    val density = LocalDensity.current
    val config = LocalConfiguration.current
    val rootView = LocalView.current.rootView
    // (the window's height, read outside the sheet's own window and updated on rotation or split-screen resize)
    val fallbackPx = with(density) { config.screenHeightDp.dp.toPx() }
    var windowPx by remember(rootView) { mutableFloatStateOf(rootView.height.toFloat().takeIf { it > 0f } ?: fallbackPx) }
    DisposableEffect(rootView) {
        val update = {
            val hNow = rootView.height.toFloat()
            if (hNow > 0f && hNow != windowPx) windowPx = hNow
        }
        update()
        val listener = View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> update() }
        rootView.addOnLayoutChangeListener(listener)
        onDispose { rootView.removeOnLayoutChangeListener(listener) }
    }
    val calm = VeraCalm.current()
    val (rest, max) = with(density) { SheetReach.stops(windowPx, VeraSize.sheetStep.toPx(), sortHeight.toPx()) }
    val closeDrop = with(density) { VeraSize.sheetCloseDrop.toPx() }
    val fling = with(density) { VeraSize.sheetFlingPerSecond.toPx() }
    // (a double tap on the tab bar's Library, out of habit, opens the sheet on the first tap: its second lands on the
    // scrim, so the sheet can't be closed for a double tap's length after it opens)
    val openedAt = remember { android.os.SystemClock.uptimeMillis() }
    val sheetState = rememberModalBottomSheetState(
        skipPartiallyExpanded = true,
        confirmValueChange = {
            it != androidx.compose.material3.SheetValue.Hidden ||
                android.os.SystemClock.uptimeMillis() - openedAt > com.notdxbi.dxbi.tv.phone.VERA_BAR_DOUBLE_MS
        },
    )
    val scope = rememberCoroutineScope()
    val scroll = rememberScrollState()
    val dismiss by rememberUpdatedState(onDismiss)
    // (the sheet's height in px, from the screen's bottom edge, the navigation bar's space included)
    var h by remember { mutableFloatStateOf(rest) }
    var settledStop by remember { mutableStateOf(SheetReach.Stop.Rest) }
    val reach = remember { object { var job: Job? = null; var moved = false } }
    LaunchedEffect(rest, max) {
        reach.job?.cancel()
        h = SheetReach.resize(settledStop, rest, max)
    }

    fun stopAt(v: Float) {
        reach.moved = false
        val target = SheetReach.settle(h, v, rest, max, closeDrop, fling)
        reach.job?.cancel()
        reach.job = scope.launch {
            if (target == SheetReach.Stop.Close) {
                sheetState.hide()
                dismiss()
                return@launch
            }
            settledStop = target
            val to = if (target == SheetReach.Stop.Max) max else rest
            if (calm) h = to
            // (h grows upward: the finger's downward speed is its speed the other way)
            else animate(h, to, -v, VeraMotion.sheetSpring) { value, _ -> h = value }
        }
    }
    val stopNow by rememberUpdatedState<(Float) -> Unit>(@androidx.compose.runtime.DontMemoize { v -> stopAt(v) })
    val connection = remember(rest, max) {
        object : NestedScrollConnection {
            // (Material's sheet is this one's parent and is asked first: at its open stop it takes nothing going up,
            // and what this one takes going down leaves it nothing, so its own drag never moves the sheet here)
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                // (a fling's own scrolling never moves the sheet: only the finger does)
                if (source != NestedScrollSource.UserInput) return Offset.Zero
                reach.job?.cancel()
                val (next, took) = SheetReach.preScroll(h, available.y, max, scroll.value == 0)
                if (took == 0f) return Offset.Zero
                h = next
                reach.moved = true
                return Offset(0f, took)
            }

            override suspend fun onPreFling(available: Velocity): Velocity {
                if (!reach.moved) return Velocity.Zero
                stopNow(available.y)
                return available
            }
        }
    }
    val dragState = rememberDraggableState { dy ->
        reach.job?.cancel()
        h = SheetReach.drag(h, dy, max)
    }
    val drag = Modifier.draggable(dragState, Orientation.Vertical, onDragStopped = { v -> stopNow(v) })

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        // (from Android 13 Material's own Back could come before the one below, and close the sheet from Genres)
        properties = ModalBottomSheetProperties(shouldDismissOnBackPress = false),
        containerColor = Dx.Surface,
        dragHandle = null,
        // (the navigation bar's space is inside the sheet's own height: see the Column)
        contentWindowInsets = { WindowInsets(0) },
    ) {
        BackHandler { onBack() }
        Column(
            Modifier.fillMaxWidth()
                .height(with(density) { h.toDp() })
                .navigationBarsPadding()
                .nestedScroll(connection),
        ) {
            VeraSheetHandle(drag)
            content(SearchReachScope(scroll, drag))
        }
    }
}
