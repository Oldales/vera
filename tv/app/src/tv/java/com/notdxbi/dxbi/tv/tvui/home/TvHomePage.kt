package com.notdxbi.dxbi.tv.tvui.home

import android.net.Uri
import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import com.notdxbi.dxbi.tv.phone.Continue
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.home.HomeFailure
import com.notdxbi.dxbi.tv.phone.ui.home.VeraHomeEntry
import com.notdxbi.dxbi.tv.phone.ui.home.VeraQuietHome
import com.notdxbi.dxbi.tv.phone.ui.home.titles
import com.notdxbi.dxbi.tv.phone.ui.home.veraHomeRows
import com.notdxbi.dxbi.tv.phone.ui.search.VeraMoodSpec
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus
import com.notdxbi.dxbi.tv.phone.ui.search.searchHomeOf
import com.notdxbi.dxbi.tv.phone.ui.search.veraMoodGrid
import com.notdxbi.dxbi.tv.phone.ui.search.veraRowGridPure
import com.notdxbi.dxbi.tv.phone.ui.search.veraTypeGrid
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.veraShown
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvClearBar
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvPlay
import com.notdxbi.dxbi.tv.tvui.TvShell
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvBack
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvColumn
import com.notdxbi.dxbi.tv.tvui.focus.TvColumnScope
import com.notdxbi.dxbi.tv.tvui.focus.TvGroup
import com.notdxbi.dxbi.tv.tvui.focus.TvHere
import com.notdxbi.dxbi.tv.tvui.focus.TvItem
import com.notdxbi.dxbi.tv.tvui.focus.TvLand
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvRow
import com.notdxbi.dxbi.tv.tvui.focus.TvRowOf
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.focus.TvStep
import com.notdxbi.dxbi.tv.tvui.kids.TvNoConnection
import com.notdxbi.dxbi.tv.tvui.kids.TvWelcome
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvComing
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvLumi
import com.notdxbi.dxbi.tv.tvui.parts.TvMoodCard
import com.notdxbi.dxbi.tv.tvui.parts.TvPosterRow
import com.notdxbi.dxbi.tv.tvui.parts.TvSection
import com.notdxbi.dxbi.tv.tvui.parts.TvWideCard
import com.notdxbi.dxbi.tv.tvui.parts.tvLumiRoom
import com.notdxbi.dxbi.tv.tvui.parts.tvWide
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * Home: the billboard, then Continue watching, Airing this week, Moods and My List, then the viewer's own rows in their
 * order (the phone's veraHomeRows, with its VeraQuietHome: rows that come while the viewer looks don't push the ones
 * on the screen). "Couldn't reach your addons" when no addon answered (HomeFailure). Rules: TvHomeRules.kt.
 */
@Composable
internal fun TvHomePage(route: TvRoute) {
    val shell = LocalTvShell.current
    val stremio = shell.stremio
    val viewer by stremio.viewer.collectAsState()
    val who = viewer?.id
    val billboard by stremio.billboard.collectAsState()
    val forYou by stremio.forYou.collectAsState()
    val fresh by stremio.veraFresh.collectAsState()
    val moodRows by stremio.veraMoodRows.collectAsState()
    val allRows by stremio.allRows.collectAsState()

    // ---- "Couldn't reach your addons" (HomeFailure, vera/proofs/HomeFailureSpec.lean), as the phone's Home ----
    val anyLoaded = remember(allRows, forYou, fresh, moodRows, billboard, who) {
        allRows.any { it.state == Load.Ready && it.items.isNotEmpty() } ||
            forYou?.takeIf { it.first == who }?.second?.items?.isNotEmpty() == true ||
            fresh?.takeIf { it.first == who }?.second?.items?.isNotEmpty() == true ||
            moodRows?.takeIf { it.first == who }?.second.orEmpty().any { it.items.isNotEmpty() } ||
            billboard.isNotEmpty()
    }
    val allFailed = allRows.isNotEmpty() && allRows.all { it.state == Load.Err }
    var fail by remember(who) { mutableStateOf(HomeFailure.start(SystemClock.elapsedRealtime())) }
    LaunchedEffect(allFailed) { fail = HomeFailure.observe(fail, allFailed) }
    var clock by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(fail.since, anyLoaded) {
        if (anyLoaded) return@LaunchedEffect
        val left = fail.since + HomeFailure.WAIT_MS - SystemClock.elapsedRealtime()
        if (left > 0) delay(left)
        clock = SystemClock.elapsedRealtime()
    }
    if (HomeFailure.shows(fail, clock, allFailed, anyLoaded)) {
        // (the ring only stood in on the bar while Home had nothing: it starts on Try again)
        LaunchedEffect(Unit) {
            withFrameNanos { }
            if (shell.host.nav.current.wanted == null) shell.host.focus("retry")
        }
        TvPlace(route, start = "retry") {
            Box(Modifier.fillMaxSize().padding(top = 60.px)) {
                TvNoConnection {
                    fail = HomeFailure.retry(SystemClock.elapsedRealtime())
                    stremio.veraPullRefresh()
                }
            }
        }
        return
    }
    Rows(route, shell, who, viewer?.kids == true)
    TvWelcome(Modifier.fillMaxSize())
}

