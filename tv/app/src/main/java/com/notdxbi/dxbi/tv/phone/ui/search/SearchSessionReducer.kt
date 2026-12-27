package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.objects
import org.json.JSONArray
import org.json.JSONObject
import java.text.NumberFormat
import java.util.Locale

internal const val SEARCH_EMPTY_PAGE_MAX_HOPS = 3

internal fun searchNumber(n: Int): String = NumberFormat.getIntegerInstance().format(n)

internal val searchSorts = linkedMapOf(
    "popular" to "Popular",
    "votes" to "Most watched",
    "newest" to "Newest",
    "rated" to "Highest rated",
    "az" to "Title",
)

/** Length's choices (films only), as the drop-down and chip say them. */
internal val searchLengths = listOf("any" to "Any", "short" to "Under 90 min", "medium" to "90–150 min", "long" to "Over 150 min")

/** The decades slider's places: Older (before 1930), then 1930s … 2020s, ten years a step. */
internal val searchDecades = listOf(1900, 1930, 1940, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020)

internal fun searchDecadeName(d: Int): String = if (d <= 1920) "Older" else "${d}s"

/** The decades chosen as the slider's two ends (null: any); a saved choice with gaps reads as its ends. */
internal fun searchDecadeRange(f: JSONObject?): Pair<Int, Int>? {
    val a = f?.optJSONArray("decades") ?: return null
    val ds = (0 until a.length()).mapNotNull { a.opt(it)?.toString()?.toIntOrNull() }.map { if (it < 1930) 1900 else it }
    if (ds.isEmpty()) return null
    return ds.min() to ds.max()
}

/** Typed results' decades from the slider's two ends (both ends at limits: any). */
internal fun typedDecades(lo: Int, hi: Int): Set<Int> =
    if (lo == 0 && hi == searchDecades.lastIndex) emptySet() else searchDecades.subList(lo, hi + 1).toSet()

/** The decades' chip: "1990s", "1990s–2010s", "Older–1960s"; none chosen: null. */
internal fun typedDecadeLabel(decades: Set<Int>): String? {
    if (decades.isEmpty()) return null
    val a = searchDecadeName(decades.min())
    val b = searchDecadeName(decades.max())
    return if (a == b) a else "$a–$b"
}

internal fun JSONObject.copySearch(): JSONObject = JSONObject(toString())

internal enum class SearchSourcePinKind { MOOD, CATALOG, PERSON, BRAND, SPOTLIGHT, BROWSE }

/** Active Source Pin binding for the Search browse grid (mood, Home catalog row, person, brand, or spotlight). */
internal data class SearchSourcePin(
    val kind: SearchSourcePinKind,
    val label: String,
    val key: String,
    val fromHome: Boolean,
)

internal data class SearchKeptSkip(
    val cacheKey: String,
    val page: Int,
    val reload: Int,
)

internal data class SearchSessionState(
    val viewerId: String? = null,
    val viewerKids: Boolean = false,
    val config: JSONObject? = null,
    val filters: JSONObject? = null,
    val rows: List<JSONObject> = emptyList(),
    val page: Int = 1,
    val loadedPage: Int = 0,
    val emptyHopLimitReached: Boolean = false,
    val more: Boolean = false,
    val loading: Boolean = false,
    val error: String? = null,
    val hidden: Int = 0,
    val reload: Int = 0,
    val total: Int? = null,
    val installedGrid: Boolean = false,
    val activeRecipeSig: String = "",
    val seeAll: Boolean = false,
    val dropped: Boolean = false,
    val openedType: String = "movie",
    val fromHome: Boolean = false,
    val rowTabs: List<String>? = null,
    val gone: Set<String> = emptySet(),
    val keptSkip: SearchKeptSkip? = null,
    val sourcePin: SearchSourcePin? = null,
    val prevRankedQuery: String? = null,
    val prevRankedTitles: List<Title> = emptyList(),
) {
    val tmdb: Boolean get() = config?.optBoolean("tmdb") == true
    val keyed: Boolean get() = veraKeyed(config)
    val currentType: String get() = filters?.optString("type")?.ifEmpty { null } ?: "movie"
    val cacheKey: String? get() = filters?.let { veraSearchCacheKey(viewerId, it) }

    fun gridSort(): String = veraGridSort(seeAll, dropped, keyed)

    companion object {
        fun initial(
            viewerId: String?,
            viewerKids: Boolean,
            initialOpen: JSONObject? = null,
            savedFilters: JSONObject? = null,
            keptGrid: SearchGridKept? = null,
        ): SearchSessionState {
            val activeFilters = initialOpen ?: savedFilters
            val restored = if (initialOpen != null) null else keptGrid
            return SearchSessionState(
                viewerId = viewerId,
                viewerKids = viewerKids,
                filters = activeFilters,
                rows = restored?.rows ?: emptyList(),
                page = restored?.page ?: 1,
                loadedPage = restored?.page ?: 0,
                more = restored?.more ?: false,
                loading = initialOpen != null || activeFilters == null,
                hidden = restored?.hidden ?: 0,
                total = restored?.total,
                installedGrid = restored?.installed ?: false,
                activeRecipeSig = restored?.recipeSig.orEmpty(),
                seeAll = initialOpen?.isNull("preset") == true,
                dropped = initialOpen?.isNull("preset") == true,
                openedType = initialOpen?.optString("type", "movie") ?: "movie",
                fromHome = initialOpen != null,
                rowTabs = restored?.types,
                keptSkip = restored?.let { SearchKeptSkip(it.key, it.page, 0) },
                sourcePin = searchSourcePinOf(activeFilters, fromHome = initialOpen != null),
            )
        }
    }
}

