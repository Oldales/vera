package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.shared.veraFade
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.foundation.shape.ZeroCornerSize
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.layout.fillMaxHeight
import com.notdxbi.dxbi.tv.phone.ui.shared.veraTouchTarget
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.indication
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import kotlinx.coroutines.launch
import com.notdxbi.dxbi.tv.phone.Airing
import com.notdxbi.dxbi.tv.phone.Continue
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import androidx.lifecycle.repeatOnLifecycle
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPrefetchOnScreen
import com.notdxbi.dxbi.tv.phone.ui.detail.veraPrefetchPress
import com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard
import com.notdxbi.dxbi.tv.phone.ui.home.veraRowMeta
import com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboardCard
import com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboardPlaceholder
import com.notdxbi.dxbi.tv.phone.ui.home.HomeFailure
import com.notdxbi.dxbi.tv.phone.ui.home.VeraHomeEntry
import com.notdxbi.dxbi.tv.phone.ui.home.VeraRowOptions
import com.notdxbi.dxbi.tv.phone.ui.home.veraMergeHomeOrder
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.home.veraArrangeHome
import com.notdxbi.dxbi.tv.phone.ui.home.VeraQuietHome
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus
import com.notdxbi.dxbi.tv.phone.ui.search.veraMoodGrid
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraWelcomePlay
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraWelcomeTitle
import com.notdxbi.dxbi.tv.phone.ui.settings.veraWelcomeRow
import com.notdxbi.dxbi.tv.phone.ui.settings.veraWelcomeSpace
import com.notdxbi.dxbi.tv.phone.ui.settings.veraWelcomeUnder
import com.notdxbi.dxbi.tv.phone.ui.shared.LocalVeraHoldLifted
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldBox
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldScrolls
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHomeHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHomeHeld
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHomeHold
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.drawRoundedFillAndBorder
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterWidth
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.veraShown
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/** What Home shows: everything, films only or series only */
enum class HomeFilter(val label: String) { All("Home"), Movies("Films"), Series("Series") }

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    stremio: Stremio,
    onOpen: (Title) -> Unit,
    onPlay: (Title) -> Unit,
    onResume: (Continue) -> Unit,
    onSeeAll: (String) -> Unit,
    onCategories: (String) -> Unit,
    onOpenSettings: (String) -> Unit = {},
    onEditHome: () -> Unit = {},
    onDownloads: () -> Unit = {},
) {
    val rows by stremio.rows.collectAsState()
    val continueWatching by stremio.continueWatching.collectAsState()
    val billboard by stremio.billboard.collectAsState()
    val veraBillboardReady by stremio.veraBillboardReady.collectAsState()
    val viewer by stremio.viewer.collectAsState()
    val who = viewer?.id
    val veraOnSeen = androidx.compose.runtime.remember(stremio, who) { { seen: List<Title> -> stremio.veraNoteSeen(who, seen) } }
    val forYou by stremio.forYou.collectAsState()
    val veraFresh by stremio.veraFresh.collectAsState()
    val veraMoodRows by stremio.veraMoodRows.collectAsState()
    val homeLayout by stremio.layout.collectAsState()
    val allRows by stremio.allRows.collectAsState()
    val veraRefreshing by stremio.veraRefreshing.collectAsState()
    val veraPullState = androidx.compose.material3.pulltorefresh.rememberPullToRefreshState()
    val airing by stremio.airing.collectAsState()
    // Vera: the hold menu (VeraHoldMenu.kt): the poster or Continue Watching card held, and the titles just marked
    // Not interested ("type:id"), gone from the rows at once
    var veraHeld by remember { mutableStateOf<VeraHomeHeld?>(null) }
    val veraGone = remember(who) { androidx.compose.runtime.mutableStateListOf<String>() }
    var filter by rememberSaveable { mutableStateOf(HomeFilter.All) }
    val list = rememberLazyListState()
    // the top bar darkens once Home scrolls under it
    val scrolled by remember { derivedStateOf { list.firstVisibleItemIndex > 0 || list.firstVisibleItemScrollOffset > 40 } }
    // the chips step aside while Home scrolls down and come back on the way up: more
    // of the rows on screen
    var chips by remember { mutableStateOf(true) }
    LaunchedEffect(list) {
        var lastIndex = 0
        var lastOffset = 0
        androidx.compose.runtime.snapshotFlow { list.firstVisibleItemIndex to list.firstVisibleItemScrollOffset }.collect { (i, o) ->
            val moved = i != lastIndex || kotlin.math.abs(o - lastOffset) > 24
            if (i == 0 && o < 40) chips = true
            else if (moved) chips = i < lastIndex || (i == lastIndex && o < lastOffset)
            if (moved) { lastIndex = i; lastOffset = o }
        }
    }

    fun fits(type: String) = when (filter) {
        HomeFilter.All -> true
        HomeFilter.Movies -> type == "movie"
        HomeFilter.Series -> type == "series"
    }

    // Vera: the welcome (VeraWelcome.kt), and whether the card leaves room for Continue Watching (VeraBillboard.fit)
    VeraWelcomePlay()
    val resume = remember(continueWatching, filter) { continueWatching.filter { fits(it.title.type) } }
    val slides = remember(billboard, filter) { billboard.filter { fits(it.type) } }
    val catalogs = remember(rows, filter) { rows.filter { fits(it.type) && it.state != Load.Err && (it.type == "movie" || it.type == "series" || it.items.isNotEmpty()) } }
    val ambiguousCatalogNames = remember(catalogs) { catalogs.groupingBy { it.name }.eachCount().filterValues { it > 1 }.keys }
    val veraWanted = remember(forYou, veraFresh, veraMoodRows, catalogs, who, homeLayout, filter) {
        val veraEntries = buildList<VeraHomeEntry> {
            forYou.takeIf { it?.first == who }?.second?.let { row ->
                val films = row.items.filter { it.type == "movie" && fits(it.type) }
                val series = row.items.filter { it.type != "movie" && fits(it.type) }
                if (films.isNotEmpty()) add(VeraHomeEntry.ForYouMovie(films))
                if (series.isNotEmpty()) add(VeraHomeEntry.ForYouSeries(series))
            }
            veraFresh.takeIf { it?.first == who }?.second?.let { row ->
                val items = row.items.filter { fits(it.type) }
                if (items.isNotEmpty()) add(VeraHomeEntry.NewForYou(row.name, items))
            }
            veraMoodRows.takeIf { it?.first == who }?.second.orEmpty().forEach { mRow ->
                val items = mRow.items.filter { fits(it.type) }
                if (items.isNotEmpty()) add(VeraHomeEntry.Mood(mRow, items))
            }
            catalogs.forEach { row ->
                if (row.state != Load.Ready || row.items.isNotEmpty()) add(VeraHomeEntry.Catalog(row))
            }
        }
        val canonicalVera = veraEntries.filter { it.layoutKey.startsWith("vera:") }.map { it.layoutKey }
        veraArrangeHome(
            items = veraEntries,
            layout = homeLayout,
            keyOf = { it.layoutKey },
            catalogRankOf = { _, i -> i },
            canonicalVeraOrder = canonicalVera,
            filterHidden = true,
        )
    }
    // Vera: rows that came while Home shows wait for the ones on screen to leave it, so nothing jumps
    // (VeraHomeQuiet.kt, vera/proofs/HomeQuietSpec.lean)
    val veraRules by stremio.veraRules.collectAsState()
    val veraHidden = veraRules?.takeIf { it.viewerId == who }?.hidden.orEmpty()
    val veraQuiet = remember { VeraQuietHome() }
    val veraResting by remember(list) {
        derivedStateOf { if (!veraQuiet.waiting.value || list.isScrollInProgress) null else list.layoutInfo.visibleItemsInfo.map { it.key } }
    }
    val orderedHome = remember(veraWanted, veraResting, veraRules, viewer?.kids, veraRefreshing) {
        veraQuiet.rows(veraWanted, Triple(who, filter, veraRefreshing), viewer?.kids == true, veraRules?.takeIf { it.viewerId == who }, homeLayout, list)
    }
    androidx.compose.runtime.SideEffect { veraQuiet.note() }
    val veraResume = resume.isNotEmpty()
    // Vera (main quest phase 1, audit #12): "Couldn't reach your addons" instead of loading rows forever, when every
    // addon row failed or 15 s passed with nothing loaded (HomeFailure, vera/proofs/HomeFailureSpec.lean)
    val veraAnyLoaded = remember(allRows, forYou, veraFresh, veraMoodRows, billboard, who) {
        allRows.any { it.state == Load.Ready && it.items.isNotEmpty() } ||
            forYou?.takeIf { it.first == who }?.second?.items?.isNotEmpty() == true ||
            veraFresh?.takeIf { it.first == who }?.second?.items?.isNotEmpty() == true ||
            veraMoodRows?.takeIf { it.first == who }?.second.orEmpty().any { it.items.isNotEmpty() } ||
            billboard.isNotEmpty()
    }
    val veraAllFailed = allRows.isNotEmpty() && allRows.all { it.state == Load.Err }
    var veraFail by remember(who) { mutableStateOf(HomeFailure.start(android.os.SystemClock.elapsedRealtime())) }
    LaunchedEffect(veraAllFailed) { veraFail = HomeFailure.observe(veraFail, veraAllFailed) }
    var veraNow by remember { androidx.compose.runtime.mutableLongStateOf(android.os.SystemClock.elapsedRealtime()) }
    LaunchedEffect(veraFail.since, veraAnyLoaded) {
        if (veraAnyLoaded) return@LaunchedEffect
        val left = veraFail.since + HomeFailure.WAIT_MS - android.os.SystemClock.elapsedRealtime()
        if (left > 0) kotlinx.coroutines.delay(left)
        veraNow = android.os.SystemClock.elapsedRealtime()
    }
    val veraFailing = HomeFailure.shows(veraFail, veraNow, veraAllFailed, veraAnyLoaded)
    // Vera (main quest phase 1, frame 8): a row's ⋮ moves it a step or hides it (with Undo), as Customise Home does
    var veraKeep by remember { mutableStateOf<Pair<String, Int>?>(null) }
    val veraCwIds = remember(continueWatching) { continueWatching.map { it.title.id }.toSet() }
    val veraScope = androidx.compose.runtime.rememberCoroutineScope()
    val veraContext = androidx.compose.ui.platform.LocalContext.current
    var veraPinThen by remember { mutableStateOf<(() -> Unit)?>(null) }
    var veraPinWrong by remember { mutableStateOf<String?>(null) }
    fun veraGate(go: () -> Unit) {
        veraScope.launch {
            when (stremio.veraLocked()) {
                null -> com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(veraContext, "Vera isn't ready yet. Try again in a moment.")
                false -> go()
                true -> if (stremio.veraUnlock(null)?.optBoolean("ok") == true) go() else veraPinThen = go
            }
        }
    }
    veraPinThen?.let { go ->
        com.notdxbi.dxbi.tv.phone.ui.settings.PinDialog("Settings need the parental PIN.", error = veraPinWrong, onCancel = { veraPinThen = null; veraPinWrong = null }) { pin ->
            veraPinWrong = null
            veraScope.launch {
                val r = stremio.veraUnlock(pin)
                if (r?.optBoolean("ok") == true) { veraPinThen = null; go() }
                else veraPinWrong = com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(r)
                    ?: "That isn't the parental PIN."
            }
        }
    }
    fun veraMove(entry: VeraHomeEntry, by: Int) {
        val keys = orderedHome.map { it.layoutKey }
        val from = keys.indexOf(entry.layoutKey)
        val to = from + by
        if (from < 0 || to !in keys.indices) return
        // (the row stays under the finger: Home scrolls by as much as it moved)
        veraKeep = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == entry.itemKey }?.let { entry.itemKey to it.offset }
        val next = keys.toMutableList().apply { add(to, removeAt(from)) }
        val now = stremio.layout.value
        stremio.veraSaveLayoutQuiet(now.copy(order = veraMergeHomeOrder(now.order, next)))
        veraQuiet.arranged(stremio.layout.value)
    }
    fun veraHide(key: String, name: String) {
        val now = stremio.layout.value
        stremio.veraSaveLayoutQuiet(now.copy(hidden = now.hidden + key))
        veraQuiet.arranged(stremio.layout.value)
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.offer(veraContext, "$name hidden", "Undo") {
            val back = stremio.layout.value
            stremio.veraSaveLayoutQuiet(back.copy(hidden = back.hidden - key))
            veraQuiet.arranged(stremio.layout.value)
        }
    }
    fun veraOptions(entry: VeraHomeEntry, name: String): VeraRowOptions {
        val i = orderedHome.indexOf(entry)
        return VeraRowOptions(
            name = name,
            meta = when (entry) {
                is VeraHomeEntry.ForYouMovie -> veraRowMeta("movie", "Vera")
                is VeraHomeEntry.ForYouSeries -> veraRowMeta("series", "Vera")
                is VeraHomeEntry.NewForYou -> veraRowMeta(null, "Vera")
                is VeraHomeEntry.Mood -> veraRowMeta(entry.row.filter.optString("type"), "Vera mood")
                is VeraHomeEntry.Catalog -> veraRowMeta(entry.row.type, entry.row.addon)
            },
            onUp = if (i > 0) ({ veraMove(entry, -1) }) else null,
            onDown = if (i in 0 until orderedHome.lastIndex) ({ veraMove(entry, 1) }) else null,
            onHide = { veraHide(entry.layoutKey, name) },
            onEditHome = { veraGate(onEditHome) },
        )
    }
    LaunchedEffect(orderedHome) {
        val keep = veraKeep ?: return@LaunchedEffect
        veraKeep = null
        androidx.compose.runtime.withFrameNanos { }
        val at = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == keep.first } ?: return@LaunchedEffect
        list.scrollBy((at.offset - keep.second).toFloat())
    }
    androidx.compose.runtime.SideEffect { VeraBillboard.withContinue.value = veraResume && !veraFailing }
    Box(Modifier.fillMaxSize().then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground(poster = false))) {
        // Vera (REV 86): pull down while at the top of Home to refresh Billboard, For you, Moods & catalogs
        androidx.compose.material3.pulltorefresh.PullToRefreshBox(
            isRefreshing = veraRefreshing,
            onRefresh = { stremio.veraPullRefresh() },
            state = veraPullState,
            modifier = Modifier.fillMaxSize(),
            indicator = {},
        ) {
        // Vera: Home tapped again in the tab bar: back to the top, gliding the last two rows (VeraGlide; the
        // welcome line comes back as the list reaches the top)
        val veraFade = remember { androidx.compose.animation.core.Animatable(1f) }
        val veraCalmTop = com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm.current()
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabTop.Follow("home") { com.notdxbi.dxbi.tv.phone.ui.shared.VeraGlide.list(list, veraCalmTop, veraFade) }
        VeraHoldScrolls(list, topPx = { VeraHomeHeader.bottom }) { // Vera: under Home's top bar as it is now, a held poster's menu scrolls Home for room, and back after (VeraHoldMenu.kt)
        LazyColumn(state = list, modifier = Modifier.veraFade(veraFade), contentPadding = PaddingValues(bottom = VeraSpace.xxl + LocalBarSpace.current)) {
            item(key = "spacer", contentType = "spacer") { Spacer(Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)).veraWelcomeSpace()) }

            if (!veraFailing && (slides.isNotEmpty() || !veraBillboardReady)) item(key = "billboard", contentType = "billboard") {
                if (slides.isNotEmpty()) VeraBillboardCard(
                    slides, onOpen, onPlay,
                    continueIds = veraCwIds,
                    scrolling = { list.isScrollInProgress },
                    onStopRotating = { done ->
                        veraGate {
                            veraScope.launch {
                                stremio.saveSetting("billboardInterval", "0")
                                com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(veraContext, "Billboard rotation turned off")
                                done()
                            }
                        }
                    },
                    onSessionResumeNotice = {
                        com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(veraContext, "Rotating for this visit")
                    },
                    onOpenBillboardSettings = { veraGate { onOpenSettings("Home") } },
                ) { stremio.veraBillboardSeconds() } // Vera: one card, its poster's colour around it
                else VeraBillboardPlaceholder()
                Spacer(Modifier.height(com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.billboardGap))
            }

            if (resume.isNotEmpty()) item(key = "continue", contentType = "continue") {
                ContinueRow(resume, onOpen = { onOpen(it.title) }, onResume = onResume, onHold = { veraHeld = VeraHomeHeld(it.title, it, stremio.viewer.value?.id) })
            }

            if (veraFailing) item(key = "failed", contentType = "failed") {
                // (centred in the room left above the bar: about half the screen under Continue Watching, the rest without)
                VeraHomeFailed(
                    Modifier.fillParentMaxHeight(if (resume.isNotEmpty()) .5f else .76f),
                    onRetry = {
                        veraFail = HomeFailure.retry(android.os.SystemClock.elapsedRealtime())
                        stremio.veraPullRefresh()
                    },
                    onDownloads = { veraGate(onDownloads) },
                )
            }

            if (!veraFailing && filter == HomeFilter.All && airing.isNotEmpty()) item(key = "airing", contentType = "airing") { AiringRow(airing) { onOpen(Title(it.id, "series", it.name)) } }

            // Vera (REV 84): unified ordered Home rows (Films/Series/New for you, pinned Moods, and addon catalogs)
            if (!veraFailing && orderedHome.isEmpty()) {
                items(3, contentType = { "loading" }) { PosterRow("", emptyList(), loading = true, onOpen = {}) }
            }
            if (!veraFailing) items(
                orderedHome,
                key = { it.itemKey },
                contentType = { entry ->
                    when (entry) {
                        is VeraHomeEntry.ForYouMovie, is VeraHomeEntry.ForYouSeries, is VeraHomeEntry.NewForYou -> "veraRow"
                        is VeraHomeEntry.Mood -> "moodRow"
                        is VeraHomeEntry.Catalog -> "catalogRow"
                    }
                },
            ) { entry ->
                Box(if (VeraCalm.current()) Modifier else Modifier.animateItem(
                    fadeInSpec = null,
                    placementSpec = androidx.compose.animation.core.tween(VeraMotion.Dur.Move, easing = VeraMotion.Standard),
                    fadeOutSpec = androidx.compose.animation.core.tween(VeraMotion.Dur.Ui, easing = VeraMotion.Accelerate),
                )) {
                when (entry) {
                    is VeraHomeEntry.ForYouMovie -> {
                        androidx.compose.runtime.CompositionLocalProvider(LocalVeraOnSeen provides veraOnSeen) {
                            PosterRow("Films for you", entry.items.veraShown(veraGone).veraShown(veraHidden), onLongClick = { veraHeld = VeraHomeHeld(it, who = stremio.viewer.value?.id) }, options = veraOptions(entry, "Films for you"), onOpen = onOpen)
                        }
                    }
                    is VeraHomeEntry.ForYouSeries -> {
                        androidx.compose.runtime.CompositionLocalProvider(LocalVeraOnSeen provides veraOnSeen) {
                            PosterRow("Series for you", entry.items.veraShown(veraGone).veraShown(veraHidden), onLongClick = { veraHeld = VeraHomeHeld(it, who = stremio.viewer.value?.id) }, options = veraOptions(entry, "Series for you"), onOpen = onOpen)
                        }
                    }
                    is VeraHomeEntry.NewForYou -> {
                        androidx.compose.runtime.CompositionLocalProvider(LocalVeraOnSeen provides veraOnSeen) {
                            PosterRow(entry.name, entry.items.veraShown(veraGone).veraShown(veraHidden), onLongClick = { veraHeld = VeraHomeHeld(it, who = stremio.viewer.value?.id) }, options = veraOptions(entry, entry.name), onOpen = onOpen)
                        }
                    }
                    is VeraHomeEntry.Mood -> {
                        val mRow = entry.row
                        androidx.compose.runtime.CompositionLocalProvider(LocalVeraOnSeen provides veraOnSeen) {
                            PosterRow(
                                mRow.name,
                                entry.items.veraShown(veraGone).veraShown(veraHidden),
                                onLongClick = { veraHeld = VeraHomeHeld(it, who = stremio.viewer.value?.id) },
                                onMore = {
                                    val openType = when (filter) {
                                        HomeFilter.Movies -> "movie"
                                        HomeFilter.Series -> "series"
                                        HomeFilter.All -> mRow.filter.optString("type", "all")
                                    }
                                    VeraSearchFocus.pendingMood = veraMoodGrid(mRow.filter, openType)
                                    onSeeAll("vera:mood:${mRow.id}")
                                },
                                options = veraOptions(entry, mRow.name),
                                onOpen = onOpen,
                            )
                        }
                    }
                    is VeraHomeEntry.Catalog -> {
                        val row = entry.row
                        val title = if (filter == HomeFilter.All) row.name + typeSuffix(row.type, row.name in ambiguousCatalogNames) else row.name
                        PosterRow(
                            title = title,
                            items = row.items.veraShown(veraGone).veraShown(veraHidden),
                            loading = row.state != Load.Ready,
                            onMore = row.discover?.let { link -> { onSeeAll(link) } },
                            onLongClick = { veraHeld = VeraHomeHeld(it, who = stremio.viewer.value?.id) },
                            options = veraOptions(entry, title),
                            onOpen = onOpen,
                        )
                    }
                }
                }
            }

            // Vera (main quest phase 1, frame 7): the last thing on Home is the way into Customise Home
            if (!veraFailing && orderedHome.isNotEmpty()) item(key = "editHome", contentType = "editHome") { VeraEditHomeEnd { veraGate(onEditHome) } }
        }
        }
        }

        var party by rememberSaveable { mutableStateOf(false) }
        if (party) PartySheet(stremio) { party = false }
        // Vera: the billboard holds still while the sheet is over Home
        androidx.compose.runtime.DisposableEffect(party) {
            com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard.covered.value = party
            onDispose { com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard.covered.value = false }
        }
        TopBar(scrolled, chips || filter != HomeFilter.All, filter, onFilter = { filter = it }, onParty = { party = true }, onCategories = {
            onCategories(if (filter == HomeFilter.Series) "series" else "movie")
        })
        androidx.compose.material3.pulltorefresh.PullToRefreshDefaults.Indicator(
            state = veraPullState,
            isRefreshing = veraRefreshing,
            modifier = Modifier.align(Alignment.TopCenter).windowInsetsPadding(WindowInsets.safeDrawing.only(androidx.compose.foundation.layout.WindowInsetsSides.Top + androidx.compose.foundation.layout.WindowInsetsSides.Horizontal)).padding(top = 92.dp),
            containerColor = Dx.Raised,
            color = Dx.Accent,
        )
        // Vera: the hold menu over Home, and its notes (VeraHoldMenu.kt)
        VeraHomeHold(stremio, veraHeld, onDismiss = { veraHeld = null }, onOpen = onOpen) { t, out ->
            val k = t.type + ":" + t.id
            if (out) veraGone.add(k) else veraGone.remove(k)
        }
    }
}

