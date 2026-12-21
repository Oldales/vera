package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.TopWhenNew
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraGridHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraGridHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.scopeTabsPin
import com.notdxbi.dxbi.tv.phone.ui.shared.topPadding
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import kotlinx.coroutines.flow.MutableStateFlow
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor

/**
 * Shared Search box focus & Home-to-Search handoff seam (used by SearchScreen, PhoneApp, HomeScreen,
 * VeraLibrary, and Stremio viewer cleanup).
 */
object VeraSearchFocus {
    val focused = MutableStateFlow(false)
    val ask = MutableStateFlow(0)
    val open = MutableStateFlow<JSONObject?>(null)
    var pendingMood: JSONObject? = null
    var named = false

    /** Clears pending Home->Search handoffs and focus state on profile switch. */
    fun clear() {
        open.value = null
        pendingMood = null
        named = false
        focused.value = false
    }

    fun keyOf(viewer: String?, query: String) = "$viewer|$query"

    fun search(stremio: Stremio, query: String) {
        val viewer = stremio.viewer.value?.id ?: return
        stremio.search(query, viewer)
    }

    /** [query]'s results are still on hand for this profile (loaded or loading, some addon answered). */
    fun kept(stremio: Stremio, query: String): Boolean =
        stremio.search.value?.let { (key, rows) ->
            key == keyOf(stremio.viewer.value?.id, query) && rows.isNotEmpty() &&
                rows.any { it.state != Load.Err }
        } == true
}

/**
 * Centralized binding for Search's folding header, shrunk-box focus isolation, IME clearing,
 * and scroll-state restoration when returning to a scrolled Search screen.
 */