internal sealed interface SearchSessionAction {
    data class InitialConfigLoaded(val config: JSONObject) : SearchSessionAction
    data class TypeConfigLoaded(val config: JSONObject) : SearchSessionAction
    data class ConfigFailed(val message: String?) : SearchSessionAction
    data class OpenFromHome(val grid: JSONObject) : SearchSessionAction
    data class ChangeFilters(
        val next: JSONObject,
        val useCache: Boolean = false,
        val cachedHit: SearchGridKept? = null,
    ) : SearchSessionAction
    data class SwitchType(
        val targetType: String,
        val genreNames: List<Triple<String, String, Int>>,
        val targetGenres: List<JSONObject>,
        val cachedHit: SearchGridKept? = null,
        val updatedConfig: JSONObject? = null,
    ) : SearchSessionAction
    data class ApplyFilterSheet(val next: JSONObject) : SearchSessionAction
    data object ResetGrid : SearchSessionAction
    data object LeaveList : SearchSessionAction
    data class BackToFirst(val hasLikeOf: Boolean) : SearchSessionAction
    data object OpenPopularNow : SearchSessionAction
    data class OpenSpot(val spotKey: String) : SearchSessionAction
    data class OpenPreset(val next: JSONObject, val clearContextFlags: Boolean = false) : SearchSessionAction
    data class SetOpenedType(val type: String) : SearchSessionAction
    data class SetSeeAll(val enabled: Boolean) : SearchSessionAction
    data object LoadMore : SearchSessionAction
    data object Retry : SearchSessionAction
    data class SyncKids(val kids: Boolean, val cacheFlipped: Boolean) : SearchSessionAction
    data object SyncKeylessSort : SearchSessionAction
    data object ConsumeKeptSkip : SearchSessionAction
    data class BrowseStarted(val page: Int) : SearchSessionAction
    data class BrowsePageApplied(
        val reqPage: Int,
        val items: List<JSONObject>,
        val more: Boolean,
        val total: Int?,
        val pageHidden: Int,
        val previousHidden: Int,
        val previousRows: List<JSONObject>,
        val recipeSig: String,
        val installed: Boolean,
        val hasTypes: Boolean,
        val types: List<String>?,
        val pending: Boolean,
        val hops: Int,
    ) : SearchSessionAction
    data class BrowseFailed(val message: String?) : SearchSessionAction
    data object BrowseFinished : SearchSessionAction
    data class EditRowApplied(
        val id: String,
        val at: Int,
        val after: JSONObject?,
        val countHidden: Boolean = false,
    ) : SearchSessionAction
    data class UndoRowEdit(
        val cacheKey: String,
        val id: String,
        val at: Int,
        val before: JSONObject,
        val wasRemoved: Boolean,
        val countHidden: Boolean = false,
    ) : SearchSessionAction
    data class RecordTypedResults(val query: String, val ranked: List<Title>) : SearchSessionAction
}

internal sealed interface SearchSessionEffect {
    data object ClearGridCache : SearchSessionEffect
    data class RestartBrowseFromPageOne(val newRecipeSig: String) : SearchSessionEffect
    data class PollPendingBrowse(val delayMs: Long) : SearchSessionEffect
    data class HopEmptyBrowsePage(val nextPage: Int, val nextHops: Int) : SearchSessionEffect
    data class KeepGridCache(
        val cacheKey: String,
        val rows: List<JSONObject>,
        val page: Int,
        val more: Boolean,
        val total: Int?,
        val hidden: Int,
        val recipeSig: String,
        val types: List<String>?,
        val installed: Boolean,
        val hideWatched: Boolean,
    ) : SearchSessionEffect
    data class DropOtherCachedGrids(val viewerId: String?, val keepKey: String) : SearchSessionEffect
    data object ClearLikeOf : SearchSessionEffect
}

internal data class SearchTransition(
    val state: SearchSessionState,
    val effects: List<SearchSessionEffect> = emptyList(),
)

/**
 * Pure deterministic reducer for Search's browse/paging/Source-Pin/type-tab/Kids/typed-prefix state.
 * Authoritatively resolves state from [state] rather than UI-captured lambdas.
 */