/** Stremio has a "Popular" row for films and one for series: say which */
private fun typeSuffix(type: String, ambiguous: Boolean) = if (!ambiguous) "" else when (type) {
    "movie" -> " Films"
    "series" -> " Series"
    else -> ""
}

@Composable
private fun TopBar(
    scrolled: Boolean,
    chips: Boolean,
    filter: HomeFilter,
    onFilter: (HomeFilter) -> Unit,
    onParty: () -> Unit,
    onCategories: () -> Unit,
) {
    // Vera: scrolled, the header is the theme's ground (Stremio's bar: its page's gradient); over the hero, a shade of the theme's background; over Home's card, the card's colour (VeraBillboard.header)
    val bg = Dx.Background
    val shade = remember(bg) { Brush.verticalGradient(listOf(bg.copy(alpha = 0.85f), Color.Transparent)) }
    // (TalkBack: the header is drawn over the rows but read first, the welcome before the billboard)
    Column(Modifier.semantics { isTraversalGroup = true; traversalIndex = -1f }.fillMaxWidth().then(VeraBillboard.header(scrolled, com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground(poster = false), shade)).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)).veraWelcomeUnder().onGloballyPositioned { VeraHomeHeader.bottom = it.boundsInWindow().bottom }) {
        // (main quest phase 4, D6: the shared screen header; the row keeps the welcome's 56 to 48 dp fold)
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraScreenHeader(
            title = null,
            modifier = Modifier.veraWelcomeRow(),
            titleContent = {
                if (filter == HomeFilter.All) VeraWelcomeTitle(scrolled) // Vera: VERA, then the welcome (VeraWelcome.kt)
                else Text(filter.label, color = Dx.Text, style = MaterialTheme.typography.headlineMedium, modifier = Modifier.veraPress(0.95f).clickable { onFilter(HomeFilter.All) })
            },
        ) {
            IconButton(modifier = Modifier.veraPress(0.92f), onClick = onParty) { Icon(VeraUiIcons.WatchParty, contentDescription = "Watch party", tint = Dx.Text) }
        }
        val calm = VeraCalm.current()
        androidx.compose.animation.AnimatedVisibility(
            visible = chips,
            enter = if (calm) androidx.compose.animation.EnterTransition.None
            else androidx.compose.animation.expandVertically(androidx.compose.animation.core.tween(VeraMotion.Dur.Ui, easing = VeraMotion.Decelerate)) +
                androidx.compose.animation.fadeIn(androidx.compose.animation.core.tween(VeraMotion.Dur.Ui, easing = VeraMotion.Decelerate)),
            exit = if (calm) androidx.compose.animation.ExitTransition.None
            else androidx.compose.animation.shrinkVertically(androidx.compose.animation.core.tween(VeraMotion.Dur.Ui, easing = VeraMotion.Accelerate)) +
                androidx.compose.animation.fadeOut(androidx.compose.animation.core.tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)),
        ) {
        Row(Modifier.padding(horizontal = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
            if (filter != HomeFilter.All) {
                Pill(selected = false, onClick = { onFilter(HomeFilter.All) }) { Icon(VeraUiIcons.Close, contentDescription = "All", tint = Dx.Text, modifier = Modifier.size(18.dp)) }
            }
            for (f in listOf(HomeFilter.Series, HomeFilter.Movies)) {
                if (filter == HomeFilter.All || filter == f) Pill(selected = filter == f, onClick = { onFilter(if (filter == f) HomeFilter.All else f) }) { Text(f.label, color = Dx.Text, style = MaterialTheme.typography.labelMedium) }
            }
            Pill(selected = false, onClick = onCategories) {
                Text("Browse", color = Dx.Text, style = MaterialTheme.typography.labelMedium)
                Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = Dx.Text, modifier = Modifier.size(18.dp))
            }
        }
        }
    }
}

