package com.notdxbi.dxbi.tv.phone.ui.library

import com.notdxbi.dxbi.tv.phone.ui.shared.veraFade
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberSavedViewer
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.search.SearchReachSheet
import android.view.HapticFeedbackConstants
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed
import com.notdxbi.dxbi.tv.phone.ui.veraUniqueKeys
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlin.math.roundToInt
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.LocalBarSpace
import com.notdxbi.dxbi.tv.phone.ui.VeraPosterCaption
import com.notdxbi.dxbi.tv.phone.ui.search.SEARCH_TOP_PLAIN
import com.notdxbi.dxbi.tv.phone.ui.search.SearchChips
import com.notdxbi.dxbi.tv.phone.ui.search.SearchCountLine
import com.notdxbi.dxbi.tv.phone.ui.search.SearchTop
import com.notdxbi.dxbi.tv.phone.ui.search.VeraGridContext
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearch
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus
import com.notdxbi.dxbi.tv.phone.ui.search.searchTopHeight
import com.notdxbi.dxbi.tv.phone.ui.search.searchTopSwipeMinY
import com.notdxbi.dxbi.tv.phone.ui.shared.OpenWhileEmpty
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldAction
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldMenu
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldScroll
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldTarget
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSnackbarHost
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabTop
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraGridHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberViewerScope
import com.notdxbi.dxbi.tv.phone.ui.shared.topPadding
import com.notdxbi.dxbi.tv.phone.ui.shared.veraColumns
import com.notdxbi.dxbi.tv.phone.ui.shared.veraHoldLine
import com.notdxbi.dxbi.tv.phone.ui.shared.veraItem
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/**
 * The Library tab. Title row: "Library", a magnifier and the filter button (with a count while filtering); the
 * magnifier opens the search line in place. All / Films / Series, then the count and the order (a tap opens Sort),
 * then the filters that are on as chips. A wall of posters, no names: a progress line in the accent while in
 * progress, a check and dimmed art when watched, an arrow when downloaded on this phone. The filter button opens
 * Filter (only / hide / off) and Sort (the chosen one again turns it around). Hold a poster: it lifts, the rest
 * dims, a short menu opens beside it. The list is this profile's whole library from the plugin (veraLibrarySearch
 * with all), filtered and ordered here. Search: library matches in the same wall; nothing in the library: "No
 * matches in your library. Showing results from your addons." then Search's own results, with Library's controls
 * stepping aside.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VeraLibrary(
    stremio: Stremio,
    onBack: (() -> Unit)?,
    onOpen: (Title) -> Unit,
    onPlay: (Title) -> Unit,
    onSearch: () -> Unit,
    onEditCategories: () -> Unit = {},
) {
    val context = LocalContext.current.applicationContext
    val view = LocalView.current
    val viewer by stremio.viewer.collectAsState()
    val viewerId = viewer?.id
    val scope = rememberViewerScope(viewerId)
    val snackbar = remember(viewerId) { SnackbarHostState() }
    // (what's kept across a rebuild (font size, rotation) is this profile's: not dropped while the profile is
    // still on its way back, UX audit #13)
    val savedFor = rememberSavedViewer(viewerId)
    // (the tab, by its key: All · Films · Series, or a group's, VeraLibraryModel.kt libraryTabs)
    var tabKey by rememberSaveable(savedFor) { mutableStateOf("all") }
    var choice by remember(viewer?.id) { mutableStateOf(LibraryChoice.get(context, viewer?.id)) }
    var sheet by remember(viewer?.id) { mutableStateOf(false) }
    // (the sheet opens on the tab it was left on)
    var sheetTab by rememberSaveable(savedFor) { mutableIntStateOf(0) }
    fun choose(c: LibraryChoice) {
        choice = c
        LibraryChoice.set(context, viewer?.id, c)
    }
    // (finished downloads: their titles are Downloaded)
    LaunchedEffect(Unit) { runCatching { com.notdxbi.dxbi.tv.Downloads.manager(context) } }
    val downloads by com.notdxbi.dxbi.tv.Downloads.items.collectAsState()
    val downloaded = remember(downloads) { downloads.filter { it.done }.map { it.metaId }.toSet() }

    // the whole library: asked when Library shows, again whenever the app comes back to the front or after a
    // change from the hold menu, and every 30 s while it's on screen (a title added or watched elsewhere)
    var all by remember(viewer?.id) { mutableStateOf(VeraLibraryMemory.all(viewer?.id)) }
    var allError by remember(viewer?.id) { mutableStateOf<String?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val watcher = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) reload++
        }
        lifecycle.addObserver(watcher)
        onDispose { lifecycle.removeObserver(watcher) }
    }
    // (a profile switched to: its library comes from Stremio's servers a moment, or on a slow network a while,
    // later. The plugin says "loading" while the saved library is still the last profile's, or is empty while
    // Stremio hasn't pulled it since the switch, or was just asked to sync it (search.js, libraryOnItsWay and
    // librarySync): asked again every second, the placeholders stay, for up to a minute. Titles that arrive
    // later show by themselves, when Stremio says so (below): they used to wait 30 s, or for Library to be left
    // and opened again, under "Make it yours")
    // (and only this viewer's titles: Stremio can be on another profile before the phone hears of it, as when a
    // slow switch the phone gave up on goes through later. Such an answer isn't shown; at the third, and every
    // tenth after, the app reads which profile is on, and Library starts again for it)
    // (Stremio's own word that the library changed asks again at once, as Stremio's own Library follows the
    // core's library: the profile switched, its library saved or downloaded. The timer is only the backstop)
    val stremioSaid = remember { kotlinx.coroutines.channels.Channel<Unit>(kotlinx.coroutines.channels.Channel.CONFLATED) }
    LaunchedEffect(Unit) {
        stremio.engine.events.collect { (event, _) -> if (event in VERA_LIBRARY_EVENTS) stremioSaid.trySend(Unit) }
    }
    LaunchedEffect(viewer?.id, reload) {
        val since = android.os.SystemClock.elapsedRealtime()
        var others = 0
        while (true) {
            var next = 30_000L
            // (what Stremio said before this ask is in its answer)
            stremioSaid.tryReceive()
            try {
                val r = stremio.veraCall("phone.veraLibrarySearch", "", true) as? JSONObject
                    ?: throw IllegalStateException("Library did not answer. Try again.")
                val items = r.optJSONArray("items").objects()
                val forOther = r.optString("viewer").let { it.isNotEmpty() && it != viewer?.id }
                val loading = forOther || r.optBoolean("loading") && android.os.SystemClock.elapsedRealtime() - since < 60_000
                if (forOther && ++others % 10 == 3) stremio.refreshExtras()
                // (an answer, even "still loading", ends a failure before it: the wall shows its loading state again)
                allError = null
                if (!loading) {
                    all = items
                    VeraLibraryMemory.keepAll(viewer?.id, items)
                }
                next = if (loading) 1_000L else 30_000L
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (all == null) stremio.engine.veraProblem("library", "load", e)
                allError = e.message
            }
            // (Stremio said the library changed: a moment for the rest of its burst of news, then ask)
            if (kotlinx.coroutines.withTimeoutOrNull(next) { stremioSaid.receive() } != null) delay(300)
        }
    }
    // (this viewer's categories: the tabs when grouped by them, the Add-to sheet's rows; read again with the library)
    val catsKept by VeraLibraryCategories.state.collectAsState()
    val cats = catsKept.takeIf { it.viewer == viewerId }?.list.orEmpty()
    LaunchedEffect(viewerId, reload) {
        try {
            VeraLibraryCategories.load(stremio, viewerId)
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            stremio.engine.veraProblem("library", "categories", e)
        }
    }

    var open by rememberSaveable(savedFor) { mutableStateOf(false) }
    var query by rememberSaveable(savedFor) { mutableStateOf("") }
    val focuser = remember { FocusRequester() }
    var focusNow by remember { mutableStateOf(false) }
    LaunchedEffect(focusNow) {
        if (focusNow) {
            runCatching { focuser.requestFocus() }
            focusNow = false
        }
    }
    // (the words the matches are for, so an answer for older words never shows under newer ones; kept per
    // profile: another profile's titles never show, not even while its own answer comes)
    var found by remember(viewer?.id) { mutableStateOf(VeraLibraryMemory.found(viewer?.id)) }
    var everywhere by rememberSaveable(savedFor) { mutableStateOf(false) }
    var error by remember(viewer?.id) { mutableStateOf<String?>(null) }
    val q = query.trim()
    // (the words "Search everywhere" was for: it ends only when they change, not when this asks again after Back
    // or on the app's return to the front)
    var everywhereFor by rememberSaveable(savedFor) { mutableStateOf(q) }
    val focus = LocalFocusManager.current
    LaunchedEffect(q, viewer?.id, reload) {
        if (q != everywhereFor) {
            everywhere = false
            everywhereFor = q
        }
        error = null
        if (q.length < 2) {
            found = null
            return@LaunchedEffect
        }
        delay(250)
        try {
            // (still the last profile's library, just after a switch, or another viewer's answer: asked again,
            // for up to 60 s as the wall waits; another viewer's titles never show)
            var r: JSONObject
            var tries = 0
            while (true) {
                r = stremio.veraCall("phone.veraLibrarySearch", q) as? JSONObject
                    ?: throw IllegalStateException("Library search did not answer. Try again.")
                val forOther = r.optString("viewer").let { it.isNotEmpty() && it != viewer?.id }
                if (!r.optBoolean("loading") && !forOther) break
                // (not "no matches", which would search the addons instead: it says what's going on)
                if (++tries >= 60) throw IllegalStateException("Your library is still loading. Try again in a moment.")
                delay(1_000)
            }
            found = q to r.optJSONArray("items").objects()
            found?.let { VeraLibraryMemory.keepFound(viewer?.id, it) }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            stremio.engine.veraProblem("library", "search", e)
            error = e.message
        }
    }
    val rawMatches = found?.takeIf { it.first == q }?.second
    // nothing in the library has the words (or the viewer asked for everywhere): Search's own results
    val external = open && q.length >= 2 && (everywhere || rawMatches?.isEmpty() == true)
    LaunchedEffect(q, external, viewer?.id) { if (external && !VeraSearchFocus.kept(stremio, q)) VeraSearchFocus.search(stremio, q) }
    fun close() {
        query = ""
        open = false
        everywhere = false
        focus.clearFocus()
    }
    BackHandler(enabled = open) { if (everywhere) everywhere = false else close() }
    // (picking titles for categories: one holder, apart from the header and posters that show it. Back leaves it)
    val selection = remember(viewerId) { LibrarySelection() }
    BackHandler(enabled = selection.on) { selection.leave() }
    var addTo by remember(viewerId) { mutableStateOf(false) }

    val list0 = all
    // (All · Films · Series, or the groups once grouped: the statuses, or the categories then Default)
    val types = remember(choice.group, cats) { libraryTabs(choice.group, cats) }
    val type = types.indexOfFirst { it.first == tabKey }.coerceAtLeast(0)
    // (a category deleted or renamed elsewhere, or the group changed: its tab is gone, the first one shows)
    LaunchedEffect(types) { if (types.none { it.first == tabKey }) tabKey = types[0].first }
    // (the wall's pages, one per tab: the phone's one tab swipe, VeraTabPager.kt; the tab follows a swipe once it settles)
    val tabPager = rememberVeraTabPager(types.map { it.first }, types[type].first) { key ->
        if (types.any { it.first == key }) tabKey = key
    }
    val pagerState = tabPager.pager
    val gridAll = rememberSaveable(savedFor, saver = LazyGridState.Saver) { LazyGridState() }
    val gridMovies = rememberSaveable(savedFor, saver = LazyGridState.Saver) { LazyGridState() }
    val gridSeries = rememberSaveable(savedFor, saver = LazyGridState.Saver) { LazyGridState() }
    // (a group's tabs: a scroll each while Library shows)
    val gridOthers = remember(savedFor) { mutableMapOf<String, LazyGridState>() }
    val grids = types.map { (key, _) ->
        when (key) {
            "all" -> gridAll
            "movie" -> gridMovies
            "series" -> gridSeries
            else -> gridOthers.getOrPut(key) { LazyGridState() }
        }
    }
    val grid = grids[pagerState.currentPage.coerceIn(0, grids.lastIndex)]
    // (another profile: its wall starts at the top, on All, as its type does. Only on a real change: this runs
    // again each time Library comes back (after a title's page), and would throw away where it was left)
    var wallViewer by rememberSaveable { mutableStateOf(viewerId) }
    val pageSeen = remember(viewerId) { intArrayOf(pagerState.currentPage) }
    LaunchedEffect(viewerId) {
        if (wallViewer == viewerId) return@LaunchedEffect
        wallViewer = viewerId
        tabKey = types[0].first
        pageSeen[0] = 0
        tabPager.jumpTo(types[0].first)
        grids.forEach { it.scrollToItem(0) }
    }
    val calm = VeraCalm.current()
    var gridBox by remember { mutableStateOf<Rect?>(null) }
    val posterAt = remember(viewer?.id) { mutableMapOf<String, LayoutCoordinates>() }
    var held by remember(viewer?.id) { mutableStateOf<Held?>(null) }
    val barSpace = LocalBarSpace.current
    val density = LocalDensity.current

    // The header is Search's grid header (SearchTop, VeraGridHeader.kt), 100% scroll-driven with HorizontalPager.
    // (compact all the time, main quest Phase 4: the folded header from the first frame, the grid at 232 dp)
    val header = rememberVeraGridHeader(grid, viewer?.id, keepBox = open, compact = true)
    val gridTop = header.topPadding()
    // (Library tapped again in the tab bar: back to the top, the header open again)
    val topFade = remember { androidx.compose.animation.core.Animatable(1f) }
    val calmTop = com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm.current()
    VeraTabTop.Follow("library") { header.reset(); com.notdxbi.dxbi.tv.phone.ui.shared.VeraGlide.grid(grid, calmTop, topFade) }
    // (Library double-tapped in the tab bar: its Filter/Sort/Group sheet, on the tab used last)
    VeraTabTop.takeSheet("library") { sheet = true }
    // (the header follows the page under the finger: each type's grid has its own scroll)
    LaunchedEffect(pagerState.currentPage) {
        if (pageSeen[0] != pagerState.currentPage) {
            pageSeen[0] = pagerState.currentPage
            header.syncToGrid(showTabsIfScrolled = true)
        }
    }
    // (another group: its first tab, at the top, the header back as it was)
    val groupSeen = remember(viewerId) { arrayOf(choice.group) }
    LaunchedEffect(choice.group) {
        if (groupSeen[0] == choice.group) return@LaunchedEffect
        groupSeen[0] = choice.group
        tabKey = types[0].first
        header.reset()
        grids.forEach { it.scrollToItem(0) }
    }
    // (a tap on a tab, or Show all types: the pages slide there, VeraTabPager)
    fun goToType(index: Int) {
        tabKey = types[index.coerceIn(0, types.lastIndex)].first
    }
    val grouped = choice.group != "none"
    // (picking titles: Library's title row leaves (150 ms, up 8 dp) and the selection's arrives (200 ms, 100 ms
    // later, from 8 dp lower); back the other way on leaving. Reduced motion: a 120 ms cross-fade, no lift)
    // (Settings → Library → Selecting titles: Tab bar (the default) puts ✕, the count and Confirm in the tab bar, and the
    // header, its tabs and sort stay as they are; Header puts them in the title row)
    val barStyle = VeraLook.librarySelect.value == "tabbar"
    val inHeader = selection.on && !barStyle
    val awayState = androidx.compose.animation.core.animateFloatAsState(
        if (inHeader) 1f else 0f,
        when {
            calm -> androidx.compose.animation.core.tween(com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Dur.Calm)
            inHeader -> androidx.compose.animation.core.tween(com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Dur.Exit, easing = com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Accelerate)
            else -> androidx.compose.animation.core.tween(com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Dur.Ui, delayMillis = LIBRARY_SELECT_DELAY, easing = com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Decelerate)
        },
        label = "library away",
    )
    val selectState = androidx.compose.animation.core.animateFloatAsState(
        if (selection.on) 1f else 0f,
        when {
            calm -> androidx.compose.animation.core.tween(com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Dur.Calm)
            selection.on -> androidx.compose.animation.core.tween(com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Dur.Ui, delayMillis = LIBRARY_SELECT_DELAY, easing = com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.EaseOut)
            else -> androidx.compose.animation.core.tween(com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Dur.Exit, easing = com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Accelerate)
        },
        label = "library selection",
    )
    // (Tab bar style: the bar shows the picking while Library does, and gives it back when Library goes. Watched as a
    // snapshot flow, not read in a SideEffect: reads there aren't tracked, so a range select left the bar on the old count
    // until something else redrew Library)
    val barStyleNow by rememberUpdatedState(barStyle)
    LaunchedEffect(selection) {
        snapshotFlow { if (barStyleNow && selection.on) selection.count else -1 }.collect { n ->
            if (n >= 0)
                com.notdxbi.dxbi.tv.phone.ui.shared.VeraSelectBar.show(n, onCancel = { selection.leave() }, onConfirm = { if (selection.count > 0) addTo = true })
            else com.notdxbi.dxbi.tv.phone.ui.shared.VeraSelectBar.hide()
        }
    }
    androidx.compose.runtime.DisposableEffect(Unit) { onDispose { com.notdxbi.dxbi.tv.phone.ui.shared.VeraSelectBar.hide() } }
    val away = awayState.value
    val ctx = remember(open) { VeraGridContext("Library", if (open) "Searching your saved titles" else "Titles you saved", null) }
    val box: @Composable (Modifier) -> Unit = { at ->
        // (picking titles: the magnifier leaves with the title row, and isn't there to tap under the selection's row)
        if (away < 1f)
            LibraryBox(
                at.then(if (away > 0f) Modifier.graphicsLayer { alpha = 1f - away } else Modifier),
                open, header.folded, query, { query = it }, focuser, onFocused = { open = true }, onClose = { close() }, onDone = { focus.clearFocus() },
            )
    }

    // the count and the order on one line (a tap opens Sort), then the filters that are on as chips: Search's, and
    // they scroll away with the posters
    val countLine: @Composable (String) -> Unit = { text ->
        SearchCountLine(text, LIBRARY_SORTS.getValue(choice.sort).first, !choice.down, sortWords(choice.sort, choice.down)) { sheetTab = 1; sheet = true }
    }
    // (the filters that apply now: Films and Series only while grouped, the statuses not while grouped by them)
    val chips = choice.active.mapNotNull { key ->
        val v = choice.filters[key] ?: 0
        val name = LIBRARY_TYPE_FILTERS[key] ?: LIBRARY_FILTERS[key] ?: key
        if (v == 0) null
        else ((if (v > 0) "Only: " else "Hide: ") + name) to { choose(choice.copy(filters = choice.filters + (key to 0))); view.tick() }
    }
    val chipsLine: @Composable () -> Unit = {
        if (chips.isNotEmpty()) SearchChips(chips) { choose(choice.cleared()); view.tick() }
    }
    val typeLists = remember(list0, types, cats) {
        types.map { (key, _) -> list0?.filter { libraryInTab(key, it, cats) } }
    }
    val typeList = typeLists.getOrNull(type)
    val pageLists = remember(typeLists, choice, downloaded) {
        typeLists.map { list -> list?.let { libraryShown(it, choice, downloaded) } }
    }
    val shownList = pageLists.getOrNull(type)
    val countText = when {
        shownList == null && allError == null -> "Loading…"
        shownList == null -> ""
        else -> "${shownList.size} ${if (shownList.size == 1) "title" else "titles"}"
    }
    val headerHeight = if (external) SEARCH_TOP_PLAIN else searchTopHeight(header.folded, header.settled, header.shown, fontScale = density.fontScale)

    // (what the wall shows: a mark's reply opens the title's page only if it still shows the same, as Search's does.
    // REV 53, the review's finding: a late failure opened the old title over the next search or tab)
    val watchedContext = remember(viewerId, tabKey, q, choice) { Any() }
    val activeWatchedContext by androidx.compose.runtime.rememberUpdatedState(watchedContext)
    val swipeOn = held == null && !sheet && !external
    val swipeMinY = with(density) { searchTopSwipeMinY(header.folded, header.settled, header.shown, fontScale = density.fontScale).toPx() }
    val pagerActive = !external && ((open && q.length >= 2 && error == null && rawMatches != null) || (!open && list0 != null && list0.isNotEmpty()))
    val pagerProgress = if (pagerActive) tabPager.progress else null
    Box(Modifier.fillMaxSize()) {
        // the wall
        Box(
            Modifier.fillMaxSize().onGloballyPositioned { at ->
                // (the usable area starts under the header as it is now)
                val r = at.boundsInWindow()
                gridBox = Rect(r.left, r.top + with(density) { headerHeight.toPx() }, r.right, r.bottom)
            },
        ) {
            val list = list0
            val bottom = 24.dp + barSpace
            val wall: @Composable (List<JSONObject>, String, @Composable () -> Unit, LazyGridState, Int) -> Unit = { titles, count, foot, pageGrid, pageIdx ->
                val titleKeys = remember(titles) {
                    veraUniqueKeys(titles) { o ->
                        val t = o.optString("type")
                        val i = o.optString("id")
                        if (t.isBlank() || i.isBlank()) "" else "t:$t:$i"
                    }
                }
                LazyVerticalGrid(
                    columns = GridCells.Fixed(veraColumns()),
                    state = pageGrid,
                    contentPadding = PaddingValues(start = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, end = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, top = gridTop, bottom = bottom),
                    horizontalArrangement = Arrangement.spacedBy(com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.posterGap),
                    verticalArrangement = Arrangement.spacedBy(com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gridRowGap),
                    modifier = Modifier.fillMaxSize().veraFade(topFade).then(if (pageIdx == pagerState.currentPage) Modifier.nestedScroll(header.connection) else Modifier),
                ) {
                    item(key = "count", span = { GridItemSpan(maxLineSpan) }, contentType = "count") { countLine(count) }
                    if (chips.isNotEmpty()) item(key = "chips", span = { GridItemSpan(maxLineSpan) }, contentType = "chips") { chipsLine() }
                    itemsIndexed(titles, key = { i, _ -> titleKeys[i] }, contentType = { _, _ -> "poster" }) { _, o ->
                        val t = remember(o) { Title.from(o) }
                        val itemAnim = veraItem()
                        val onPosterHold = { view.tick(HapticFeedbackConstants.LONG_PRESS); held = Held(o, t, viewerId) }
                        val pickId = o.optString("id")
                        val onPick = { selection.toggle(pickId); view.tick() }
                        // (a long press while picking: every title from the first ticked through this one, in this tab's order)
                        val onRange = { selection.rangeTo(pickId, titles.map { it.optString("id") }); view.tick() }
                        val tickShown = selectState.value
                        val showLabels = choice.showTitles || VeraLook.posterLabels.value
                        if (showLabels) {
                            Column(itemAnim.fillMaxWidth()) {
                                LibraryPoster(
                                    t, o, o.optString("id") in downloaded, lifted = false,
                                    modifier = Modifier.fillMaxWidth().onGloballyPositioned { posterAt["$pageIdx:${t.id}"] = it },
                                    onOpen = onOpen,
                                    onHold = onPosterHold,
                                    selecting = selection.on,
                                    selected = selection.shown(pickId),
                                    onToggle = onPick,
                                    onRange = onRange,
                                    tickShown = tickShown,
                                )
                                VeraPosterCaption(t.name, t.year)
                            }
                        } else {
                            LibraryPoster(
                                t, o, o.optString("id") in downloaded, lifted = false,
                                modifier = itemAnim.onGloballyPositioned { posterAt["$pageIdx:${t.id}"] = it },
                                onOpen = onOpen,
                                onHold = onPosterHold,
                                selecting = selection.on,
                                selected = selection.shown(pickId),
                                onToggle = onPick,
                                onRange = onRange,
                                tickShown = tickShown,
                            )
                        }
                    }
                    item(key = "foot", span = { GridItemSpan(maxLineSpan) }, contentType = "foot") { foot() }
                }
            }
            // what shows instead of the wall (loading, empty, nothing fits): under the header, with the same
            // count line and chips
            val plain: @Composable (String, Boolean, LazyGridState, @Composable ColumnScope.() -> Unit) -> Unit = { count, active, pageGrid, content ->
                Column(Modifier.fillMaxSize().padding(top = gridTop)) {
                    if (active) header.OpenWhileEmpty()
                    else LaunchedEffect(Unit) { pageGrid.scrollToItem(0) }
                    Column(Modifier.padding(horizontal = VeraSpace.gutter)) {
                        countLine(count)
                        chipsLine()
                    }
                    content()
                }
            }
            when {
                // search: library matches, filtered-out matches, or Search's own results
                open && q.length >= 2 && external -> Column(Modifier.fillMaxSize()) {
                    // (the box is drawn over the top, by SearchTop: room for it)
                    Spacer(Modifier.height(SEARCH_TOP_PLAIN))
                    if (!everywhere) Text("No matches in your library. Showing results from your addons.", color = Dx.Muted, style = MaterialTheme.typography.labelMedium, fontWeight = androidx.compose.ui.text.font.FontWeight.Normal, modifier = Modifier.padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.hair))
                    LibraryRow("Back to your library", VeraUiIcons.ArrowBack) { if (everywhere) everywhere = false else close() }
                    // (a person or genre picked there opens on Search, as it would from Search: its grid lives there)
                    VeraSearch(stremio, query, { query = it }, onOpen, onPlay, onBrowse = { next ->
                        val who = viewerId
                        // (a person's grid is a list of its own, which Search's saved choices drop when it opens:
                        // handed over as Home's See all is, so Search opens on it, not on its first screen)
                        if (!next.isNull("preset")) {
                            if (stremio.viewer.value?.id == who) {
                                VeraSearchFocus.open.value = next
                                onSearch()
                            }
                        } else scope.launch {
                            try {
                                stremio.veraCallForViewer(who, "phone.veraSearchPrefs", next)
                                if (stremio.viewer.value?.id != who) return@launch
                                onSearch()
                            } catch (e: Exception) {
                                if (e is CancellationException) throw e
                                error = e.message
                            }
                        }
                    })
                }
                open && q.length >= 2 && error != null -> {
                    header.OpenWhileEmpty()
                    LibraryEmpty(
                        "Library search didn’t load.",
                        error.orEmpty().ifBlank { "Check your connection and try again." },
                        "Retry",
                        Modifier.padding(horizontal = VeraSpace.gutter),
                        top = gridTop + 40.dp,
                    ) { error = null; reload++ }
                }
                open && q.length >= 2 && rawMatches == null -> plain("", true, grid) { LibraryPlaceholders(bottom) }
                open && q.length >= 2 -> VeraTabPager(tabPager, Modifier.fillMaxSize(), enabled = swipeOn, minY = swipeMinY) { _, pageIndex ->
                    val pageKey = types.getOrNull(pageIndex)?.first ?: "all"
                    val raw = remember(rawMatches, pageKey, cats) { rawMatches.orEmpty().filter { libraryInTab(pageKey, it, cats) } }
                    val shown = remember(raw, choice, downloaded) { libraryShown(raw, choice, downloaded, best = true) }
                    val pageGrid = grids[pageIndex.coerceIn(0, grids.lastIndex)]
                    val everywhereRow: @Composable () -> Unit = { LibraryRow("Search everywhere for “$q”", VeraUiIcons.Search, inGrid = true) { everywhere = true } }
                    val inLibrary = librarySearchCount(shown.size, raw.size)
                    if (shown.isEmpty())
                        plain(librarySearchCount(0, raw.size), pageIndex == pagerState.currentPage, pageGrid) {
                            Column(Modifier.fillMaxSize().padding(horizontal = VeraSpace.gutter)) {
                                val pageName = types.getOrNull(pageIndex)?.second.orEmpty()
                                if (raw.isEmpty() && pageIndex != 0 && !grouped) {
                                    LibraryEmpty("No ${pageName.lowercase()} match “$q”.", "Try all types, or search everywhere.", "Show all types", top = 40.dp) {
                                        goToType(0)
                                    }
                                } else if (raw.isEmpty() && pageIndex != 0) {
                                    LibraryEmpty("Nothing in $pageName matches “$q”.", "Try ${types[0].second}, or search everywhere.", "Show ${types[0].second}", top = 40.dp) {
                                        goToType(0)
                                    }
                                } else if (raw.isEmpty()) {
                                    LibraryEmpty("Nothing in $pageName matches “$q”.", "Swipe to the other tabs, or search everywhere.", "Search everywhere", top = 40.dp) {
                                        everywhere = true
                                    }
                                } else {
                                    LibraryEmpty("Saved, but hidden.", "Your library has ${if (raw.size == 1) "a match" else "${raw.size} matches"}. Your filters hide ${if (raw.size == 1) "it" else "them"}.", "Clear filters", top = 40.dp) {
                                        choose(choice.cleared())
                                    }
                                    if (pageIndex != 0) LibraryRow(if (grouped) "Show ${types[0].second}" else "Show all types", VeraUiIcons.LibraryOff, inGrid = true) { goToType(0) }
                                }
                                everywhereRow()
                            }
                        }
                    else wall(shown, inLibrary, everywhereRow, pageGrid, pageIndex)
                }
                open -> { header.OpenWhileEmpty(); Text("Type two letters to search your ${list?.size ?: 0} titles.", color = Dx.Muted, style = MaterialTheme.typography.labelMedium, fontWeight = androidx.compose.ui.text.font.FontWeight.Normal, modifier = Modifier.padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = gridTop + VeraSpace.hair)) }
                // the library
                list == null && allError != null -> { header.OpenWhileEmpty(); LibraryEmpty("Library didn’t load.", "Check your connection and try again.", "Retry", Modifier.padding(horizontal = VeraSpace.gutter), top = gridTop + 40.dp) { allError = null; reload++ } }
                list == null -> plain(countText, true, grid) { LibraryPlaceholders(bottom) }
                list.isEmpty() -> { header.OpenWhileEmpty(); LibraryEmpty("Make it yours.", "Titles you add with My List, and what you start watching, gather here.", "Find titles", Modifier.padding(horizontal = VeraSpace.gutter), top = gridTop + 40.dp) { onSearch() } }
                else -> VeraTabPager(tabPager, Modifier.fillMaxSize(), enabled = swipeOn, minY = swipeMinY) { _, pageIndex ->
                    val shown = pageLists.getOrNull(pageIndex).orEmpty()
                    val pageGrid = grids[pageIndex.coerceIn(0, grids.lastIndex)]
                    val pageKey = types.getOrNull(pageIndex)?.first.orEmpty()
                    val pageName = types.getOrNull(pageIndex)?.second.orEmpty()
                    val pageCountText = "${shown.size} ${if (shown.size == 1) "title" else "titles"}"
                    if (shown.isEmpty())
                        plain(pageCountText, pageIndex == pagerState.currentPage, pageGrid) {
                            Column(Modifier.fillMaxSize().padding(horizontal = VeraSpace.gutter)) {
                                if (choice.count == 0 && pageIndex != 0 && !grouped) {
                                    LibraryEmpty("No ${pageName.lowercase()} yet.", "$pageName you add with My List, or start watching, show here.", "Show all types", top = 40.dp) {
                                        goToType(0)
                                    }
                                } else if (choice.count == 0 && grouped) {
                                    // (a group's empty tab: what puts titles there, and a way to the first tab or the categories)
                                    val hint = when {
                                        pageKey == LIBRARY_DEFAULT_TAB -> "Every title is in a category. Titles in none show here."
                                        pageKey.startsWith("c:") -> "Hold a poster and choose Add to category."
                                        else -> "Titles show here as you watch."
                                    }
                                    if (pageIndex != 0)
                                        LibraryEmpty("Nothing in $pageName yet.", hint, "Show ${types[0].second}", top = 40.dp) { goToType(0) }
                                    else if (choice.group == "categories")
                                        LibraryEmpty("Nothing in $pageName yet.", hint, "Edit categories", top = 40.dp) { onEditCategories() }
                                    else
                                        LibraryEmpty("Nothing in $pageName yet.", hint, "Find titles", top = 40.dp) { onSearch() }
                                } else {
                                    LibraryEmpty("Nothing fits these filters.", if (pageIndex != 0) "Clear them, or show ${if (grouped) types[0].second else "all types"}." else "Clear them to see your titles.", "Clear filters", top = 40.dp) {
                                        choose(choice.cleared())
                                    }
                                    if (pageIndex != 0) LibraryRow(if (grouped) "Show ${types[0].second}" else "Show all types", VeraUiIcons.LibraryOff, inGrid = true) { goToType(0) }
                                }
                            }
                        }
                    else wall(shown, pageCountText, {}, pageGrid, pageIndex)
                }
            }
        }
        // the header, over the top: the same one as Search's grid (typed results: just the box)
        SearchTop(
            box, !external, ctx, canLeave = false,
            folded = header.folded, settled = header.settled, shown = header.shown,
            type = types[type].first, count = choice.count,
            onType = { key -> if (types.any { it.first == key }) tabKey = key },
            onFilter = { sheet = true },
            onLeave = {},
            onBox = {
                // (the magnifier while scrolled: the box opens where it is, with the keyboard; it folds again once
                // the posters move on a little)
                header.unfold()
                open = true
                focusNow = true
            },
            types = types,
            onBack = onBack,
            filter = !external,
            pagerProgress = pagerProgress,
            away = away,
            tabsHidden = inHeader,
            screenTitle = true,
            over = if (!barStyle && (selection.on || selectState.value > 0f)) { at ->
                LibrarySelectHeader(
                    selection.count, selectState.value,
                    onCancel = { selection.leave() },
                    onConfirm = { if (selection.count > 0) addTo = true },
                    modifier = at,
                )
            } else null,
        )
        // (sideways there's no bar's room: clear of the bottom edge, where touches go nowhere, all the same)
        VeraSnackbarHost(
            snackbar,
            Modifier.align(Alignment.BottomCenter)
                .then(if (barSpace > 0.dp) Modifier.padding(bottom = barSpace) else Modifier.windowInsetsPadding(WindowInsets.navigationBars)),
        )
    }

    val sheetCounts = remember(typeList, downloaded, sheet, choice.group) {
        if (!sheet) emptyMap()
        else {
            val base = typeList.orEmpty()
            choice.active.associateWith { k -> base.count { libraryHas(k, it, downloaded) } }
        }
    }
    if (sheet)
        // (Search's Filter/Sort sheet: rests at half the screen, grows to 70% before its list scrolls, same on both tabs)
        SearchReachSheet(
            sortHeight = VeraSize.librarySort,
            onDismiss = { sheet = false },
            onBack = { sheet = false },
        ) { reach ->
            LibrarySheet(
                choice, sheetTab, { sheetTab = it },
                counts = sheetCounts,
                reach = reach,
                onChoose = {
                    choose(it)
                    view.tick()
                },
                hasCategories = cats.isNotEmpty(),
                onEditCategories = {
                    sheet = false
                    onEditCategories()
                },
            )
        }

    // "Add N titles to": Done saves, closes, and ends picking; a failed save keeps the picks for another try
    if (addTo && selection.on)
        LibraryAddToSheet(
            stremio, viewerId, selection.ids,
            library = remember(list0) { list0.orEmpty().map { it.optString("id") }.toSet() },
            onDismiss = { addTo = false },
        ) { saved, undo, message ->
            addTo = false
            if (saved) {
                selection.leave()
                // (R2e: after the sheet and the leave motion, what was done, with Undo putting the categories back)
                if (undo != null && message != null) scope.launch {
                    kotlinx.coroutines.delay(if (calm) com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Dur.Calm.toLong() else LIBRARY_SNACK_AFTER)
                    if (snackbar.showSnackbar(message, "Undo", duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed &&
                        !VeraLibraryCategories.save(stremio, viewerId, undo)
                    ) snackbar.showSnackbar("Couldn't undo. Try again in a moment.")
                }
            } else scope.launch { snackbar.showSnackbar("Couldn't save categories. Try again.") }
        }

    // (another profile: the last one's Undo goes, and so does its open menu)
    LaunchedEffect(viewer?.id) { snackbar.currentSnackbarData?.dismiss(); held = null; selection.leave(); addTo = false }

    held?.let { h ->
        // (the shared hold menu, VeraHoldMenu.kt: Library's, now everywhere a poster can be held)
        val target = remember(h) {
            VeraHoldTarget(posterAt["${pagerState.currentPage}:${h.t.id}"], RoundedCornerShape(VeraRadius.Poster), VeraHoldScroll(grid, scope) { 0f }) { LibraryPoster(h.t, h.o, h.t.id in downloaded, lifted = true) }
        }
        val onWatched: () -> Unit = {
            held = null
            // (marked where it is, as Stremio's own hold menu does, with Undo; the title's page only when it can't be:
            // dx.bi's own viewers, or no addon has its details. REV 49: it always opened the page before)
            val to = !h.o.optBoolean("watched")
            val who = h.viewerId
            val at = watchedContext
            scope.launch {
                try {
                    val r = stremio.veraCall("phone.veraSearchWatched", h.o, to, who) as? JSONObject
                    if (stremio.viewer.value?.id != who) return@launch
                    if (r?.optBoolean("direct") != true) { if (activeWatchedContext === at) onOpen(h.t); return@launch }
                    view.tick(CONFIRM)
                    reload++
                    if (snackbar.showSnackbar(if (to) "${h.t.name} marked as watched" else "${h.t.name} marked as not watched", "Undo", duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed) {
                        val undone = try {
                            val result = stremio.veraCall("phone.veraSearchWatched", h.o, !to, who, true) as? JSONObject
                            result?.optBoolean("direct") == true
                        } catch (e: Exception) {
                            if (e is CancellationException) throw e
                            false
                        }
                        if (undone) reload++
                        else snackbar.showSnackbar("Couldn't undo. Try again in a moment.")
                    }
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    if (stremio.viewer.value?.id == who && activeWatchedContext === at) onOpen(h.t)
                }
            }
        }
        val onRemove: () -> Unit = {
            held = null
            view.tick(CONFIRM)
            val who = h.viewerId
            scope.launch {
                try {
                    val removed = stremio.veraCallForViewer(who, "phone.veraSearchList", h.o, false) as? JSONObject
                    if (stremio.viewer.value?.id != who) return@launch
                    check(removed?.optBoolean("ok") == true) { "Couldn't remove from My List" }
                    reload++
                    // (Undo only for the profile that did it: after a switch it would act on the other one)
                    if (snackbar.showSnackbar("${h.t.name} removed from My List", "Undo", duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed &&
                        stremio.viewer.value?.id == who) {
                        val undone = stremio.veraCallForViewer(who, "phone.veraSearchList", h.o, true) as? JSONObject
                        if (stremio.viewer.value?.id != who) return@launch
                        check(undone?.optBoolean("ok") == true) { "Couldn't undo. Try again in a moment." }
                        reload++
                    }
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    snackbar.showSnackbar(e.message ?: "Couldn't change My List")
                }
            }
        }
        val onHide: () -> Unit = {
            held = null
            view.tick(CONFIRM)
            val who = h.viewerId
            scope.launch {
                try {
                    val hidden = stremio.veraCallForViewer(who, "phone.veraHide", h.t.type, h.t.id, h.t.name, h.t.poster, true) as? JSONObject
                    if (stremio.viewer.value?.id != who) return@launch
                    check(hidden?.optBoolean("hidden") == true) { "Couldn't hide the title" }
                    reload++
                    if (snackbar.showSnackbar("${h.t.name} won't show again", "Undo", duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed &&
                        stremio.viewer.value?.id == who) {
                        val undone = stremio.veraCallForViewer(who, "phone.veraHide", h.t.type, h.t.id, h.t.name, h.t.poster, false) as? JSONObject
                        if (stremio.viewer.value?.id != who) return@launch
                        check(undone?.optBoolean("hidden", true) == false) { "Couldn't undo. Try again in a moment." }
                        reload++
                    }
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    snackbar.showSnackbar(e.message ?: "Couldn't hide the title")
                }
            }
        }
        val line = veraHoldLine(
            h.t.type, null,
            when {
                h.o.optBoolean("watched") -> "Watched"
                // (REV 140: nothing of what's playing begun, as the next episode Continue Watching moved on to: no "0% in")
                h.o.optBoolean("started") -> (h.o.optDouble("progress", 0.0) * 100).roundToInt().takeIf { it > 0 }?.let { "$it% in" } ?: "In progress"
                else -> null
            },
            if (h.t.id in downloaded) "Downloaded" else null,
        )
        // Add to category: picking starts with this title ticked. In the menu's header (the default) or as a row
        // under Remove from My List, as Settings › Library says (VeraLook.libraryAddTo)
        val addToCategory = VeraHoldAction("Add to category", VeraUiIcons.Tag) {
            held = null
            if (stremio.viewer.value?.id == h.viewerId) selection.start(h.o.optString("id"))
        }
        val asRow = VeraLook.libraryAddTo.value == "row"
        VeraHoldMenu(
            target, h.t.name, line,
            listOfNotNull(
                VeraHoldAction(if (h.o.optBoolean("watched")) "Mark as not watched" else "Mark as watched", VeraUiIcons.Check, onWatched),
                VeraHoldAction("Remove from My List", VeraUiIcons.Remove, onRemove),
                addToCategory.takeIf { asRow },
                VeraHoldAction("Not interested", VeraUiIcons.EyeOff, onHide),
            ),
            onDismiss = { held = null },
            area = gridBox,
            headerAction = addToCategory.takeIf { !asRow },
        )
    }
}