internal fun reduceSearchSession(
    state: SearchSessionState,
    action: SearchSessionAction,
): SearchTransition {
    return when (action) {
    is SearchSessionAction.InitialConfigLoaded -> {
        val nextFilters = state.filters
            ?: action.config.optJSONObject("prefs")?.let(::searchLaunchFilters)
        val type = nextFilters?.optString("type")?.ifEmpty { null } ?: "movie"
        val nextConfig = if (type == "movie" || (type == "all" && state.config == null)) action.config else state.config
        SearchTransition(
            state.copy(
                filters = nextFilters,
                config = nextConfig,
                sourcePin = searchSourcePinOf(nextFilters, fromHome = state.fromHome),
            )
        )
    }

    is SearchSessionAction.TypeConfigLoaded -> SearchTransition(state.copy(config = action.config))

    is SearchSessionAction.ConfigFailed -> SearchTransition(
        state.copy(
            error = action.message,
            loading = if (state.filters == null) false else state.loading,
        )
    )

    is SearchSessionAction.OpenFromHome -> {
        val grid = action.grid
        val pinned = state.copy(
            fromHome = true,
            openedType = grid.optString("type", "movie"),
            rowTabs = null,
            seeAll = grid.isNull("preset"),
            dropped = grid.isNull("preset"),
        )
        val changed = applyFilterChange(pinned, grid, useCache = false, cachedHit = null)
        SearchTransition(
            changed.state.copy(loading = true, sourcePin = searchSourcePinOf(grid, fromHome = true)),
            changed.effects + SearchSessionEffect.ClearLikeOf,
        )
    }

    is SearchSessionAction.ChangeFilters ->
        applyFilterChange(state, action.next, action.useCache, action.cachedHit)

    is SearchSessionAction.ApplyFilterSheet ->
        applyFilterChange(state, action.next, useCache = false, cachedHit = null)

    is SearchSessionAction.SwitchType -> {
        val from = state.filters ?: return SearchTransition(state)
        if (from.optString("type") == action.targetType) return SearchTransition(state)
        val next = searchTypeSwitch(from, action.targetType, action.genreNames, action.targetGenres)
        val updated = state.copy(
            config = action.updatedConfig ?: state.config,
            seeAll = if (searchAtHome(next)) true else state.seeAll,
        )
        applyFilterChange(updated, next, useCache = true, cachedHit = action.cachedHit)
    }

    SearchSessionAction.ResetGrid -> {
        val from = state.filters ?: return SearchTransition(state)
        if (!from.isNull("preset")) {
            val next = searchClearChoices(from).put("type", state.openedType).put("reverse", false)
            applyFilterChange(state, next, useCache = false, cachedHit = null)
        } else {
            val nextDropped = if (!state.seeAll) true else state.dropped
            val updated = state.copy(dropped = nextDropped, seeAll = true)
            val next = veraResetBrowse(from, updated.gridSort())
            applyFilterChange(updated, next, useCache = false, cachedHit = null)
        }
    }

    SearchSessionAction.LeaveList -> {
        val from = state.filters ?: return SearchTransition(state)
        val updated = state.copy(dropped = true, seeAll = true)
        val next = veraLeftSort(searchLeft(from), from, updated.keyed)
        applyFilterChange(updated, next, useCache = false, cachedHit = null)
    }

    is SearchSessionAction.BackToFirst -> {
        val cleared = state.copy(dropped = false)
        when {
            action.hasLikeOf -> SearchTransition(cleared, listOf(SearchSessionEffect.ClearLikeOf))
            cleared.seeAll -> {
                val base = cleared.copy(seeAll = false)
                val cur = base.filters
                if (cur != null && !searchAtHome(cur)) {
                    applyFilterChange(base, searchHomeOf(cur), useCache = false, cachedHit = null)
                } else {
                    SearchTransition(base)
                }
            }
            else -> {
                val cur = cleared.filters
                if (cur != null) applyFilterChange(cleared, searchHomeOf(cur), useCache = false, cachedHit = null)
                else SearchTransition(cleared)
            }
        }
    }

    SearchSessionAction.OpenPopularNow -> {
        val updated = state.copy(dropped = false, seeAll = true)
        val next = searchHomeOf(state.filters ?: JSONObject())
        applyFilterChange(updated, next, useCache = false, cachedHit = null)
    }

    is SearchSessionAction.OpenSpot -> {
        val updated = state.copy(dropped = false, seeAll = false)
        val next = veraSpotFilters(action.spotKey)(searchHomeOf(state.filters ?: JSONObject()))
        applyFilterChange(updated, next, useCache = false, cachedHit = null)
    }

    is SearchSessionAction.OpenPreset -> {
        val updated = if (action.clearContextFlags) state.copy(dropped = false, seeAll = false) else state
        applyFilterChange(updated, action.next, useCache = false, cachedHit = null)
    }

    is SearchSessionAction.SetOpenedType -> SearchTransition(state.copy(openedType = action.type))

    is SearchSessionAction.SetSeeAll -> SearchTransition(state.copy(seeAll = action.enabled))

    SearchSessionAction.LoadMore -> {
        val next = state.loadedPage + 1
        SearchTransition(
            if (next == state.page) state.copy(reload = state.reload + 1)
            else state.copy(page = next)
        )
    }

    SearchSessionAction.Retry -> SearchTransition(state.copy(reload = state.reload + 1))

    is SearchSessionAction.SyncKids -> {
        val flipped = action.kids != state.viewerKids || action.cacheFlipped
        var nextState = state.copy(viewerKids = action.kids)
        if (flipped) {
            nextState = nextState.copy(
                rows = emptyList(),
                page = 1,
                loadedPage = 0,
                emptyHopLimitReached = false,
                hidden = 0,
                total = null,
                keptSkip = null,
                reload = nextState.reload + 1,
            )
        }
        val cur = nextState.filters
        if (cur != null && isPresetBlockedForKids(cur, action.kids)) {
            val safeHome = searchHomeOf(cur)
            nextState = nextState.copy(
                rowTabs = null,
                filters = safeHome,
                sourcePin = searchSourcePinOf(safeHome, fromHome = nextState.fromHome),
                rows = emptyList(),
                page = 1,
                loadedPage = 0,
                total = null,
                installedGrid = false,
                activeRecipeSig = "",
                emptyHopLimitReached = false,
                keptSkip = null,
            )
        }
        SearchTransition(nextState)
    }

    SearchSessionAction.SyncKeylessSort -> {
        if (state.config == null) return SearchTransition(state)
        val cur = state.filters ?: return SearchTransition(state)
        val adjusted = veraKeylessSort(cur, state.keyed) ?: return SearchTransition(state)
        applyFilterChange(state, adjusted, useCache = false, cachedHit = null)
    }

    SearchSessionAction.ConsumeKeptSkip -> SearchTransition(
        state.copy(keptSkip = null, emptyHopLimitReached = false, loading = false)
    )

    is SearchSessionAction.BrowseStarted -> SearchTransition(
        state.copy(
            keptSkip = null,
            loading = true,
            error = null,
            emptyHopLimitReached = false,
            total = if (action.page == 1) null else state.total,
        )
    )

    is SearchSessionAction.BrowsePageApplied -> {
        val sig = action.recipeSig
        if (sig.isNotEmpty() && state.activeRecipeSig.isNotEmpty() && sig != state.activeRecipeSig && action.reqPage > 1) {
            val resetState = state.copy(
                activeRecipeSig = sig,
                total = null,
                loadedPage = 0,
                emptyHopLimitReached = false,
            )
            return SearchTransition(
                resetState,
                listOf(
                    SearchSessionEffect.ClearGridCache,
                    SearchSessionEffect.RestartBrowseFromPageOne(sig),
                ),
            )
        }
        val nextSig = if (sig.isNotEmpty()) sig else state.activeRecipeSig
        val nextInstalled = if (action.reqPage == 1) action.installed else state.installedGrid
        val nextRowTabs = if (action.reqPage == 1 || action.hasTypes) action.types else state.rowTabs
        val mergedRows = (action.previousRows.filter { it.optString("id") !in state.gone } + action.items)
            .distinctBy { it.optString("type") + it.optString("id") }
        val nextTotal = if (state.total == null && action.total != null) action.total else state.total
        val nextHidden = action.previousHidden + action.pageHidden
        if (action.pending) {
            return SearchTransition(
                state.copy(
                    activeRecipeSig = nextSig,
                    installedGrid = nextInstalled,
                    rowTabs = nextRowTabs,
                    rows = mergedRows,
                    more = action.more,
                    total = nextTotal,
                    hidden = nextHidden,
                ),
                listOf(SearchSessionEffect.PollPendingBrowse(300L)),
            )
        }
        val gotNewItems = mergedRows.size > action.previousRows.size
        val hitHopLimit = !gotNewItems && action.more && action.hops >= SEARCH_EMPTY_PAGE_MAX_HOPS
        val nextState = state.copy(
            activeRecipeSig = nextSig,
            installedGrid = nextInstalled,
            rowTabs = nextRowTabs,
            rows = mergedRows,
            more = action.more,
            total = nextTotal,
            hidden = nextHidden,
            loadedPage = action.reqPage,
            emptyHopLimitReached = hitHopLimit,
        )
        val effects = if (!gotNewItems && action.more && !hitHopLimit) {
            listOf(SearchSessionEffect.HopEmptyBrowsePage(action.reqPage + 1, action.hops + 1))
        } else {
            emptyList()
        }
        SearchTransition(nextState, effects)
    }

    is SearchSessionAction.BrowseFailed -> SearchTransition(state.copy(error = action.message))

    SearchSessionAction.BrowseFinished -> SearchTransition(state.copy(loading = false))

    is SearchSessionAction.EditRowApplied -> {
        if (action.at !in state.rows.indices) return SearchTransition(state)
        val nextRows = state.rows.toMutableList().also {
            if (action.after == null) it.removeAt(action.at) else it[action.at] = action.after
        }
        val nextGone = if (action.after == null) state.gone + action.id else state.gone
        val nextHidden = if (action.after == null && action.countHidden) state.hidden + 1 else state.hidden
        val nextState = state.copy(rows = nextRows, gone = nextGone, hidden = nextHidden)
        val effects = buildKeepGridEffects(nextState)
        SearchTransition(nextState, effects)
    }

    is SearchSessionAction.UndoRowEdit -> {
        val nextGone = state.gone - action.id
        if (state.cacheKey != action.cacheKey) {
            return SearchTransition(state.copy(gone = nextGone))
        }
        val now = state.rows.indexOfFirst { it.optString("id") == action.id }
        val nextRows = state.rows.toMutableList().also {
            if (now >= 0) it[now] = action.before
            else it.add(action.at.coerceIn(0, it.size), action.before)
        }
        val nextHidden = if (action.wasRemoved && action.countHidden && now < 0) {
            (state.hidden - 1).coerceAtLeast(0)
        } else {
            state.hidden
        }
        val nextState = state.copy(rows = nextRows, gone = nextGone, hidden = nextHidden)
        val effects = buildKeepGridEffects(nextState)
        SearchTransition(nextState, effects)
    }

    is SearchSessionAction.RecordTypedResults -> {
        val qNorm = action.query.trim().lowercase(Locale.ROOT)
        if (qNorm.length >= 2 && action.ranked.isNotEmpty()) {
            SearchTransition(state.copy(prevRankedQuery = qNorm, prevRankedTitles = action.ranked))
        } else {
            SearchTransition(state)
        }
    }
}
}

