package com.notdxbi.dxbi.tv.tvui.search

import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus
import com.notdxbi.dxbi.tv.phone.ui.search.searchHomeOf
import com.notdxbi.dxbi.tv.phone.ui.search.veraPersonGrid
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvBack
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvColumn
import com.notdxbi.dxbi.tv.tvui.focus.TvGroup
import com.notdxbi.dxbi.tv.tvui.focus.TvHere
import com.notdxbi.dxbi.tv.tvui.focus.TvItem
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvRowOf
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.focus.TvStep
import com.notdxbi.dxbi.tv.tvui.focus.TvTyped
import com.notdxbi.dxbi.tv.tvui.parts.TvChip
import com.notdxbi.dxbi.tv.tvui.parts.TvComing
import com.notdxbi.dxbi.tv.tvui.parts.TvGridLand
import com.notdxbi.dxbi.tv.tvui.parts.TvHeading
import com.notdxbi.dxbi.tv.tvui.parts.TvHeld
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvPoster
import com.notdxbi.dxbi.tv.tvui.parts.posters
import com.notdxbi.dxbi.tv.tvui.px
import org.json.JSONObject

/** Native TV Search screen (`TvScreen.SEARCH`, Scene 8). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun TvSearchPage(route: TvRoute) {
    val shell = LocalTvShell.current
    val host = shell.host
    val backDispatcher = LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
    val viewerId = shell.stremio.viewer.value?.id

    var query by rememberSaveable(viewerId) { mutableStateOf("") }
    var numbers by rememberSaveable(viewerId) { mutableStateOf(false) }
    var immediateSeq by remember(viewerId) { mutableIntStateOf(0) }
    var focusResultsFor by remember(viewerId) { mutableStateOf<String?>(null) }

    val data = rememberTvSearchData(
        stremio = shell.stremio,
        query = query,
        immediateSeq = immediateSeq,
        gone = shell.gone.toList(),
    )

    val listState = rememberLazyListState()
    LaunchedEffect(data.trimmed) {
        listState.scrollToItem(0)
    }

    fun setQueryImmediate(next: String, jumpToResults: Boolean = false) {
        query = next
        immediateSeq++
        focusResultsFor = if (jumpToResults && next.trim().length >= 2) next.trim() else null
    }

    val voice = rememberTvVoiceController(
        onResult = { spoken -> setQueryImmediate(spoken, jumpToResults = false) },
        onMessage = shell::say,
    )

    // Stable, deduplicated control groups for idle and typed right-pane views
    val recentIds = remember(data.recent) {
        val seen = HashSet<String>()
        data.recent.mapIndexed { i, entry ->
            var id = "r-${tvSearchSlug(entry.query, "$i")}"
            if (!seen.add(id)) id = "r-${tvSearchSlug(entry.query, "w")}-$i"
            id to entry
        }
    }
    val moodRow = remember(data.moods) { TvRowOf("sm", data.moods, remembers = false) { tvSearchSlug(it.id, "m") } }
    val genreIds = remember(data.genres) { data.genres.map { "sg-${it.key}" to it } }
    val brandRow = remember(data.brands) { TvRowOf("sb", data.brands, remembers = false) { tvSearchSlug(it.name, "${it.id}") } }

    val peopleIds = remember(data.people) {
        val seen = HashSet<String>()
        data.people.mapIndexed { i, p ->
            val pid = p.optInt("id", 0).takeIf { it > 0 }?.toString() ?: tvSearchSlug(p.optString("name"), "$i")
            var id = "pp-$pid"
            if (!seen.add(id)) id = "pp-$pid-$i"
            id to p
        }
    }
    val moreRow = remember(data.moreMatches) {
        TvRowOf("gr", data.moreMatches, remembers = false) { tvSearchSlug("${it.type}-${it.id}", "t") }
    }
    val closeToRow = remember(data.closeTo) {
        TvRowOf("gr", data.closeTo, remembers = false) { tvSearchSlug("${it.type}-${it.id}", "c") }
    }

    // Compute which right-pane groups exist so Right from keyboard jumps directly to the first present one
    val presentRight = buildSet {
        when (data.phase) {
            TvSearchPhase.IDLE -> {
                if (recentIds.isNotEmpty()) add(TvSearchRightGroup.RECENT)
                if (moodRow.items.isNotEmpty()) add(TvSearchRightGroup.SM)
                if (genreIds.isNotEmpty()) add(TvSearchRightGroup.SG)
                if (brandRow.items.isNotEmpty()) add(TvSearchRightGroup.SB)
            }
            TvSearchPhase.RESULTS -> {
                if (data.top != null) add(TvSearchRightGroup.HIT)
                if (peopleIds.isNotEmpty()) add(TvSearchRightGroup.PP)
                if (moreRow.items.isNotEmpty()) add(TvSearchRightGroup.GR)
                if (data.missedLine != null) add(TvSearchRightGroup.MISSED)
            }
            TvSearchPhase.EMPTY -> {
                if (data.missedLine != null) add(TvSearchRightGroup.MISSED)
                if (closeToRow.items.isNotEmpty()) add(TvSearchRightGroup.GR)
            }
            TvSearchPhase.ALL_FAILED -> add(TvSearchRightGroup.ERR)
            TvSearchPhase.LOADING -> Unit
        }
    }
    val rightGroup = tvSearchRightTarget(presentRight)

    // When a Recent chip triggered the query, move focus into results once they arrive (if still waiting for that query)
    LaunchedEffect(focusResultsFor, data.phase, rightGroup) {
        val want = focusResultsFor ?: return@LaunchedEffect
        if (want != data.trimmed) {
            focusResultsFor = null
            return@LaunchedEffect
        }
        if (data.phase == TvSearchPhase.RESULTS && rightGroup != null) {
            focusResultsFor = null
            host.enter(rightGroup)
        } else if (data.phase == TvSearchPhase.EMPTY || data.phase == TvSearchPhase.ALL_FAILED) {
            focusResultsFor = null
        }
    }

    fun openTitle(title: Title) {
        data.onRecordRecent(title)
        shell.openTitle(title)
    }

    fun openDiscover(arg: String, filter: JSONObject) {
        VeraSearchFocus.open.value = filter
        host.update(host.nav.go(TvRoute(TvScreen.DISCOVER, arg)))
    }

    TvPlace(
        key = route,
        start = "k-a",
        typed = { key ->
            focusResultsFor = null
            when (key) {
                is TvTyped.Letter -> query = tvSearchAppend(query, key.char.lowercaseChar())
                TvTyped.Delete -> {
                    if (tvSearchHardwareDeleteGoesBack(query)) backDispatcher?.onBackPressed()
                    else query = tvSearchBackspace(query)
                }
            }
        },
        back = TvBack(
            here = { TvHere(results = tvSearchInRightPane(host.nav.current.shown)) },
            step = { step -> if (step == TvStep.TO_KEYBOARD) host.enter("kbd") },
        ),
    ) {
        Box(Modifier.fillMaxSize().padding(top = 120.px)) {
            TvSearchKeyboard(
                query = query,
                numbers = numbers,
                rightGroup = rightGroup,
                voice = voice,
                onChar = { c ->
                    focusResultsFor = null
                    query = tvSearchAppend(query, c)
                },
                onToggleNumbers = { numbers = !numbers },
                onDelete = {
                    focusResultsFor = null
                    query = tvSearchBackspace(query)
                },
                onClear = {
                    focusResultsFor = null
                    query = ""
                },
                modifier = Modifier.padding(start = 72.px, top = 14.px),
            )

            TvColumn(
                id = "res",
                modifier = Modifier.fillMaxSize().padding(start = 592.px),
                land = TvGridLand,
                padding = PaddingValues(top = 12.px, bottom = 140.px),
                state = listState,
            ) {
                when (data.phase) {
                    TvSearchPhase.IDLE -> {
                        if (recentIds.isNotEmpty()) {
                            plain("h-recent") { TvHeading("Recent", modifier = Modifier.padding(start = SEARCH_RIGHT_INSET, top = 2.px, bottom = 16.px), size = 29) }
                            val recentGroup = TvGroup("recent", TvAxis.GRID, recentIds.map { TvItem(it.first) }, pane = "res", left = "kbd")
                            part("recent", recentGroup) {
                                TvCluster("recent", TvAxis.GRID, pane = "res", left = "kbd") {
                                    FlowRow(
                                        Modifier.padding(start = SEARCH_RIGHT_INSET, bottom = 36.px).widthIn(max = 1240.px),
                                        horizontalArrangement = Arrangement.spacedBy(16.px),
                                        verticalArrangement = Arrangement.spacedBy(16.px),
                                    ) {
                                        for ((id, entry) in recentIds) {
                                            TvChip(
                                                id = id,
                                                text = entry.query,
                                                press = { setQueryImmediate(entry.query, jumpToResults = true) },
                                                icon = TvIcons.Clock,
                                                hold = {
                                                    data.onRemoveRecent(entry.query)
                                                    shell.say("Removed ${entry.query}")
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        if (moodRow.items.isNotEmpty()) {
                            plain("h-moods") { TvHeading("Moods", modifier = Modifier.padding(start = SEARCH_RIGHT_INSET, top = (if (recentIds.isEmpty()) 2 else 14).px, bottom = 16.px), size = 29) }
                            grid(moodRow, columns = 3, gap = 16.px, under = 16.px, start = SEARCH_RIGHT_INSET, pane = "res", left = "kbd") { mood, id ->
                                TvSearchMoodPill(id, mood) {
                                    if (tvSearchOpensDiscover(data.kids, TvSearchAction.OPEN_MOOD)) {
                                        openDiscover("mood:${mood.id}", mood.apply(searchHomeOf(JSONObject())))
                                    }
                                }
                            }
                            plain("sp-moods") { Spacer(Modifier.height(36.px)) }
                        }

                        if (genreIds.isNotEmpty()) {
                            plain("h-genres") {
                                TvHeading("Genres", modifier = Modifier.padding(start = SEARCH_RIGHT_INSET, top = (if (recentIds.isEmpty() && moodRow.items.isEmpty()) 2 else 14).px, bottom = 16.px), size = 29)
                            }
                            val genreGroup = TvGroup("sg", TvAxis.GRID, genreIds.map { TvItem(it.first) }, pane = "res", left = "kbd")
                            part("sg", genreGroup) {
                                TvCluster("sg", TvAxis.GRID, pane = "res", left = "kbd") {
                                    FlowRow(
                                        Modifier.padding(start = SEARCH_RIGHT_INSET, bottom = 36.px).widthIn(max = 1240.px),
                                        horizontalArrangement = Arrangement.spacedBy(16.px),
                                        verticalArrangement = Arrangement.spacedBy(16.px),
                                    ) {
                                        for ((id, genre) in genreIds) {
                                            TvSearchGenrePill(id, genre) {
                                                if (tvSearchOpensDiscover(data.kids, TvSearchAction.OPEN_GENRE)) {
                                                    openDiscover("genre:${genre.key}", tvSearchGenreFilter(genre))
                                                } else {
                                                    setQueryImmediate(genre.name, jumpToResults = true)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        if (brandRow.items.isNotEmpty()) {
                            plain("h-brands") { TvHeading("Studios and networks", modifier = Modifier.padding(start = SEARCH_RIGHT_INSET, top = 14.px, bottom = 16.px), size = 29) }
                            grid(brandRow, columns = 4, gap = 16.px, under = 16.px, start = SEARCH_RIGHT_INSET, pane = "res", left = "kbd") { brand, id ->
                                TvSearchBrandPill(id, brand) {
                                    if (tvSearchOpensDiscover(data.kids, TvSearchAction.OPEN_STUDIO)) {
                                        openDiscover("brand:${brand.key}", brand.apply(searchHomeOf(JSONObject())))
                                    } else {
                                        setQueryImmediate(brand.name, jumpToResults = true)
                                    }
                                }
                            }
                        }
                    }

                    TvSearchPhase.LOADING -> {
                        plain("loading") {
                            Column(Modifier.padding(start = SEARCH_RIGHT_INSET, top = 8.px)) {
                                TvText("Searching…", TvType.heading(29, -.01f), TvColour.Text2, Modifier.padding(bottom = 24.px))
                                TvComing(count = 5, width = 220.px, height = 330.px, gap = 22.px)
                            }
                        }
                    }

                    TvSearchPhase.ALL_FAILED -> {
                        val errButtons = buildList {
                            add(TvItem("retry"))
                            add(TvItem("err-lib"))
                            if (!data.kids) add(TvItem("err-add"))
                        }
                        part("err", TvGroup("err", TvAxis.X, errButtons, pane = "res", left = "kbd")) {
                            TvSearchFailedCard(
                                kids = data.kids,
                                offline = data.offline,
                                onRetry = data.onRetry,
                                onLibrary = { host.update(host.nav.tab(TvRoute(TvScreen.LIBRARY))) },
                                onAddons = { host.update(host.nav.go(TvRoute(TvScreen.SETTINGS, "addons"))) },
                            )
                        }
                    }

                    TvSearchPhase.EMPTY -> {
                        plain("empty-head") {
                            if (data.noSearchAddons) {
                                TvSearchEmptyHeader(
                                    title = "No search addons here.",
                                    body = "None of this profile's addons can search.",
                                )
                            } else {
                                TvSearchEmptyHeader(
                                    title = "Nothing called “${data.trimmed}”.",
                                    body = if (closeToRow.items.isNotEmpty()) "Check the spelling, or pick something close."
                                    else "Check the spelling, or try a person or a year.",
                                )
                            }
                        }
                        data.missedLine?.let { line ->
                            part("missed", TvGroup("missed", TvAxis.X, listOf(TvItem("missed-retry")), pane = "res", left = "kbd")) {
                                TvSearchMissedBar(line, data.onRetry)
                            }
                        }
                        if (closeToRow.items.isNotEmpty()) {
                            plain("h-close") { TvHeading("Close to “${data.trimmed}”", modifier = Modifier.padding(start = SEARCH_RIGHT_INSET, top = 4.px, bottom = 16.px), size = 29) }
                            posters(closeToRow, columns = 5, gap = 22.px, under = 28.px, start = SEARCH_RIGHT_INSET, pane = "res", left = "kbd") { title, id ->
                                SearchResultPoster(id, title, data, ::openTitle, shell::hold)
                            }
                        }
                    }

                    TvSearchPhase.RESULTS -> {
                        if (data.noneMatch) {
                            plain("none-match") {
                                Column(Modifier.padding(start = SEARCH_RIGHT_INSET, bottom = 20.px)) {
                                    TvText("No titles called “${data.trimmed}”", TvType.heading(32))
                                    TvText("Other results from your addons", TvType.ui(21), TvColour.Text3, Modifier.padding(top = 4.px))
                                }
                            }
                        }
                        if (data.top != null && data.topFacts != null) {
                            val top = data.top
                            val facts = data.topFacts
                            part("hit", TvGroup("hit", TvAxis.X, listOf(TvItem("q-top")), pane = "res", left = "kbd")) {
                                TvCluster("hit", TvAxis.X, pane = "res", left = "kbd") {
                                    TvSearchTopHit(
                                        id = "q-top",
                                        title = top,
                                        facts = facts,
                                        press = { openTitle(top) },
                                        hold = {
                                            shell.hold(TvHeld(top, "q-top", 420.px, 236.px, 16.px, top.backdrop ?: top.art, logo = false))
                                        },
                                    )
                                }
                            }
                        }
                        data.missedLine?.let { line ->
                            part("missed", TvGroup("missed", TvAxis.X, listOf(TvItem("missed-retry")), pane = "res", left = "kbd")) {
                                TvSearchMissedBar(line, data.onRetry)
                            }
                        }
                        if (peopleIds.isNotEmpty()) {
                            plain("h-people") { TvHeading("People", modifier = Modifier.padding(start = SEARCH_RIGHT_INSET, bottom = 16.px), size = 29) }
                            val peopleGroup = TvGroup("pp", TvAxis.GRID, peopleIds.map { TvItem(it.first) }, pane = "res", left = "kbd")
                            part("pp", peopleGroup) {
                                TvCluster("pp", TvAxis.GRID, pane = "res", left = "kbd") {
                                    FlowRow(
                                        Modifier.padding(start = SEARCH_RIGHT_INSET, bottom = 30.px).widthIn(max = 1240.px),
                                        horizontalArrangement = Arrangement.spacedBy(16.px),
                                        verticalArrangement = Arrangement.spacedBy(16.px),
                                    ) {
                                        for ((id, person) in peopleIds) {
                                            val name = person.optString("name")
                                            TvChip(id = id, text = name, press = {
                                                if (tvSearchOpensDiscover(data.kids, TvSearchAction.OPEN_PERSON)) {
                                                    val pid = person.optInt("id", 0).takeIf { it > 0 }
                                                    val role = person.optString("role").ifBlank { null }
                                                    val photo = person.optString("photo").ifBlank { null }
                                                    openDiscover("person:${pid ?: name}", veraPersonGrid(pid, name, role, photo))
                                                } else {
                                                    setQueryImmediate(name, jumpToResults = true)
                                                }
                                            }, icon = TvIcons.Person, height = 64)
                                        }
                                    }
                                }
                            }
                        }
                        if (moreRow.items.isNotEmpty()) {
                            plain("h-more") { TvHeading(if (data.top != null) "More matches" else "Results", modifier = Modifier.padding(start = SEARCH_RIGHT_INSET, bottom = 16.px), size = 29) }
                            posters(moreRow, columns = 5, gap = 22.px, under = 28.px, start = SEARCH_RIGHT_INSET, pane = "res", left = "kbd") { title, id ->
                                SearchResultPoster(id, title, data, ::openTitle, shell::hold)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SearchResultPoster(
    id: String,
    title: Title,
    data: TvSearchData,
    onOpen: (Title) -> Unit,
    onHold: (TvHeld) -> Unit,
) {
    val watched = data.marks[title.id]?.optBoolean("watched") == true || title.watched
    val prog = data.progress["${title.type}:${title.id}"]
    TvPoster(
        id = id,
        title = title,
        press = { onOpen(title) },
        hold = onHold,
        watched = watched,
        progress = prog,
        width = 220.px,
        height = 330.px,
    )
}
