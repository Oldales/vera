package com.notdxbi.dxbi.tv.tvui.focus

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.focused
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex

val LocalTvHost = staticCompositionLocalOf<TvHost> { error("No TvHost") }
internal val LocalTvArea = staticCompositionLocalOf<TvArea> { error("A control outside a TvPlace") }
private val LocalTvPack = staticCompositionLocalOf<TvPack> { error("A control outside a TvCluster") }

/** Inside a list that goes to the ring by itself ([TvColumn], [TvRow]) */
internal val LocalTvLed = staticCompositionLocalOf { false }

/** A control as it's drawn: the ring is on it ([on]), OK is down on it ([down]). */
class TvTouch(val on: State<Boolean>, val down: State<Boolean>)

/**
 * What the remote can reach while [key] (a page, a layer, the top bar) is in front. [start]: where the ring begins.
 * [typed]: a real keyboard's letters. [back]: what Back undoes here before it leaves. [steer]: handles a direction key
 * itself (e.g. moving a lifted row) when returning true.
 */
@Composable
fun TvPlace(key: Any, start: String?, typed: ((TvTyped) -> Unit)? = null, back: TvBack? = null, steer: ((TvDir) -> Boolean)? = null, content: @Composable () -> Unit) {
    val host = LocalTvHost.current
    val area = remember(key) { TvArea(key) }
    SideEffect {
        area.start = start
        area.typed = typed
        area.back = back
        area.steer = steer
    }
    CompositionLocalProvider(LocalTvArea provides area, content = content)
    // (after the content: its controls are all there by the time the ring looks for one)
    DisposableEffect(area) {
        host.enter(area)
        onDispose { host.leave(area) }
    }
}

/**
 * Controls that belong together ([TvGroup] has what each word means). [names]: all of them, for one that draws only
 * those near the screen.
 */
@Composable
fun TvCluster(
    id: String,
    axis: TvAxis,
    remembers: Boolean = false,
    nav: Boolean = false,
    pane: String? = null,
    left: String? = null,
    right: String? = null,
    up: String? = null,
    down: String? = null,
    names: List<TvItem> = emptyList(),
    content: @Composable () -> Unit,
) {
    val host = LocalTvHost.current
    val area = LocalTvArea.current
    val rules = TvGroup(id, axis, names, remembers, nav, pane, left, right, up, down)
    val pack = remember(area, id) { TvPack(rules) }
    SideEffect {
        val other = pack.rules.items !== names && pack.rules.items != names
        pack.rules = rules
        if (other) host.changed()
    }
    DisposableEffect(area, pack) {
        area.packs += pack
        host.changed()
        onDispose {
            area.packs -= pack
            host.changed()
        }
    }
    CompositionLocalProvider(LocalTvPack provides pack, content = content)
}

/**
 * A control the remote can be on. [first]: where its group begins. [label]: its name for a screen reader, when its own
 * words don't say it. [landed]: the ring came to it.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun TvTarget(
    id: String,
    press: () -> Unit,
    modifier: Modifier = Modifier,
    hold: (() -> Unit)? = null,
    selected: Boolean = false,
    first: Boolean = false,
    label: String? = null,
    landed: (() -> Unit)? = null,
    align: Alignment = Alignment.Center,
    content: @Composable BoxScope.(TvTouch) -> Unit,
) {
    val host = LocalTvHost.current
    val area = LocalTvArea.current
    val pack = LocalTvPack.current
    val spot = remember(pack, id) { TvSpot(id) }
    SideEffect {
        spot.press = press
        spot.hold = hold
        spot.landed = landed
        spot.label = label
        spot.selected = selected
        spot.first = first
    }
    DisposableEffect(pack, spot) {
        pack.spots += spot
        host.changed()
        onDispose {
            pack.spots -= spot
            host.changed()
        }
    }
    val touch = remember(host, area, id) {
        TvTouch(derivedStateOf { host.on(area.key, id) }, derivedStateOf { host.pressed(area.key, id) })
    }
    val on by touch.on
    val view = remember { BringIntoViewRequester() }
    val density = LocalDensity.current
    if (on && !LocalTvLed.current) LaunchedEffect(Unit) {
        // (with room for the ring, and the edge of what comes next)
        val room = with(density) { ROOM.toPx() }
        val size = spot.place?.takeIf { it.isAttached }?.size ?: return@LaunchedEffect
        view.bringIntoView(Rect(-room, -room, size.width + room, size.height + room))
    }
    Box(
        modifier
            .zIndex(if (on) 1f else 0f)
            .bringIntoViewRequester(view)
            .onPlaced { spot.place = it }
            .semantics(mergeDescendants = true) {
                testTag = id
                role = Role.Button
                focused = on
                if (selected) this.selected = true
                label?.let { contentDescription = it }
                onClick { host.tap(id, long = false); true }
                if (hold != null) onLongClick { host.tap(id, long = true); true }
            }
            .pointerInput(host, id) { detectTapGestures(onLongPress = { host.tap(id, long = true) }) { host.tap(id, long = false) } },
        contentAlignment = align,
    ) { content(touch) }
}

private val ROOM = 20.dp