@Composable
private fun Rows(route: TvRoute, shell: TvShell, who: String?, kids: Boolean) {
    val stremio = shell.stremio
    val host = shell.host
    val going by stremio.continueWatching.collectAsState()
    val billboard by stremio.billboard.collectAsState()
    val billboardReady by stremio.veraBillboardReady.collectAsState()
    val seconds by stremio.veraBillboardSeconds.collectAsState()
    val forYou by stremio.forYou.collectAsState()
    val fresh by stremio.veraFresh.collectAsState()
    val moodRows by stremio.veraMoodRows.collectAsState()
    val layout by stremio.layout.collectAsState()
    val rows by stremio.rows.collectAsState()
    val airingNow by stremio.airing.collectAsState()
    val rules by stremio.veraRules.collectAsState()
    val pulled by stremio.veraPulled.collectAsState()
    val turn by stremio.veraHomeTurn.collectAsState()
    val library by rememberTvLibrary(stremio, who)
    val moods by rememberTvMoods(stremio, who, kids)
    val gone = shell.gone.toSet()
    val removed = shell.removed.toSet()
    val hidden = rules?.takeIf { it.viewerId == who }?.hidden.orEmpty()
    val state = rememberLazyListState()

    // ---- the viewer's rows, held still while they're looked at (VeraQuietHome.kt, HomeQuietSpec.lean) ----
    val catalogs = remember(rows) { rows.filter { it.state != Load.Err && (it.type == "movie" || it.type == "series" || it.items.isNotEmpty()) } }
    val wanted = remember(forYou, fresh, moodRows, catalogs, who, layout) { veraHomeRows(who, forYou, fresh, moodRows, catalogs, layout) }
    val quiet = remember { VeraQuietHome() }
    val resting by remember(state) {
        derivedStateOf { if (!quiet.waiting.value || state.isScrollInProgress) null else state.layoutInfo.visibleItemsInfo.map { it.key } }
    }
    val entries = remember(wanted, airingNow, resting, rules, kids, pulled, turn) {
        quiet.rows(wanted, airingNow, who to turn, pulled, kids, rules?.takeIf { it.viewerId == who }, layout, state)
    }
    val airing = quiet.airing
    SideEffect { quiet.note() }

    // ---- what each row has ----
    val cw = remember(going, gone, removed) { going.filter { it.title.id !in removed && "${it.title.type}:${it.title.id}" !in gone } }
    val air = remember(airing, gone) { airing.filter { "series:${it.id}" !in gone } }
    val mine = remember(library, gone, hidden) { library?.let { tvMyList(it, gone + hidden) } }
    val own = tvHomeOwn(cw.isNotEmpty(), air.isNotEmpty(), !moods.isNullOrEmpty(), !mine.isNullOrEmpty(), kids)
    val cwRow = remember(cw) { TvRowOf("cw", cw) { it.title.id } }
    val airRow = remember(air) { TvRowOf("air", air) { it.id } }
    val moodRow = remember(moods) { TvRowOf("mood", moods.orEmpty()) { it.id } }
    val listRow = remember(mine) { TvRowOf("list", mine.orEmpty(), all = true) { it.id } }
    val theirs = remember(entries, gone, hidden, kids) {
        entries.map { entry ->
            val id = tvHomeRowId(entry)
            val items = entry.titles.veraShown(gone).veraShown(hidden)
            val all = if (kids) null else seeAll(entry)
            Line(entry, TvRowOf(id, items, all = all != null) { it.id }, all)
        }
    }
    val empty = library?.isEmpty() == true && going.isEmpty()

    // ---- the billboard: there at once, or waited for a moment before the rows take its place ----
    val slides = remember(billboard, gone, hidden) { billboard.veraShown(gone).veraShown(hidden) }
    var waited by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(BILLBOARD_WAIT_MS)
        waited = true
    }
    val hasBillboard = slides.isNotEmpty()
    val settled = hasBillboard || billboardReady || waited
    // (once there's something, the ring goes to Play, or without a billboard to the first row's first card, as long as
    // the viewer hasn't put it anywhere on Home yet: it only stood in on the bar, or was on "Couldn't reach your
    // addons", whose Try again brought Home back)
    val firstRow = when (own.firstOrNull()) {
        TvHomeOwn.CONTINUE -> cwRow.names
        TvHomeOwn.AIRING -> airRow.names
        TvHomeOwn.MOODS -> moodRow.names
        TvHomeOwn.LIST -> listRow.names
        null -> theirs.firstOrNull { it.of.items.isNotEmpty() }?.of?.names
    }
    val first = if (hasBillboard) "bb-play" else if (!settled) null else firstRow?.firstOrNull()?.id ?: "find".takeIf { empty }
    fun unplaced() = host.nav.current.wanted.let { it == null || it in TvNoConnectionIds }
    LaunchedEffect(first) {
        if (first == null || !unplaced()) return@LaunchedEffect
        withFrameNanos { }
        if (unplaced()) host.focus(first)
    }
    // (when a key was last pressed on Home: the billboard waits for a quiet moment)
    var touched by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(host) { snapshotFlow { host.nav }.collect { touched = SystemClock.elapsedRealtime() } }
    val topPx = with(LocalDensity.current) { 40.px.roundToPx() }
    val atTop by remember(state, topPx) { derivedStateOf { state.firstVisibleItemIndex == 0 && state.firstVisibleItemScrollOffset <= topPx } }
    if (hasBillboard) TvClearBar { atTop }

    // ---- Back: Play first, or without a billboard the row's first card, then the bar (tvHomeBack) ----
    val names = remember { HashMap<String, List<String>>() }
    SideEffect {
        names.clear()
        listOf(cwRow, airRow, moodRow, listRow).forEach { names[it.id] = it.names.map { n -> n.id } }
        theirs.forEach { names[it.of.id] = it.of.names.map { n -> n.id } }
        names["find"] = listOf("find")
    }
    val billboardNow by rememberUpdatedState(hasBillboard)
    fun spot(): TvHomeSpot? {
        val ring = host.nav.current.shown ?: return null
        return when {
            ring == "bb-play" -> TvHomeSpot.Play
            ring.startsWith("bb-") -> TvHomeSpot.Billboard
            ring.startsWith("tab-") || ring.startsWith("nav-") -> TvHomeSpot.Bar
            else -> names.entries.firstOrNull { ring in it.value }?.let { (row, list) -> TvHomeSpot.Card(row, list.indexOf(ring)) }
        }
    }
    val back = remember(host) {
        TvBack({ TvHere(offPlay = spot()?.let { tvHomeBack(billboardNow, it) } != null) }) { step ->
            if (step != TvStep.TO_PLAY) return@TvBack
            when (val to = spot()?.let { tvHomeBack(billboardNow, it) }) {
                TvHomeSpot.Play -> host.focus("bb-play")
                TvHomeSpot.Bar -> host.focus("tab-Home")
                is TvHomeSpot.Card -> names[to.row]?.firstOrNull()?.let(host::focus)
                else -> Unit
            }
        }
    }

    TvPlace(route, start = if (hasBillboard) "bb-play" else null, back = back) {
        TvColumn(
            "home", land = TvLand.At(136.px), state = state,
            padding = PaddingValues(top = if (hasBillboard || !settled) 0.px else 136.px, bottom = 200.px),
        ) {
            if (hasBillboard) part("bb", TvBillboardGroup, land = TvLand.At(0.px)) {
                // (half of it still on the screen)
                val half = with(LocalDensity.current) { (TvBillboardHigh / 2).roundToPx() }
                val shown by remember(state, half) { derivedStateOf { state.firstVisibleItemIndex == 0 && state.firstVisibleItemScrollOffset < half } }
                TvBillboard(
                    slides, remember(going) { going.mapTo(HashSet()) { it.title.id } }, seconds,
                    covered = { host.nav.top != null || host.nav.page != route }, shown = { shown }, touched = { touched },
                ) { touched = SystemClock.elapsedRealtime() }
            } else if (!settled) {
                plain("bb") { TvBillboardComing() }
                return@TvColumn
            }
            for (row in own) when (row) {
                TvHomeOwn.CONTINUE -> part("cw", cwRow.group) { Continuing(shell, cwRow) }
                TvHomeOwn.AIRING -> part(VeraQuietHome.AIRING, airRow.group) { Airing(shell, airRow) }
                TvHomeOwn.MOODS -> part("moods", moodRow.group) { Moods(shell, moodRow) }
                TvHomeOwn.LIST -> part("list", listRow.group) {
                    TvSection("My List") { TvPosterRow(listRow, shell::openTitle, { shell.hold(it) }, all = { host.update(host.nav.tab(TvRoute(TvScreen.LIBRARY))) }) }
                }
            }
            val catalogNames = theirs.mapNotNull { (it.entry as? VeraHomeEntry.Catalog)?.row?.name }
            for (line in theirs) theirRow(shell, who, line, catalogNames)
            if (entries.isEmpty() && catalogs.isEmpty()) plain("coming") { Coming("") }
            if (empty) part("find", TvGroup("find", TvAxis.X, listOf(TvItem("find")))) { Empty(shell, kids) }
        }
    }
}

