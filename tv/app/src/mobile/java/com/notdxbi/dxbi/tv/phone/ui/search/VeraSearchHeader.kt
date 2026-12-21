package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.ui.unit.Density
import androidx.compose.ui.semantics.Role
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.platform.LocalContext
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.indication
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.interaction.MutableInteractionSource
import com.notdxbi.dxbi.tv.phone.ui.shared.veraTouchTarget
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateDp
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.updateTransition
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlin.math.roundToInt
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSearchHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/** The grid's header moves as Material's standard easing (the mockup's cubic-bezier(.2, 0, 0, 1)) */
internal val searchMove = VeraMotion.Standard

/** Library's filter button: the lines, with how many choices are on in an accent circle */
@Composable
internal fun SearchFilterButton(count: Int, onClick: () -> Unit) {
    val calm = VeraCalm.current()
    // (the number stays while the circle shrinks away)
    var shown by remember { mutableIntStateOf(count) }
    if (count > 0) shown = count
    Box {
        IconButton(modifier = Modifier.veraPress(0.92f), onClick = onClick) {
            Icon(VeraUiIcons.Filter, contentDescription = if (count > 0) "Filter and sort, $count on" else "Filter and sort", tint = Dx.Text)
        }
        val badge by animateFloatAsState(if (count > 0) 1f else 0f, if (calm) snap() else VeraMotion.dropletSpring, label = "badge")
        if (badge > 0f)
            Box(
                Modifier.align(Alignment.TopEnd).padding(top = VeraSpace.xs, end = VeraSpace.xs).scale(badge).size(17.dp).clip(CircleShape).background(Dx.Accent),
                contentAlignment = Alignment.Center,
            ) { Text("$shown", color = VeraTokens.OnAccent, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold) }
    }
}

/** How tall Search's top is with only the box (the first screen, typed results) */
internal val SEARCH_TOP_PLAIN = 68.dp

/** The grid's header, open (the box, the title with its line, the type tabs and the filter button) */
internal val SEARCH_TOP_OPEN = 186.dp

/**
 * A person's or a company's grid (a Cast & Crew, Network or Production tap on a title page): no title row, the name
 * sits in the box as a scoped search (the Person UI design), so the box is all
 * there is: All · Films · Series and the filter button are a row of the grid under the bio card ([SearchScopeTabs]),
 * pinned under the box once scrolled.
 */
internal val SEARCH_TOP_SCOPED = 64.dp

/** A folded header's height with nothing under it: the magnifier, the filter button (or a scoped grid's name) in one line */
internal val SEARCH_TOP_FOLDED = 56.dp

/** The scoped grid's row of tabs and the filter button, in the grid and pinned under the box: as tall as the header's tabs */
internal val SEARCH_SCOPE_TABS = 48.dp

/** What a scoped grid's box says: the person or company, and what kind of credits it holds */
@Immutable
internal data class SearchScope(val name: String, val tag: String)

internal fun searchHeaderTitleExtra(fontScale: Float): Dp = ((fontScale - 1f).coerceAtLeast(0f) * 34f).dp
internal fun searchHeaderLineExtra(fontScale: Float): Dp = ((fontScale - 1f).coerceAtLeast(0f) * 18f).dp
internal fun searchHeaderOpenExtra(fontScale: Float): Dp = searchHeaderTitleExtra(fontScale) + searchHeaderLineExtra(fontScale)

/**
 * How tall the grid's header is: open; settled, the tabs away (114) or back (162); folded into one line (56),
 * or with the tabs under it (108). As the Search grid mockup's. A scoped grid's is the
 * box (64) or one line folded (56): its tabs aren't in the header. Expands cleanly above 1.0x font scale so the
 * title and subtitle never clip.
 */
internal fun searchTopHeight(folded: Boolean, settled: Boolean, shown: Boolean, scoped: Boolean = false, fontScale: Float = 1f): Dp = when {
    scoped -> if (folded) SEARCH_TOP_FOLDED else SEARCH_TOP_SCOPED
    folded -> if (settled && !shown) SEARCH_TOP_FOLDED else 108.dp
    !settled -> SEARCH_TOP_OPEN + searchHeaderOpenExtra(fontScale)
    shown -> 162.dp + searchHeaderTitleExtra(fontScale)
    else -> 114.dp + searchHeaderTitleExtra(fontScale)
}

/** Top y-coordinate where the media-type tabs start (swipes above this never switch tabs); a scoped grid's header's bottom */
internal fun searchTopSwipeMinY(folded: Boolean, settled: Boolean, shown: Boolean, scoped: Boolean = false, fontScale: Float = 1f): Dp = when {
    scoped -> searchTopHeight(folded, false, false, true, fontScale)
    folded -> if (settled && !shown) 56.dp else 58.dp
    !settled -> 136.dp + searchHeaderOpenExtra(fontScale)
    shown -> 112.dp + searchHeaderTitleExtra(fontScale)
    else -> 114.dp + searchHeaderTitleExtra(fontScale)
}

/** The grid's types: All (films and series together), Films, Series */
internal val SEARCH_GRID_TYPES = listOf("all" to "All", "movie" to "Films", "series" to "Series")

private fun isTvOnlyNetwork(f: JSONObject?) =
    f?.optJSONObject("base")?.let { it.has("network") && !it.has("company") } == true