@Composable
private fun Pill(selected: Boolean, onClick: () -> Unit, content: @Composable () -> Unit) {
    val view = androidx.compose.ui.platform.LocalView.current
    val calm = VeraCalm.current()
    val colorSpec = if (calm) androidx.compose.animation.core.snap<Color>() else VeraMotion.liquidColorSpec
    val bgState = androidx.compose.animation.animateColorAsState(
        if (selected) VeraTokens.FillStrong else VeraTokens.Surface1,
        colorSpec,
        label = "homePillBg",
    )
    val borderState = androidx.compose.animation.animateColorAsState(
        if (selected) VeraTokens.BorderStrong else VeraTokens.BorderBold,
        colorSpec,
        label = "homePillBorder",
    )
    // (main quest phase 1: drawn 36 dp, touched 48; the ripple stays inside the drawn pill)
    val press = remember { androidx.compose.foundation.interaction.MutableInteractionSource() }
    Box(
        Modifier
            .veraTouchTarget(VeraSize.chip)
            .veraPress(0.94f)
            .clickable(interactionSource = press, indication = null, role = Role.Button) {
                VeraHaptics.tick(view)
                onClick()
            },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier
                .height(VeraSize.chip)
                .clip(CircleShape)
                .drawBehind {
                    drawRoundedFillAndBorder(
                        fill = bgState.value,
                        border = borderState.value,
                        borderWidth = 1.dp,
                        cornerRadiusPx = size.height / 2f,
                    )
                }
                .indication(press, androidx.compose.material3.ripple())
                .padding(horizontal = VeraSpace.lg),
            verticalAlignment = Alignment.CenterVertically,
        ) { content() }
    }
}