/** One of the viewer's rows, and its list of names */
private class Line(val entry: VeraHomeEntry, val of: TvRowOf<Title>, val all: (() -> org.json.JSONObject?)?)

/** What a row's last card ("See all") opens on Discover; null: the row has none */
private fun seeAll(entry: VeraHomeEntry): (() -> org.json.JSONObject?)? = when (entry) {
    is VeraHomeEntry.ForYouMovie -> ({ veraTypeGrid("movie") })
    is VeraHomeEntry.ForYouSeries -> ({ veraTypeGrid("series") })
    is VeraHomeEntry.NewForYou -> null
    is VeraHomeEntry.Mood -> ({ veraMoodGrid(entry.row.filter, entry.row.filter.optString("type", "all")) })
    is VeraHomeEntry.Catalog -> entry.row.discover?.let { link -> { veraRowGridPure(link, listOf(entry.row), Uri::decode) { null } ?: veraTypeGrid(entry.row.type) } }
}

/** Discover, opened on [grid] (VeraSearchFocus.open, as the phone's See all opens its Search grid) */
private fun TvShell.discover(grid: org.json.JSONObject?) {
    VeraSearchFocus.open.value = grid
    host.update(host.nav.tab(TvRoute(TvScreen.DISCOVER)))
}

private fun TvColumnScope.theirRow(shell: TvShell, who: String?, line: Line, names: List<String>) {
    val entry = line.entry
    val name = when (entry) {
        is VeraHomeEntry.ForYouMovie -> "Films for you"
        is VeraHomeEntry.ForYouSeries -> "Series for you"
        is VeraHomeEntry.NewForYou -> entry.name
        is VeraHomeEntry.Mood -> entry.row.name
        is VeraHomeEntry.Catalog -> tvCatalogName(entry.row.name, entry.row.type, names)
    }
    val sub = (entry as? VeraHomeEntry.Catalog)?.row?.addon?.ifBlank { null }?.let { "From $it" }
    val catalog = (entry as? VeraHomeEntry.Catalog)?.row
    if (catalog != null && catalog.state != Load.Ready && line.of.items.isEmpty()) {
        plain(entry.itemKey) { Coming(name, sub) }
        return
    }
    if (line.of.items.isEmpty()) return
    part(entry.itemKey, line.of.group) {
        if (entry !is VeraHomeEntry.Catalog) Seen(shell, who, line.of)
        TvSection(name, sub) {
            TvPosterRow(line.of, shell::openTitle, { shell.hold(it) }, all = line.all?.let { grid -> { shell.discover(grid()) } })
        }
    }
}