/** The grid's tabs: All · Films · Series; a Home row's list, only the types it has, All when both, none until known */
internal fun searchGridTabs(f: JSONObject?, rowTabs: List<String>?): List<Pair<String, String>> =
    when {
        rowTabs != null -> SEARCH_GRID_TYPES.filter { it.first in rowTabs }.takeIf { it.size >= 2 }.orEmpty()
        f?.optJSONObject("base")?.has("catalog") == true || isTvOnlyNetwork(f) -> emptyList()
        else -> SEARCH_GRID_TYPES
    }

@Immutable
private data class SearchTopPhase(val grid: Boolean, val fold: Boolean, val settled: Boolean, val shown: Boolean)

/**
 * Search's top, over what scrolls under it: the box (SearchScreen's own, its text and focus kept from screen to
 * screen) and, on the grid, one block whose pieces move between places using a single [updateTransition] and
 * GPU-scaled title text:
 * - Open: the box; the list's colour, name (with optional [onSwitchContext] `▾` switcher and synchronous swipe-left
 *   bonus shortcut for mood/list contexts) and one line on what it holds; All · Films · Series and filter button.
 * - Settled (scrolled down): the line and tabs slide away; a scroll up brings the tabs back under the title.
 * - Folded (scrolled past 48 dp): the box shrinks into the magnifier beside the filter button, and the title moves
 *   up beside them, scaled cleanly on the GPU layer without text-layout glyph thrashing.
 */
/** Search's one-time hints (the first-open swipe nudge) */
private const val SEARCH_HINTS = "vera.search.hints"
private const val SEARCH_HINT_SWIPE = "swipeNudged"

/** What Search's last config said, per viewer, so a cold launch paints the saved screen whole before the next one comes */
internal const val SEARCH_LAUNCH = "vera.search.launch"

/**
 * Per viewer, from the last config: whether the saved prefs open at Home ([searchOpensHome]), on which tab
 * ([searchLaunchType]), and whether TMDB is on. Each is null before the first config ever came back.
 */
internal object SearchLaunchHint {
    private const val KEY = "opensHome."
    private const val TYPE = "homeType."
    private const val TMDB = "tmdb."
    private fun prefs(context: android.content.Context) = context.getSharedPreferences(SEARCH_LAUNCH, android.content.Context.MODE_PRIVATE)
    fun opensHome(context: android.content.Context, viewerId: String?): Boolean? {
        val p = prefs(context)
        return if (viewerId != null && p.contains(KEY + viewerId)) p.getBoolean(KEY + viewerId, true) else null
    }
    fun type(context: android.content.Context, viewerId: String?): String? = viewerId?.let { prefs(context).getString(TYPE + it, null) }
    fun tmdb(context: android.content.Context, viewerId: String?): Boolean? {
        val p = prefs(context)
        return if (viewerId != null && p.contains(TMDB + viewerId)) p.getBoolean(TMDB + viewerId, false) else null
    }
    fun note(context: android.content.Context, viewerId: String?, prefs: org.json.JSONObject?) {
        if (viewerId == null) return
        val type = searchLaunchType(prefs)
        prefs(context).edit()
            .putBoolean(KEY + viewerId, searchOpensHome(prefs))
            .apply { if (type != null) putString(TYPE + viewerId, type) else remove(TYPE + viewerId) }
            .apply()
    }
    fun noteTmdb(context: android.content.Context, viewerId: String?, tmdb: Boolean) {
        if (viewerId != null) prefs(context).edit().putBoolean(TMDB + viewerId, tmdb).apply()
    }
    /** Sign-out or account switch: forgets every viewer's launch hints and [VeraFirstSeen]'s saved copy. */
    fun clearAll(context: android.content.Context) {
        prefs(context).edit().clear().apply()
        VeraFirstSeen.forget()
    }
}

/** The swipe nudge's saved flag: the dev builds' `:hints` query forgets only it, so the nudge shows once more */
internal object SearchSwipeHint {
    fun forget(context: android.content.Context) {
        context.getSharedPreferences(SEARCH_HINTS, android.content.Context.MODE_PRIVATE).edit().remove(SEARCH_HINT_SWIPE).apply()
    }
}