private fun buildKeepGridEffects(state: SearchSessionState): List<SearchSessionEffect> {
    val f = state.filters ?: return emptyList()
    val k = veraSearchCacheKey(state.viewerId, f)
    return listOf(
        SearchSessionEffect.KeepGridCache(
            cacheKey = k,
            rows = state.rows,
            page = state.loadedPage,
            more = state.more,
            total = state.total,
            hidden = state.hidden,
            recipeSig = state.activeRecipeSig,
            types = state.rowTabs,
            installed = state.installedGrid,
            hideWatched = f.optBoolean("hideWatched", true),
        ),
        SearchSessionEffect.DropOtherCachedGrids(state.viewerId, k),
    )
}

private fun applyFilterChange(
    state: SearchSessionState,
    next: JSONObject,
    useCache: Boolean,
    cachedHit: SearchGridKept?,
): SearchTransition {
    val nextKey = veraSearchCacheKey(state.viewerId, next)
    val sameFilter = state.filters?.let { veraSearchCacheKey(state.viewerId, it) == nextKey } == true
    val hit = if (useCache && !sameFilter) cachedHit else null
    val nextRowTabs = when {
        resolveBrowseScope(next) != resolveBrowseScope(state.filters) -> hit?.types
        hit?.types != null -> hit.types
        else -> state.rowTabs
    }
    val nextPin = searchSourcePinOf(next, fromHome = state.fromHome)
    if (hit != null) {
        return SearchTransition(
            state.copy(
                filters = next,
                rowTabs = nextRowTabs,
                gone = emptySet(),
                keptSkip = SearchKeptSkip(nextKey, hit.page, state.reload),
                rows = hit.rows,
                page = hit.page,
                loadedPage = hit.page,
                more = hit.more,
                total = hit.total,
                hidden = hit.hidden,
                installedGrid = hit.installed,
                activeRecipeSig = hit.recipeSig,
                emptyHopLimitReached = false,
                loading = false,
                error = null,
                sourcePin = nextPin,
            )
        )
    }
    val shouldLoad = state.page != 1 || !sameFilter
    return SearchTransition(
        state.copy(
            filters = next,
            rowTabs = nextRowTabs,
            gone = emptySet(),
            keptSkip = null,
            loading = if (shouldLoad) true else state.loading,
            total = if (shouldLoad) null else state.total,
            installedGrid = false,
            activeRecipeSig = "",
            page = 1,
            loadedPage = 0,
            rows = emptyList(),
            emptyHopLimitReached = false,
            sourcePin = nextPin,
        )
    )
}

