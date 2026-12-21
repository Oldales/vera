package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.animation.core.animate
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** A pulled sheet let go of [out] of the way down (0 open, 1 gone) at [vy] px/s: whether it goes rather than comes back */
internal fun veraSheetLeaves(out: Float, vy: Float, flick: Float): Boolean = when {
    vy >= flick -> true
    vy <= -flick -> false
    else -> out > .4f
}

/**
 * Vera: the player's settings sheet, which a finger can pull down and throw away (the app's other sheets are
 * Material's, which do this themselves; over a playing video Material's own window would bring the system bars back).
 * It can be taken hold of at any moment, its own opening included, and goes on at the finger's speed.
 */
@Stable
internal class VeraPulledSheet(private val scope: CoroutineScope, private val flickPx: Float) {
    /** 0 open, 1 gone: read while drawing */
    var out by mutableFloatStateOf(1f)
        private set
    /** still on screen, though it may be on its way out */
    var here by mutableStateOf(false)
        private set
    var height = 0
    internal var onLeave: () -> Unit = {}
    private var open = false
    private var pulled = false
    private var moving: Job? = null

    internal fun show() {
        open = true
        here = true
        move(0f)
    }

    internal fun hide() {
        // (thrown away: already going, at the finger's speed)
        if (!open) return
        open = false
        pulled = false
        move(1f)
    }

    fun drag(dy: Float): Float {
        if (!open || height == 0) return 0f
        moving?.cancel()
        pulled = true
        val before = out
        out = (out + dy / height).coerceIn(0f, 1f)
        return (out - before) * height
    }

    fun letGo(vy: Float) {
        if (!open || !pulled || height == 0) return
        pulled = false
        if (veraSheetLeaves(out, vy, flickPx)) {
            open = false
            move(1f, vy / height)
            onLeave()
        } else move(0f, vy / height)
    }

    private fun move(to: Float, speed: Float = 0f) {
        moving?.cancel()
        moving = scope.launch {
            animate(out, to, speed, VeraMotion.fluid()) { v, _ -> out = v.coerceIn(0f, 1f) }
            if (to == 1f) here = false
        }
    }

    /** The sheet's list: pulled down past its top it pulls the sheet, and pushed up it puts the sheet back first */
    val list = object : NestedScrollConnection {
        override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset =
            if (source == NestedScrollSource.UserInput && available.y < 0f && out > 0f) Offset(0f, drag(available.y)) else Offset.Zero

        override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset =
            if (source == NestedScrollSource.UserInput && available.y > 0f) Offset(0f, drag(available.y)) else Offset.Zero

        override suspend fun onPreFling(available: Velocity): Velocity {
            // (pushed all the way back: the list's own fling)
            if (out == 0f) pulled = false
            if (!pulled) return Velocity.Zero
            letGo(available.y)
            return available
        }
    }
}

/** [open]: whether the sheet should be up; [onLeave]: a finger threw it away */
@Composable
internal fun rememberVeraPulledSheet(open: Boolean, onLeave: () -> Unit): VeraPulledSheet {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val sheet = remember { VeraPulledSheet(scope, with(density) { 600.dp.toPx() }) }
    val leave by rememberUpdatedState(onLeave)
    LaunchedEffect(sheet) { sheet.onLeave = { leave() } }
    LaunchedEffect(sheet, open) { if (open) sheet.show() else sheet.hide() }
    return sheet
}
