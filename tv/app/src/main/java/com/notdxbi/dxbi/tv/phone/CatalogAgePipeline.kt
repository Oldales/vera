package com.notdxbi.dxbi.tv.phone

import com.notdxbi.dxbi.tv.phone.net.AgeState
import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot
import com.notdxbi.dxbi.tv.phone.net.VeraAddonClient
import com.notdxbi.dxbi.tv.phone.net.verdict
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicLong

internal typealias PendingAgeItem = Triple<String, String, List<String>?>

/**
 * Shared side-channel wait: while a screen waits for the page's addon list and rules, asks for them
 * again after [initialDelayMs] and then every [intervalMs] until [wait] returns or cancels.
 */
internal suspend fun <T> awaitSideChannels(
    resend: () -> Unit,
    initialDelayMs: Long = 5_000L,
    intervalMs: Long = 15_000L,
    wait: suspend () -> T,
): T = coroutineScope {
    val nudge = launch {
        delay(initialDelayMs)
        while (true) {
            resend()
            delay(intervalMs)
        }
    }
    try {
        wait()
    } finally {
        nudge.cancel()
    }
}

/**
 * Ref-counted set of titles whose kids verdicts are being looked up for a search request:
 * a lookup cancelled early never clears a key that a newer lookup still waits on.
 */
internal class SearchChecking {
    private val asked = HashMap<String, Int>()

    fun add(keys: List<String>): Unit = synchronized(this) {
        keys.forEach { asked[it] = (asked[it] ?: 0) + 1 }
    }

    fun remove(keys: List<String>): Unit = synchronized(this) {
        keys.forEach { k ->
            asked[k]?.let { if (it <= 1) asked.remove(k) else asked[k] = it - 1 }
        }
    }

    operator fun contains(key: String): Boolean = synchronized(this) { key in asked }
}

internal data class SearchRequest(
    val id: String,
    val key: String,
    val query: String,
    val viewerId: String,
) {
    /** Past [SEARCH_LATE_MS]: a list still coming doesn't hold the results up (REV 121). */
    @Volatile
    var late = false

    /** Per-request checking set so an older search's late resolution can't affect a newer one. */
    val checking = SearchChecking()
}

internal const val SEARCH_LATE_MS = 5_000L

/**
 * Pure-Kotlin shared catalog filtering + age-rating resolution pipeline used across Home, Search, and More Like This.
 *
 * Unifies:
 * - `applyRowFilter` over raw addon catalog rows
 * - `requestedAges` deduplication
 * - async `resolveBatch` + re-emission against latest `rulesSnapshot`
 * - candidate list verdict filtering (`filterCandidates` for `veraMore`)
 */
