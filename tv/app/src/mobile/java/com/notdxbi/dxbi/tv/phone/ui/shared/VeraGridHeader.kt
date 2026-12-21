package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.runtime.*
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.search.SEARCH_TOP_OPEN
import com.notdxbi.dxbi.tv.phone.ui.search.SEARCH_TOP_SCOPED
import com.notdxbi.dxbi.tv.phone.ui.search.searchMove
import com.notdxbi.dxbi.tv.phone.ui.search.searchTopHeight

// The scrolling header of Search's grid and Library's wall (drawn by SearchTop in VeraSearchHeader.kt).
// 100% scroll-driven (REV 75 / Milestone 4): rock-solid at the top with zero idle layout shifts; folds past 48 dp,
// settles subtitle/tabs after 24 dp downward travel past 20 dp, and peeks tabs back on upward scroll or top pull.

/**
 * What the header is doing, from where the posters are scrolled:
 * - [folded]: scrolled past 48 dp, the box slides right into the magnifier beside the filter button and the title
 *   moves up beside them; back under 16 dp it opens out again.
 * - [settled]: scrolled down 24 dp past 20 dp, the line under the title and the tabs slide away; [shown]: a scroll
 *   up (or a pull at the very top) brings the tabs back, a scroll down sends them away again.
 * - The magnifier while scrolled ([unfold]) opens the box and title where they are (the posters don't move); they
 *   fold again once the posters move on 40 dp.
 * - [keepBox] (the viewer is typing in the box): the box and title stay open, whatever the scroll.
 * - [compact] (Library, main quest Phase 4 C): folded from the first frame, the posters starting under the folded
 *   header with its tabs (108 dp, not the open 170); the tabs still slide away and back as they do when scrolled.
 */
