package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.Velocity
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlin.math.abs

/**
 * The phone's one sideways swipe between tabs (REV 154): Library's, everywhere a row of tabs sits over what it
 * chooses (Library, Search's first screen, Browse grid and typed results, Addons, Downloads). The tab's content
 * follows the finger and the next tab's comes in beside it; let go past half, or with a flick, and it goes there.
 * The tabs' underline follows the pages ([progress]), a tick says when the swipe crosses half, and a tap on a tab
 * slides there too (at once under reduced motion). The tab row itself stays put: it's never inside the pages.
 *
 * The screen keeps which tab is chosen ([current]); the pages follow it, and the pages coming to rest on another
 * tab (a swipe, or a tap's slide a touch stopped part way) hand that one to [onTo]. A tab whose content the screen
 * hasn't loaded yet shows its own placeholder while it's swiped in, and loads once chosen.
 */
@Stable
class VeraTabPagerState internal constructor(val pager: PagerState, tabs: State<List<String>>, current: State<String>) {
    val tabs by tabs
    val current by current

    /** the page under the finger now (it changes at half way, before the swipe settles) */
    val page: Int get() = pager.currentPage

    /** where the tabs' underline is: the page and how far it's dragged (VeraTypeTabs' and SearchTop's pagerProgress) */
    val progress: Float get() = (pager.currentPage + pager.currentPageOffsetFraction).coerceIn(0f, (tabs.size - 1).coerceAtLeast(0).toFloat())

    /** the pages' width, px (for [veraTabStill]) */
    internal var width by mutableIntStateOf(0)

    /** a page that isn't the one shown when no swipe is under way: (a quiet jump, no tick) */
    internal var quietTo = -1

    /** the tab last handed to onTo, until the screen's choice moves (a screen that answers later: Search's grid) */
    internal var asked: String? = null

    /** the tabs as a swipe started: changed under it (typed results' counts coming in), where it rests means nothing */
    internal var swipeTabs: List<String>? = null

    /** straight to [tab], no slide and no tick (a new profile's wall back on its first tab) */
    suspend fun jumpTo(tab: String) {
        val i = tabs.indexOf(tab)
        if (i < 0 || i == pager.currentPage) return
        quietTo = i
        pager.scrollToPage(i)
    }
}

@Composable
fun rememberVeraTabPager(tabs: List<String>, current: String, onTo: (String) -> Unit): VeraTabPagerState {
    val tabsNow = rememberUpdatedState(tabs)
    val currentState = rememberUpdatedState(current)
    val currentNow by currentState
    // (read through rememberUpdatedState: the effects below keep what they first saw)
    val go by rememberUpdatedState(onTo)
    val calm = VeraCalm.current()
    val view = LocalView.current
    val pager = rememberPagerState(initialPage = tabs.indexOf(current).coerceAtLeast(0)) { tabsNow.value.size }
    val state = remember(pager) { VeraTabPagerState(pager, tabsNow, currentState) }
    val tabsSeen = remember { arrayOf(tabs) }
    // The screen chose another tab (a tap, or its own change): the pages go there. When the tabs themselves
    // changed (a type with no results gone from typed search), straight there: the old index means another tab now.
    // (Changed under a finger: once it's let go, a quiet jump is no match for a drag. A jump a touch stopped leaves
    // no quiet page behind to swallow a later tick.)
    LaunchedEffect(current, tabs) {
        val changed = tabsSeen[0] != tabs
        tabsSeen[0] = tabs
        state.asked = null
        if (changed && pager.isScrollInProgress) snapshotFlow { pager.isScrollInProgress }.first { !it }
        val i = tabs.indexOf(current)
        if (i < 0 || i == pager.currentPage) return@LaunchedEffect
        if (calm || changed) {
            state.quietTo = i
            try {
                pager.scrollToPage(i)
            } finally {
                if (pager.currentPage != i) state.quietTo = -1
            }
        } else pager.animateScrollToPage(i)
    }
    // The pages came to rest on another tab than the screen's: the screen's choice follows (not at half way: a
    // swipe taken back changes nothing). Also a tap's slide stopped by a touch: the screen goes where the pages are,
    // never left saying one tab over another's page. And back on the screen's own tab while the one swiped to is
    // still being asked for: handed on too, so that late answer doesn't take the screen away from it.
    LaunchedEffect(pager) {
        snapshotFlow { if (pager.isScrollInProgress) -1 else pager.settledPage }.drop(1).collect { p ->
            if (p < 0) { state.swipeTabs = tabsNow.value; return@collect }
            // (the tabs changed under the swipe: its page may be another tab's now; the effect above puts it back)
            if (state.swipeTabs != tabsNow.value) return@collect
            val t = tabsNow.value.getOrNull(p) ?: return@collect
            val asked = state.asked
            if (t != currentNow || (asked != null && asked != t)) {
                state.asked = t
                go(t)
            }
        }
    }
    // (the tick at half way, as Library's: a swipe or a tap's slide, not a quiet jump)
    LaunchedEffect(pager) {
        snapshotFlow { pager.currentPage }.drop(1).collect { p ->
            // (the pager itself moving the page, its tabs shrunk under the chosen one, is no swipe: no tick)
            if (p == state.quietTo) state.quietTo = -1 else if (pager.isScrollInProgress) VeraHaptics.segment(view)
        }
    }
    return state
}