internal fun resolveBrowseScope(value: JSONObject?): Pair<String?, String?>? =
    value?.optJSONObject("base")?.let { base ->
        base.optJSONObject("mood")?.optString("id") to base.opt("catalog")?.toString()
    }

internal fun searchSourcePinOf(filters: JSONObject?, fromHome: Boolean = false): SearchSourcePin? {
    if (filters == null) return null
    val preset = if (filters.isNull("preset")) "" else filters.optString("preset")
    val base = filters.optJSONObject("base")
    base?.optJSONObject("mood")?.let { m ->
        val id = m.optString("id").ifEmpty { preset }
        return SearchSourcePin(SearchSourcePinKind.MOOD, preset.ifEmpty { m.optString("name") }, id, fromHome)
    }
    val catalog = base?.optString("catalog")?.ifEmpty { null }
    if (catalog != null) {
        return SearchSourcePin(SearchSourcePinKind.CATALOG, preset.ifEmpty { catalog }, catalog, fromHome)
    }
    val person = base?.optJSONObject("person") ?: filters.optJSONObject("person")
    if (person != null) {
        val name = person.optString("name").ifEmpty { preset }
        val key = person.optInt("id").takeIf { it > 0 }?.let { "person:$it" } ?: "person:$name"
        return SearchSourcePin(SearchSourcePinKind.PERSON, name, key, fromHome)
    }
    val brand = base?.optJSONObject("brand")
    if (brand != null) {
        val kind = brand.optString("kind").ifEmpty { if (base.has("network")) "network" else "studio" }
        val name = brand.optString("name").ifEmpty { preset }
        val key = brand.optInt("id").takeIf { it > 0 }?.let { "$kind:$it" } ?: "$kind:$name"
        return SearchSourcePin(SearchSourcePinKind.BRAND, name, key, fromHome)
    }
    if (preset in setOf("New releases", "Hidden gems", "Top rated")) {
        return SearchSourcePin(SearchSourcePinKind.SPOTLIGHT, preset, preset, fromHome)
    }
    if (fromHome) {
        return SearchSourcePin(
            SearchSourcePinKind.BROWSE,
            preset.ifEmpty { "Browse" },
            filters.optString("type", "movie"),
            fromHome = true,
        )
    }
    return null
}

/** True when [filters] points at a mood/preset disallowed under [kids]. */
internal fun isPresetBlockedForKids(filters: JSONObject, kids: Boolean): Boolean {
    val mood = filters.optJSONObject("base")?.optJSONObject("mood")
    val id = mood?.optString("id").orEmpty()
    val preset = if (filters.isNull("preset")) "" else filters.optString("preset")
    return if (kids) {
        (mood != null && mood.has("kidsSafe") && !mood.optBoolean("kidsSafe")) ||
            id in setOf("scary", "date-night", "late-night", "emotional") ||
            ((mood?.optBoolean("custom") == true || id.startsWith("custom_")) && mood?.optBoolean("kidsSafe") != true) ||
            preset in setOf("Scary", "Date night", "Late night", "Emotional")
    } else {
        mood?.optBoolean("kidsOnly") == true || id == "together" || preset == "Together"
    }
}

/**
 * Viewer-scoped prefix-narrowing for typed search: typing "dun" -> "dune" narrows the already-ranked
 * results synchronously on frame 1 while live addon catalogs stream in.
 */
internal fun computeTypedPrefixNarrowing(
    query: String,
    prevQuery: String?,
    prevTitles: List<Title>,
): Pair<List<Title>, List<Title>>? {
    if (prevQuery == null || prevTitles.isEmpty()) return null
    val curQ = query.trim().lowercase(Locale.ROOT)
    if (curQ.length <= prevQuery.length || !curQ.startsWith(prevQuery)) return null
    val byTypeRows = prevTitles.groupBy { it.type }.entries.mapIndexed { idx, (t, list) ->
        Row(idx, "prefix:$t", "Prefix", t, "", null, Load.Ready, list)
    }
    val matched = searchRanked(byTypeRows, query).filter { searchMatch(it.name, query) < 4 }
    return if (matched.isEmpty()) null else matched to searchTops(matched, query)
}

/** Results kept from a moment ago, by 18+ as it is now (AdultSafetySpec.lean section 13). The same list when none goes. */
internal fun searchWithoutAdult(titles: List<Title>, adultOn: Boolean): List<Title> =
    if (adultOn || titles.none { it.adult }) titles else titles.filterNot { it.adult }

/** The grid once its mood or list is left: the same choices, type and order, without the mood or list. */
internal fun searchLeft(from: JSONObject): JSONObject {
    val next = from.copySearch()
    val row = from.optJSONObject("base")?.optString("catalog")?.ifEmpty { null }
    if (row != null && next.optString("catalog") == row) {
        next.remove("catalog")
        next.put("genres", JSONObject())
    }
    for (k in listOf("preset", "presetFrom", "base", "person")) next.remove(k)
    return next
}