@Stable
class VeraGridHeader internal constructor(
    initialGrid: LazyGridState,
    density: Density,
    initialScoped: Boolean = false,
    initialCompact: Boolean = false,
) {
    var grid: LazyGridState by mutableStateOf(initialGrid)
        internal set
    internal var fold by mutableStateOf(false)
    var settled by mutableStateOf(false)
        internal set
    var shown by mutableStateOf(false)
        internal set
    var keepBox by mutableStateOf(false)
    /** Set while no posters are shown (loading, empty, an error): nothing to scroll, so the header never settles */
    internal var empty by mutableStateOf(false)
    internal var heldRun: Float? = null
    private val run = floatArrayOf(0f)

    /**
     * A person's or company's grid (SearchScope): no title row and no tabs (they're a row of the grid, under the
     * bio card: VeraSearch.kt's "scopeTabs"), so a header of the box only that never settles. Known from the
     * header's first frame ([initialScoped]): set a frame late, the posters slid up 72 dp on every open.
     */
    var scoped by mutableStateOf(initialScoped)
        internal set

    private val fontScale = density.fontScale

    /** Folded all the time, unless the box is being typed in ([keepBox]) */
    var compact by mutableStateOf(initialCompact)
        internal set

    /** The posters start under the open header: changed only at the top, so nothing the header does while scrolled moves them */
    var gridTop by mutableStateOf(
        if (initialCompact && !initialScoped) searchTopHeight(true, false, false, false, fontScale)
        else searchTopHeight(false, false, false, initialScoped, fontScale)
    )
        internal set

    fun scopeTo(on: Boolean) {
        if (scoped == on) return
        scoped = on
        if (on) {
            settled = false
            shown = false
        }
        refreshTop(force = true)
    }

    val folded get() = (fold || (compact && !scoped)) && !keepBox

    private val compactNow get() = compact && !scoped && !keepBox

    private val foldAt = with(density) { 48.dp.toPx() }
    private val openAt = with(density) { 16.dp.toPx() }
    private val settleAt = with(density) { 20.dp.toPx() }
    private val travel = with(density) { 24.dp.toPx() }
    private val moveOn = with(density) { 40.dp.toPx() }

    internal fun atTop() = grid.firstVisibleItemIndex == 0 && grid.firstVisibleItemScrollOffset < openAt
    internal fun past() = grid.firstVisibleItemIndex > 0 || grid.firstVisibleItemScrollOffset > foldAt
    private fun pastSettle() = grid.firstVisibleItemIndex > 0 || grid.firstVisibleItemScrollOffset > settleAt

    /** The magnifier while scrolled: the box and title open where they are */
    fun unfold() {
        fold = false
        heldRun = 0f
    }

    /** Bring tabs back into view after a sideways tab swipe while scrolled */
    fun showTabs() {
        if (!scoped && settled && !shown) {
            run[0] = 0f
            shown = true
        }
    }

    /** Align header folded/settled state to the active grid (e.g. when returning or switching pager pages) */
    fun syncToGrid(showTabsIfScrolled: Boolean = false) {
        val scrolled = past()
        fold = scrolled
        settled = scrolled && !scoped
        shown = settled && showTabsIfScrolled
        heldRun = null
        run[0] = 0f
        refreshTop()
    }

    /** The grid starts again at the top (new filters, another type): open */
    fun reset() {
        fold = false
        settled = false
        shown = false
        heldRun = null
        run[0] = 0f
        gridTop = if (compactNow) searchTopHeight(true, false, false, false, fontScale) else searchTopHeight(false, false, false, scoped, fontScale)
    }

    internal fun refreshTop(force: Boolean = false) {
        // (compact: the posters always start under the folded header with its tabs, whatever the tabs do while scrolled)
        if (compactNow) gridTop = searchTopHeight(true, false, false, false, fontScale)
        else if ((!folded && atTop()) || force) gridTop = searchTopHeight(false, settled, shown, scoped, fontScale)
    }

    init {
        // (back from a title to a grid left scrolled: folded as it was, not opened out over the posters)
        if (past()) {
            fold = true
            settled = !scoped
        }
    }

    val connection = object : NestedScrollConnection {
        // (a pull down at the very top counts as a scroll up, for the tabs: seen before the stretch takes it)
        override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
            if (!scoped && available.y > 0f && !grid.canScrollBackward && settled && !shown) {
                run[0] = 0f
                shown = true
            }
            return Offset.Zero
        }

        override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
            // (down the list: positive)
            val d = -consumed.y
            if (d == 0f) return Offset.Zero
            heldRun = heldRun?.let { it + d }
            val past = past()
            val held = heldRun
            if (!fold && past && (held == null || kotlin.math.abs(held) > moveOn)) {
                fold = true
                heldRun = null
            } else if (fold && atTop()) fold = false
            if (atTop()) {
                heldRun = null
                if (settled || shown) {
                    settled = false
                    shown = false
                }
            }
            // (a scoped grid's tabs are in the grid, pinned under the box once scrolled: nothing to send away)
            if (scoped) return Offset.Zero
            run[0] = if (kotlin.math.sign(d) == kotlin.math.sign(run[0])) run[0] + d else d
            if (run[0] > travel && pastSettle()) {
                settled = true
                shown = false
            } else if (run[0] < -travel && settled && !shown) shown = true
            return Offset.Zero
        }
    }
}

/**
 * The header's state for a grid ([key]: another viewer or screen starts it again; [scoped]: a person's or
 * company's grid, known from the first frame and changed in the same composition, never a frame later)
 */