/** Pure layout/transform helpers for [VeraTabPager] so JVM unit tests verify LTR and RTL math directly. */
internal object VeraTabPagerMath {
    /**
     * Physical horizontal translation (px) that cancels [HorizontalPager]'s slide for page [index]
     * so shared header elements stay visually pinned during a swipe.
     * In LTR, page [index] is laid out at `(index - progress) * width`, requiring `+(progress - index) * width`.
     * In RTL, [HorizontalPager] lays out page [index] to the left at `(progress - index) * width`, while
     * `graphicsLayer.translationX` stays in physical screen coordinates, requiring `-(progress - index) * width`.
     */
    fun stillTranslationX(progress: Float, index: Int, width: Int, isRtl: Boolean): Float {
        if (index < 0 || width <= 0) return 0f
        val sign = if (isRtl) -1f else 1f
        return sign * (progress - index) * width
    }
}

/**
 * Keeps what it's on where the pages' tab row is, still while the pages move: for a part of each page that's the
 * same on every tab (Search's company or person card over every type's posters, or a series page's hero and tabs),
 * so it doesn't slide with them.
 * [index]: the page's (-1 when [VeraTabPager] shows one page, no tabs).
 * Each copy is drawn only inside its own page, which clips it (the pager's page box: a grid's own clip reaches
 * 30dp past it sideways, which showed a side page's copy as a strip at the screen's edge): mid-swipe the two
 * pages' halves make one card and one tab row, never two stacked; at rest a side page's copy is moved where only
 * its own page, off the screen, would show it, so it's out of sight and out of reach.
 */
fun Modifier.veraTabStill(state: VeraTabPagerState, index: Int): Modifier =
    if (index < 0) this else layout { measurable, constraints ->
        val placeable = measurable.measure(constraints)
        val isRtl = layoutDirection == LayoutDirection.Rtl
        layout(placeable.width, placeable.height) {
            placeable.placeWithLayer(0, 0) {
                translationX = VeraTabPagerMath.stillTranslationX(state.progress, index, state.width, isRtl)
            }
        }
    }

/**
 * A grid for each tab, for its page while it's swiped in before it's chosen, scrolled where the chosen tab's
 * [here] is as each swipe starts while its first [head] lines (the same on every tab) show, else just past them:
 * those lines, held still by [veraTabStill], are then where the chosen page's are.
 */
@Composable
fun rememberVeraTabWaitGrids(state: VeraTabPagerState, here: LazyGridState, head: Int): Map<String, LazyGridState> {
    val grids = state.tabs.associateWith { key(it) { rememberLazyGridState() } }
    val now by rememberUpdatedState(Triple(here, grids, head))
    LaunchedEffect(state) {
        snapshotFlow { state.pager.isScrollInProgress }.collect { moving ->
            if (!moving) return@collect
            val (h, gs, n) = now
            gs.values.forEach { g ->
                if (h.firstVisibleItemIndex < n) g.requestScrollToItem(h.firstVisibleItemIndex, h.firstVisibleItemScrollOffset)
                else g.requestScrollToItem(n)
            }
        }
    }
    return grids
}

/** (a row that scrolls sideways inside a page, at its end: the rest of the drag isn't the pages', it stays put) */
private val keepSideways = object : NestedScrollConnection {
    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource) = Offset(available.x, 0f)
    override suspend fun onPostFling(consumed: Velocity, available: Velocity) = Velocity(available.x, 0f)
}

/**
 * The pages, one per tab, side by side. [minY]: a drag that starts above it (px, from the pager's top) never turns
 * the pages, for a header drawn over them (Search's and Library's), while an up-and-down scroll there still works.
 * [enabled] off (a sheet or hold menu open) leaves the pages where they are. With the screen's tab not among the
 * tabs (none: a grid of one type only), its content alone, index -1, no swipe.
 */
@Composable
fun VeraTabPager(
    state: VeraTabPagerState,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    minY: Float = 0f,
    page: @Composable (tab: String, index: Int) -> Unit,
) {
    if (state.current !in state.tabs) {
        Box(modifier, propagateMinConstraints = true) { page(state.current, -1) }
        return
    }
    val touchSlop = LocalViewConfiguration.current.touchSlop
    val top by rememberUpdatedState(minY)
    Box(
        modifier.onSizeChanged { state.width = it.width }.then(if (!enabled) Modifier else Modifier.pointerInput(Unit) {
            // (seen first, before the pager: a sideways drag that started above the tabs is taken here)
            awaitPointerEventScope {
                while (true) {
                    val ev0 = awaitPointerEvent(PointerEventPass.Initial)
                    if (ev0.type != PointerEventType.Press) continue
                    val down = ev0.changes.firstOrNull { it.pressed } ?: continue
                    if (down.position.y >= top) continue
                    val downPos = down.position
                    var blockH = false
                    while (true) {
                        val ev = awaitPointerEvent(PointerEventPass.Initial)
                        val c = ev.changes.firstOrNull { it.id == down.id }
                        if (c == null || !c.pressed) break
                        if (!blockH) {
                            val dx = c.position.x - downPos.x
                            val dy = c.position.y - downPos.y
                            if (abs(dy) > touchSlop && abs(dy) >= abs(dx)) break
                            if (abs(dx) > touchSlop && abs(dx) > abs(dy)) {
                                blockH = true
                                c.consume()
                            }
                        } else {
                            c.consume()
                        }
                    }
                }
            }
        }),
    ) {
        HorizontalPager(
            state = state.pager,
            userScrollEnabled = enabled && state.tabs.size > 1,
            beyondViewportPageCount = 1,
            key = { state.tabs.getOrElse(it) { "#$it" } },
            modifier = Modifier.fillMaxSize(),
        ) { i ->
            state.tabs.getOrNull(i)?.let { tab ->
                Box(Modifier.fillMaxSize().clipToBounds().nestedScroll(keepSideways), propagateMinConstraints = true) { LumiPageOf(state, tab) { page(tab, i) } }
            }
        }
    }
}
