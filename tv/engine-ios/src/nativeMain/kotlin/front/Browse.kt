package front

import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.net.veraDecodeUriComponent
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.strings
import com.notdxbi.dxbi.tv.phone.ui.search.SearchBackendPort
import com.notdxbi.dxbi.tv.phone.ui.search.SearchGridKept
import com.notdxbi.dxbi.tv.phone.ui.search.SearchSessionAction
import com.notdxbi.dxbi.tv.phone.ui.search.SearchSessionEngine
import com.notdxbi.dxbi.tv.phone.ui.search.SearchSessionState
import com.notdxbi.dxbi.tv.phone.ui.search.VERA_SPOT_POPULAR_SPEC
import com.notdxbi.dxbi.tv.phone.ui.search.VERA_SPOT_RATED_SPEC
import com.notdxbi.dxbi.tv.phone.ui.search.VERA_SPOT_SPECS
import com.notdxbi.dxbi.tv.phone.ui.search.copySearch
import com.notdxbi.dxbi.tv.phone.ui.search.searchChoiceCount
import com.notdxbi.dxbi.tv.phone.ui.search.searchCountText
import com.notdxbi.dxbi.tv.phone.ui.search.searchFirstScreen
import com.notdxbi.dxbi.tv.phone.ui.search.searchGridName
import com.notdxbi.dxbi.tv.phone.ui.search.searchGridTabs
import com.notdxbi.dxbi.tv.phone.ui.search.searchHomeOf
import com.notdxbi.dxbi.tv.phone.ui.search.searchLeft
import com.notdxbi.dxbi.tv.phone.ui.search.searchRowList
import com.notdxbi.dxbi.tv.phone.ui.search.veraBrandGrid
import com.notdxbi.dxbi.tv.phone.ui.search.veraBrandSpecs
import com.notdxbi.dxbi.tv.phone.ui.search.veraGenreIcon
import com.notdxbi.dxbi.tv.phone.ui.search.veraGridContextSpec
import com.notdxbi.dxbi.tv.phone.ui.search.veraGridOf
import com.notdxbi.dxbi.tv.phone.ui.search.veraIconShape
import com.notdxbi.dxbi.tv.phone.ui.search.veraOrderedMoodSpecs
import com.notdxbi.dxbi.tv.phone.ui.search.veraPersonGrid
import com.notdxbi.dxbi.tv.phone.ui.search.veraRowGridPure
import com.notdxbi.dxbi.tv.phone.ui.search.veraSearchCacheKey
import com.notdxbi.dxbi.tv.phone.ui.search.veraSearchEffective
import com.notdxbi.dxbi.tv.phone.ui.search.veraShownSort
import com.notdxbi.dxbi.tv.phone.ui.search.veraSpotFilters
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import standin.locked

// Search's lists and grids (ios/Dxbi/Shared/SharedSearch.swift). Android drives the same session in VeraSearch.kt, where it's drawn