/** Home's last item: Edit Home, a secondary button, and one line under it (main quest phase 1, frame 7) */
@Composable
private fun VeraEditHomeEnd(onEditHome: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = VeraSpace.gutter).padding(top = VeraSpace.sm)) {
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraButton("Edit Home", VeraUiIcons.Tune, onClick = onEditHome)
        Spacer(Modifier.height(VeraSpace.sm))
        Text("Reorder or hide rows.", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium)
    }
}

/** Home's "Couldn't reach your addons" (main quest phase 1, frame 10): a still, grey Lumi, what happened, Try again and Downloads */
@Composable
private fun VeraHomeFailed(modifier: Modifier, onRetry: () -> Unit, onDownloads: () -> Unit) =
    com.notdxbi.dxbi.tv.phone.ui.shared.VeraReachFailure(
        "None of them answered. Check your connection and try again. Downloads still play.",
        modifier,
        onRetry = onRetry,
        onDownloads = onDownloads,
    )

/** A title's logo, or its name set large when it has none or it won't load ([textSize] 0: nothing instead) */
@Composable
fun TitleArt(t: Title, modifier: Modifier, textSize: Int = 30, start: Boolean = false) {
    var failed by remember(t.logo) { mutableStateOf(t.logo == null) }
    if (!failed) {
        AsyncImage(model = t.logo, contentDescription = t.name, contentScale = ContentScale.Fit, alignment = if (start) Alignment.CenterStart else Alignment.Center, onError = { failed = true }, modifier = modifier)
    } else if (textSize > 0) {
        Text(t.name, color = Dx.Text, fontWeight = FontWeight.Black, fontSize = textSize.sp, lineHeight = (textSize + 4).sp, textAlign = if (start) TextAlign.Start else TextAlign.Center, maxLines = 3, overflow = TextOverflow.Ellipsis)
    }
}

