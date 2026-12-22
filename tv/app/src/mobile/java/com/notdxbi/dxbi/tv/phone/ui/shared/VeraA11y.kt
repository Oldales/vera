package com.notdxbi.dxbi.tv.phone.ui.shared

import android.view.accessibility.AccessibilityManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext

/**
 * Whether a screen reader's touch exploration (TalkBack) is on, followed live: turning TalkBack on or off while a
 * screen shows changes it at once (UX audit #1: read once, the billboard kept turning after TalkBack came on).
 */
@Composable
fun rememberTouchExploration(): State<Boolean> {
    val context = LocalContext.current
    val manager = remember(context) { context.getSystemService(AccessibilityManager::class.java) }
    val on = remember(manager) { mutableStateOf(manager?.isTouchExplorationEnabled == true) }
    DisposableEffect(manager) {
        if (manager == null) return@DisposableEffect onDispose {}
        val listener = AccessibilityManager.TouchExplorationStateChangeListener { on.value = it }
        manager.addTouchExplorationStateChangeListener(listener)
        // (it may have changed between the first read and the listener's start)
        on.value = manager.isTouchExplorationEnabled
        onDispose { manager.removeTouchExplorationStateChangeListener(listener) }
    }
    return on
}

/**
 * A control drawn [visual] tall that is touched (and announced) [touch] tall: the parent lays it out at [visual], so the
 * spacing around it stays as designed, while the node itself is at least [touch] and overflows its slot evenly (or only
 * upward with [up], when the slot below is the end of a clipped card). Grown text grows the slot past [visual]. UX audit #10: 48 dp targets without bigger pills.
 */
fun androidx.compose.ui.Modifier.veraTouchTarget(
    visual: androidx.compose.ui.unit.Dp,
    touch: androidx.compose.ui.unit.Dp = androidx.compose.ui.unit.Dp(48f),
    up: Boolean = false,
): androidx.compose.ui.Modifier = this.then(
    androidx.compose.ui.Modifier.layout { measurable, constraints ->
        val touchPx = touch.roundToPx()
        val placeable = measurable.measure(
            constraints.copy(
                minHeight = maxOf(constraints.minHeight, touchPx),
                maxHeight = maxOf(constraints.maxHeight, touchPx),
            ),
        )
        // (grown text grows the slot with it: never less than what the content itself needs)
        val natural = measurable.minIntrinsicHeight(placeable.width)
        val height = maxOf(visual.roundToPx(), natural).coerceIn(constraints.minHeight, constraints.maxHeight)
        val spare = height - placeable.height
        layout(placeable.width, height) { placeable.place(0, if (up) spare else spare / 2) }
    },
)