internal fun Front.searchAsks(): Map<String, suspend (JSONObject) -> Any?> = mapOf(
    "searchPage" to { o -> searchPage(o) },
    "closeTo" to { o -> closeTo(o) },
    "moods" to { o ->
        viewer()
        veraOrderedMoodSpecs(kids, o.optJSONObject("saved")).map { m ->
            json(
                "id" to m.id, "name" to m.name, "line" to m.line, "icon" to m.icon, "light" to m.lightArgb, "ground" to m.groundArgb,
                "custom" to m.custom, "favorite" to m.favorited, "pinned" to m.pinned,
                "supportsMovies" to m.supportsMovies, "supportsSeries" to m.supportsSeries,
                "grid" to m.apply(veraGridOf("all")),
            )
        }
    },
    "spotlights" to {
        val keyed = settings.tmdbKey.isNotBlank()
        (if (keyed) VERA_SPOT_SPECS + VERA_SPOT_POPULAR_SPEC + VERA_SPOT_RATED_SPEC else listOf(VERA_SPOT_POPULAR_SPEC)).map { s ->
            val grid = if (s.key == "popular") veraGridOf("all") else veraSpotFilters(s.key)(veraGridOf("all"))
            // (what the page is asked with for the card's posters, once it has a type: no Browse, which would call off the one that's open)
            val filter = if (s.key == "popular") json("sort" to "popular") else veraSearchEffective(veraSpotFilters(s.key)(JSONObject()))
            json(
                "id" to s.key, "name" to s.title, "line" to s.line, "dark" to s.darkArgb, "light" to s.lightArgb,
                "grid" to grid.put(SPOT, s.key), "filter" to filter,
            )
        }
    },
    "brands" to { o ->
        viewer()
        veraBrandSpecs(o.optString("type"), kids).map { b ->
            json(
                "id" to b.key, "name" to b.name, "line" to b.line, "network" to b.isNetwork, "logo" to b.logoPath.let { "https://image.tmdb.org/t/p/w300$it" },
                "whiteLogo" to b.tintWhite, "ground" to b.groundArgb, "light" to b.lightArgb, "grid" to b.apply(veraGridOf("all")),
            )
        }
    },
    "icon" to { o ->
        veraIconShape(o.optString("name"), o.optBoolean("small"))?.let { json("fill" to it.fill, "line" to it.line, "solid" to it.solid, "stroke" to it.stroke.toDouble()) }
    },
    "genreIcon" to { o -> veraGenreIcon(o.optString("name")) },
    "personGrid" to { o -> veraPersonGrid(o.number("id"), o.optString("name"), o.optString("role"), o.optString("photo")) },
    "studioGrid" to { o -> veraBrandGrid(o.optString("kind"), o.number("id"), o.optString("name"), o.optString("logo"), o.optString("country")) },
    "rowGrid" to { o ->
        val link = o.optString("link")
        val row = Row(0, link, o.optString("name"), "", o.optString("addon"), link, Load.Ready, emptyList())
        veraRowGridPure(link, listOf(row), ::veraDecodeUriComponent) { null }
    },
)

internal fun Front.searchListens(): Map<String, suspend (JSONObject, (Any) -> Unit) -> Unit> = mapOf(
    "search" to { o, each ->
        val who = viewer()
        if (o.optString("words").trim().length >= 2) TypedSearch(this, who, o.optString("words"), o.optBoolean("again"), o.optBoolean("aiLists"), browsing.typedOf(who), each).run()
    },
    "browse" to { o, each -> browsing.run(o.optString("session"), o.optJSONObject("grid"), each) },
)

/** On a spotlight's grid: opened from another list it takes that one's type, as Android's OpenSpot does. Never in a grid given out as shown */
private const val SPOT = "veraSpot"

/** The Browses that are on, and what each viewer's searches leave for the next one */
internal class Browsing(private val front: Front) {
    private val lock = Any()
    private val told = LinkedHashMap<String, Channel<JSONObject>>()
    private val on = HashSet<String>()
    private val left = ConcurrentHashMap<String, SearchSessionState>()
    private val genres = ConcurrentHashMap<String, List<JSONObject>>()
    private var typed: TypedKept? = null

    fun typedOf(who: String): TypedKept = locked(lock) { typed?.takeIf { it.viewer == who } ?: TypedKept(who).also { typed = it } }

    /** Clears every viewer's saved Browse position, cached genres, and typed search state (account switch or sign-out). */
    fun clear() {
        left.clear()
        genres.clear()
        locked(lock) { typed = null }
    }

    /** Drops [who]'s saved Browse position and cached typed search when 18+ or Kids age limits change in place. */
    fun clearLeft(who: String) {
        left.remove(who)
        locked(lock) { if (typed?.viewer == who) typed = null }
    }

    /** (a choice made at once can come before the session itself is on: it waits for it) */
    private fun channel(id: String): Channel<JSONObject> = locked(lock) {
        told.getOrPut(id) {
            told.keys.filter { it !in on }.dropLast(WAITING).forEach { told.remove(it) }
            Channel(Channel.UNLIMITED)
        }
    }

    fun tell(o: JSONObject) { channel(o.optString("session")).trySend(o) }

    suspend fun run(id: String, start: JSONObject?, each: (Any) -> Unit) {
        val said = channel(id)
        locked(lock) { on.add(id) }
        try {
            // (one step at a time, as on Android's main thread: the session's own rules count on it)
            withContext(front.work.limitedParallelism(1)) { session(start?.copySearch(), said, each) }
        } finally {
            locked(lock) { on.remove(id); told.remove(id) }
        }
    }