/** Search's two types: anime titles are in Films and Series, not a type of their own. */
internal val SEARCH_TYPES = listOf("movie" to "Films", "series" to "Series")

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

/** What a grid without a mood or list goes by: its person, its catalog in [config]'s list, or its only genre */
internal fun searchGridName(f: JSONObject, config: JSONObject?): String? =
    f.optJSONObject("person")?.optString("name")?.ifEmpty { null }
        ?: (if (f.isNull("catalog")) null else config?.optJSONArray("catalogs").objects().find { it.optString("key") == f.optString("catalog") }?.optString("name"))
        ?: f.optJSONObject("genres")?.let { g ->
            g.keys().asSequence().filter { g.optInt(it) == 1 }.toList().singleOrNull()?.let { id -> searchGenreName(f, config, id) }
        }

/** A type saved before Anime went comes back as Series, with nothing chosen of its own. */
internal fun searchNoAnime(p: JSONObject): JSONObject {
    if (p.optString("type") == "anime") {
        p.put("type", "series").put("genres", JSONObject())
        p.remove("catalog")
    }
    return p
}

internal fun searchFilterCount(f: JSONObject?): Int =
    if (f == null) 0
    else (if (searchDecadeRange(f) != null) 1 else 0) +
        (f.optJSONArray("languages")?.length() ?: 0) +
        (if (f.optInt("rating") > 0) 1 else 0) +
        (if (f.optString("length", "any") != "any") 1 else 0) +
        (if (!f.optBoolean("hideWatched", true)) 1 else 0) +
        (if (f.optBoolean("unreleased")) 1 else 0)

/** How many of the viewer's own choices are on (the filter button's number). */
internal fun searchChoiceCount(f: JSONObject?): Int =
    if (f == null) 0
    else searchFilterCount(f) + (f.optJSONObject("genres")?.length() ?: 0) +
        (if (f.isNull("catalog") || !f.isNull("preset")) 0 else 1) +
        (if (f.optJSONObject("person") != null) 1 else 0)

/** How many titles, in words (null when unknown). */
internal fun searchCountText(total: Int?, loading: Boolean, shown: Int, more: Boolean, failed: Boolean = false): String? {
    if (failed && shown == 0) return null
    fun titles(n: Int) = if (n == 1) "title" else "titles"
    if (!loading && !more) return "${searchNumber(shown)} ${titles(shown)}"
    if (total != null && total >= 20000) return "${searchNumber(total / 1000 * 1000)}+ titles"
    if (total != null) return "About ${searchNumber(total)} ${titles(total)}"
    if (loading) return null
    return "${searchNumber(shown)}+ titles"
}

/** The same genre on another type's list (by name; Action <-> Action & Adventure, Sci-Fi <-> Sci-Fi & Fantasy). */
internal fun searchSameGenre(name: String, genres: List<JSONObject>): JSONObject? {
    fun parts(s: String) = s.lowercase().split("&").map { it.trim() }.filter { it.isNotEmpty() }
    val alias = mapOf("science fiction" to "sci-fi", "sci-fi" to "science fiction")
    val n = name.lowercase().trim()
    return genres.find { it.optString("name").lowercase().trim() == n }
        ?: genres.find { g -> parts(g.optString("name")).any { it == n || it == alias[n] } }
        ?: genres.find { g -> parts(name).any { p -> g.optString("name").lowercase().trim().let { it == p || it == alias[p] } } }
}

/**
 * The filters on another type: genres carried over by name, film-only fields dropped, addon catalog dropped.
 * A list (New releases, Top rated, Hidden gems) and mood stay cleanly across type switches.
 */
internal fun searchTypeSwitch(
    from: JSONObject,
    type: String,
    names: List<Triple<String, String, Int>>,
    genres: List<JSONObject>,
): JSONObject {
    val next = JSONObject(from.toString()).put("type", type)
    if (next.optJSONObject("base")?.has("catalog") == true) return next
    next.remove("catalog")
    next.remove("person")
    if (type != "movie") next.put("length", "any")
    val carried = JSONObject()
    val kept = JSONObject()
    for ((id, name, v) in names) {
        val same = searchSameGenre(name, genres)
        if (same != null) carried.put(same.optString("id"), v)
        else {
            carried.put(id, v)
            kept.put(id, name)
        }
    }
    next.put("genres", carried)
    if (kept.length() > 0) next.put("genreNames", kept) else next.remove("genreNames")
    return next
}

/** A chosen genre's name: from [config]'s list for the grid's type, or the one carried from another type. */
internal fun searchGenreName(f: JSONObject, config: JSONObject?, id: String): String? =
    config?.optJSONArray("genres").objects().find { it.optString("id") == id }?.optString("name")?.ifEmpty { null }
        ?: f.optJSONObject("genreNames")?.optString(id)?.ifEmpty { null }

/** A Home row's addon list ([key]) in [config]'s catalogs, or its other type's (same addon and id). */
internal fun searchRowList(config: JSONObject?, key: String): JSONObject? {
    val parts = key.split("|")
    if (parts.size < 3) return null
    fun norm(u: String) = u.removeSuffix("/manifest.json").removeSuffix("/")
    return config?.optJSONArray("catalogs").objects().firstOrNull { c ->
        c.optString("key").split("|").let { it.size >= 3 && norm(it[0]) == norm(parts[0]) && it[2] == parts[2] }
    }
}

/** Saved Search prefs as the filters Search opens with: a saved mood or spotlight opens Home ([searchHomeOf]). */
internal fun searchLaunchFilters(p: JSONObject): JSONObject =
    if (p.isNull("preset")) searchNoAnime(p.copySearch()) else searchHomeOf(p)

/**
 * Whether Search opens at Home with these saved prefs ([prefs] null: none saved, Home). Kept per viewer
 * ([SearchLaunchHint]) so that, before the first config comes back, Search shows Home only when it will
 * stay there: a launch onto a saved Browse grid shows the plain ground instead of Home for a second.
 */