@Composable
internal fun SearchTop(
    box: (@Composable (Modifier) -> Unit)?,
    grid: Boolean,
    ctx: VeraGridContext,
    canLeave: Boolean,
    folded: Boolean,
    settled: Boolean,
    shown: Boolean,
    type: String,
    count: Int,
    onType: (String) -> Unit,
    onFilter: () -> Unit,
    onLeave: () -> Unit,
    onBox: () -> Unit,
    leaveTo: String = "Browse",
    types: List<Pair<String, String>> = SEARCH_GRID_TYPES,
    onBack: (() -> Unit)? = null,
    filter: Boolean = true,
    onSwitchContext: (() -> Unit)? = null,
    pagerProgress: Float? = null,
    scope: SearchScope? = null,
    scopeInBox: Boolean = true,
    onScopeClear: (() -> Unit)? = null,
    // (a list's own page, a mood's: a 48 dp back arrow at the start of the title row, back to Search Home)
    onHome: (() -> Unit)? = null,
    // (0..1: the title row and the filter button leave, up 8 dp, for Library's selection header in their place;
    // at 1 they're out of TalkBack's way, as the tabs are with [tabsHidden])
    away: Float = 0f,
    tabsHidden: Boolean = false,
    // (drawn in the title row's place, full width: Library's selection header, VeraLibraryGroups.kt)
    over: (@Composable (Modifier) -> Unit)? = null,
    // (main quest phase 4, D6: folded, the title is the shared screen header's, Bricolage 600 21.4; Library's)
    screenTitle: Boolean = false,
) {
    val calm = VeraCalm.current()
    val scoped = grid && scope != null
    val scopeName = scope?.name.orEmpty()
    // (a scoped grid isn't a list to leave or switch from: its box's cross goes back to Search's first screen)
    @Suppress("NAME_SHADOWING") val canLeave = canLeave && !scoped
    @Suppress("NAME_SHADOWING") val onSwitchContext = onSwitchContext.takeIf { !scoped }
    val fold = grid && folded
    val tabsAway = grid && settled && !shown && !(scoped && !fold)
    val open = grid && !folded && !settled
    val transition = updateTransition(
        targetState = SearchTopPhase(grid, fold, grid && settled && !(scoped && !folded), grid && shown),
        label = "searchTop",
    )
    fun <T> moveSpec() = if (calm) snap<T>() else tween<T>(VeraMotion.Dur.Move, easing = searchMove)
    fun fadeSpec(ms: Int) = if (calm) snap<Float>() else tween<Float>(ms)

    val fontScale = LocalDensity.current.fontScale
    val titleExtra = searchHeaderTitleExtra(fontScale)
    val lineExtra = searchHeaderLineExtra(fontScale)
    val openExtra = searchHeaderOpenExtra(fontScale)

    val height by transition.animateDp(transitionSpec = { moveSpec() }, label = "top") { p ->
        if (!p.grid) SEARCH_TOP_PLAIN else searchTopHeight(p.fold, p.settled, p.shown, scoped, fontScale)
    }
    val foldProgress by transition.animateFloat(transitionSpec = { moveSpec() }, label = "foldProgress") { p ->
        if (p.fold) 1f else 0f
    }
    val ctxX by transition.animateDp(transitionSpec = { moveSpec() }, label = "title x") { p ->
        if (p.fold && onBack != null) 56.dp else if (onHome != null && !scoped) VeraSpace.xs else VeraSpace.gutter
    }
    val ctxY by transition.animateDp(transitionSpec = { moveSpec() }, label = "title y") { p ->
        if (p.fold) 6.dp else if (p.settled) 64.dp else 72.dp
    }
    val ctxH by transition.animateDp(transitionSpec = { moveSpec() }, label = "title height") { p ->
        when {
            p.fold -> 48.dp
            p.grid && !p.settled -> 58.dp + openExtra
            else -> 48.dp + titleExtra
        }
    }
    val ctxEnd by transition.animateDp(transitionSpec = { moveSpec() }, label = "title end") { p ->
        val pTabsAway = p.grid && p.settled && !p.shown
        if (p.fold) (if (box != null && !scoped) 112.dp else if (box != null) 64.dp else 56.dp) else if (pTabsAway) 56.dp else 8.dp
    }
    val lineH by transition.animateDp(transitionSpec = { moveSpec() }, label = "line height") { p ->
        if (p.grid && !p.fold && !p.settled && !scoped) 20.dp + lineExtra else 0.dp
    }
    val lineAlpha by transition.animateFloat(transitionSpec = { fadeSpec(VeraMotion.Dur.Ui) }, label = "line") { p ->
        if (p.grid && !p.fold && !p.settled) 1f else 0f
    }
    val titleScale by transition.animateFloat(transitionSpec = { moveSpec() }, label = "title scale") { p ->
        if (scoped) 1f else if (p.fold) (if (screenTitle) com.notdxbi.dxbi.tv.phone.ui.shared.VERA_HEADER_TITLE_SP else 21f) / 28f else 1f
    }
    val dot by transition.animateDp(transitionSpec = { moveSpec() }, label = "dot") { p ->
        if (p.fold) 7.dp else 9.dp
    }
    val tabsY by transition.animateDp(transitionSpec = { moveSpec() }, label = "tabs y") { p ->
        val pTabsAway = p.grid && p.settled && !p.shown
        if (p.fold) (if (pTabsAway) 6.dp else 58.dp) else if (!p.settled) 136.dp + openExtra else if (p.shown) 112.dp + titleExtra else 64.dp
    }
    val tabsAlpha by transition.animateFloat(transitionSpec = { fadeSpec(VeraMotion.Dur.Ui) }, label = "tabs") { p ->
        val pTabsAway = p.grid && p.settled && !p.shown
        if (pTabsAway) 0f else 1f
    }
    val filterY by transition.animateDp(transitionSpec = { moveSpec() }, label = "filter y") { p ->
        if (p.fold) 6.dp else if (!p.settled) 136.dp + openExtra else if (p.shown) 112.dp + titleExtra else 64.dp
    }

    val raisedColor = Dx.Raised
    // (where it ends, for a hold menu over the list under it: VeraHoldMenu.kt keeps below it)
    DisposableEffect(Unit) { onDispose { VeraSearchHeader.bottom = 0f } }
    BoxWithConstraints(
        // (TalkBack: the header is drawn over the list but read first, the title and tabs before the list or its
        // empty state)
        Modifier.semantics { isTraversalGroup = true; traversalIndex = -1f }
            .fillMaxWidth()
            .height(height)
            .then(if (grid) VeraLook.ground() else Modifier)
            .onGloballyPositioned { VeraSearchHeader.bottom = it.boundsInWindow().bottom },
    ) {
        val w = maxWidth
        val lead = if (onBack != null) 44.dp else 0.dp
        // (a scoped grid's header has no filter button, it's with the tabs: the magnifier folds into its place)
        val boxX = lerp(VeraSpace.gutter + lead, w - (if (scoped) 56.dp else 104.dp), foldProgress)
        val boxY = lerp(10.dp, 6.dp, foldProgress)
        val boxW = lerp(w - VeraSpace.gutter * 2 - lead, 48.dp, foldProgress)
        val boxR = lerp(VeraRadius.Control, 24.dp, foldProgress)
        val boxGround = 1f - foldProgress

        // (always first, and always called: the same box from the first screen to the grid to typed results)
        box?.invoke(
            Modifier.offset { IntOffset(boxX.roundToPx(), boxY.roundToPx()) }
                .width(boxW)
                .height(48.dp)
                .clip(RoundedCornerShape(boxR))
                .drawBehind { drawRect(raisedColor.copy(alpha = raisedColor.alpha * boxGround)) }
                .then(if (fold) Modifier.clickable(onClickLabel = "Search films, series, people", onClick = onBox) else Modifier)
        )
        // A scoped grid's box: the person or company as the search, with what it holds (the mockup's Person UI);
        // a tap gives the box back for a new search, the cross goes back to Search's first screen
        if (scoped && scopeInBox && box != null) {
            val s = scope!!
            Row(
                Modifier.offset { IntOffset(boxX.roundToPx(), boxY.roundToPx()) }
                    .width(boxW)
                    .height(48.dp)
                    .graphicsLayer { alpha = boxGround }
                    .clip(RoundedCornerShape(boxR))
                    .background(raisedColor)
                    .then(if (fold) Modifier else Modifier.clickable(onClickLabel = "Search films, series, people", onClick = onBox))
                    .semantics(mergeDescendants = true) {}
                    .padding(start = VeraSpace.md, end = if (onScopeClear != null) VeraSpace.sm else VeraSpace.md),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // (as SearchScreen's own box: its magnifier, its gap, its text)
                Icon(VeraUiIcons.Search, contentDescription = null, tint = Dx.Muted)
                Spacer(Modifier.width(VeraSpace.md))
                Text(
                    s.name,
                    style = androidx.compose.material3.MaterialTheme.typography.bodyLarge.copy(color = Dx.Text),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(VeraSpace.sm))
                Text(
                    s.tag.uppercase(),
                    color = VeraTokens.TextSecondary,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    modifier = Modifier.clip(VeraRadius.Pill).background(VeraTokens.Surface3).padding(horizontal = VeraSpace.sm, vertical = VeraSpace.hair),
                )
                if (onScopeClear != null)
                    IconButton(onClick = onScopeClear, modifier = Modifier.veraPress(0.92f).size(36.dp).clip(CircleShape)) {
                        Icon(VeraUiIcons.Close, contentDescription = "Clear ${s.name}", tint = Dx.Muted)
                    }
            }
        }
        if (onBack != null)
            IconButton(onClick = onBack, modifier = Modifier.veraPress(0.92f).offset { IntOffset(4.dp.roundToPx(), boxY.roundToPx()) }.size(48.dp)) {
                Icon(VeraUiIcons.ArrowBack, contentDescription = "Back", tint = Dx.Text)
            }
        if (grid) {
            val density = LocalDensity.current
            val view = LocalView.current
            val swipe = remember { Animatable(0f) } // (px, never right of 0)
            val titleIn = remember { Animatable(1f) }
            val scope = rememberCoroutineScope()
            var dragging by remember { mutableStateOf(false) }
            var dragPx by remember { mutableFloatStateOf(0f) }
            var swipeCrossed by remember { mutableStateOf(false) }
            var settleJob by remember { mutableStateOf<Job?>(null) }
            var titleJob by remember { mutableStateOf<Job?>(null) }
            val swipeable = canLeave && !fold
            val leave = rememberUpdatedState(onLeave)
            fun drop(width: Float, startX: Float? = null) {
                settleJob?.cancel()
                titleJob?.cancel()
                dragging = false
                dragPx = 0f
                swipeCrossed = false
                settleJob = scope.launch {
                    VeraHaptics.segment(view)
                    if (calm) {
                        // (reduced motion: no slide, the title fades out and Browse's in, 120 ms each)
                        swipe.snapTo(0f)
                        titleIn.animateTo(0f, tween(VeraMotion.Dur.Calm, easing = LinearEasing))
                    } else {
                        if (startX != null) swipe.snapTo(startX)
                        swipe.animateTo(-width, tween(VeraMotion.Dur.SlideOff, easing = searchMove))
                        swipe.snapTo(0f)
                        titleIn.snapTo(0f)
                    }
                    leave.value()
                    titleJob = scope.launch {
                        titleIn.animateTo(
                            1f,
                            if (calm) tween(VeraMotion.Dur.Calm, easing = LinearEasing)
                            else tween(VeraMotion.Dur.Arrive, easing = VeraMotion.Decelerate),
                        )
                    }
                }
            }
            LaunchedEffect(swipeable) {
                if (!swipeable) {
                    settleJob?.cancel()
                    dragging = false
                    dragPx = 0f
                    swipe.snapTo(0f)
                    if (titleJob?.isActive != true && titleIn.value < 1f) titleIn.snapTo(1f)
                }
            }
            // The first time a list that can go to Browse opens (ever, on this phone), its title nudges 24 dp left and back
            // in 240 ms, so the swipe is found. Not with reduced motion.
            val hints = LocalContext.current.applicationContext
            LaunchedEffect(swipeable, calm) {
                if (!swipeable || calm) return@LaunchedEffect
                val prefs = hints.getSharedPreferences(SEARCH_HINTS, android.content.Context.MODE_PRIVATE)
                if (prefs.getBoolean(SEARCH_HINT_SWIPE, false)) return@LaunchedEffect
                prefs.edit().putBoolean(SEARCH_HINT_SWIPE, true).apply()
                val nudge = with(density) { VeraSize.swipeNudge.toPx() }
                val out = VeraMotion.Dur.Nudge * 45 / 100
                swipe.animateTo(-nudge, tween(out, easing = VeraMotion.Decelerate))
                swipe.animateTo(0f, tween(VeraMotion.Dur.Nudge - out, easing = VeraMotion.Decelerate))
            }
            val swipeNow = if (dragging) dragPx else swipe.value

            // All · Films · Series (kept composed so tab layout stays warm; drawn behind title Row and disabled when folded away;
            // a scoped grid's are a row of the grid instead, SearchScopeTabs)
            if (types.isNotEmpty() && !scoped) {
                // (more tabs than fit, as Library's groups can be: they scroll sideways, up to the filter button when
                // it's beside them)
                val tabsScroll = rememberScrollState()
                val tabsW = if (fold || !filter) w - VeraSpace.tabsInset * 2 else w - VeraSpace.tabsInset - 56.dp
                val tabsOff = tabsAway || tabsHidden
                Box(
                    Modifier.offset { IntOffset(VeraSpace.tabsInset.roundToPx(), tabsY.roundToPx()) }
                        .width(tabsW.coerceAtLeast(0.dp))
                        .height(48.dp)
                        .graphicsLayer { alpha = tabsAlpha }
                        .then(if (tabsOff) Modifier.clearAndSetSemantics {} else Modifier)
                        .horizontalScroll(tabsScroll, enabled = !tabsOff),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    VeraTypeTabs(types, type, { if (!tabsOff) onType(it) }, pagerProgress = pagerProgress, enabled = !tabsOff, scroll = tabsScroll)
                }
            }
            val awayLift = if (calm) 0f else with(LocalDensity.current) { VeraSpace.sm.toPx() }
            Row(
                Modifier.offset { IntOffset(ctxX.roundToPx(), ctxY.roundToPx()) }
                    .width((w - ctxX - ctxEnd).coerceAtLeast(0.dp))
                    .height(ctxH)
                    .then(if (away > 0f) Modifier.graphicsLayer { alpha = 1f - away; translationY = -awayLift * away } else Modifier)
                    .then(if (away >= 1f) Modifier.clearAndSetSemantics {} else Modifier)
                    // (a scoped grid has no title row: its name is in the box, and only beside the magnifier once folded)
                    .then(if (scoped) Modifier.graphicsLayer { alpha = foldProgress } else Modifier)
                    .then(if (scoped && !fold) Modifier.clearAndSetSemantics {} else Modifier),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (onHome != null && !scoped)
                    IconButton(onClick = onHome, modifier = Modifier.veraPress(0.92f).size(VeraSize.touch)) {
                        Icon(VeraUiIcons.ArrowBack, contentDescription = "Back to Search", tint = Dx.Text)
                    }
                // (with the back arrow, the title slides off at the arrow's edge, under nothing: it never draws over it)
                Box(
                    Modifier.weight(1f).fillMaxHeight().then(if (onHome != null && !scoped) Modifier.clipToBounds() else Modifier),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    BoxWithConstraints(Modifier.fillMaxWidth()) {
                        val across = constraints.maxWidth.toFloat()
                        Column(
                            Modifier.fillMaxWidth()
                                .offset { IntOffset(swipeNow.roundToInt(), 0) }
                                .graphicsLayer { alpha = titleIn.value }
                                .then(
                                    if (onSwitchContext != null)
                                        Modifier.veraPress(0.95f).clip(RoundedCornerShape(VeraRadius.Control))
                                            .clickable(onClickLabel = "Switch list", onClick = onSwitchContext)
                                    else Modifier
                                )
                                .then(
                                    if (!swipeable) Modifier
                                    else Modifier
                                        .draggable(
                                            state = rememberDraggableState { d ->
                                                dragPx = (dragPx + d).coerceIn(-across, 0f)
                                                val far = with(density) { VeraSize.swipeCommit.toPx() }
                                                val nowCrossed = dragPx < -far
                                                if (nowCrossed != swipeCrossed) {
                                                    swipeCrossed = nowCrossed
                                                    VeraHaptics.threshold(view, nowCrossed)
                                                }
                                            },
                                            orientation = Orientation.Horizontal,
                                            onDragStarted = {
                                                settleJob?.cancel()
                                                dragPx = swipe.value
                                                swipeCrossed = false
                                                dragging = true
                                            },
                                            onDragStopped = { v ->
                                                val x = dragPx
                                                dragging = false
                                                swipeCrossed = false
                                                val far = with(density) { VeraSize.swipeCommit.toPx() }
                                                // (a flick of 1,500 dp/s once it has moved 24 dp)
                                                val flung = v < -with(density) { VeraSize.swipeFlingPerSecond.toPx() } &&
                                                    x < -with(density) { VeraSize.swipeFlingStart.toPx() }
                                                if (x < -far || flung) drop(across, startX = x)
                                                else {
                                                    settleJob?.cancel()
                                                    settleJob = scope.launch {
                                                        swipe.snapTo(x)
                                                        swipe.animateTo(0f, if (calm) snap() else VeraMotion.navSpring)
                                                    }
                                                }
                                            },
                                        )
                                        // (TalkBack and switch access: the same as the swipe, by name. Merged, so the action is
                                        // offered on the title itself, not only on its name's Text)
                                        .semantics(mergeDescendants = true) {
                                            customActions = listOf(CustomAccessibilityAction("Go to $leaveTo") { drop(across); true })
                                        },
                                ),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.graphicsLayer {
                                    scaleX = titleScale
                                    scaleY = titleScale
                                    transformOrigin = TransformOrigin(0f, 0.5f)
                                },
                            ) {
                                if (!scoped) {
                                    Box(Modifier.size(dot).clip(CircleShape).background(ctx.dot ?: Dx.Faint))
                                    Spacer(Modifier.width(VeraSpace.md))
                                }
                                Text(
                                    if (scoped) scopeName else ctx.title,
                                    style = if (scoped) {
                                        MaterialTheme.typography.titleMedium.copy(
                                            color = Dx.Text,
                                            fontWeight = FontWeight.Bold,
                                        )
                                    } else {
                                        MaterialTheme.typography.displaySmall.copy(color = Dx.Text, fontWeight = if (screenTitle) FontWeight.SemiBold else FontWeight.Bold)
                                    },
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    // (Library's own screen title: a heading for TalkBack, as the other tabs' are)
                                    modifier = Modifier.weight(1f, fill = false)
                                        .then(if (screenTitle) Modifier.semantics { heading() } else Modifier),
                                )
                                if (onSwitchContext != null) {
                                    Icon(
                                        VeraUiIcons.ChevronDown,
                                        contentDescription = null,
                                        tint = Dx.Muted,
                                        modifier = Modifier.padding(start = VeraSpace.xs).size(18.dp),
                                    )
                                }
                            }
                            Box(Modifier.padding(start = dot + VeraSpace.md).height(lineH).clipToBounds()) {
                                Text(
                                    ctx.line,
                                    color = Dx.Muted,
                                    style = MaterialTheme.typography.bodySmall,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.padding(top = VeraSpace.hair).graphicsLayer { alpha = lineAlpha },
                                )
                            }
                        }
                    }
                }
                if (swipeable) {
                    // "← Browse": the swipe, said and tappable. Past 96 dp it turns ivory and reads "Let go for Browse".
                    val hot = dragging && swipeCrossed
                    val cueInk by animateColorAsState(
                        if (hot) Dx.Text else Dx.Muted,
                        if (calm) snap() else tween(VeraMotion.Dur.Calm, easing = LinearEasing),
                        label = "cue",
                    )
                    val acrossPx = with(density) { w.toPx() }
                    Row(
                        Modifier.heightIn(min = VeraSize.touch)
                            .clearAndSetSemantics {
                                contentDescription = "Go to $leaveTo"
                                role = Role.Button
                                onClick { drop(acrossPx); true }
                            }
                            .clip(RoundedCornerShape(VeraRadius.Control))
                            .veraPress(0.95f)
                            .clickable { drop(acrossPx) }
                            .padding(start = VeraSpace.sm, end = VeraSpace.md),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
                    ) {
                        Icon(VeraUiIcons.ArrowBack, contentDescription = null, tint = cueInk, modifier = Modifier.size(VeraSize.iconTiny))
                        Text(
                            if (hot) "Let go for $leaveTo" else leaveTo,
                            color = cueInk, style = MaterialTheme.typography.labelMedium, maxLines = 1,
                        )
                    }
                } else Spacer(Modifier.width(48.dp))
            }
            if (filter && !scoped && away < 1f)
                Box(
                    Modifier.offset { IntOffset((w - 56.dp).roundToPx(), filterY.roundToPx()) }.size(48.dp)
                        .then(if (away > 0f) Modifier.graphicsLayer { alpha = 1f - away; translationY = -awayLift * away } else Modifier),
                    contentAlignment = Alignment.Center,
                ) {
                    SearchFilterButton(count, onFilter)
                }
            over?.invoke(Modifier.offset { IntOffset(0, ctxY.roundToPx()) }.width(w).height(ctxH))
        }
    }
}