/** One of a Continue Watching card's two buttons: the whole 48 dp slot is the target, the ripple stays the icon button's */
@Composable
private fun ContinueAction(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, modifier: Modifier, iconSize: androidx.compose.ui.unit.Dp = VeraSize.icon, onClick: () -> Unit) {
    Box(
        modifier
            .fillMaxHeight()
            .veraPress(0.92f)
            .clickable(
                interactionSource = remember { androidx.compose.foundation.interaction.MutableInteractionSource() },
                indication = androidx.compose.material3.ripple(bounded = false, radius = VeraSize.pressCircle / 2),
                role = Role.Button,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = label, tint = Dx.Muted, modifier = Modifier.size(iconSize)) }
}

@Composable
private fun ContinueRow(items: List<Continue>, onOpen: (Continue) -> Unit, onResume: (Continue) -> Unit, onHold: (Continue) -> Unit = {}) {
    // (Vera: how far down the play circles end in this row: VeraBillboard.fit)
    val veraReach = remember { VeraBillboard.Reach() }
    // The first title is the likeliest to be played: its streams are searched once Home has settled, on Wi-Fi only,
    // and again when the app comes back (VeraStreamsAhead)
    val veraFirst = items.firstOrNull()
    val veraContext = androidx.compose.ui.platform.LocalContext.current.applicationContext
    val veraLifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(veraFirst?.title?.id, veraFirst?.videoId, veraLifecycle) {
        val c = veraFirst ?: return@LaunchedEffect
        veraLifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.RESUMED) {
            kotlinx.coroutines.delay(2_500)
            while (!com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.ready) kotlinx.coroutines.delay(1_000)
            com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.search(veraContext, c.title.type, c.title.id, c.videoId, light = false)
        }
    }
    Column(Modifier.padding(bottom = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.rowBottom).onGloballyPositioned { veraReach.row = it; veraReach.measure() }) {
        RowHeader("Continue Watching")
        LazyRow(contentPadding = PaddingValues(horizontal = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter), horizontalArrangement = Arrangement.spacedBy(com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.posterGap)) {
            items(items, key = { it.title.id }, contentType = { "continueCard" }) { c ->
                // Vera: the card is held as a poster is, and its ⋮ opens the same menu (VeraHoldMenu.kt); a tap on it resumes
                val veraHandle = remember { VeraHoldHandle() }
                VeraPrefetchOnScreen(c.title)
                VeraHoldBox(Modifier.width(veraPosterWidth()).veraPrefetchPress(c.title, c.videoId), RoundedCornerShape(VeraRadius.Poster), onOpen = { onResume(c) }, onHold = { onHold(c) }, openLabel = if (c.progress > 0f) "Resume" else "Play", handle = veraHandle) {
                // (the copy lifted over the menu is in the menu's own window: it doesn't measure the play circle)
                val veraLifted = LocalVeraHoldLifted.current
                Column {
                    Box(Modifier.fillMaxWidth().aspectRatio(2f / 3f).clip(RoundedCornerShape(VeraRadius.Poster)).background(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.card())) {
                        Art(veraGridPoster(c.title.art), c.title.name, Modifier.fillMaxSize(), RoundedCornerShape(ZeroCornerSize))
                        // a play button over the art
                        Box(Modifier.align(Alignment.Center).size(44.dp).onGloballyPositioned { if (!veraLifted) { veraReach.circle = it; veraReach.measure() } }.clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)).border(1.5.dp, Color.White, CircleShape), contentAlignment = Alignment.Center) {
                            Icon(VeraUiIcons.Play, contentDescription = if (c.progress > 0f) "Resume" else "Play", tint = Color.White, modifier = Modifier.size(28.dp))
                        }
                        if (c.newEpisodes > 0) Text(
                            "NEW",
                            color = VeraTokens.OnLight,
                            style = MaterialTheme.typography.labelSmall,
                            modifier = Modifier.align(Alignment.TopStart).padding(VeraSpace.sm).clip(RoundedCornerShape(VeraRadius.Micro)).background(VeraTokens.LightSurface).padding(horizontal = VeraSpace.xs, vertical = VeraSpace.hair),
                        )
                        // (main quest phase 1: on the art's foot, inside its rounded clip, not under it)
                        ProgressLine(c.progress, Modifier.align(Alignment.BottomCenter).fillMaxWidth())
                    }
                    // Info and ⋮ each take half the card's width as in the beta, 48 dp tall (UX audit #10)
                    Row(Modifier.fillMaxWidth().height(VeraSize.touch), verticalAlignment = Alignment.CenterVertically) {
                        ContinueAction(VeraUiIcons.Info, "Details: ${c.title.name}", Modifier.weight(1f)) { onOpen(c) }
                        ContinueAction(VeraUiIcons.MoreVert, "More for ${c.title.name}", Modifier.weight(1f)) { veraHandle.open() }
                    }
                } }
            }
        }
    }
}