internal fun searchOpensHome(prefs: JSONObject?): Boolean = prefs == null || searchAtHome(searchLaunchFilters(prefs))
internal fun searchLaunchType(prefs: JSONObject?): String? =
    prefs?.let { searchLaunchFilters(it).optString("type") }?.takeIf { t -> SEARCH_GRID_TYPES.any { it.first == t } }

/** Whether nothing is chosen: then Search shows its first screen instead of the grid. */
internal fun searchAtHome(f: JSONObject?): Boolean {
    if (f == null) return false
    val genres = f.optJSONObject("genres")
    if (genres != null && genres.length() > 0) return false
    for (key in listOf("decades", "languages")) {
        val a = f.optJSONArray(key)
        if (a != null && a.length() > 0) return false
    }
    if (f.optInt("rating") != 0 || f.optInt("maxVotes") != 0 || f.optBoolean("unreleased")) return false
    if (f.optString("length", "any") != "any" || f.optString("sort", "popular") != "popular" || f.optBoolean("reverse")) return false
    if (f.optJSONObject("person") != null) return false
    return f.isNull("catalog") && f.isNull("preset")
}

/**
 * Search's first screen (or the More like grid) instead of the browsing grid. Before the first config
 * comes back there are no filters yet ([f] null): that's Search Home still loading, not a grid, unless
 * the config failed ([failed]: the grid's error and Try again show). Without this the first Search tap
 * after launch showed the browsing grid for as long as that first bridge call took (about a second).
 */
internal fun searchFirstScreen(query: String, like: Title?, seeAll: Boolean, f: JSONObject?, failed: Boolean = false): Boolean {
    if (query.trim().length >= 2) return false
    if (like != null) return true
    if (f == null) return !seeAll && !failed
    return !seeAll && searchAtHome(f)
}

/** Whether Back goes from a card's, More like's or Popular's grid to the first screen. */
internal fun searchBackToFirst(query: String, like: Title?, seeAll: Boolean, f: JSONObject?): Boolean {
    if (query.trim().length >= 2) return false
    if (like != null || seeAll) return true
    return f != null && !searchAtHome(f)
}

internal data class SearchGridRemoved(
    val index: Int,
    val row: JSONObject,
    val removedForHide: Boolean = false,
    val removedForWatched: Boolean = false,
)

/**
 * The grids' last pages, outside the screen, for Back from a title: one per grid (its viewer and filters),
 * capped at 8 LRU entries so a secondary Search opened on the way doesn't evict the primary one.
 */