/**
 * A scoped grid's All · Films · Series and filter button: a row of the grid right under the bio card, as the
 * mockup's Person UI puts its pills (the Person UI design), and a pinned copy of it under the
 * box once that row scrolls under the header. Edge to edge ([SEARCH_SCOPE_TABS] tall), the tabs' first word on the gutter and the filter
 * button 8 dp from the right: where the header puts them on the other grids. [pinnedAt]: the pinned copy, that far
 * down on the header's ground. [enabled] false: laid out but not seen, tapped or read (the pinned copy while the row is
 * still in the grid, kept composed so its tabs' line doesn't slide in from the left each time it pins; the row while
 * it's under the header).
 */
@Composable
internal fun SearchScopeTabs(
    types: List<Pair<String, String>>,
    type: String,
    count: Int,
    onType: (String) -> Unit,
    onFilter: () -> Unit,
    modifier: Modifier = Modifier,
    pagerProgress: Float? = null,
    filter: Boolean = true,
    enabled: Boolean = true,
    pinnedAt: Dp? = null,
) {
    Box(
        modifier.then(if (pinnedAt != null) Modifier.offset { IntOffset(0, pinnedAt.roundToPx()) } else Modifier)
            .fillMaxWidth()
            .height(SEARCH_SCOPE_TABS)
            .then(if (pinnedAt != null && enabled) VeraLook.ground() else Modifier)
            .then(if (enabled) Modifier else Modifier.graphicsLayer { alpha = 0f }.clearAndSetSemantics {}),
    ) {
        if (types.isNotEmpty())
            Box(Modifier.padding(start = VeraSpace.tabsInset).fillMaxHeight(), contentAlignment = Alignment.CenterStart) {
                VeraTypeTabs(types, type, { if (enabled) onType(it) }, pagerProgress = pagerProgress, enabled = enabled)
            }
        if (filter && enabled)
            Box(Modifier.align(Alignment.CenterEnd).padding(end = VeraSpace.sm).size(48.dp), contentAlignment = Alignment.Center) {
                SearchFilterButton(count, onFilter)
            }
    }
}