@Composable
fun rememberVeraGridHeader(
    grid: LazyGridState,
    key: Any?,
    keepBox: Boolean = false,
    enabled: Boolean = true,
    scoped: Boolean = false,
    compact: Boolean = false,
): VeraGridHeader {
    val density = LocalDensity.current
    val h = remember(key, density) { VeraGridHeader(grid, density, scoped, compact) }
    h.grid = grid
    h.keepBox = keepBox
    h.compact = compact
    h.scopeTo(scoped)
    // back at the top without a scroll (a list that started again): open
    LaunchedEffect(h, enabled) {
        if (!enabled) return@LaunchedEffect
        snapshotFlow { h.atTop() }.collect { top ->
            if (top) {
                h.heldRun = null
                if (h.fold) h.fold = false
                if (h.settled || h.shown) {
                    h.settled = false
                    h.shown = false
                }
                h.refreshTop()
            }
        }
    }
    LaunchedEffect(h, enabled) {
        if (!enabled) return@LaunchedEffect
        snapshotFlow { listOf(h.folded, h.settled, h.shown, h.keepBox, h.compact) }.collect { h.refreshTop() }
    }
    return h
}

/**
 * A scoped grid's tabs row ([rowKey], under the bio card [aboveKey]): whether it's under the header, so its copy is
 * pinned beneath the box, and where that copy goes (the header's bottom, moving with it as it folds). From the
 * grid's live layout, so a grid come back to already scrolled has it pinned at once (as the title page's pinned tab
 * bar, VeraFilmPage.kt's tabsPinned).
 */
@Composable
internal fun VeraGridHeader.scopeTabsPin(rowKey: Any, aboveKey: Any): Pair<Boolean, Dp> {
    val density = LocalDensity.current
    val calm = VeraCalm.current()
    val pinned by remember(this, density, rowKey, aboveKey) {
        derivedStateOf {
            if (!scoped) return@derivedStateOf false
            val info = grid.layoutInfo
            val items = info.visibleItemsInfo
            val row = items.firstOrNull { it.key == rowKey }
            val under = with(density) { searchTopHeight(folded, false, false, scoped = true).toPx() }
            // (an item's offset is from the end of the grid's top padding: on screen, it's lower by that padding)
            if (row != null) row.offset.y - info.viewportStartOffset < under
            else items.firstOrNull()?.let { it.key != aboveKey } == true
        }
    }
    val top by animateDpAsState(
        searchTopHeight(folded, false, false, scoped = true),
        tween(if (calm) 0 else VeraMotion.Dur.Move, easing = searchMove),
        label = "scope tabs top",
    )
    return pinned to top
}

/** Where the posters start: under the header as it stands open at the top, moving with it (its 320 ms, the mockup's) */
@Composable
fun VeraGridHeader.topPadding(): Dp {
    val calm = VeraCalm.current()
    // (another kind of grid, scoped or not, starts where it starts: no slide from the other's top)
    return key(scoped) {
        val top by animateDpAsState(gridTop + 4.dp, tween(if (calm) 0 else VeraMotion.Dur.Move, easing = searchMove), label = "grid top")
        top
    }
}

/**
 * Where the posters aren't (loading, an error, nothing fits the filters): nothing there takes a scroll, so the
 * header must not stay folded with its tabs away: it is open again and the grid's place is the top.
 */
@Composable
fun VeraGridHeader.OpenWhileEmpty() {
    DisposableEffect(this) {
        empty = true
        onDispose { empty = false }
    }
    LaunchedEffect(this) {
        // (the header first: scrolling a grid that isn't laid out waits for its first layout)
        reset()
        grid.scrollToItem(0)
    }
}

/**
 * A grid opened on other filters ([filters]) than it last showed, and not one kept from a title ([kept]): at its top,
 * set before its first layout. (Left to itself it finds the first line it last showed again by key: Search's count
 * line, the top of an empty grid, sits under a person's card and tabs, so that grid opened folded past them, REV 154.)
 */
@Composable
fun VeraGridHeader.TopWhenNew(open: Boolean, filters: String, kept: Boolean) {
    val was = remember(this) { arrayOf("", "") } // (the filters it last showed; "on" while shown)
    if (open && was[1] != "on" && filters != was[0] && !kept) grid.requestScrollToItem(0)
    was[1] = if (open) "on".also { was[0] = filters } else ""
}