internal class SearchGridKept(
    val key: String,
    val rows: List<JSONObject>,
    val page: Int,
    val more: Boolean,
    val total: Int?,
    val hidden: Int,
    val kids: Boolean = false,
    val recipeSig: String = "",
    val types: List<String>? = null,
    val installed: Boolean = false,
    val hideWatched: Boolean = true,
    val removed: Map<Pair<String, String>, SearchGridRemoved> = emptyMap(),
) {
    companion object {
        private val kept = object : LinkedHashMap<String, SearchGridKept>() {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, SearchGridKept>?) = size > 8
        }
        private val kidsByViewer = HashMap<String, Boolean>()
        private fun matchesRow(row: JSONObject, titleType: String, titleId: String): Boolean =
            row.optString("id") == titleId && (titleType.isEmpty() || row.optString("type").let { it.isEmpty() || it == titleType })
        private fun matchesKey(pair: Pair<String, String>, titleType: String, titleId: String): Boolean =
            pair.second == titleId && (titleType.isEmpty() || pair.first.isEmpty() || pair.first == titleType)

        fun recordKids(viewerId: String?, kids: Boolean): Unit = synchronized(this) {
            if (viewerId != null) kidsByViewer[viewerId] = kids
        }

        /** Drops kept grids for [viewerId] whenever its Kids flag changes in place. */
        fun syncKids(viewerId: String?, kids: Boolean): Boolean = synchronized(this) {
            if (viewerId == null) return false
            val prev = kidsByViewer.put(viewerId, kids)
            if (prev != null && prev != kids) {
                val prefix = "$viewerId|"
                kept.keys.removeAll { it.startsWith(prefix) }
                return true
            }
            return false
        }

        /** Drops other cached grids for [viewerId] after an in-place hold-menu edit so sibling tabs stay fresh. */
        fun dropOthers(viewerId: String?, keepKey: String): Unit = synchronized(this) {
            val prefix = "$viewerId|"
            kept.keys.removeAll { it.startsWith(prefix) && it != keepKey }
        }

        /** Updates or removes [titleId] across all cached grids for [viewerId] without dropping pages or Back scroll position; Undo restores removed rows. */
        fun onTitleHidden(viewerId: String?, titleType: String, titleId: String, hidden: Boolean): Unit = synchronized(this) {
            if (titleId.isEmpty()) return
            val prefix = "$viewerId|"
            for ((k, e) in kept.toList()) {
                if (!k.startsWith(prefix)) continue
                val nextRemoved = LinkedHashMap(e.removed)
                var changed = false
                if (hidden) {
                    val filtered = ArrayList<JSONObject>(e.rows.size)
                    e.rows.forEachIndexed { idx, row ->
                        if (matchesRow(row, titleType, titleId)) {
                            changed = true
                            val rk = row.optString("type") to titleId
                            val prev = nextRemoved[rk]
                            nextRemoved[rk] = SearchGridRemoved(idx, row, removedForHide = true, removedForWatched = prev?.removedForWatched == true)
                        } else {
                            filtered.add(row)
                        }
                    }
                    for ((rk, saved) in e.removed) {
                        if (matchesKey(rk, titleType, titleId) && !saved.removedForHide) {
                            changed = true
                            nextRemoved[rk] = saved.copy(removedForHide = true)
                        }
                    }
                    if (changed) {
                        kept[k] = SearchGridKept(e.key, filtered, e.page, e.more, e.total, e.hidden, e.kids, e.recipeSig, e.types, e.installed, e.hideWatched, nextRemoved)
                    }
                } else {
                    val toRestore = e.removed.entries
                        .filter { (rk, saved) -> matchesKey(rk, titleType, titleId) && saved.removedForHide }
                        .sortedBy { it.value.index }
                    if (toRestore.isNotEmpty()) {
                        val nextRows = ArrayList(e.rows)
                        for ((rk, saved) in toRestore) {
                            changed = true
                            if (saved.removedForWatched && e.hideWatched) {
                                nextRemoved[rk] = saved.copy(removedForHide = false)
                            } else {
                                nextRemoved.remove(rk)
                                if (nextRows.none { matchesRow(it, rk.first, rk.second) }) {
                                    nextRows.add(saved.index.coerceIn(0, nextRows.size), saved.row)
                                }
                            }
                        }
                        if (changed) {
                            kept[k] = SearchGridKept(e.key, nextRows, e.page, e.more, e.total, e.hidden, e.kids, e.recipeSig, e.types, e.installed, e.hideWatched, nextRemoved)
                        }
                    }
                }
            }
        }

        /** Updates watched state or hides/restores [titleId] across all cached grids for [viewerId] without losing pages or scroll position. */
        fun onTitleWatched(viewerId: String?, titleType: String, titleId: String, watched: Boolean): Unit = synchronized(this) {
            if (titleId.isEmpty()) return
            val prefix = "$viewerId|"
            for ((k, e) in kept.toList()) {
                if (!k.startsWith(prefix)) continue
                val nextRemoved = LinkedHashMap(e.removed)
                var nextHidden = e.hidden
                var changed = false
                if (watched && e.hideWatched) {
                    val filtered = ArrayList<JSONObject>(e.rows.size)
                    e.rows.forEachIndexed { idx, row ->
                        if (matchesRow(row, titleType, titleId)) {
                            changed = true
                            nextHidden += 1
                            val rk = row.optString("type") to titleId
                            val prev = nextRemoved[rk]
                            val updatedRow = JSONObject(row.toString()).put("watched", true)
                            nextRemoved[rk] = SearchGridRemoved(idx, updatedRow, removedForHide = prev?.removedForHide == true, removedForWatched = true)
                        } else {
                            filtered.add(row)
                        }
                    }
                    for ((rk, saved) in e.removed) {
                        if (matchesKey(rk, titleType, titleId) && !saved.removedForWatched) {
                            changed = true
                            nextHidden += 1
                            nextRemoved[rk] = saved.copy(
                                row = JSONObject(saved.row.toString()).put("watched", true),
                                removedForWatched = true,
                            )
                        }
                    }
                    if (changed) {
                        kept[k] = SearchGridKept(e.key, filtered, e.page, e.more, e.total, nextHidden, e.kids, e.recipeSig, e.types, e.installed, e.hideWatched, nextRemoved)
                    }
                } else {
                    val nextRows = ArrayList<JSONObject>(e.rows.size)
                    for (row in e.rows) {
                        if (matchesRow(row, titleType, titleId) && row.optBoolean("watched") != watched) {
                            changed = true
                            nextRows.add(JSONObject(row.toString()).put("watched", watched))
                        } else {
                            nextRows.add(row)
                        }
                    }
                    val matchingRemoved = e.removed.entries
                        .filter { (rk, _) -> matchesKey(rk, titleType, titleId) }
                        .sortedBy { it.value.index }
                    for ((rk, saved) in matchingRemoved) {
                        val updatedRow = JSONObject(saved.row.toString()).put("watched", watched)
                        if (!watched && saved.removedForWatched) {
                            changed = true
                            nextHidden = (nextHidden - 1).coerceAtLeast(0)
                            if (saved.removedForHide) {
                                nextRemoved[rk] = saved.copy(row = updatedRow, removedForWatched = false)
                            } else {
                                nextRemoved.remove(rk)
                                if (nextRows.none { matchesRow(it, rk.first, rk.second) }) {
                                    nextRows.add(saved.index.coerceIn(0, nextRows.size), updatedRow)
                                }
                            }
                        } else if (saved.row.optBoolean("watched") != watched) {
                            changed = true
                            nextRemoved[rk] = saved.copy(row = updatedRow)
                        }
                    }
                    if (changed) {
                        kept[k] = SearchGridKept(e.key, nextRows, e.page, e.more, e.total, nextHidden, e.kids, e.recipeSig, e.types, e.installed, e.hideWatched, nextRemoved)
                    }
                }
            }
        }

        fun of(key: String, kids: Boolean? = null): SearchGridKept? = synchronized(this) {
            kept[key]?.takeIf { kids == null || it.kids == kids }
        }

        fun keep(
            key: String,
            rows: List<JSONObject>,
            page: Int,
            more: Boolean,
            total: Int?,
            hidden: Int,
            recipeSig: String? = null,
            types: List<String>? = null,
            installed: Boolean? = null,
            hideWatched: Boolean? = null,
        ): Unit = synchronized(this) {
            val viewerId = key.substringBefore('|')
            val isKids = kidsByViewer[viewerId] == true
            val previous = kept.remove(key)
            kept[key] = SearchGridKept(
                key, rows, page, more, total, hidden, isKids,
                recipeSig ?: previous?.recipeSig.orEmpty(),
                types ?: previous?.types,
                installed ?: previous?.installed ?: false,
                hideWatched ?: previous?.hideWatched ?: true,
            )
        }

        fun clear(): Unit = synchronized(this) {
            kept.clear()
            kidsByViewer.clear()
        }
    }
}