/** Vera's own rows tell the recommendations what was shown, as the phone's do: the posters about the ring, after a moment */
@Composable
private fun Seen(shell: TvShell, who: String?, of: TvRowOf<Title>) {
    val host = shell.host
    LaunchedEffect(of, who) {
        snapshotFlow { host.nav.current.shown?.let { ring -> of.names.indexOfFirst { it.id == ring } }?.takeIf { it >= 0 } ?: 0 }
            .distinctUntilChanged()
            .collectLatest { at ->
                delay(SEEN_MS)
                val from = (at - 5).coerceAtLeast(0)
                shell.stremio.veraNoteSeen(who, of.items.subList(from.coerceAtMost(of.items.size), (at + 2).coerceAtMost(of.items.size)))
            }
    }
}

@Composable
private fun Continuing(shell: TvShell, of: TvRowOf<Continue>) {
    TvSection("Continue watching") {
        TvRow(of, gap = 24.px, start = 72.px, end = 72.px) { _, c, id ->
            TvWideCard(
                id, tvWide(c.title), c.title.name, tvContinueLine(c), { shell.play(TvPlay(c.title, c.videoId)) },
                { shell.hold(it, going = c) }, title = c.title, progress = c.progress,
            )
        }
    }
}

@Composable
private fun Airing(shell: TvShell, of: TvRowOf<com.notdxbi.dxbi.tv.phone.Airing>) {
    TvSection("Airing this week", "New episodes of shows in your library") {
        TvRow(of, gap = 24.px, start = 72.px, end = 72.px) { _, a, id ->
            val title = Title(a.id, "series", a.name, background = a.background)
            TvWideCard(
                id, a.still ?: a.background, a.name, tvAiringLine(a), { shell.openTitle(title) }, { shell.hold(it) },
                title = title, icon = TvIcons.Info, badge = tvAiringBadge(a),
            )
        }
    }
}