/** Wider than the grid's item by [side] each way (the grid's own padding): edge to edge, as the header is */
internal fun Modifier.searchPastSides(side: Dp): Modifier = layout { m, c ->
    val s = side.roundToPx()
    val child = VeraSearchPastSidesLayout.childConstraints(c, s)
    val p = m.measure(child)
    if (!c.hasBoundedWidth) {
        layout(p.width, p.height) { p.place(0, 0) }
    } else {
        layout(c.maxWidth, p.height) { p.place(-s, 0) }
    }
}

internal object VeraSearchPastSidesLayout {
    fun childConstraints(
        parent: androidx.compose.ui.unit.Constraints,
        sidePx: Int,
    ): androidx.compose.ui.unit.Constraints {
        if (!parent.hasBoundedWidth) return parent
        val w = (parent.maxWidth + 2 * sidePx).coerceAtLeast(0)
        return parent.copy(minWidth = w, maxWidth = w)
    }
}

/**
 * Interactive Context Switcher sheet opened by tapping `● Feel-good ▾` (or any grid title in Search):
 * lets viewers jump straight to any Spotlight list, Popular now, or Mood. (Going back to all of Browse is the title's
 * swipe, its "← Browse" cue and its TalkBack action: main quest phase 2 took the "All of Browse" row out.)
 */