    private suspend fun session(start: JSONObject?, said: Channel<JSONObject>, each: (Any) -> Unit) = coroutineScope {
        val who = front.viewer()
        // (Popular now is Browse with nothing chosen, by another name and in its own order)
        val popular = start?.remove(SPOT) == "popular"
        val before = if (start == null) left[who] else null
        val kept = before?.filters?.let { SearchGridKept.of(veraSearchCacheKey(who, it), front.kids) }
        val engine = SearchSessionEngine(
            PagePort(who),
            SearchSessionState.initial(who, front.kids, start, before?.filters, kept).let {
                if (before == null) it
                else it.copy(seeAll = before.seeAll, dropped = before.dropped, openedType = before.openedType, fromHome = before.fromHome, rowTabs = kept?.types ?: before.rowTabs)
            }.let { if (popular) it.copy(dropped = false) else it },
        )
        launch { for (o in said) act(engine, o) }
        val effects = Effects(this)
        var last = ""
        var lastLimits: Triple<Boolean, Boolean, Int>? = null
        combine(engine.stateFlow, front.rules) { _, _ -> }.collect {
            val r = front.rules.value
            val kids = front.kids
            val limits = Triple(kids, r?.adultContent == true, r?.kidsAge ?: 0)
            if (lastLimits != null && lastLimits != limits) {
                SearchGridKept.clear()
                engine.dispatch(SearchSessionAction.SyncKids(kids, cacheFlipped = true))
            }
            lastLimits = limits
            // (read now: what an effect below did is in it already)
            val s = engine.state
            val f = s.filters
            effects.on("kids", kids) { engine.syncKids(kids) }
            effects.on("config", listOf(kids, s.reload)) { engine.loadInitialConfig() }
            effects.on("sort", listOf(s.keyed, s.config != null, f?.optString("sort"))) { engine.dispatch(SearchSessionAction.SyncKeylessSort) }
            effects.on("type", listOf(f?.optString("type"), kids, s.reload)) { f?.optString("type")?.let { engine.loadTypeConfig(it) } }
            effects.on("page", listOf(f?.toString(), s.page, s.reload, kids)) { engine.loadBrowsePage(nameSearch = false) }
            if (start == null) left[who] = s
            val shown = stateJson(s, kids)
            val text = shown.toString()
            if (text != last) { last = text; each(shown) }
        }
    }

    /** Compose's LaunchedEffect: [on] starts again when its key is another, and calls off what it was doing */
    private class Effects(private val scope: CoroutineScope) {
        private val doing = HashMap<String, Pair<Any, Job>>()

        fun on(name: String, key: Any, block: suspend () -> Unit) {
            val now = doing[name]
            if (now?.first == key) return
            now?.second?.cancel()
            doing[name] = key to scope.launch { block() }
        }
    }

    private fun first(s: SearchSessionState) = searchFirstScreen("", null, s.seeAll, s.filters, s.error != null)

    private fun CoroutineScope.act(engine: SearchSessionEngine, o: JSONObject) {
        val s = engine.state
        val now = s.filters
        when (o.optString("do")) {
            "show" -> show(engine, s, o.optJSONObject("grid")?.copySearch() ?: return)
            "type" -> {
                val type = o.optString("type")
                if (first(s)) { if (now != null && now.optString("type") != type) engine.changeFilters(searchHomeOf(now).put("type", type)) }
                else if (!engine.trySwitchTypeSync(type)) launch { engine.switchType(type) }
            }
            "reset" -> engine.dispatch(SearchSessionAction.ResetGrid)
            "leaveList" -> engine.dispatch(SearchSessionAction.LeaveList)
            "home" -> engine.dispatch(SearchSessionAction.BackToFirst(hasLikeOf = false))
            "more" -> if (!s.loading && s.more && !s.emptyHopLimitReached && s.error == null) engine.dispatch(SearchSessionAction.LoadMore)
            "retry" -> engine.dispatch(SearchSessionAction.Retry)
            else -> Unit
        }
    }

    private fun show(engine: SearchSessionEngine, s: SearchSessionState, grid: JSONObject) {
        val spot = grid.remove(SPOT) as? String
        val fromFirst = first(s)
        when {
            spot == "popular" -> engine.dispatch(SearchSessionAction.OpenPopularNow)
            spot != null -> engine.dispatch(SearchSessionAction.OpenSpot(spot))
            !grid.isNull("preset") && s.filters?.let { sameList(it, grid) } != true -> {
                // (leaving a mood goes back to the type chosen before it)
                if (grid.has("presetFrom")) grid.put("presetFrom", searchHomeOf(s.filters ?: JSONObject()).optString("type"))
                engine.dispatch(SearchSessionAction.OpenPreset(grid, clearContextFlags = true))
            }
            else -> engine.dispatch(SearchSessionAction.ApplyFilterSheet(grid))
        }
        if (fromFirst) engine.state.filters?.optString("type")?.let { engine.dispatch(SearchSessionAction.SetOpenedType(it)) }
    }

