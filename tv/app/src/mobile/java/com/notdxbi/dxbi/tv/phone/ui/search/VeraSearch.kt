package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import com.notdxbi.dxbi.tv.phone.ui.Dx
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DontMemoize
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.BuildConfig
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.net.VeraCollectionRules
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.ui.LocalBarSpace
import com.notdxbi.dxbi.tv.phone.ui.detail.RatingGallery
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraGestureGuide
import com.notdxbi.dxbi.tv.phone.ui.shared.veraHoldItem
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSnackbarHost
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberViewerScope
import com.notdxbi.dxbi.tv.playback.VeraGestures
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun VeraSearch(
    stremio: Stremio,
    query: String,
    onQuery: (String) -> Unit,
    onOpen: (Title) -> Unit,
    onPlay: (Title) -> Unit = onOpen,
    onBrowse: ((JSONObject) -> Unit)? = null,
    box: (@Composable (Modifier) -> Unit)? = null,
    // (the failure's second button: saved titles still play offline)
    onDownloads: () -> Unit = {},
) {
    val viewer by stremio.viewer.collectAsState()
    val viewerId = viewer?.id
    val viewerKids = viewer?.kids == true
    val scope = rememberViewerScope(viewerId)
    val appContext = LocalContext.current.applicationContext
    val focusManager = LocalFocusManager.current

    val initialOpen = remember(viewerId) { VeraSearchFocus.open.value.also { VeraSearchFocus.open.value = null } }
    var savedFilters by rememberSaveable(viewerId, stateSaver = searchJsonSaver) { mutableStateOf(initialOpen) }
    var savedSeeAll by rememberSaveable(viewerId) { mutableStateOf(initialOpen?.isNull("preset") == true) }
    var savedDropped by rememberSaveable(viewerId) { mutableStateOf(initialOpen?.isNull("preset") == true) }
    var savedOpenedType by rememberSaveable(viewerId) { mutableStateOf(initialOpen?.optString("type", "movie") ?: "movie") }
    var savedFromHome by rememberSaveable(viewerId) { mutableStateOf(initialOpen != null) }
    var savedRowTabs by rememberSaveable(viewerId, stateSaver = searchListSaver) { mutableStateOf<List<String>?>(null) }

    val keptGrid = remember(viewerId, viewerKids) {
        if (initialOpen != null) null
        else savedFilters?.let { SearchGridKept.of(veraSearchCacheKey(viewerId, it), viewerKids) }
    }

    suspend fun call(method: String, vararg args: Any?): JSONObject {
        val who = viewerId
        if (who != null && method != "veraSearchCancel") {
            for (attempt in 0 until 4) {
                val ans = stremio.veraCallForViewer(who, "phone.$method", *args) as? JSONObject
                if (ans != null) {
                    if (method == "veraSearchConfig") VeraFirstSeen.config(who, args.firstOrNull(), ans)
                    return ans
                }
                if (stremio.viewer.value?.id != who) throw CancellationException("Profile changed")
                if (attempt < 3) delay(1200)
            }
            throw IllegalStateException("Search did not answer. Try again.")
        }
        return stremio.veraCall("phone.$method", *args) as? JSONObject
            ?: throw IllegalStateException("Search did not answer. Try again.")
    }

    suspend fun callFor(who: String?, method: String, vararg args: Any?): JSONObject =
        stremio.veraCallForViewer(who, "phone.$method", *args) as? JSONObject
            ?: throw IllegalStateException("The profile changed. Try again.")

    val backendPort = remember(stremio, viewerId) {
        object : SearchBackendPort {
            // (both answers carry the saved prefs: the next launch knows whether Search opens at Home)
            override suspend fun callConfig(type: String): JSONObject = call("veraSearchConfig", type)
                .also {
                    if (type == "movie") {
                        SearchLaunchHint.note(appContext, viewerId, it.optJSONObject("prefs"))
                        SearchLaunchHint.noteTmdb(appContext, viewerId, it.optBoolean("tmdb"))
                    }
                }
            override suspend fun callPrefs(filters: JSONObject): JSONObject? = call("veraSearchPrefs", filters)
                .also { SearchLaunchHint.note(appContext, viewerId, it) }
            override suspend fun callBrowse(effective: JSONObject, page: Int, requestId: String): JSONObject =
                call("veraSearchBrowse", effective, page, requestId)
            override suspend fun callCancel(requestId: String) { call("veraSearchCancel", requestId) }
            override fun cachedGenres(viewerId: String?, type: String): List<JSONObject> = VeraFirstSeen.genres(viewerId, type)
            override fun isViewerStillActive(viewerId: String?, kids: Boolean): Boolean =
                stremio.viewer.value?.id == viewerId && (stremio.viewer.value?.kids == true) == kids
        }
    }

    val engine = remember(viewerId) {
        val seed = SearchSessionState.initial(viewerId, viewerKids, initialOpen, savedFilters, keptGrid).let { s ->
            if (initialOpen != null) s
            else s.copy(
                seeAll = savedSeeAll, dropped = savedDropped, openedType = savedOpenedType,
                fromHome = savedFromHome, rowTabs = keptGrid?.types ?: savedRowTabs,
            )
        }
        SearchSessionEngine(backendPort, seed)
    }
    val state by engine.stateFlow.collectAsState()
    val f = state.filters

    SideEffect {
        savedFilters = state.filters; savedSeeAll = state.seeAll; savedDropped = state.dropped
        savedOpenedType = state.openedType; savedFromHome = state.fromHome; savedRowTabs = state.rowTabs
    }

    var sheet by remember(viewerId) { mutableStateOf("") }
    var genresOpen by remember(viewerId) { mutableStateOf(false) }
    var contextSheet by remember(viewerId) { mutableStateOf(false) }
    var typedSheet by remember(viewerId) { mutableStateOf("") }
    var typedGenres by remember(viewerId) { mutableStateOf(false) }
    var touched by remember(viewerId) { mutableIntStateOf(0) }
    val nameSearch = rememberSaveable(viewerId) { onBrowse == null && VeraSearchFocus.named.also { VeraSearchFocus.named = false } }
    var held by remember(viewerId, query.trim()) { mutableStateOf<JSONObject?>(null) }
    val typedHoldRequest = remember(viewerId, query.trim()) { intArrayOf(0) }
    var people by remember(viewerId, query) { mutableStateOf<List<JSONObject>>(emptyList()) }
    var likeOf by remember(viewerId) { mutableStateOf<Title?>(null) }
    var likeRows by remember(viewerId) { mutableStateOf<List<JSONObject>?>(null) }
    var shelf by remember(viewerId) { mutableStateOf<Pair<String, List<JSONObject>>?>(null) }
    var recent by remember(viewerId) { mutableStateOf(VeraRecent.list(appContext, viewerId)) }

    val snackbar = remember(viewerId) { SnackbarHostState() }
    val activeSnackbar by rememberUpdatedState(snackbar)
    val grid = rememberSaveable(viewerId, saver = LazyGridState.Saver) { LazyGridState() }
    val watchedContext = remember(viewerId, query.trim(), f, likeOf, shelf) { Any() }
    val activeWatchedContext by rememberUpdatedState(watchedContext)

    LaunchedEffect(viewerId, viewerKids) { engine.syncKids(viewerKids) }
    LaunchedEffect(viewerId, viewerKids, state.reload) { engine.loadInitialConfig() }
    LaunchedEffect(initialOpen) {
        initialOpen?.let { o ->
            if (engine.state.filters !== o || !engine.state.fromHome) {
                likeOf = null; likeRows = null; shelf = null
                engine.dispatch(SearchSessionAction.OpenFromHome(o))
            }
        }
    }
    LaunchedEffect(state.keyed, state.config != null, f?.optString("sort")) {
        engine.dispatch(SearchSessionAction.SyncKeylessSort)
    }
    LaunchedEffect(f?.optString("type"), viewerId, viewerKids, state.reload) {
        f?.optString("type")?.let { engine.loadTypeConfig(it) }
    }
    LaunchedEffect(f?.toString(), state.page, state.reload, viewerId, viewerKids) {
        engine.loadBrowsePage(nameSearch = nameSearch)
    }
    LaunchedEffect(query, viewerId) {
        people = emptyList()
        if (query.trim().length >= 2) {
            delay(220)
            try { people = stremio.veraSearchShortcuts(query.trim()) }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { /* Addon title results still work without TMDB shortcuts. */ }
        }
    }

    val typedState = rememberTypedSearchState(
        stremio = stremio, appContext = appContext, viewerId = viewerId, query = query,
        reload = state.reload, touched = touched,
        prevRankedQuery = state.prevRankedQuery, prevRankedTitles = state.prevRankedTitles,
        onRecordRanked = { q, list -> engine.dispatch(SearchSessionAction.RecordTypedResults(q, list)) },
        callFor = { who, method, args -> callFor(who, method, *args) },
        homeType = f?.optString("type")?.takeIf { it == "all" || it == "movie" || it == "series" } ?: "all",
    )

    val nearEnd by remember(grid) {
        derivedStateOf {
            grid.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= grid.layoutInfo.totalItemsCount - 8 } == true
        }
    }
    val browsing = shelf == null && query.trim().length < 2 && !searchFirstScreen(query, likeOf, state.seeAll, f, state.error != null)
    LaunchedEffect(nearEnd, state.loading, state.rows.size, browsing) {
        if (browsing && nearEnd && !state.loading && state.more && !state.emptyHopLimitReached && state.error == null && likeOf == null) {
            engine.dispatch(SearchSessionAction.LoadMore)
        }
    }
    LaunchedEffect(likeOf?.id, state.reload, touched, viewerId, viewerKids) {
        likeRows = null
        val l = likeOf ?: return@LaunchedEffect
        likeRows = try {
            val r = stremio.veraMore(viewerId, l.type, l.id)
            if (stremio.viewer.value?.id != viewerId || (stremio.viewer.value?.kids == true) != viewerKids) return@LaunchedEffect
            VeraCollectionRules.searchMoreRows(r, l.id)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun holdWithMarks(o: JSONObject) {
        val id = o.optString("id")
        val request = ++typedHoldRequest[0]
        val who = viewerId
        val at = watchedContext
        scope.launch {
            try {
                val answer = callFor(who, "veraSearchMarks", JSONArray().put(id))
                if (typedHoldRequest[0] != request || activeWatchedContext !== at || stremio.viewer.value?.id != who) return@launch
                if (answer.optBoolean("loading")) {
                    snackbar.showSnackbar("Your library is still loading. Try again in a moment.")
                    return@launch
                }
                val mark = answer.getJSONObject("marks").getJSONObject(id)
                held = JSONObject(o.toString()).put("watched", mark.optBoolean("watched")).put("inLibrary", mark.optBoolean("inList"))
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (typedHoldRequest[0] == request && activeWatchedContext === at && stremio.viewer.value?.id == who) {
                    snackbar.showSnackbar("Couldn't load the title's actions. Try again.")
                }
            }
        }
    }

    fun switchType(type: String) {
        if (!engine.trySwitchTypeSync(type)) scope.launch { engine.switchType(type) }
    }

    fun openSheet(name: String) {
        genresOpen = name == "genres"
        sheet = if (name == "sort") "sort" else "filter"
    }

    fun backToFirst() {
        val res = engine.dispatch(SearchSessionAction.BackToFirst(hasLikeOf = likeOf != null))
        if (res.effects.any { it is SearchSessionEffect.ClearLikeOf }) likeOf = null
    }

    val openTyped: (Title) -> Unit = { t ->
        recent = VeraRecent.add(appContext, viewerId, query.trim(), t)
        stremio.veraNoteSignal(viewerId, "searchOpen", t.type, t.id, t.name)
        onOpen(t)
    }
    val playTyped: (Title) -> Unit = { t ->
        recent = VeraRecent.add(appContext, viewerId, query.trim(), t)
        onPlay(t)
    }

    val shelfShown = shelf != null && query.trim().length < 2
    // (before the first config: Home only if the saved prefs open there, else the plain ground, so neither screen flashes)
    val launchHome = remember(viewerId) { VeraFirstSeen.restore(appContext, viewerId); SearchLaunchHint.opensHome(appContext, viewerId) }
    val launchType = remember(viewerId) { SearchLaunchHint.type(appContext, viewerId) }
    val launchTmdb = remember(viewerId) { SearchLaunchHint.tmdb(appContext, viewerId) }
    val launchWait = f == null && state.error == null && !state.seeAll && likeOf == null && !shelfShown &&
        query.trim().length < 2 && (launchHome != true || launchType == null || launchTmdb == null)
    val homeTmdb = if (state.config == null) launchTmdb ?: state.tmdb else state.tmdb
    val firstShown = !shelfShown && !launchWait && searchFirstScreen(query, likeOf, state.seeAll, f, state.error != null)
    val gridMode = !shelfShown && !firstShown && !launchWait && query.trim().length < 2
    val gridScope = if (gridMode) f?.let(::searchScopeOf) else null

    val headerBinding = rememberSearchHeaderBinding(
        grid = grid, viewerId = viewerId, gridMode = gridMode, firstShown = firstShown,
        gridScope = gridScope, query = query, filters = f,
        keptRestored = f != null && keptGrid?.key == veraSearchCacheKey(viewerId, f),
        onOpenedTypeFromFirst = { engine.dispatch(SearchSessionAction.SetOpenedType(it)) },
    )
    val header = headerBinding.header

    val (sort, reverse) = veraShownSort(f?.optString("sort")?.ifEmpty { null } ?: "popular", f?.optBoolean("reverse") == true, state.installedGrid)
    fun namedOf(o: JSONObject): String? =
        o.optJSONObject("person")?.optString("name")?.ifEmpty { null }
            ?: (if (o.isNull("catalog")) null else state.config?.optJSONArray("catalogs").objects().find { it.optString("key") == o.optString("catalog") }?.optString("name"))
            ?: o.optJSONObject("genres")?.let { g ->
                g.keys().asSequence().filter { g.optInt(it) == 1 }.toList().singleOrNull()?.let { id -> searchGenreName(o, state.config, id) }
            }
    val ctx = veraGridContext(f ?: JSONObject(), state.seeAll && !state.dropped, viewerKids, sort, f?.let(::namedOf), reverse)
    val leftTitle = f?.takeIf { !it.isNull("preset") }?.let(::searchLeft)
        ?.let { veraGridContext(it, false, viewerKids, sort, namedOf(it), reverse).title }

    val currentType = state.currentType
    val homeTab = if (f == null) launchType ?: currentType else currentType
    val swipeTabs = searchGridTabs(f, state.rowTabs).map { it.first }
    val browsePager = key(gridMode) {
        rememberVeraTabPager(swipeTabs, currentType, onTo = @DontMemoize {
            header.showTabs()
            switchType(it)
        })
    }
    val tabProgress = if (gridMode) browsePager.progress else null
    val active = buildActiveFilterChips(f, state.config)
    val findPoster = rememberSearchPosterFinder(stremio)

    CompositionLocalProvider(LocalSearchPoster provides findPoster) {
        Box(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize()) {
                if (box != null && !gridMode) Spacer(Modifier.height(SEARCH_TOP_PLAIN))
                val shelfNow = shelf
                if (query.trim() == ":rating" && BuildConfig.DEV_GALLERY) {
                    RatingGallery()
                } else if (query.trim() == ":design" && BuildConfig.DEV_GALLERY) {
                    VeraSearchDesign()
                } else if (query.trim() == ":hints" && BuildConfig.DEV_GALLERY) {
                    // (dev builds: the swipe nudge's saved flag forgotten, so the next list that can go to Browse nudges again)
                    LaunchedEffect(Unit) { SearchSwipeHint.forget(appContext) }
                    Text(
                        "Swipe nudge reset: the next list that can go to Browse nudges once.",
                        color = Dx.Muted, style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.lg),
                    )
                } else if (query.trim() == ":launch" && BuildConfig.DEV_GALLERY) {
                    // (dev builds: Search's saved launch copy forgotten, so the next cold launch opens like the first after install)
                    LaunchedEffect(Unit) { SearchLaunchHint.clearAll(appContext) }
                    Text(
                        "Launch copy reset: the next cold launch opens Search like the first after install.",
                        color = Dx.Muted, style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.lg),
                    )
                } else if (query.trim().startsWith(":closeto ") && BuildConfig.DEV_GALLERY) {
                    // (dev builds: frame 4b's "Nothing called" with its Close to rows for the words after it, the addons
                    // skipped: they match most slips themselves, so the real section rarely shows)
                    val asked = query.trim().removePrefix(":closeto ").trim()
                    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                        SearchNoneMessage(VeraUiIcons.Search, "Nothing called “$asked”.", "Check the spelling, or try a person or a year.")
                        SearchCloseToSection(asked, viewerKids, openTyped)
                    }
                } else if (query.trim() == ":gestures" && BuildConfig.DEV_GALLERY) {
                    VeraGestureGuide(VeraGestures.state(appContext)) { onQuery("") }
                } else if (BuildConfig.DEV_GALLERY && query.trim() in setOf(":curtain", ":curtain-lumi", ":curtain-ember", ":curtain-ignite", ":curtain-happy", ":curtain-irritated", ":curtain-sad", ":curtain-timeout", ":curtain-flare", ":curtain-flare-f37", ":curtain-flare-f47", ":curtain-flare-f57", ":curtain-spiral")) {
                    val q = query.trim()
                    val cancels by com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.cancels.collectAsState()
                    val initialCancels = remember(q) { cancels }
                    // Exercise the REAL production edge-to-edge VeraStartingScreen() at the root of PhoneApp (no Dialog window shift).
                    LaunchedEffect(q) {
                        com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.end()
                        com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.previewForceStyle.value = when {
                            q == ":curtain" -> null
                            q.startsWith(":curtain-flare") -> "lumi_flare"
                            q == ":curtain-spiral" -> "lumi_spiral"
                            else -> "lumi"
                        }
                        com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.begin(
                            what = "Starting Torrentio 4K…",
                            titleName = "Dune: Part Two",
                            onRetry = {
                                com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.begin(
                                    what = "Starting Torrentio 4K…",
                                    titleName = "Dune: Part Two",
                                )
                            },
                        )
                        val stage = com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.activeStage.value
                        when (q) {
                            ":curtain-ember" -> stage?.setIntroPreviewTime(0.24f)
                            ":curtain-ignite" -> stage?.setIntroPreviewTime(1.02f)
                            ":curtain-flare-f37" -> stage?.setIntroPreviewTime(com.notdxbi.dxbi.tv.phone.ui.shared.LumiStagePhysics.flareFrameToSec(37f))
                            ":curtain-flare-f47" -> stage?.setIntroPreviewTime(com.notdxbi.dxbi.tv.phone.ui.shared.LumiStagePhysics.flareFrameToSec(47f))
                            ":curtain-flare-f57" -> stage?.setIntroPreviewTime(com.notdxbi.dxbi.tv.phone.ui.shared.LumiStagePhysics.flareFrameToSec(57f))
                            ":curtain-happy" -> stage?.setPreviewState(com.notdxbi.dxbi.tv.phone.ui.shared.LumiStageReaction.Happy, 0.70f)
                            ":curtain-irritated" -> stage?.setPreviewState(com.notdxbi.dxbi.tv.phone.ui.shared.LumiStageReaction.Irritated, 0.55f)
                            ":curtain-sad" -> stage?.setPreviewState(com.notdxbi.dxbi.tv.phone.ui.shared.LumiStageReaction.Sad, 0.65f)
                            ":curtain-timeout" -> com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.markTimedOut()
                        }
                    }
                    LaunchedEffect(cancels) {
                        if (cancels > initialCancels && !com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.timedOut.value) {
                            onQuery("")
                        }
                    }
                    androidx.compose.runtime.DisposableEffect(q) {
                        onDispose { com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.end() }
                    }
                } else if (shelfNow != null && query.trim().length < 2) {
                    Row(Modifier.padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.sm)) {
                        SearchPill(shelfNow.first, outlined = true) { shelf = null }
                    }
                    SearchGrid(shelfNow.second, grid, false, false, onOpen, @DontMemoize { holdWithMarks(it) }, {})
                } else if (launchWait) {
                    // (the plain ground: the saved screen comes with the first config)
                } else if (firstShown) {
                    SearchFirst(likeOf, likeRows, grid, { likeOf = it }, onOpen, @DontMemoize { holdWithMarks(it) }) {
                        val clearRecent = {
                            val before = recent
                            recent = VeraRecent.clear(appContext, viewerId)
                            scope.launch {
                                if (snackbar.showSnackbar("Recent searches cleared", "Undo", duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed) {
                                    recent = VeraRecent.restore(appContext, viewerId, before)
                                }
                            }
                            Unit
                        }
                        if (headerBinding.boxFocused && query.isEmpty() && recent.isNotEmpty() && WindowInsets.isImeVisible) {
                            VeraSearchRecent(recent, onQuery, clearRecent)
                        } else {
                            Column(Modifier.fillMaxSize()) {
                                val firstPager = rememberVeraTabPager(
                                    SEARCH_GRID_TYPES.map { it.first }, homeTab,
                                    onTo = @DontMemoize { t -> engine.state.filters?.let { if (it.optString("type") != t) engine.changeFilters(searchHomeOf(it).put("type", t)) } },
                                )
                                VeraTypeTabs(
                                    SEARCH_GRID_TYPES, homeTab,
                                    @DontMemoize { t -> engine.state.filters?.let { if (it.optString("type") != t) engine.changeFilters(searchHomeOf(it).put("type", t)) } },
                                    Modifier.padding(horizontal = VeraSpace.tabsInset), pagerProgress = firstPager.progress,
                                )
                                VeraTabPager(firstPager, Modifier.fillMaxSize(), enabled = f != null && sheet.isEmpty() && held == null) { pageType, _ ->
                                    if (pageType != homeTab) {
                                        VeraSearchFirstWaiting(homeTmdb, viewerId, viewerKids, pageType, recent)
                                    } else {
                                        VeraSearchFirstFor(
                                            stremio, viewer, homeTmdb, state.config, homeTab, state.rows, state.loading, state.reload + touched,
                                            call = { v -> call("veraSearchSpotlight", v) },
                                            onSpot = { spot, _ ->
                                                if (spot.key == "popular") engine.dispatch(SearchSessionAction.SetSeeAll(true))
                                                else engine.changeFilters(veraSpotFilters(spot.key)(searchHomeOf(engine.state.filters ?: JSONObject())))
                                            },
                                            onPreset = { transform -> engine.changeFilters(transform(searchHomeOf(engine.state.filters ?: JSONObject()))) },
                                            onAllGenres = { openSheet("genres") },
                                            recent = recent, onRecent = onQuery, onClearRecent = clearRecent, snackbar = snackbar,
                                        )
                                    }
                                }
                            }
                        }
                    }
                } else if (query.trim().length < 2) {
                    SearchBrowsePager(
                        stremio = stremio, state = state, active = active, sort = sort, reverse = reverse,
                        grid = grid, header = header, gridTopNow = headerBinding.gridTopNow, gridScope = gridScope,
                        scopeTabsPinned = headerBinding.scopeTabsPinned, browsePager = browsePager, tabProgress = tabProgress,
                        swipeEnabled = f != null && sheet.isEmpty() && !contextSheet && held == null && likeOf == null,
                        peerKeptFor = { pageType ->
                            val cur = f ?: return@SearchBrowsePager null
                            val names = engine.genreNamesOf(cur)
                            val cachedGenres = VeraFirstSeen.genres(viewerId, pageType)
                            if (names.isNotEmpty() && cachedGenres.isEmpty()) null
                            else SearchGridKept.of(veraSearchCacheKey(viewerId, searchTypeSwitch(cur, pageType, names, cachedGenres)), viewerKids)
                        },
                        onSwitchType = @DontMemoize { switchType(it) },
                        onOpenSheet = ::openSheet,
                        onChangeFilters = @DontMemoize { engine.changeFilters(it) },
                        onClearChoices = @DontMemoize { cur -> engine.changeFilters(veraClearChoices(cur, engine.state.gridSort())) },
                        onRetry = { engine.dispatch(SearchSessionAction.Retry) },
                        onLoadMore = { engine.dispatch(SearchSessionAction.LoadMore) },
                        onOpen = onOpen,
                        onHold = @DontMemoize { holdWithMarks(it) },
                    )
                } else {
                    SearchTypedResults(
                        typedState.results, query, state.config, people, typedState.ranked, typedState.exact,
                        typedState.typed, typedState.details, typedState.marks,
                        onFilters = typedState.onTypedChange,
                        onOpenFilters = { tab -> typedSheet = tab; typedGenres = false },
                        onOpen = openTyped, onPlay = playTyped,
                        onGenre = { g, type ->
                            scope.launch {
                                try {
                                    val c = call("veraSearchConfig", type)
                                    if (activeWatchedContext !== watchedContext || stremio.viewer.value?.id != viewerId) return@launch
                                    val genre = c.optJSONArray("genres").objects().find { it.optString("name").equals(g.optString("name"), true) }
                                    val cur = engine.state.filters
                                    if (genre != null && cur != null) {
                                        val next = searchHomeOf(cur).put("type", type).put("genres", JSONObject().put(genre.optString("id"), 1))
                                        if (onBrowse != null) onBrowse(next)
                                        else { engine.dispatch(SearchSessionAction.TypeConfigLoaded(c)); engine.changeFilters(next); onQuery("") }
                                    }
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    snackbar.showSnackbar(e.message ?: "Couldn't load genre")
                                }
                            }
                        },
                        onPerson = { person ->
                            if (engine.state.filters != null) {
                                val next = veraPersonGrid(
                                    person.optInt("id").takeIf { it > 0 }, person.optString("name"),
                                    person.optString("role").ifEmpty { null }, person.optString("photo").ifEmpty { null },
                                )
                                if (onBrowse != null) onBrowse(next) else { engine.changeFilters(next); onQuery("") }
                            }
                        },
                        settled = typedState.settled,
                        onHold = @DontMemoize { t ->
                            holdWithMarks(veraHoldItem(t))
                        },
                        onRetry = typedState.onRetry,
                        current = typedState.resultsCurrent,
                        answer = typedState.answerView,
                        recovering = typedState.recovering,
                        missedLine = typedState.missedLine,
                        onDownloads = onDownloads,
                        kids = viewerKids,
                        swipe = typedSheet.isEmpty() && held == null,
                    )
                }
            }
            if (gridMode && gridScope != null) {
                SearchScopeTabs(
                    searchGridTabs(f, state.rowTabs), currentType, searchChoiceCount(f),
                    @DontMemoize { switchType(it) }, { openSheet("filter") },
                    pagerProgress = tabProgress, enabled = headerBinding.scopeTabsPinned, pinnedAt = headerBinding.scopePinTop,
                )
            }
            if (!launchWait && (box != null || gridMode)) {
                SearchTop(
                    box = box, grid = gridMode, ctx = ctx, canLeave = f != null && !f.isNull("preset"),
                    folded = header.folded, settled = header.settled, shown = header.shown,
                    type = currentType, count = searchChoiceCount(f),
                    onType = @DontMemoize { switchType(it) },
                    onFilter = { openSheet("filter") },
                    onLeave = @DontMemoize { engine.dispatch(SearchSessionAction.LeaveList) },
                    leaveTo = leftTitle ?: "Browse",
                    types = searchGridTabs(f, state.rowTabs),
                    onBox = headerBinding.onFoldedBoxTap,
                    onSwitchContext = if (gridMode) { { contextSheet = true } } else null,
                    pagerProgress = if (gridMode) tabProgress else null,
                    scope = gridScope,
                    scopeInBox = query.isEmpty() && !headerBinding.boxFocused,
                    onScopeClear = @DontMemoize { backToFirst() },
                    // (a list's page opened from Search Home: its back arrow goes back there, as Back does)
                    onHome = if (gridMode && !state.fromHome && f != null && !f.isNull("preset")) ({ backToFirst() }) else null,
                )
            }
            VeraSnackbarHost(
                snackbar,
                Modifier.align(Alignment.BottomCenter)
                    .then(if (LocalBarSpace.current > 0.dp) Modifier.padding(bottom = LocalBarSpace.current) else Modifier.windowInsetsPadding(WindowInsets.navigationBars)),
            )
        }

        BackHandler(enabled = held != null || sheet.isNotEmpty() || contextSheet) {
            if (held != null) held = null else if (contextSheet) contextSheet = false else sheet = ""
        }
        BackHandler(enabled = held == null && !contextSheet && sheet.isEmpty() && shelf != null) { shelf = null }
        BackHandler(enabled = !state.fromHome && held == null && !contextSheet && sheet.isEmpty() && searchBackToFirst(query, likeOf, state.seeAll, f)) {
            backToFirst()
        }
        BackHandler(enabled = onBrowse == null && !nameSearch && held == null && !contextSheet && sheet.isEmpty() && typedSheet.isEmpty() && query.trim().length >= 2) {
            onQuery("")
            focusManager.clearFocus()
        }

        SearchSheetsHost(
            stremio = stremio, state = state, ctx = ctx, leftTitle = leftTitle,
            contextSheet = contextSheet, sheet = sheet, genresOpen = genresOpen,
            typedSheet = typedSheet, typedGenres = typedGenres, typed = typedState.typed,
            ranked = typedState.ranked, details = typedState.details, marks = typedState.marks, detailsState = typedState.detailsState,
            onDismissContext = { contextSheet = false },
            onOpenPopular = @DontMemoize { engine.dispatch(SearchSessionAction.OpenPopularNow) },
            onOpenSpot = @DontMemoize { key -> engine.dispatch(SearchSessionAction.OpenSpot(key)) },
            onOpenMood = @DontMemoize { m ->
                engine.dispatch(SearchSessionAction.OpenPreset(m.apply(searchHomeOf(engine.state.filters ?: JSONObject())), clearContextFlags = true))
            },
            onSheetChange = { sheet = it }, onGenresOpenChange = { genresOpen = it },
            onFiltersChange = @DontMemoize { engine.dispatch(SearchSessionAction.ApplyFilterSheet(it)) },
            onResetGrid = @DontMemoize { engine.dispatch(SearchSessionAction.ResetGrid) },
            onTypedSheetChange = { typedSheet = it }, onTypedGenresChange = { typedGenres = it }, onTypedChange = typedState.onTypedChange,
        )

        SearchHoldMenuHost(
            stremio = stremio, viewerId = viewerId, held = held, filters = engine.state.filters,
            shelf = shelf, watchedContext = watchedContext, activeWatchedContext = { activeWatchedContext },
            scope = scope, snackbar = snackbar, activeSnackbar = { activeSnackbar },
            call = { method, args -> call(method, *args) },
            callFor = { who, method, args -> callFor(who, method, *args) },
            editRow = { id, countHidden, edit ->
                touched++
                val undo = engine.editRow(id, countHidden, edit)
                val revert: () -> Unit = { touched++; undo() }
                revert
            },
            onDismiss = { held = null }, onShelfChange = { shelf = it }, onOpen = onOpen,
        )
    }
}

/** Clears or patches in-memory Search grid and typed-filter caches on account switch or title mutations. */
object VeraSearchMemory {
    fun onTitleHidden(viewerId: String?, titleType: String, titleId: String, hidden: Boolean) {
        SearchGridKept.onTitleHidden(viewerId, titleType, titleId, hidden)
    }
    fun onTitleWatched(viewerId: String?, titleType: String, titleId: String, watched: Boolean) {
        SearchGridKept.onTitleWatched(viewerId, titleType, titleId, watched)
    }
    fun clear() {
        SearchGridKept.clear()
        SearchTypedKept.clear()
    }
}

private val searchJsonSaver = Saver<JSONObject?, String>(
    save = { it?.toString() ?: "" },
    restore = { s -> if (s.isEmpty()) null else JSONObject(s) },
)

private val searchListSaver = Saver<List<String>?, String>(
    save = { it?.joinToString("\n") ?: "\u0000" },
    restore = { s -> if (s == "\u0000") null else if (s.isEmpty()) emptyList() else s.split("\n") },
)