@Composable
internal fun SearchContextSheet(
    currentTitle: String,
    tmdb: Boolean,
    kids: Boolean,
    onPopular: () -> Unit,
    onSpot: (String) -> Unit,
    onMood: (VeraMood) -> Unit,
    currentMoodId: String? = null,
    moods: List<VeraMood> = veraMoods(kids),
    // (Search Home's "All moods": this sheet's mood list alone, titled Moods)
    moodsOnly: Boolean = false,
) {
    val view = LocalView.current
    Column(Modifier.fillMaxWidth().padding(bottom = VeraSpace.xxl)) {
        Text(
            if (moodsOnly) "Moods" else "Browse",
            color = Dx.Text,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = VeraSpace.xl, vertical = VeraSpace.md),
        )
        HorizontalDivider(color = VeraTokens.Hairline)
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(horizontal = VeraSpace.xl, vertical = VeraSpace.sm),
        ) {
            if (tmdb) {
                if (!moodsOnly) Text(
                    "SPOTLIGHT",
                    color = VeraTokens.TextTertiary,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(top = VeraSpace.sm, bottom = VeraSpace.sm),
                )
                if (!moodsOnly) VERA_SPOTS.forEach { sp ->
                    val on = currentTitle == sp.title
                    Row(
                        Modifier.fillMaxWidth()
                            .heightIn(min = 52.dp)
                            .veraPress(0.95f).clip(RoundedCornerShape(VeraRadius.Control))
                            .clickable {
                                VeraHaptics.tick(view)
                                onSpot(sp.key)
                            }
                            .padding(horizontal = VeraSpace.xs, vertical = VeraSpace.sm),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
                    ) {
                        Box(
                            Modifier.size(36.dp).clip(CircleShape).background(sp.dark),
                            contentAlignment = Alignment.Center,
                        ) { Box(Modifier.size(10.dp).clip(CircleShape).background(sp.light)) }
                        Column(Modifier.weight(1f)) {
                            Text(sp.title, color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = if (on) FontWeight.Bold else FontWeight.Medium)
                            Text(sp.line, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (on) Icon(VeraUiIcons.Check, contentDescription = "Selected", tint = Dx.Accent, modifier = Modifier.size(18.dp))
                    }
                }
                val popOn = currentTitle == "Popular now"
                if (!moodsOnly) Row(
                    Modifier.fillMaxWidth()
                        .heightIn(min = 52.dp)
                        .veraPress(0.95f).clip(RoundedCornerShape(VeraRadius.Control))
                        .clickable {
                            VeraHaptics.tick(view)
                            onPopular()
                        }
                        .padding(horizontal = VeraSpace.xs, vertical = VeraSpace.sm),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
                ) {
                    Box(
                        Modifier.size(36.dp).clip(CircleShape).background(Dx.Raised),
                        contentAlignment = Alignment.Center,
                    ) { Box(Modifier.size(10.dp).clip(CircleShape).background(Dx.Text)) }
                    Column(Modifier.weight(1f)) {
                        Text("Popular now", color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = if (popOn) FontWeight.Bold else FontWeight.Medium)
                        Text("What people are watching now", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (popOn) Icon(VeraUiIcons.Check, contentDescription = "Selected", tint = Dx.Accent, modifier = Modifier.size(18.dp))
                }

                if (!moodsOnly) Text(
                    "MOODS",
                    color = VeraTokens.TextTertiary,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(top = VeraSpace.lg, bottom = VeraSpace.sm),
                )
                moods.forEach { m ->
                    val on = if (!currentMoodId.isNullOrEmpty()) m.id == currentMoodId else currentTitle == m.name
                    Row(
                        Modifier.fillMaxWidth()
                            .heightIn(min = 52.dp)
                            .veraPress(0.95f).clip(RoundedCornerShape(VeraRadius.Control))
                            .clickable {
                                VeraHaptics.tick(view)
                                onMood(m)
                            }
                            .padding(horizontal = VeraSpace.xs, vertical = VeraSpace.sm),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
                    ) {
                        VeraMoodDisc(m, 18.dp)
                        Column(Modifier.weight(1f)) {
                            Text(m.name, color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = if (on) FontWeight.Bold else FontWeight.Medium)
                            val desc = m.line.ifEmpty { veraMoodDesc(m.name) }
                            if (desc.isNotEmpty()) Text(desc, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (on) Icon(VeraUiIcons.Check, contentDescription = "Selected", tint = Dx.Accent, modifier = Modifier.size(18.dp))
                    }
                }
            } else {
                val popOn = currentTitle == "Popular now"
                Row(
                    Modifier.fillMaxWidth()
                        .heightIn(min = 52.dp)
                        .veraPress(0.95f).clip(RoundedCornerShape(VeraRadius.Control))
                        .clickable {
                            VeraHaptics.tick(view)
                            onPopular()
                        }
                        .padding(horizontal = VeraSpace.xs, vertical = VeraSpace.sm),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
                ) {
                    Box(
                        Modifier.size(36.dp).clip(CircleShape).background(Dx.Raised),
                        contentAlignment = Alignment.Center,
                    ) { Box(Modifier.size(10.dp).clip(CircleShape).background(Dx.Text)) }
                    Column(Modifier.weight(1f)) {
                        Text("Popular now", color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = if (popOn) FontWeight.Bold else FontWeight.Medium)
                        Text("What people are watching now", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                    if (popOn) Icon(VeraUiIcons.Check, contentDescription = "Selected", tint = Dx.Accent, modifier = Modifier.size(18.dp))
                }
            }
        }
    }
}

/** The grid's first line: how many there are, and the order, its arrow turned when it's turned around (a tap opens the sheet's Sort tab) */
@Composable
internal fun SearchCountLine(
    count: String,
    sort: String,
    reverse: Boolean,
    words: String? = null,
    // (Categories picks a catalog here, not an order: its own word and a plain chevron)
    label: String = "Sort",
    icon: ImageVector = VeraUiIcons.ArrowDown,
    onSort: () -> Unit,
) {
    val calm = VeraCalm.current()
    val turnState = animateFloatAsState(if (reverse) 180f else 0f, if (calm) snap() else VeraMotion.dropletSpring, label = "order arrow")
    Row(Modifier.fillMaxWidth().heightIn(min = 36.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(count, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
        // (drawn 36 dp, touched 48; UX audit #10)
        val touch = remember { MutableInteractionSource() }
        Row(
            Modifier.veraTouchTarget(36.dp).veraPress(0.95f).clickable(touch, indication = null, onClick = onSort),
            verticalAlignment = Alignment.CenterVertically,
        ) { Row(
            Modifier.heightIn(min = 36.dp).clip(RoundedCornerShape(VeraRadius.Poster)).indication(touch, LocalIndication.current).padding(start = VeraSpace.md, end = VeraSpace.xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(sort, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
            Icon(
                icon, contentDescription = "$label: $sort${if (words != null) ", $words" else if (reverse) ", turned around" else ""}", tint = Dx.Muted,
                modifier = Modifier.padding(start = VeraSpace.xs).size(15.dp).graphicsLayer { rotationZ = turnState.value },
            )
        } }
    }
}

/** One of the viewer's own choices: a tap on it takes it off */
@Composable
private fun SearchChip(label: String, onRemove: () -> Unit) {
    // (drawn 30 dp, touched 48: the line keeps its height; UX audit #10)
    val touch = remember { MutableInteractionSource() }
    Box(Modifier.veraTouchTarget(30.dp).veraPress(0.94f).clickable(touch, indication = null, onClick = onRemove), contentAlignment = Alignment.Center) {
        Row(
            Modifier.heightIn(min = 30.dp).clip(RoundedCornerShape(VeraRadius.Poster)).background(VeraTokens.Surface1)
                .border(1.dp, VeraTokens.BorderSubtle, RoundedCornerShape(VeraRadius.Poster))
                .indication(touch, LocalIndication.current).padding(start = VeraSpace.md, end = VeraSpace.sm, top = VeraSpace.xs, bottom = VeraSpace.xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, color = Dx.Text, style = MaterialTheme.typography.bodySmall, maxLines = 1)
            Icon(VeraUiIcons.Close, contentDescription = "Remove $label", tint = Dx.Muted, modifier = Modifier.padding(start = VeraSpace.sm).size(15.dp))
        }
    }
}

/** The viewer's own choices in a line, each removable; Clear all with two or more */
@Composable
internal fun SearchChips(chips: List<Pair<String, () -> Unit>>, onClear: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(bottom = VeraSpace.sm),
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        chips.forEach { (label, remove) -> SearchChip(label, remove) }
        if (chips.size >= 2) {
            val touch = remember { MutableInteractionSource() }
            Box(Modifier.veraTouchTarget(30.dp).veraPress(0.95f).clickable(touch, indication = null, role = Role.Button, onClick = onClear), contentAlignment = Alignment.Center) {
                Text(
                    "Clear all", color = Dx.Text, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.heightIn(min = 30.dp).clip(RoundedCornerShape(VeraRadius.Poster)).indication(touch, LocalIndication.current).wrapContentHeight(Alignment.CenterVertically).padding(horizontal = VeraSpace.sm, vertical = VeraSpace.xs),
                )
            }
        }
    }
}