@Composable
private fun AiringRow(items: List<Airing>, onOpen: (Airing) -> Unit) {
    Column(Modifier.padding(bottom = VeraSpace.lg)) {
        RowHeader("Airing This Week")
        LazyRow(contentPadding = PaddingValues(horizontal = Gutter), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
            items(items, key = { it.id }, contentType = { "airingCard" }) { a ->
                Column(Modifier.width(240.dp).clickable { onOpen(a) }) {
                    Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f)) {
                        Art(a.still ?: a.background, a.name, Modifier.fillMaxSize())
                        Box(Modifier.fillMaxSize().clip(RoundedCornerShape(VeraRadius.Poster)).background(bottomScrim()))
                        if (a.out) Text(
                            "NEW EPISODE",
                            color = VeraTokens.OnLight,
                            style = MaterialTheme.typography.labelSmall,
                            modifier = Modifier.padding(VeraSpace.sm).clip(RoundedCornerShape(VeraRadius.Micro)).background(VeraTokens.LightSurface).padding(horizontal = VeraSpace.xs, vertical = VeraSpace.hair),
                        )
                        Text(a.name, color = Color.White, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.align(Alignment.BottomStart).padding(VeraSpace.sm))
                    }
                    Spacer(Modifier.height(VeraSpace.sm))
                    Text("S${a.season} · E${a.episode}${if (a.title.isNotEmpty()) " · ${a.title}" else ""}", color = Dx.Text, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("${a.whenText} · ${a.countdown}", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                }
            }
        }
    }
}