internal class CatalogAgePipeline(
    private val applyRowFilter: (
        row: VeraAddonClient.RawCatalogRow,
        rules: RulesSnapshot?,
        expectedViewer: String?,
        pendingOut: MutableList<PendingAgeItem>?,
    ) -> JSONObject,
    private val resolveBatch: suspend (List<PendingAgeItem>) -> Unit,
    private val currentRules: () -> RulesSnapshot?,
    private val currentViewerId: () -> String?,
    private val knownAge: (type: String, id: String) -> AgeState = { _, _ -> AgeState.Unknown },
    private val knownGenres: (type: String, id: String) -> List<String>? = { _, _ -> null },
    private val ageVersion: () -> Long = { -1L },
) {
    internal data class FilteredRow(
        val row: VeraAddonClient.RawCatalogRow,
        val json: JSONObject,
        val pending: List<PendingAgeItem>,
    )

    private data class CachedFilteredRow(
        val row: VeraAddonClient.RawCatalogRow,
        val rules: RulesSnapshot?,
        val viewerId: String,
        val ageVer: Long,
        val filtered: FilteredRow,
    )

    internal fun filterRows(
        rows: List<VeraAddonClient.RawCatalogRow>,
        rules: RulesSnapshot?,
        viewerId: String,
    ): List<FilteredRow> = rows.map { row ->
        val rowPending = ArrayList<PendingAgeItem>()
        FilteredRow(row, applyRowFilter(row, rules, viewerId, rowPending), rowPending)
    }

    internal fun selectFreshPending(
        pending: List<PendingAgeItem>,
        rules: RulesSnapshot?,
        viewerId: String,
        requestedAges: MutableSet<String>?,
    ): List<PendingAgeItem> {
        if (pending.isEmpty() || rules == null || rules.viewerId != viewerId) return emptyList()
        return if (requestedAges != null) {
            pending.filter { requestedAges.add("${it.first}:${it.second}") }
        } else {
            pending
        }
    }

    /**
     * Filters a candidate list (e.g. `veraMore` TMDB recommendations) against [rules], resolving
     * pending age verdicts up to [timeoutMs] before re-evaluating against the latest [currentRules].
     */
    suspend fun <T> filterCandidates(
        candidates: List<T>,
        rules: RulesSnapshot?,
        viewerId: String?,
        typeOf: (T) -> String,
        idOf: (T) -> String,
        timeoutMs: Long = 6_000L,
    ): List<T> {
        if (rules == null || (viewerId != null && rules.viewerId != viewerId)) return emptyList()
        val pending = ArrayList<PendingAgeItem>()
        for (c in candidates) {
            val type = typeOf(c)
            val id = idOf(c)
            val v = verdict(rules, viewerId, type, id, knownAge(type, id), knownGenres(type, id))
            if (v == null) pending.add(Triple(type, id, null))
        }
        if (pending.isNotEmpty()) {
            withTimeoutOrNull(timeoutMs) { resolveBatch(pending) }
        }
        val latestRules = currentRules() ?: return emptyList()
        if (viewerId != null && latestRules.viewerId != viewerId) return emptyList()
        return candidates.filter { c ->
            val type = typeOf(c)
            val id = idOf(c)
            verdict(latestRules, viewerId, type, id, knownAge(type, id), knownGenres(type, id)) == true
        }
    }

    /**
     * Home board policy on top of [CatalogAgePipeline]:
     * - retains [shownBoardRows] across refreshes (REV 105 F2)
     * - gates cache persistence on `!isSwitching()` and matching [gen]
     * - re-emits when `rulesSnapshot` updates
     */
    internal inner class HomeBoardPolicy {
        @Volatile
        var rawRows: List<VeraAddonClient.RawCatalogRow> = emptyList()

        @Volatile
        var rowsOwner: String? = null

        val gen = AtomicLong(0L)

        @Volatile
        private var ageJob: Job? = null

        // Memoizes read-only FilteredRow JSONObjects per row key; callers must not mutate emitted row JSON.
        private val filteredCacheLock = Any()
        private val filteredCache = HashMap<String, CachedFilteredRow>()

        private fun filterRowsMemoized(
            rows: List<VeraAddonClient.RawCatalogRow>,
            rules: RulesSnapshot?,
            viewerId: String,
        ): List<FilteredRow> {
            val ageVer = ageVersion()
            if (ageVer < 0L) return filterRows(rows, rules, viewerId)
            val out = ArrayList<FilteredRow>(rows.size)
            val nextCache = HashMap<String, CachedFilteredRow>(rows.size)
            synchronized(filteredCacheLock) {
                for (row in rows) {
                    val prev = filteredCache[row.key]
                    if (prev != null && prev.row === row && prev.rules === rules && prev.viewerId == viewerId && prev.ageVer == ageVer) {
                        out.add(prev.filtered)
                        nextCache[row.key] = prev
                    } else {
                        val rowPending = ArrayList<PendingAgeItem>()
                        val f = FilteredRow(row, applyRowFilter(row, rules, viewerId, rowPending), rowPending)
                        out.add(f)
                        nextCache[row.key] = CachedFilteredRow(row, rules, viewerId, ageVer, f)
                    }
                }
                filteredCache.clear()
                filteredCache.putAll(nextCache)
            }
            return out
        }

        /**
         * The rows Home shows for [who], to keep while a new load asks again: this run's,
         * or the saved board shown at start (already filtered for them). None for another viewer.
         */
        fun shownBoardRows(
            who: String,
            cacheViewer: String?,
            cachedBoard: JSONObject?,
        ): List<VeraAddonClient.RawCatalogRow> {
            if (rowsOwner == who) return rawRows
            if (rowsOwner != null || cacheViewer != who) return emptyList()
            val cats = cachedBoard?.optJSONArray("catalogs") ?: return emptyList()
            return cats.objects().mapNotNull { c ->
                if (c.optString("state") != Load.Ready.name) return@mapNotNull null
                VeraAddonClient.RawCatalogRow(
                    index = c.optInt("index"),
                    key = c.optString("key"),
                    id = c.optString("id"),
                    name = c.optString("name"),
                    type = c.optString("type"),
                    addonId = "",
                    addonName = c.optString("addon"),
                    discover = c.optString("discover"),
                    state = Load.Ready,
                    rawItems = c.optJSONArray("items").objects(),
                )
            }
        }

        fun emitBoard(
            rows: List<VeraAddonClient.RawCatalogRow>,
            rules: RulesSnapshot?,
            gen: Long,
            requestedAges: MutableSet<String>? = null,
            parentScope: CoroutineScope? = null,
            fallbackScope: CoroutineScope,
            isSwitching: () -> Boolean,
            onEmit: (JSONObject) -> Unit,
            onPersist: (viewerId: String, boardJson: JSONObject, gen: Long) -> Unit,
        ) {
            if (this.gen.get() != gen) return
            val expectedViewer = currentViewerId()?.takeIf { it.isNotEmpty() } ?: return
            val owner = rowsOwner
            if (owner != null && owner != expectedViewer) return

            val filtered = filterRowsMemoized(rows, rules, expectedViewer)
            val catalogsArr = JSONArray()
            val pending = ArrayList<PendingAgeItem>()
            for (f in filtered) {
                catalogsArr.put(f.json)
                pending.addAll(f.pending)
            }
            val out = JSONObject().put("catalogs", catalogsArr)
            onEmit(out)

            val allDone = rows.isNotEmpty() && rows.all { it.answered }
            if (allDone && rules != null && rules.viewerId == expectedViewer && !isSwitching()) {
                onPersist(expectedViewer, out, gen)
            }

            val freshPending = selectFreshPending(pending, rules, expectedViewer, requestedAges)
            if (freshPending.isNotEmpty()) {
                val targetScope = parentScope ?: fallbackScope
                val job = targetScope.launch {
                    resolveBatch(freshPending)
                    val latestRules = currentRules() ?: return@launch
                    val curExpected = currentViewerId()?.takeIf { it.isNotEmpty() } ?: return@launch
                    if (this@HomeBoardPolicy.gen.get() == gen &&
                        latestRules.viewerId == curExpected &&
                        rowsOwner == curExpected
                    ) {
                        val currentRows = rawRows
                        val refreshed = JSONArray()
                        currentRows.forEach { r -> refreshed.put(applyRowFilter(r, latestRules, curExpected, null)) }
                        val refreshedOut = JSONObject().put("catalogs", refreshed)
                        onEmit(refreshedOut)
                        val done = currentRows.isNotEmpty() && currentRows.all { it.answered }
                        if (done && !isSwitching()) {
                            onPersist(curExpected, refreshedOut, gen)
                        }
                    }
                }
                if (parentScope == null) {
                    ageJob?.cancel()
                    ageJob = job
                }
            }
        }

        fun onRulesChanged(
            rules: RulesSnapshot,
            isSwitching: () -> Boolean,
            fallbackScope: CoroutineScope,
            onEmit: (JSONObject) -> Unit,
            onPersist: (viewerId: String, boardJson: JSONObject, gen: Long) -> Unit,
        ) {
            if (isSwitching()) return
            if (rawRows.isNotEmpty() && rowsOwner == rules.viewerId) {
                emitBoard(
                    rows = rawRows,
                    rules = rules,
                    gen = gen.get(),
                    requestedAges = null,
                    parentScope = null,
                    fallbackScope = fallbackScope,
                    isSwitching = isSwitching,
                    onEmit = onEmit,
                    onPersist = onPersist,
                )
            }
        }

        fun cancelAgeJob() {
            ageJob?.cancel()
            ageJob = null
        }

        fun reset() {
            gen.incrementAndGet()
            cancelAgeJob()
            rawRows = emptyList()
            rowsOwner = null
        }
    }

    /**
     * Typed-search policy on top of [CatalogAgePipeline]:
     * - ref-counted [SearchChecking] holds `Load.Ready` rows with pending kids verdicts in `Load.Loading`
     *   so "Nothing called X" never flashes before verdicts arrive
     * - [lateThresholdMs] marks still-loading rows as `late = true`
     * - [emitLock] serializes emissions so stale re-emits never overwrite newer rows (REV 121)
     */
    internal inner class SearchPolicy(
        val lateThresholdMs: Long = SEARCH_LATE_MS,
    ) {
        val emitLock = Any()
        val requestFlow = MutableStateFlow<SearchRequest?>(null)
        val stateFlow = MutableStateFlow<JSONObject?>(null)

        @Volatile
        var rawRows: List<VeraAddonClient.RawCatalogRow> = emptyList()

        @Volatile
        var rawErrors: List<VeraAddonClient.AddonErrorInfo> = emptyList()

        @Volatile
        var rawRequest: SearchRequest? = null

        @Volatile
        private var ageJob: Job? = null

        private fun checkingFor(request: SearchRequest): SearchChecking = request.checking

        /**
         * Typed search's rows as the screen gets them, each filtered by the kids rules. [startChecking]
         * receives undecided titles before row states are finalized so rows with titles being decided
         * stay in [Load.Loading] instead of flashing "Nothing called X".
         */
        private fun searchRowsJson(
            request: SearchRequest,
            viewerId: String,
            rows: List<VeraAddonClient.RawCatalogRow>,
            rules: RulesSnapshot?,
            startChecking: (List<PendingAgeItem>) -> Unit,
        ): JSONArray {
            val filtered = filterRows(rows, rules, viewerId)
            startChecking(filtered.flatMap { it.pending })
            val checking = checkingFor(request)
            val catalogsArr = JSONArray()
            for (f in filtered) {
                val row = f.row
                val o = f.json
                val rowPending = f.pending
                if (row.state == Load.Ready && rowPending.any { "${it.first}:${it.second}" in checking }) o.put("state", Load.Loading.name)
                // (by the state it's shown with: a kids profile's row whose titles are being decided doesn't hold Search up again)
                if (request.late && o.optString("state").let { it == Load.Loading.name || it == Load.None.name }) o.put("late", true)
                catalogsArr.put(o)
            }
            return catalogsArr
        }

        fun emitSearch(
            request: SearchRequest,
            viewerId: String,
            rows: List<VeraAddonClient.RawCatalogRow>,
            requestedAges: MutableSet<String>,
            parentScope: CoroutineScope,
        ) {
            if (requestFlow.value !== request || currentViewerId() != viewerId) return
            var freshPending: List<PendingAgeItem> = emptyList()
            synchronized(emitLock) {
                if (requestFlow.value !== request || rawRequest !== request || currentViewerId() != viewerId) return
                val rules = currentRules()
                val catalogsArr = searchRowsJson(request, viewerId, rows, rules) { pending ->
                    freshPending = selectFreshPending(pending, rules, viewerId, requestedAges)
                    if (freshPending.isNotEmpty()) {
                        checkingFor(request).add(freshPending.map { "${it.first}:${it.second}" })
                    }
                }
                stateFlow.value = JSONObject().put("request", request.id).put("catalogs", catalogsArr)
            }
            if (freshPending.isNotEmpty()) {
                val asked = freshPending
                val released = java.util.concurrent.atomic.AtomicBoolean(false)
                val job = parentScope.launch {
                    try {
                        resolveBatch(asked)
                    } finally {
                        if (released.compareAndSet(false, true)) checkingFor(request).remove(asked.map { "${it.first}:${it.second}" })
                    }
                    if (requestFlow.value === request && currentViewerId() == viewerId) {
                        emitSearchAgain(request, viewerId, allowResolve = false, resolveScope = parentScope)
                    }
                }
                job.invokeOnCompletion {
                    if (released.compareAndSet(false, true)) checkingFor(request).remove(asked.map { "${it.first}:${it.second}" })
                }
            }
        }

        fun emitSearchAgain(
            request: SearchRequest,
            viewerId: String,
            allowResolve: Boolean = false,
            resolveScope: CoroutineScope? = null,
        ) {
            if (requestFlow.value !== request || currentViewerId() != viewerId) return
            var pending: List<PendingAgeItem> = emptyList()
            synchronized(emitLock) {
                if (requestFlow.value !== request || rawRequest !== request || currentViewerId() != viewerId) return
                val rules = currentRules()
                val catalogsArr = searchRowsJson(request, viewerId, rawRows, rules) { found ->
                    if (allowResolve && found.isNotEmpty() && rules != null && rules.viewerId == viewerId) {
                        pending = found
                        checkingFor(request).add(found.map { "${it.first}:${it.second}" })
                    }
                }
                stateFlow.value = JSONObject().put("request", request.id).put("catalogs", catalogsArr)
            }
            if (pending.isNotEmpty() && resolveScope != null) {
                val asked = pending
                val released = java.util.concurrent.atomic.AtomicBoolean(false)
                ageJob?.cancel()
                val job = resolveScope.launch {
                    try {
                        resolveBatch(asked)
                    } finally {
                        if (released.compareAndSet(false, true)) checkingFor(request).remove(asked.map { "${it.first}:${it.second}" })
                    }
                    if (requestFlow.value === request && currentViewerId() == viewerId) {
                        emitSearchAgain(request, viewerId, allowResolve = false, resolveScope = resolveScope)
                    }
                }
                ageJob = job
                job.invokeOnCompletion {
                    if (released.compareAndSet(false, true)) checkingFor(request).remove(asked.map { "${it.first}:${it.second}" })
                }
            }
        }

        fun markLate(request: SearchRequest, viewerId: String) {
            val rows = synchronized(emitLock) {
                request.late = true
                stateFlow.value?.takeIf { it.optString("request") == request.id }?.optJSONArray("catalogs").objects()
            }
            if (rows.any { it.optString("state") == Load.Loading.name || it.optString("state") == Load.None.name }) {
                emitSearchAgain(request, viewerId)
            }
        }

        fun onRulesChanged(
            rules: RulesSnapshot,
            isSwitching: () -> Boolean,
            resolveScope: CoroutineScope,
        ) {
            if (isSwitching()) return
            val req = rawRequest
            if (req != null && requestFlow.value === req && req.viewerId == rules.viewerId && rawRows.isNotEmpty()) {
                emitSearchAgain(req, rules.viewerId, allowResolve = true, resolveScope = resolveScope)
            }
        }

        fun cancelAgeJob() {
            ageJob?.cancel()
            ageJob = null
        }

        fun reset(clearRequest: Boolean = false) {
            cancelAgeJob()
            synchronized(emitLock) {
                rawRows = emptyList()
                rawErrors = emptyList()
                rawRequest = null
                stateFlow.value = null
                if (clearRequest) requestFlow.value = null
            }
        }
    }
}