@Stable
internal class SearchHeaderBinding(
    val header: VeraGridHeader,
    val gridTopNow: Dp,
    val scopeTabsPinned: Boolean,
    val scopePinTop: Dp,
    val boxFocused: Boolean,
    val onFoldedBoxTap: () -> Unit,
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun rememberSearchHeaderBinding(
    grid: LazyGridState,
    viewerId: String?,
    gridMode: Boolean,
    firstShown: Boolean,
    gridScope: SearchScope?,
    query: String,
    filters: JSONObject?,
    keptRestored: Boolean,
    onOpenedTypeFromFirst: (String) -> Unit,
): SearchHeaderBinding {
    val boxFocused by VeraSearchFocus.focused.collectAsState()
    val header = rememberVeraGridHeader(
        grid = grid,
        key = viewerId,
        keepBox = false,
        enabled = gridMode,
        scoped = gridScope != null,
    )
    val gridTopNow = header.topPadding()
    val (scopeTabsPinned, scopePinTop) = header.scopeTabsPin("scopeTabs", "contextCard")
    val focusManager = LocalFocusManager.current
    val onOpenedTypeNow by rememberUpdatedState(onOpenedTypeFromFirst)
    val filtersNow by rememberUpdatedState(filters)

    // Shrunk-box focus isolation: folding clears hidden text focus so IME/cursor cannot stay trapped in the icon.
    LaunchedEffect(header.folded) {
        if (header.folded && VeraSearchFocus.focused.value) focusManager.clearFocus()
    }

    // Compose trap guard: a BasicTextField inside the shrunk magnifier box takes tap/focus before the outer clickable,
    // so gaining focus while folded unfolds the box cleanly in place.
    LaunchedEffect(boxFocused) {
        if (boxFocused && header.folded) header.unfold()
    }

    // Track whether the grid was entered from the first screen so Reset remembers its opening type.
    val fromFirst = remember(viewerId) { booleanArrayOf(filters == null || searchAtHome(filters)) }
    LaunchedEffect(firstShown) {
        if (firstShown) fromFirst[0] = true
    }

    // Scroll-state restoration: reset to top for fresh filters; preserve scrolled header when returning to a kept grid.
    header.TopWhenNew(gridMode, "$filters", kept = keptRestored)
    LaunchedEffect(gridMode) {
        if (gridMode) {
            if (VeraSearchFocus.focused.value && query.isEmpty()) focusManager.clearFocus()
            // Restore scrolled/folded header immediately so returning to a scrolled grid never overlaps content.
            header.syncToGrid()
            if (fromFirst[0]) {
                filtersNow?.optString("type")?.ifEmpty { null }?.let { onOpenedTypeNow(it) }
                fromFirst[0] = false
            }
        }
    }

    // IME clearing: dismissing the software keyboard releases Search box focus so the next Back press leaves cleanly.
    val imeShown = WindowInsets.isImeVisible
    val imeWas = remember { booleanArrayOf(false) }
    LaunchedEffect(imeShown) {
        if (imeWas[0] && !imeShown && boxFocused) focusManager.clearFocus()
        imeWas[0] = imeShown
    }

    val onFoldedBoxTap: () -> Unit = remember(header) {
        {
            header.unfold()
            VeraSearchFocus.ask.value++
        }
    }

    return SearchHeaderBinding(
        header = header,
        gridTopNow = gridTopNow,
        scopeTabsPinned = scopeTabsPinned,
        scopePinTop = scopePinTop,
        boxFocused = boxFocused,
        onFoldedBoxTap = onFoldedBoxTap,
    )
}

/**
 * Pointer-input tap/long-press helper that keeps `pointerInput(Unit)` stable while always invoking
 * the latest lambdas via [rememberUpdatedState] (prevents stale-capture bugs).
 */
internal fun Modifier.searchPointerTap(
    onTap: () -> Unit,
    onLongPress: (() -> Unit)? = null,
): Modifier = composed {
    val tapNow by rememberUpdatedState(onTap)
    val longPressNow by rememberUpdatedState(onLongPress)
    pointerInput(Unit) {
        detectTapGestures(
            onTap = { tapNow() },
            onLongPress = if (longPressNow != null) { { longPressNow?.invoke() } } else null,
        )
    }
}

/**
 * Words as tabs (`All · Films · Series`): accent underline slides smoothly on pick or tracks
 * [pagerProgress] 1:1 during a HorizontalPager drag.
 */
@Composable
fun VeraTypeTabs(
    tabs: List<Pair<String, String>>,
    selected: String,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
    pagerProgress: Float? = null,
    enabled: Boolean = true,
    // (inside a sideways scroll, as Library's groups when they don't fit: the picked tab is brought into view)
    scroll: androidx.compose.foundation.ScrollState? = null,
) {
    val calm = VeraCalm.current()
    val view = LocalView.current
    val isRtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val places = remember(isRtl) { mutableStateMapOf<String, Pair<Float, Float>>() }
    val at = places[selected]
    if (scroll != null) {
        val density = LocalDensity.current
        LaunchedEffect(selected, at, scroll.viewportSize) {
            val (x, w) = at ?: return@LaunchedEffect
            val room = scroll.viewportSize
            if (room <= 0) return@LaunchedEffect
            val pad = with(density) { VeraSpace.xxl.toPx() }
            val to = when {
                x - pad < scroll.value -> (x - pad).toInt()
                x + w + pad > scroll.value + room -> (x + w + pad - room).toInt()
                else -> return@LaunchedEffect
            }.coerceIn(0, scroll.maxValue)
            if (calm) scroll.scrollTo(to) else scroll.animateScrollTo(to)
        }
    }
    val progress = pagerProgress?.takeIf { tabs.isNotEmpty() }?.coerceIn(0f, (tabs.size - 1).toFloat())
    val seated = remember(isRtl) { booleanArrayOf(false) }
    val slide = !calm && seated[0]
    SideEffect { if (at != null) seated[0] = true }
    val lineSpec = if (slide) VeraMotion.dropletSpring else snap()
    val animX by animateFloatAsState(at?.first ?: 0f, lineSpec, label = "tabX")
    val animW by animateFloatAsState(at?.second ?: 0f, lineSpec, label = "tabW")
    Layout(
        modifier = modifier.height(44.dp),
        content = {
            tabs.forEachIndexed { index, (key, label) ->
                val on = key == selected
                Box(
                    Modifier.fillMaxHeight()
                        .onGloballyPositioned {
                            val w = it.size.width.toFloat()
                            places[key] = VeraTypeTabsLayout.relativeStart(
                                it.positionInParent().x,
                                w,
                                it.parentLayoutCoordinates?.size?.width?.toFloat(),
                                isRtl,
                            ) to w
                        }
                        // (TalkBack's first stop on Search is the box, set by VeraSearchEntry.kt, not by these tabs)
                        .then(if (enabled) Modifier.semantics { role = Role.Tab; this.selected = on } else Modifier.clearAndSetSemantics {})
                        .then(if (enabled) Modifier.veraPress(0.95f).clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {
                            if (!on) VeraHaptics.segment(view)
                            onSelect(key)
                        } else Modifier)
                        .padding(horizontal = VeraSpace.md),
                    contentAlignment = Alignment.Center,
                ) {
                    val animInk by animateColorAsState(if (on) Dx.Text else Dx.Muted, if (calm) snap() else VeraMotion.liquidColorSpec, label = "tab words")
                    val ink = if (progress != null) {
                        val weight = (1f - abs(progress - index)).coerceIn(0f, 1f)
                        lerp(Dx.Muted, Dx.Text, weight)
                    } else animInk
                    Text(label, color = ink, style = MaterialTheme.typography.labelLarge, fontWeight = if (on) FontWeight.Bold else FontWeight.Medium, maxLines = 1)
                }
            }
            Box(Modifier.clip(RoundedCornerShape(topStart = VeraRadius.Micro / 2, topEnd = VeraRadius.Micro / 2)).background(Dx.Accent))
        },
    ) { parts, c ->
        val h = if (c.hasBoundedHeight) c.maxHeight else 44.dp.roundToPx()
        var usedWidth = 0
        val words = parts.dropLast(1).map { m ->
            m.measure(VeraTypeTabsLayout.childConstraints(c, usedWidth, h)).also { usedWidth += it.width }
        }
        val starts = words.runningFold(0) { x, w -> x + w.width }
        fun spot(i: Int) = starts[i].toFloat() to words[i].width.toFloat()
        val line: Pair<Float, Float>? = when {
            words.isEmpty() -> null
            progress != null -> {
                val lo = floor(progress).toInt().coerceIn(0, words.lastIndex)
                val hi = ceil(progress).toInt().coerceIn(0, words.lastIndex)
                val frac = (progress - lo).coerceIn(0f, 1f)
                val (x0, w0) = spot(lo)
                val (x1, w1) = spot(hi)
                (x0 + (x1 - x0) * frac) to (w0 + (w1 - w0) * frac)
            }
            at != null && slide && animW != 0f -> animX to animW
            else -> tabs.indexOfFirst { it.first == selected }.takeIf { it in words.indices }?.let(::spot)
        }
        val pad = 12.dp.toPx()
        val bar = line?.let { (x, w) ->
            val lineH = 3.dp.roundToPx().coerceIn(0, h)
            parts.last().measure(Constraints.fixed((w - 2 * pad).toInt().coerceAtLeast(0), lineH)) to (x + pad).toInt()
        }
        layout(starts.last().coerceIn(c.minWidth, c.maxWidth), h) {
            words.forEachIndexed { i, w -> w.placeRelative(starts[i], 0) }
            bar?.let { (b, x) -> b.placeRelative(x, h - b.height) }
        }
    }
}

/**
 * Child measurement constraints for each tab in [VeraTypeTabs].
 * Preserves [Constraints.Infinity] inside horizontally scrollable parents to avoid `Int.MAX_VALUE` overflow.
 */
internal object VeraTypeTabsLayout {
    fun childConstraints(parent: Constraints, usedWidth: Int, height: Int): Constraints {
        val maxW = if (parent.hasBoundedWidth) {
            (parent.maxWidth - usedWidth).coerceAtLeast(0)
        } else {
            Constraints.Infinity
        }
        return Constraints(maxWidth = maxW, minHeight = height, maxHeight = height)
    }

    /** Converts physical [positionInParentX] into layout-direction-relative start offset matching `placeRelative`. */
    fun relativeStart(positionInParentX: Float, itemWidth: Float, parentWidth: Float?, isRtl: Boolean): Float =
        if (isRtl && parentWidth != null) parentWidth - positionInParentX - itemWidth else positionInParentX
}
