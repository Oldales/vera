package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.strings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

/**
 * Backend port at the Search session engine seam so paging, Source Pin, Mood browse,
 * and type-tab switching are 100% JVM-testable with fake ports.
 */
internal interface SearchBackendPort {
    suspend fun callConfig(type: String): JSONObject
    suspend fun callPrefs(filters: JSONObject): JSONObject?
    suspend fun callBrowse(effective: JSONObject, page: Int, requestId: String): JSONObject
    suspend fun callCancel(requestId: String)
    fun cachedGenres(viewerId: String?, type: String): List<JSONObject>
    fun isViewerStillActive(viewerId: String?, kids: Boolean): Boolean
    fun newRequestId(): String = UUID.randomUUID().toString()
    suspend fun delayMs(ms: Long) {
        delay(ms)
    }
}

/**
 * Pure-JVM Search session coordinator wrapping [reduceSearchSession] and [SearchBackendPort].
 * Owns authoritative state, paging loop (including 3-hop empty-page guard and `recipeSig`
 * invalidation), synchronous cache-backed type switches, and Kids eviction.
 */
internal class SearchSessionEngine(
    private val port: SearchBackendPort,
    initialState: SearchSessionState = SearchSessionState(),
) {
    private val _state = MutableStateFlow(initialState)
    val stateFlow: StateFlow<SearchSessionState> = _state.asStateFlow()
    val state: SearchSessionState get() = _state.value

    private var typeAskSeq = 0
    private val browseSeq = AtomicLong(0L)

    fun dispatch(action: SearchSessionAction): SearchTransition {
        val transition = reduceSearchSession(_state.value, action)
        _state.value = transition.state
        applySideEffects(transition.effects)
        return transition
    }

    private fun applySideEffects(effects: List<SearchSessionEffect>) {
        for (effect in effects) {
            when (effect) {
                SearchSessionEffect.ClearGridCache -> SearchGridKept.clear()
                is SearchSessionEffect.KeepGridCache -> SearchGridKept.keep(
                    effect.cacheKey,
                    effect.rows,
                    effect.page,
                    effect.more,
                    effect.total,
                    effect.hidden,
                    effect.recipeSig,
                    effect.types,
                    effect.installed,
                    effect.hideWatched,
                )
                is SearchSessionEffect.DropOtherCachedGrids ->
                    SearchGridKept.dropOthers(effect.viewerId, effect.keepKey)
                else -> Unit
            }
        }
    }

    fun changeFilters(next: JSONObject, useCache: Boolean = false): SearchTransition {
        val cur = state
        val nextKey = veraSearchCacheKey(cur.viewerId, next)
        val sameFilter = cur.filters?.let { veraSearchCacheKey(cur.viewerId, it) == nextKey } == true
        val hit = if (useCache && !sameFilter) SearchGridKept.of(nextKey, cur.viewerKids) else null
        return dispatch(SearchSessionAction.ChangeFilters(next, useCache = useCache, cachedHit = hit))
    }

    fun genreNamesOf(from: JSONObject): List<Triple<String, String, Int>> =
        from.optJSONObject("genres")?.let { g ->
            g.keys().asSequence().toList().mapNotNull { id ->
                searchGenreName(from, state.config, id)?.let { Triple(id, it, g.optInt(id)) }
            }
        }.orEmpty()

    /**
     * Attempts a synchronous type switch when no genres are selected or [targetType]'s genres are
     * already cached. Always advances [typeAskSeq] so any in-flight async switch is invalidated.
     * Returns true if handled synchronously (or no-op); false if caller should invoke [switchType].
     */
    fun trySwitchTypeSync(targetType: String): Boolean {
        val from = state.filters ?: return true
        if (from.optString("type") == targetType) {
            typeAskSeq++
            return true
        }
        val names = genreNamesOf(from)
        val cachedGenres = port.cachedGenres(state.viewerId, targetType)
        if (names.isEmpty() || cachedGenres.isNotEmpty()) {
            typeAskSeq++
            val preview = searchTypeSwitch(from, targetType, names, cachedGenres)
            val hit = SearchGridKept.of(veraSearchCacheKey(state.viewerId, preview), state.viewerKids)
            dispatch(
                SearchSessionAction.SwitchType(
                    targetType = targetType,
                    genreNames = names,
                    targetGenres = cachedGenres,
                    cachedHit = hit,
                )
            )
            return true
        }
        return false
    }

    /**
     * Switches between All / Films / Series. Resolves synchronously when genres are already known
     * (avoiding loading flash on cached tabs); otherwise awaits config for [targetType] and applies
     * only if no newer tap arrived.
     */
    suspend fun switchType(targetType: String): Boolean {
        val ask = ++typeAskSeq
        val from = state.filters ?: return false
        if (from.optString("type") == targetType) return false
        val names = genreNamesOf(from)
        val cachedGenres = port.cachedGenres(state.viewerId, targetType)
        if (names.isEmpty() || cachedGenres.isNotEmpty()) {
            val preview = searchTypeSwitch(from, targetType, names, cachedGenres)
            val hit = SearchGridKept.of(veraSearchCacheKey(state.viewerId, preview), state.viewerKids)
            dispatch(
                SearchSessionAction.SwitchType(
                    targetType = targetType,
                    genreNames = names,
                    targetGenres = cachedGenres,
                    cachedHit = hit,
                )
            )
            return true
        }
        val fetchedConfig = try {
            port.callConfig(targetType)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        if (typeAskSeq != ask || state.filters !== from) return false
        val targetGenres = fetchedConfig?.optJSONArray("genres").objects()
        val preview = searchTypeSwitch(from, targetType, names, targetGenres)
        val hit = SearchGridKept.of(veraSearchCacheKey(state.viewerId, preview), state.viewerKids)
        dispatch(
            SearchSessionAction.SwitchType(
                targetType = targetType,
                genreNames = names,
                targetGenres = targetGenres,
                cachedHit = hit,
                updatedConfig = fetchedConfig,
            )
        )
        return true
    }

    fun syncKids(kids: Boolean) {
        val cacheFlipped = SearchGridKept.syncKids(state.viewerId, kids)
        dispatch(SearchSessionAction.SyncKids(kids, cacheFlipped))
    }

    /**
     * Bootstraps initial movie config and saved preferences when filters have not been seeded yet.
     */
    suspend fun loadInitialConfig() {
        val cur = state
        if (cur.reload > 0 && cur.config != null && cur.filters != null) return
        if (cur.filters == null) {
            _state.value = cur.copy(loading = true, error = null)
        }
        try {
            val config = port.callConfig("movie")
            if (!port.isViewerStillActive(cur.viewerId, cur.viewerKids)) return
            dispatch(SearchSessionAction.InitialConfigLoaded(config))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (port.isViewerStillActive(cur.viewerId, cur.viewerKids)) {
                dispatch(SearchSessionAction.ConfigFailed(e.message))
            }
        }
    }

    /** Refreshes `veraSearchConfig` for the active media type. */
    suspend fun loadTypeConfig(type: String) {
        val cur = state
        try {
            val config = port.callConfig(type)
            if (port.isViewerStillActive(cur.viewerId, cur.viewerKids)) {
                dispatch(SearchSessionAction.TypeConfigLoaded(config))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (port.isViewerStillActive(cur.viewerId, cur.viewerKids)) {
                dispatch(SearchSessionAction.ConfigFailed(e.message))
            }
        }
    }

    /**
     * Executes browse pagination for the current [state.filters] and [state.page], honoring:
     * - synchronous `keptSkip` fast-path on cached tab/Back restore
     * - `pending` response polling
     * - `recipeSig` invalidation (clears cache and restarts cleanly from page 1)
     * - 3-hop empty-page paging cap (`emptyHopLimitReached`)
     * - non-cancellable `veraSearchCancel` cleanup
     */
    suspend fun loadBrowsePage(nameSearch: Boolean) {
        val mySeq = browseSeq.incrementAndGet()
        val initial = state
        val f = initial.filters ?: return
        val viewerId = initial.viewerId
        val viewerKids = initial.viewerKids
        val cacheKey = veraSearchCacheKey(viewerId, f)
        if (initial.keptSkip == SearchKeptSkip(cacheKey, initial.page, initial.reload)) {
            dispatch(SearchSessionAction.ConsumeKeptSkip)
            if (!initial.fromHome && !nameSearch) {
                try {
                    port.callPrefs(f)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // Best-effort preference save on cached restore.
                }
            }
            return
        }

        val isCurrent = {
            browseSeq.get() == mySeq &&
                state.filters?.let { veraSearchCacheKey(viewerId, it) } == cacheKey &&
                port.isViewerStillActive(viewerId, viewerKids)
        }
        dispatch(SearchSessionAction.BrowseStarted(initial.page))
        var requestId = port.newRequestId()
        var reqPage = initial.page
        var hops = 0
        var previous = if (initial.page == 1) emptyList() else state.rows
        var previousHidden = if (initial.page == 1) 0 else state.hidden
        try {
            if (!initial.fromHome && !nameSearch) {
                port.callPrefs(f)
                if (!isCurrent()) return
            }
            val effective = veraSearchEffective(f)
            while (true) {
                var hopEffect: SearchSessionEffect.HopEmptyBrowsePage? = null
                while (true) {
                    val response = port.callBrowse(effective, reqPage, requestId)
                    if (!isCurrent()) return
                    response.optString("failed").ifEmpty { null }?.let { throw IllegalStateException(it) }
                    val transition = dispatch(
                        SearchSessionAction.BrowsePageApplied(
                            reqPage = reqPage,
                            items = response.optJSONArray("items").objects(),
                            more = response.optBoolean("more"),
                            total = if (!response.isNull("total") && response.has("total")) response.optInt("total") else null,
                            pageHidden = response.optInt("hidden"),
                            previousHidden = previousHidden,
                            previousRows = previous,
                            recipeSig = response.optString("recipeSig"),
                            installed = response.optBoolean("installed"),
                            hasTypes = response.has("types"),
                            types = response.optJSONArray("types")?.strings(),
                            pending = response.optBoolean("pending"),
                            hops = hops,
                        )
                    )
                    val restart = transition.effects.filterIsInstance<SearchSessionEffect.RestartBrowseFromPageOne>().firstOrNull()
                    if (restart != null) {
                        previous = emptyList()
                        previousHidden = 0
                        hops = 0
                        reqPage = 1
                        requestId = port.newRequestId()
                        continue
                    }
                    val poll = transition.effects.filterIsInstance<SearchSessionEffect.PollPendingBrowse>().firstOrNull()
                    if (poll != null) {
                        port.delayMs(poll.delayMs)
                        if (!isCurrent()) return
                        continue
                    }
                    hopEffect = transition.effects.filterIsInstance<SearchSessionEffect.HopEmptyBrowsePage>().firstOrNull()
                    break
                }
                if (hopEffect == null) break
                previous = state.rows
                previousHidden = state.hidden
                reqPage = hopEffect.nextPage
                hops = hopEffect.nextHops
                requestId = port.newRequestId()
            }
            if (isCurrent()) {
                val done = state
                SearchGridKept.recordKids(viewerId, viewerKids)
                SearchGridKept.keep(
                    cacheKey,
                    done.rows,
                    done.loadedPage,
                    done.more,
                    done.total,
                    done.hidden,
                    done.activeRecipeSig,
                    done.rowTabs,
                    done.installedGrid,
                    hideWatched = f.optBoolean("hideWatched", true),
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isCurrent()) dispatch(SearchSessionAction.BrowseFailed(e.message))
        } finally {
            if (isCurrent()) dispatch(SearchSessionAction.BrowseFinished)
            withContext(NonCancellable) {
                try {
                    port.callCancel(requestId)
                } catch (_: Exception) {
                    // Best-effort cancellation on dispose/error.
                }
            }
        }
    }

    /**
     * In-place hold-menu edit on a grid row (`after == null` removes it); returns an Undo lambda
     * that restores the row if the same grid is still active.
     */
    fun editRow(
        id: String,
        countHidden: Boolean = false,
        edit: (JSONObject) -> JSONObject?,
    ): () -> Unit {
        val cur = state
        val key = cur.cacheKey ?: "${cur.viewerId}|${cur.filters}"
        val at = cur.rows.indexOfFirst { it.optString("id") == id }
        if (at < 0) return {}
        val before = cur.rows[at]
        val after = edit(before.copySearch())
        dispatch(SearchSessionAction.EditRowApplied(id = id, at = at, after = after, countHidden = countHidden))
        return {
            dispatch(
                SearchSessionAction.UndoRowEdit(
                    cacheKey = key,
                    id = id,
                    at = at,
                    before = before,
                    wasRemoved = after == null,
                    countHidden = countHidden,
                )
            )
        }
    }
}