    private fun sameList(a: JSONObject, b: JSONObject) = a.opt("preset") == b.opt("preset") &&
        veraSearchCacheKey(null, a.optJSONObject("base") ?: JSONObject()) == veraSearchCacheKey(null, b.optJSONObject("base") ?: JSONObject())

    private fun stateJson(s: SearchSessionState, kids: Boolean): JSONObject {
        val f = s.filters
        val (sort, reverse) = veraShownSort(f?.optString("sort")?.ifEmpty { null } ?: "popular", f?.optBoolean("reverse") == true, s.installedGrid)
        val head = veraGridContextSpec(f ?: JSONObject(), s.seeAll && !s.dropped, kids, sort, f?.let { searchGridName(it, s.config) }, reverse)
        // (three empty pages in a row: the list ends there, rather than go on asking for nothing)
        val more = s.more && !s.emptyHopLimitReached
        val listed = f?.isNull("preset") == false
        val leaveTo = f?.takeIf { listed }?.let(::searchLeft)?.let { veraGridContextSpec(it, false, kids, sort, searchGridName(it, s.config), reverse).title }
        // (a Home row's own list has its addon's genres, one at a time, or none)
        val row = f?.optJSONObject("base")?.optString("catalog")?.ifEmpty { null }
        val genres = if (row == null) s.config?.optJSONArray("genres").objects().map { json("id" to it.optString("id"), "name" to it.optString("name")) }
            else searchRowList(s.config, row)?.takeIf { it.optBoolean("acceptsGenre") }?.optJSONArray("genres").strings().map { json("id" to it, "name" to it) }
        return json(
            "grid" to (f ?: JSONObject()),
            "atHome" to first(s),
            "heading" to json("title" to head.title, "line" to head.line, "dot" to head.dotArgb),
            "titles" to s.rows,
            "loading" to s.loading,
            "more" to more,
            "error" to s.error,
            "count" to searchCountText(s.total, s.loading, s.rows.size, more, s.error != null),
            "hidden" to s.hidden,
            "types" to searchGridTabs(f, s.rowTabs).map { it.first },
            "choices" to searchChoiceCount(f),
            "genres" to genres,
            "oneGenre" to (!s.keyed || row != null),
            "keyed" to s.keyed,
            // (the order as it is: the installed catalogs answer Most watched with their Popular)
            "order" to json("sort" to sort, "reverse" to reverse),
            // (what Reset goes back to, and where taking the list's name off leads)
            "opened" to json("type" to if (listed) s.openedType else "movie", "sort" to if (listed) f?.optJSONObject("base")?.optString("sort")?.ifEmpty { null } ?: "popular" else s.gridSort()),
            "leaveTo" to leaveTo,
        )
    }

    /** The page, which has the catalogs, TMDB and the viewer's own lists behind it */
    private inner class PagePort(private val who: String) : SearchBackendPort {
        private suspend fun call(method: String, vararg args: Any?): JSONObject {
            repeat(TRIES) { n ->
                if (n > 0) delay(1200)
                (front.page(who, "phone.$method", *args) as? JSONObject)?.let { return it }
                if (front.viewerId != who) throw CancellationException("Another viewer")
            }
            throw IllegalStateException("Search did not answer. Try again.")
        }

        override suspend fun callConfig(type: String) = call("veraSearchConfig", type).also { genres["$who|$type"] = it.optJSONArray("genres").objects() }
        override suspend fun callPrefs(filters: JSONObject): JSONObject? = call("veraSearchPrefs", filters)
        override suspend fun callBrowse(effective: JSONObject, page: Int, requestId: String) = call("veraSearchBrowse", effective, page, requestId)
        override suspend fun callCancel(requestId: String) = front.say(who, "phone.veraSearchCancel", requestId)
        override fun cachedGenres(viewerId: String?, type: String): List<JSONObject> = genres["$viewerId|$type"].orEmpty()
        override fun isViewerStillActive(viewerId: String?, kids: Boolean) = front.viewerId == viewerId && front.kids == kids
    }

    private companion object {
        const val TRIES = 4
        /** How many sessions that never came on what they were told is kept for */
        const val WAITING = 8
    }
}