@Composable
private fun Moods(shell: TvShell, of: TvRowOf<VeraMoodSpec>) {
    TvSection("Moods") {
        TvRow(of, Modifier.padding(top = 6.px), gap = 20.px, start = 32.px, end = 72.px) { _, mood, id ->
            TvMoodCard(id, mood, { shell.discover(mood.apply(searchHomeOf(org.json.JSONObject()))) })
        }
    }
}

/** A row still on its way: its heading, and where its posters will be */
@Composable
private fun Coming(name: String, sub: String? = null) {
    TvSection(name, sub) { TvComing(modifier = Modifier.padding(start = 72.px)) }
}

/** A viewer with nothing saved and nothing going: what Home is for, and the way to fill it */
@Composable
private fun Empty(shell: TvShell, kids: Boolean) {
    val host = shell.host
    TvCluster("find", TvAxis.X) {
        Row(Modifier.fillMaxWidth().height(260.px).padding(horizontal = 72.px), horizontalArrangement = Arrangement.spacedBy(40.px), verticalAlignment = Alignment.CenterVertically) {
            TvLumi(LumiMood.Empty, 150.px, Modifier.tvLumiRoom())
            Column(Modifier.weight(1f)) {
                TvText("Make it yours.", TvType.heading(40))
                TvText("Save a few titles and Home fills up around them.", TvType.Body, TvColour.Text2, Modifier.padding(top = 8.px))
            }
            TvButton("find", "Find titles", {
                // (a child has no Discover: Search instead)
                host.update(host.nav.tab(TvRoute(if (kids) TvScreen.SEARCH else TvScreen.DISCOVER)))
            }, primary = true)
        }
    }
}

/** The controls of TvNoConnection (kids/), which Home draws in its place */
private val TvNoConnectionIds = setOf("retry", "err-lib", "err-add")

/** How long Home waits for the billboard before its rows take the top */
private const val BILLBOARD_WAIT_MS = 2_000L
private const val SEEN_MS = 1_000L
