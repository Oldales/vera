package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.ranking.VeraAiringNow
import com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge
import com.notdxbi.dxbi.tv.ranking.VeraTitleIdentity
import com.notdxbi.dxbi.tv.phone.net.searchCatalogs as selectSearchCatalogs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Parallel native HTTP client for Stremio addon catalogs, search, Discover paging,
 * title metadata (with `veraPictures` Metahub thumbnail repair), and addon poster fallback.
 * Never exposes full addon URLs, tokens, or query strings in diagnostics.
 */
class VeraAddonClient(
    private val ageLookup: VeraAgeLookup,
    private val clientOverride: OkHttpClient? = null,
    private val imdbSuggestBase: String? = DEFAULT_IMDB_SUGGEST_BASE,
    private val armBase: String = "https://arm.haglund.dev/api/v2",
) {
    data class RawCatalogRow(
        val index: Int,
        val key: String,
        val id: String,
        val name: String,
        val type: String,
        val addonId: String,
        val addonName: String,
        val discover: String,
        val state: Load,
        val rawItems: List<JSONObject>,
        val errorCode: Int? = null,
        // (Home: false until this load's answer for the row came; a row shown with the last load's items meanwhile
        // is Ready. keptAfterError: the answer failed and the last items stay, REV 105 review F2)
        val answered: Boolean = true,
        val keptAfterError: Boolean = false,
    )

    data class AddonErrorInfo(
        val index: Int,
        val addonName: String,
        val errorCode: Int?,
        val unexpectedResponse: Boolean,
    )

    data class DiscoverResult(
        val state: Load,
        val items: List<JSONObject>,
        val nextPage: Boolean,
        val pendingRestrict: List<Triple<String, String, List<String>?>>,
        val rawCount: Int = items.size,
        /** The page as the addon sent it, before the viewer's rules: Discover keeps these and filters when it builds */
        val rawItems: List<JSONObject> = items,
    )

    data class NativeMetaResult(
        val state: Load,
        val metaJson: JSONObject?,
        val sourceAddonId: String?,
        val repairedThumbnails: Boolean = false,
        /** False: no addon has titles of this kind, so none was asked */
        val asked: Boolean = true,
        /** True when served straight from the in-memory LRU cache (skipped by latency histograms). */
        val fromRamCache: Boolean = false,
    )

    private data class RepairOutcome(
        val repaired: Boolean,
        val definite: Boolean,
    )

    private data class FallbackPics(
        val addonId: String,
        val pics: Map<String, String>,
        val counts: Map<Int, Int>,
    )

    private data class ParsedCatalog(
        val state: Load,
        val items: List<JSONObject>,
        val errorCode: Int?,
        val unexpectedResponse: Boolean,
        /** How many the addon sent: its next page goes by that */
        val sent: Int = items.size,
    )

    private data class CachedSearchResult(
        val atMs: Long,
        val rows: List<RawCatalogRow>,
    )

    private data class CachedMetaResult(
        val atMs: Long,
        val ttlMs: Long,
        val result: NativeMetaResult,
        val repairDone: Boolean,
    )

    private val seasonStatus = ConcurrentHashMap<String, String>()
    private val seriesFallbacks = ConcurrentHashMap<String, List<FallbackPics>>()
    private val searchCacheLock = Any()
    // Pre-filter raw addon search rows only (viewer/kids filtering runs downstream in CatalogAgePipeline,
    // and clearMemory() clears this cache on account switch). Must never store viewer-filtered rows.
    private val searchQueryCache = object : LinkedHashMap<String, CachedSearchResult>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CachedSearchResult>?): Boolean = size > 24
    }
    private val metaCacheLock = Any()
    private val metaCacheGen = AtomicInteger(0)
    // Raw addon meta responses (normalized & optionally thumbnail-repaired), independent of viewer rules;
    // cleared in clearMemory() on account switch and bypassed when forceNetwork = true.
    private val metaCache = object : LinkedHashMap<String, CachedMetaResult>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CachedMetaResult>?): Boolean = size > 48
    }
    private val metaFetchScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /**
     * Filters [row] items fail-closed through [VeraRestrict.filterItems] using cached ages/genres
     * from [ageLookup], optionally recording unresolved items into [pendingOut], and emits the
     * `views.board` row JSON structure expected by `Row.from`.
     */
    fun applyRowFilter(
        row: RawCatalogRow,
        rules: RulesSnapshot?,
        expectedViewer: String?,
        pendingOut: MutableList<Triple<String, String, List<String>?>>? = null,
    ): JSONObject {
        val filtered = filterItems(
            rules = rules,
            expectedViewer = expectedViewer,
            items = row.rawItems,
            ageLookup = { t, id -> ageLookup.known(t, id) },
            genreLookup = { item -> resolveItemGenres(item) },
        )
        if (pendingOut != null && filtered.pending.isNotEmpty()) {
            pendingOut.addAll(filtered.pending)
        }
        return JSONObject()
            .put("index", row.index)
            .put("key", row.key)
            .put("id", row.id)
            .put("name", row.name)
            .put("type", row.type)
            .put("addon", row.addonName)
            .put("discover", row.discover)
            .put("state", row.state.name)
            .put("items", JSONArray(filtered.kept))
    }

    private fun AddonCatalogRef.markedItems(items: List<JSONObject>): List<JSONObject> =
        if (addon.adult || catalog.adult) items.map { JSONObject(it.toString()).put("adult", true) } else items

    /**
     * Loads Home board catalogs (up to 30) in bounded parallel (`Semaphore(6)`), emitting initial
     * [Load.Loading] skeleton rows immediately and progress snapshots as each catalog completes.
     * A row in [previous] (same key, Ready with items) keeps showing those items until its new answer comes, and
     * after a failed answer too; a forced load that fails falls back to the HTTP cache's stale copy first.
     */
    suspend fun loadBoard(
        addons: List<AddonDescriptor>,
        forceNetwork: Boolean = false,
        previous: List<RawCatalogRow> = emptyList(),
        allowAdult: Boolean = false,
        onProgress: (List<RawCatalogRow>) -> Unit,
    ) {
        val refs = boardCatalogs(addons, 30, allowAdult)
        val shown = previous.filter { it.state == Load.Ready && it.rawItems.isNotEmpty() }.associateBy { it.key }
        val rows = refs.mapIndexed { index, ref ->
            val s = skeletonRow(index, ref).copy(answered = false)
            shown[s.key]?.let { s.copy(state = Load.Ready, rawItems = ref.markedItems(it.rawItems)) } ?: s
        }.toMutableList()
        val progressMutex = Mutex()
        onProgress(rows.toList())
        if (refs.isEmpty()) return

        val sem = Semaphore(10)
        val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 600, staleOnErrorSeconds = 86400)
        coroutineScope {
            refs.mapIndexed { index, ref ->
                async {
                    val parsed = sem.withPermit {
                        val url = buildResourceUrl(ref.addon.transportUrl, "catalog", ref.catalog.type, ref.catalog.id)
                        fetchCatalog(
                            url, policy, forceNetwork, timeoutMs = 15_000, staleOnForcedError = true,
                            airingNow = VeraAiringNow.isRow(ref.catalog.id, ref.catalog.name),
                        )
                    }
                    progressMutex.withLock {
                        val was = rows[index]
                        rows[index] = if (parsed.state == Load.Err && was.state == Load.Ready && was.rawItems.isNotEmpty()) {
                            was.copy(answered = true, keptAfterError = true, errorCode = parsed.errorCode)
                        } else was.copy(
                            state = parsed.state,
                            rawItems = ref.markedItems(parsed.items),
                            errorCode = parsed.errorCode,
                            answered = true,
                        )
                        onProgress(rows.toList())
                    }
                }
            }.awaitAll()
        }
    }

    /**
     * Searches searchable catalogs (up to 20) in bounded parallel (`Semaphore(6)`).
     * HTTP 200 with empty/omitted `metas` is [Load.Ready] with zero items and zero errors;
     * non-200, network failure, or malformed shape produces [Load.Err] and sanitized [AddonErrorInfo].
     */
    suspend fun searchCatalogs(
        addons: List<AddonDescriptor>,
        query: String,
        forceNetwork: Boolean = false,
        ai: Boolean = true,
        allowAdult: Boolean = false,
        onProgress: (List<RawCatalogRow>, List<AddonErrorInfo>) -> Unit,
    ) {
        val refs = selectSearchCatalogs(addons, 20, ai, allowAdult)
        val normalizedQ = query.trim().lowercase(java.util.Locale.ROOT)
        val useImdbSuggest = !imdbSuggestBase.isNullOrBlank() &&
            normalizedQ.length >= 2 &&
            (imdbSuggestBase != DEFAULT_IMDB_SUGGEST_BASE || refs.any { !isLoopbackUrl(it.addon.transportUrl) })
        val cacheKey = if (!forceNetwork && normalizedQ.isNotEmpty() && (refs.isNotEmpty() || useImdbSuggest)) {
            buildString {
                append(if (ai) "1|" else "0|")
                append(if (useImdbSuggest) "im|" else "")
                append(normalizedQ)
                for (r in refs) {
                    append('|').append(r.addon.transportUrl).append('#').append(r.catalog.type).append('/').append(r.catalog.id)
                    if (r.addon.adult || r.catalog.adult) append("|adult")
                }
            }
        } else null
        if (cacheKey != null) {
            val hit = synchronized(searchCacheLock) { searchQueryCache[cacheKey] }
            if (hit != null && System.currentTimeMillis() - hit.atMs < 180_000L) {
                onProgress(hit.rows, emptyList())
                return
            }
        }

        val rows = refs.mapIndexed { index, ref -> skeletonRow(index, ref) }.toMutableList()
        val imdbRowIdx = if (useImdbSuggest) {
            val idx = rows.size
            rows.add(
                RawCatalogRow(
                    index = idx,
                    key = "vera.imdb.suggest:multi:search",
                    id = "search",
                    name = "IMDb Suggestions",
                    type = "multi",
                    addonId = "vera.imdb.suggest",
                    addonName = "IMDb",
                    discover = "",
                    state = Load.Loading,
                    rawItems = emptyList(),
                    errorCode = null,
                ),
            )
            idx
        } else -1
        val errors = HashMap<Int, AddonErrorInfo>()
        val progressMutex = Mutex()
        onProgress(rows.toList(), emptyList())
        if (refs.isEmpty() && imdbRowIdx < 0) return

        val sem = Semaphore(10)
        val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 300, staleOnErrorSeconds = 0)
        val extra = listOf("search" to query)
        coroutineScope {
            val jobs = refs.mapIndexed { index, ref ->
                async {
                    val url = buildResourceUrl(ref.addon.transportUrl, "catalog", ref.catalog.type, ref.catalog.id, extra)
                    // (an AI search list can take 20 s or more for a query its server hasn't been asked yet: REV 118. It
                    // doesn't hold one of the ordinary places the others wait for: REV 121)
                    val parsed = if (com.notdxbi.dxbi.tv.ranking.veraAiCatalog(ref.catalog.id, ref.catalog.name))
                        fetchCatalog(url, policy, forceNetwork, timeoutMs = 30_000)
                    else sem.withPermit { fetchCatalog(url, policy, forceNetwork, timeoutMs = 12_000) }
                    progressMutex.withLock {
                        rows[index] = rows[index].copy(
                            state = parsed.state,
                            rawItems = ref.markedItems(parsed.items),
                            errorCode = parsed.errorCode,
                        )
                        if (parsed.state == Load.Err) {
                            errors[index] = AddonErrorInfo(
                                index = index,
                                addonName = sanitizeAddonName(ref.addon.name),
                                errorCode = parsed.errorCode,
                                unexpectedResponse = parsed.unexpectedResponse,
                            )
                        } else {
                            errors.remove(index)
                        }
                        val sortedErrors = errors.entries.sortedBy { it.key }.map { it.value }
                        onProgress(rows.toList(), sortedErrors)
                    }
                }
            }.toMutableList()
            var imdbFailed = false
            if (imdbRowIdx >= 0 && !imdbSuggestBase.isNullOrBlank()) {
                jobs.add(
                    async {
                        val fetched = fetchImdbSuggestions(imdbSuggestBase, query, policy, forceNetwork)
                        progressMutex.withLock {
                            if (fetched == null) imdbFailed = true
                            // (a failed fetch says so: Search names it after Try again, main quest phase 2 #23. Still
                            // no addon error: the problem log's addon lines are the addons')
                            rows[imdbRowIdx] = rows[imdbRowIdx].copy(
                                state = if (fetched == null) Load.Err else Load.Ready,
                                rawItems = fetched ?: emptyList(),
                                errorCode = null,
                            )
                            val sortedErrors = errors.entries.sortedBy { it.key }.map { it.value }
                            onProgress(rows.toList(), sortedErrors)
                        }
                    },
                )
            }
            jobs.awaitAll()
            if (cacheKey != null && !imdbFailed && errors.isEmpty() && rows.all { it.state == Load.Ready }) {
                synchronized(searchCacheLock) {
                    searchQueryCache[cacheKey] = CachedSearchResult(System.currentTimeMillis(), rows.toList())
                }
            }
        }
    }

    /**
     * Loads one Discover catalog page and applies kids filtering. [supportsSkip]: the catalog declares `skip`
     * ([catalogSupportsSkip]); only then is `skip` sent (when > 0) and is there a next page, as Stremio's core does.
     * A catalog without it has one page: asked for another, it would send page one again.
     */
    suspend fun loadDiscover(
        transportUrl: String,
        type: String,
        catalogId: String,
        extra: List<Pair<String, String>>,
        skip: Int,
        rules: RulesSnapshot?,
        expectedViewer: String?,
        supportsSkip: Boolean,
        forceNetwork: Boolean = false,
        name: String? = null,
    ): DiscoverResult {
        val markedPage = extra.any { it.first == "genre" && adultGenre(it.second) }
        val allowAdult = rules != null && rules.viewerId == expectedViewer && rules.kidsAge <= 0 && rules.adultContent
        if ((skip > 0 && !supportsSkip) || (markedPage && !allowAdult)) {
            return DiscoverResult(Load.Ready, emptyList(), nextPage = false, emptyList(), rawCount = 0)
        }
        val fullExtra = if (skip > 0) {
            extra.filterNot { it.first == "skip" } + ("skip" to skip.toString())
        } else {
            extra.filterNot { it.first == "skip" }
        }
        val url = buildResourceUrl(transportUrl, "catalog", type, catalogId, fullExtra)
            ?: return DiscoverResult(Load.Err, emptyList(), nextPage = false, emptyList())
        val parsed = fetchCatalog(
            url = url,
            policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 600, staleOnErrorSeconds = 3600),
            forceNetwork = forceNetwork,
            timeoutMs = 15_000,
            airingNow = VeraAiringNow.isRow(catalogId, name),
        )
        if (parsed.state != Load.Ready) {
            return DiscoverResult(Load.Err, emptyList(), nextPage = false, emptyList())
        }
        // A required genre can mark the entire answer even when its previews have no genres.
        val rows = if (markedPage) parsed.items.map { JSONObject(it.toString()).put("adult", true) } else parsed.items
        val rawCount = parsed.sent
        val filtered = filterItems(
            rules = rules,
            expectedViewer = expectedViewer,
            items = rows,
            ageLookup = { t, id -> ageLookup.known(t, id) },
            genreLookup = { item -> resolveItemGenres(item) },
        )
        return DiscoverResult(
            state = Load.Ready,
            items = filtered.kept,
            nextPage = supportsSkip && rawCount > 0,
            pendingRestrict = filtered.pending,
            rawCount = rawCount,
            rawItems = rows,
        )
    }

    /**
     * Fetches title metadata across matching addons in parallel, returning the first HTTP 200 non-null `meta`
     * without eagerly cancelling secondary fetches (so [loadSeriesFallbacks] can reuse them or hit the HTTP cache),
     * then normalizes entities and episode numbering for [metaJsonToDetailsJson] and runs native `veraPictures`
     * repair on series with broken `episodes.metahub.space` episode thumbnails.
     *
     * Series (REV 205): waits up to [SERIES_WAIT_MS] after the first answer for the other addons, keeps the answer
     * with the most episodes (ties: install order) and fills its blank episode fields from the others
     * ([VeraSeriesMerge.fillGaps]). [mergedParent]: the show has known split series merged into it, so its name comes
     * from another installed addon when that one names it differently from Cinemeta (display only).
     */
    suspend fun fetchMeta(
        addons: List<AddonDescriptor>,
        type: String,
        id: String,
        forceNetwork: Boolean = false,
        repairAsyncScope: kotlinx.coroutines.CoroutineScope? = null,
        onRepaired: ((NativeMetaResult) -> Unit)? = null,
        mergedParent: Boolean = false,
        allowAdult: () -> Boolean = { false },
    ): NativeMetaResult {
        // A general provider can claim every id and still return 404. Never race the two sets of answers.
        suspend fun load(matching: List<AddonDescriptor>) = fetchMatchingMeta(
            matching, addons, type, id, forceNetwork, repairAsyncScope, onRepaired, mergedParent,
        )
        val ordinary = load(addons.filter { addonServes(it, "meta", type, id) })
        if (ordinary.metaJson != null || !allowAdult()) return ordinary
        val restricted = addons.filter { it.adult && addonServes(it, "meta", type, id, allowAdultMeta = true) }
        if (restricted.isEmpty()) return ordinary
        val answer = load(restricted)
        return if (allowAdult()) answer else ordinary
    }

    private suspend fun fetchMatchingMeta(
        matching: List<AddonDescriptor>,
        addons: List<AddonDescriptor>,
        type: String,
        id: String,
        forceNetwork: Boolean,
        repairAsyncScope: kotlinx.coroutines.CoroutineScope?,
        onRepaired: ((NativeMetaResult) -> Unit)?,
        mergedParent: Boolean,
    ): NativeMetaResult {
        if (matching.isEmpty()) return NativeMetaResult(Load.Err, null, null, false, asked = false)

        val candidates = matching.mapNotNull { addon ->
            buildResourceUrl(addon.transportUrl, "meta", type, id)?.let { url -> addon to url }
        }
        if (candidates.isEmpty()) return NativeMetaResult(Load.Err, null, null, false)

        val ttlMs = if (type == "series") 900_000L else 1_800_000L
        val genAtStart = metaCacheGen.get()
        val metaCacheKey = buildString {
            append(type).append('|').append(id)
            if (matching.first().adult) append("|restricted")
            if (mergedParent) append("|merged")
            for ((addon, url) in candidates) append('|').append(addon.id).append('=').append(url)
        }
        if (!forceNetwork) {
            val nowMs = System.currentTimeMillis()
            val hit = synchronized(metaCacheLock) {
                val entry = metaCache[metaCacheKey]
                if (entry != null && nowMs - entry.atMs <= entry.ttlMs && entry.repairDone) entry.result
                else {
                    if (entry != null && nowMs - entry.atMs > entry.ttlMs) metaCache.remove(metaCacheKey)
                    null
                }
            }
            if (hit != null) return hit.copy(fromRamCache = true)
        }

        val policy = VeraHttp.VeraCachePolicy(
            maxAgeSeconds = if (type == "series") 900 else 1800,
            staleOnErrorSeconds = 604800,
        )
        var rawMeta: JSONObject? = null
        var sourceAddonId: String? = null
        // (series, REV 205: the other addons' answers, install order, that fill the kept answer's blank episode fields)
        var others: List<Pair<AddonDescriptor, JSONObject>> = emptyList()
        var pendingSeriesJobs: List<Deferred<JSONObject?>>? = null
        var pendingSeriesAnswers: java.util.concurrent.atomic.AtomicReferenceArray<JSONObject?>? = null
        val prefetched = HashMap<String, Deferred<JSONObject?>>()

        /** ARM's numbers for [id], once an answer under another one made it worth asking */
        val idList = AtomicReference<Map<String, String>?>(null)

        /** The answers so far that are about this title (TitleIdentitySpec.lean), install order */
        fun gathered(all: java.util.concurrent.atomic.AtomicReferenceArray<JSONObject?>): List<Pair<AddonDescriptor, JSONObject>> {
            val got = candidates.indices.mapNotNull { i -> all.get(i)?.let { candidates[i].first to it } }
            return VeraTitleIdentity.usable(got.map { it.second }, id, idList.get()).map { got[it] }
        }

        fun readMeta(addon: AddonDescriptor, body: String): JSONObject? {
            val meta = runCatching { JSONObject(body).optJSONObject("meta") }.getOrNull() ?: return null
            // A source flag alone never gives a title permission to play restricted streams.
            return meta.takeIf { (!addon.adult || titleMarkedAdult(it)) && !VeraTitleIdentity.otherKind(it, type, id) }
        }

        if (candidates.size == 1) {
            val (addon, url) = candidates[0]
            val resp = safeGetCached(url, policy, forceNetwork, timeoutMs = 15_000, maxBytes = META_MAX_BYTES)
            if (resp != null && resp.code == 200) {
                val meta = readMeta(addon, resp.body)
                if (meta != null) {
                    rawMeta = meta
                    sourceAddonId = addon.id
                }
            }
        } else {
            val winner = CompletableDeferred<Pair<AddonDescriptor, JSONObject>?>()
            val remaining = AtomicInteger(candidates.size)
            val jobs = ArrayList<Deferred<JSONObject?>>(candidates.size)
            val answers = java.util.concurrent.atomic.AtomicReferenceArray<JSONObject?>(candidates.size)
            // (0: not asked, 1: asked, 2: it answered or failed)
            val listStep = AtomicInteger(0)
            /** One that ARM has under this id is the page without waiting for an addon that may hang */
            fun offerListed() {
                val list = idList.get() ?: return
                for (i in candidates.indices) {
                    val meta = answers.get(i) ?: continue
                    if (VeraTitleIdentity.listed(meta, list, id)) {
                        winner.complete(candidates[i].first to meta)
                        return
                    }
                }
            }
            /** Everyone has answered. When they name different titles and ARM is still looking, it gets to say which */
            fun settle() {
                if (remaining.get() > 0) return
                val got = gathered(answers)
                if (listStep.get() == 1 && candidates.indices.count { answers.get(it) != null } > got.size) return
                winner.complete(got.firstOrNull())
            }
            for ((index, pair) in candidates.withIndex()) {
                val (addon, url) = pair
                val job = metaFetchScope.async {
                    val resp = safeGetCached(url, policy, forceNetwork, timeoutMs = 15_000, maxBytes = META_MAX_BYTES)
                    val meta = if (resp != null && resp.code == 200) {
                        readMeta(addon, resp.body)
                    } else {
                        null
                    }
                    if (meta != null) {
                        answers.set(index, meta)
                        // (under another database's id it may be another title: it waits until all have answered, or
                        // ARM has that one under this id too)
                        if (VeraTitleIdentity.direct(meta, id)) winner.complete(addon to meta)
                        else if (listStep.compareAndSet(0, 1)) {
                            val asked = metaFetchScope.launch {
                                idList.set(askIdList(id))
                                offerListed()
                            }
                            asked.invokeOnCompletion {
                                listStep.set(2)
                                settle()
                            }
                            winner.invokeOnCompletion { asked.cancel() }
                        } else offerListed()
                    }
                    meta
                }
                job.invokeOnCompletion {
                    if (remaining.decrementAndGet() == 0) settle()
                }
                jobs += job
                prefetched.putIfAbsent(url, job)
            }
            val won = try {
                winner.await()
            } catch (t: CancellationException) {
                // Caller abandoned the title open before any winner arrived: cancel all candidate fetches
                jobs.forEach { it.cancel() }
                throw t
            }
            if (won != null) {
                sourceAddonId = won.first.id
                rawMeta = won.second
                if (type == "series") {
                    val progressive = repairAsyncScope != null && onRepaired != null && jobs.any { !it.isCompleted }
                    if (progressive) {
                        // Emit the first series addon immediately instead of stalling up to SERIES_WAIT_MS (2 s)
                        // on slower secondary addons; merge + picture repair run asynchronously in repairAsyncScope.
                        pendingSeriesJobs = jobs
                        pendingSeriesAnswers = answers
                    } else {
                        // (join, not await: a fetch cancelled by clearMemory() just counts as no answer)
                        withTimeoutOrNull(SERIES_WAIT_MS) { jobs.forEach { it.join() } }
                        val got = gathered(answers)
                        if (got.isNotEmpty()) {
                            val best = VeraSeriesMerge.pickMost(got.map { VeraSeriesMerge.episodeCount(it.second) })
                            sourceAddonId = got[best].first.id
                            rawMeta = got[best].second
                            others = got.filterIndexed { i, _ -> i != best }
                        }
                    }
                }
            }
        }

        if (rawMeta == null) return NativeMetaResult(Load.Err, null, null, false)

        val normalized = normalizeMetaJson(rawMeta, type, id)
        if (pendingSeriesJobs != null && pendingSeriesAnswers != null && repairAsyncScope != null && onRepaired != null) {
            val firstSourceId = sourceAddonId
            val waitJobs = pendingSeriesJobs
            val waitAnswers = pendingSeriesAnswers
            repairAsyncScope.launch {
                withTimeoutOrNull(SERIES_WAIT_MS) { waitJobs.forEach { it.join() } }
                val got = gathered(waitAnswers)
                var bestSourceId = firstSourceId
                var merged = withContext(Dispatchers.Default) { JSONObject(normalized.toString()) }
                var mergedOthers = false
                if (got.isNotEmpty()) {
                    val best = VeraSeriesMerge.pickMost(got.map { VeraSeriesMerge.episodeCount(it.second) })
                    bestSourceId = got[best].first.id
                    val bestOthers = got.filterIndexed { i, _ -> i != best }
                    if (bestSourceId != firstSourceId || bestOthers.isNotEmpty()) {
                        merged = normalizeMetaJson(got[best].second, type, id)
                        if (bestOthers.isNotEmpty()) {
                            mergeSeriesAnswers(
                                bestSourceId,
                                merged,
                                bestOthers.map { (a, m) -> a.id to normalizeMetaJson(m, type, id) },
                                mergedParent,
                            )
                            mergedOthers = true
                        }
                    }
                }
                val outcome = if (IMDB_ID_RE.matches(id)) {
                    repairSeriesPictures(addons, id, bestSourceId, merged, forceNetwork, prefetched)
                } else {
                    RepairOutcome(repaired = false, definite = true)
                }
                val finalRes = NativeMetaResult(
                    state = Load.Ready,
                    metaJson = merged,
                    sourceAddonId = bestSourceId,
                    repairedThumbnails = outcome.repaired,
                )
                if (outcome.definite) {
                    synchronized(metaCacheLock) {
                        if (metaCacheGen.get() == genAtStart) {
                            metaCache[metaCacheKey] = CachedMetaResult(System.currentTimeMillis(), ttlMs, finalRes, repairDone = true)
                        }
                    }
                }
                if (bestSourceId != firstSourceId || mergedOthers || outcome.repaired) {
                    currentCoroutineContext().ensureActive()
                    onRepaired(finalRes)
                }
            }
            return NativeMetaResult(
                state = Load.Ready,
                metaJson = normalized,
                sourceAddonId = sourceAddonId,
                repairedThumbnails = false,
            )
        }
        if (type == "series" && others.isNotEmpty()) {
            mergeSeriesAnswers(
                sourceAddonId,
                normalized,
                others.map { (a, m) -> a.id to normalizeMetaJson(m, type, id) },
                mergedParent,
            )
        }
        if (type == "series" && IMDB_ID_RE.matches(id)) {
            if (repairAsyncScope != null && onRepaired != null) {
                repairAsyncScope.launch {
                    val snap = withContext(Dispatchers.Default) { JSONObject(normalized.toString()) }
                    val outcome = repairSeriesPictures(addons, id, sourceAddonId, snap, forceNetwork, prefetched)
                    val finalRes = NativeMetaResult(
                        state = Load.Ready,
                        metaJson = snap,
                        sourceAddonId = sourceAddonId,
                        repairedThumbnails = outcome.repaired,
                    )
                    if (outcome.definite) {
                        synchronized(metaCacheLock) {
                            if (metaCacheGen.get() == genAtStart) {
                                metaCache[metaCacheKey] = CachedMetaResult(System.currentTimeMillis(), ttlMs, finalRes, repairDone = true)
                            }
                        }
                    }
                    if (outcome.repaired) {
                        onRepaired(finalRes)
                    }
                }
                return NativeMetaResult(
                    state = Load.Ready,
                    metaJson = normalized,
                    sourceAddonId = sourceAddonId,
                    repairedThumbnails = false,
                )
            }
            val outcome = repairSeriesPictures(addons, id, sourceAddonId, normalized, forceNetwork, prefetched)
            return NativeMetaResult(
                state = Load.Ready,
                metaJson = normalized,
                sourceAddonId = sourceAddonId,
                repairedThumbnails = outcome.repaired,
            ).also { res ->
                if (outcome.definite) {
                    synchronized(metaCacheLock) {
                        if (metaCacheGen.get() == genAtStart) {
                            metaCache[metaCacheKey] = CachedMetaResult(System.currentTimeMillis(), ttlMs, res, repairDone = true)
                        }
                    }
                }
            }
        }
        return NativeMetaResult(
            state = Load.Ready,
            metaJson = normalized,
            sourceAddonId = sourceAddonId,
            repairedThumbnails = false,
        ).also { res ->
            synchronized(metaCacheLock) {
                if (metaCacheGen.get() == genAtStart) {
                    metaCache[metaCacheKey] = CachedMetaResult(System.currentTimeMillis(), ttlMs, res, repairDone = true)
                }
            }
        }
    }

    /**
     * Series merge (REV 205): one series' raw meta for split detection, from Cinemeta when it serves the id, else the
     * first addon that does. No picture repair, no gap filling. Null when no addon answered (a network failure, so
     * the caller doesn't record a verdict); a 200 without a meta is an empty object.
     */
    suspend fun fetchSeriesMetaLite(addons: List<AddonDescriptor>, id: String, timeoutMs: Int = 8_000): JSONObject? {
        val serving = addons.filter { addonServes(it, "meta", "series", id) }
        val addon = serving.firstOrNull { it.id == CINEMETA_ID } ?: serving.firstOrNull() ?: return JSONObject()
        val url = buildResourceUrl(addon.transportUrl, "meta", "series", id) ?: return JSONObject()
        val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 6 * 3600, staleOnErrorSeconds = 604800)
        val resp = safeGetCached(url, policy, forceNetwork = false, timeoutMs = timeoutMs, maxBytes = META_MAX_BYTES)
            ?: return null
        if (resp.code != 200) return if (resp.code == 404) JSONObject() else null
        return runCatching { JSONObject(resp.body).optJSONObject("meta") ?: JSONObject() }.getOrNull()
    }

    /**
     * Series merge (REV 205): the merged show's name rule outside the title page. The first installed non-Cinemeta
     * addon (install order) that names series [id] differently from [cinemetaName]; null when none does in time.
     */
    suspend fun fetchAltSeriesName(addons: List<AddonDescriptor>, id: String, cinemetaName: String): String? {
        val deadline = System.nanoTime() / 1_000_000 + 6_000L
        val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 6 * 3600, staleOnErrorSeconds = 604800)
        for (addon in addons) {
            if (addon.id == CINEMETA_ID || !addonServes(addon, "meta", "series", id)) continue
            val url = buildResourceUrl(addon.transportUrl, "meta", "series", id) ?: continue
            val left = deadline - System.nanoTime() / 1_000_000
            if (left < 250) break
            val resp = safeGetCached(url, policy, forceNetwork = false, timeoutMs = minOf(6_000L, left).toInt(), maxBytes = META_MAX_BYTES)
                ?: continue
            if (resp.code != 200) continue
            val name = runCatching {
                val meta = JSONObject(resp.body).optJSONObject("meta") ?: return@runCatching null
                if (meta.isNull("name")) null else meta.optString("name", "").trim()
            }.getOrNull()
            if (!name.isNullOrEmpty()) {
                val decoded = decodeHtmlEntities(name) ?: name
                if (!decoded.equals(cinemetaName.trim(), ignoreCase = true)) return decoded
            }
        }
        return null
    }

    /**
     * Series merge (REV 205): series results for one shortened name, from at most [maxCatalogs] installed series
     * search lists (no AI lists; Cinemeta's first). Null when none answered; not complete when only some did (the
     * caller then records no "not split").
     */
    suspend fun searchSeriesLite(
        addons: List<AddonDescriptor>,
        query: String,
        maxCatalogs: Int = 2,
        timeoutMs: Int = 6_000,
    ): VeraSeriesMergeClient.SearchAnswer? {
        val refs = selectSearchCatalogs(addons, 20, ai = false)
            .filter { it.catalog.type == "series" && !com.notdxbi.dxbi.tv.ranking.veraAiCatalog(it.catalog.id, it.catalog.name) }
            .sortedBy { if (it.addon.id == CINEMETA_ID) 0 else 1 }
            .take(maxCatalogs)
        if (refs.isEmpty()) return VeraSeriesMergeClient.SearchAnswer(emptyList(), complete = true)
        val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 3600, staleOnErrorSeconds = 0)
        val extra = listOf("search" to query)
        val parsed = coroutineScope {
            refs.map { ref ->
                async {
                    val url = buildResourceUrl(ref.addon.transportUrl, "catalog", ref.catalog.type, ref.catalog.id, extra)
                    fetchCatalog(url, policy, forceNetwork = false, timeoutMs = timeoutMs)
                }
            }.awaitAll()
        }
        if (parsed.none { it.state == Load.Ready }) return null
        return VeraSeriesMergeClient.SearchAnswer(
            items = parsed.filter { it.state == Load.Ready }.flatMap { it.items },
            complete = parsed.all { it.state == Load.Ready },
        )
    }

    /**
     * Queries installed non-Cinemeta `meta` addons in order for a clean `https://` poster
     * not in [failedUrls], not on `metahub.space`, and not matching [PLACEHOLDER_RE].
     * As search.js `poster`: IMDb ids only, Films as `movie` and everything else as `series`, and
     * [POSTER_BUDGET_MS] for every addon together (the grid then falls back to IMDb's picture).
     */
    suspend fun findPosterFromAddons(
        addons: List<AddonDescriptor>,
        type: String,
        id: String,
        failedUrls: Set<String>,
        includeAdult: Boolean = false,
    ): String? {
        if (!IMDB_ID_RE.matches(id)) return null
        val kind = if (type == "movie") "movie" else "series"
        // (each request gets what's left of the budget: a blocking request can't be cut short from outside)
        val deadline = System.nanoTime() / 1_000_000 + POSTER_BUDGET_MS
        val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 1800, staleOnErrorSeconds = 86400)
        for (addon in addons) {
            if (addon.id == CINEMETA_ID || !addonServes(addon, "meta", kind, id)) continue
            val url = buildResourceUrl(addon.transportUrl, "meta", kind, id) ?: continue
            val left = deadline - System.nanoTime() / 1_000_000
            if (left < 250) break
            val resp = safeGetCached(url, policy, forceNetwork = false, timeoutMs = minOf(8_000L, left).toInt(), maxBytes = META_MAX_BYTES) ?: continue
            if (resp.code != 200) continue
            val poster = runCatching {
                val meta = JSONObject(resp.body).optJSONObject("meta") ?: return@runCatching ""
                if (!includeAdult && titleMarkedAdult(meta)) return null
                if (meta.isNull("poster")) "" else meta.optString("poster", "")
            }.getOrNull().orEmpty()
            if (poster.startsWith("https://") &&
                poster !in failedUrls &&
                !METAHUB_ANY_RE.containsMatchIn(poster) &&
                !PLACEHOLDER_RE.containsMatchIn(poster)
            ) {
                return poster
            }
        }
        return null
    }

    /** Clears in-memory `veraPictures` season probe status, fallback thumbnails, RAM search cache, and RAM meta cache. */
    fun clearMemory() {
        metaCacheGen.incrementAndGet()
        metaFetchScope.coroutineContext.cancelChildren()
        seasonStatus.clear()
        seriesFallbacks.clear()
        synchronized(searchCacheLock) { searchQueryCache.clear() }
        synchronized(metaCacheLock) { metaCache.clear() }
    }

    private suspend fun repairSeriesPictures(
        addons: List<AddonDescriptor>,
        id: String,
        sourceAddonId: String?,
        meta: JSONObject,
        forceNetwork: Boolean,
        prefetched: Map<String, Deferred<JSONObject?>> = emptyMap(),
    ): RepairOutcome {
        val videos = meta.optJSONArray("videos") ?: return RepairOutcome(repaired = false, definite = true)
        val primaryCounts = HashMap<Int, Int>()
        val affectedBySeason = LinkedHashMap<Int, MutableList<JSONObject>>()

        for (i in 0 until videos.length()) {
            val v = videos.optJSONObject(i) ?: continue
            val season = if (v.isNull("season")) null else (v.opt("season") as? Number)?.toInt()
            if (season == null) continue
            primaryCounts[season] = (primaryCounts[season] ?: 0) + 1
            val thumb = if (v.isNull("thumbnail")) "" else v.optString("thumbnail", "")
            if (METAHUB_EPISODE_RE.containsMatchIn(thumb)) {
                affectedBySeason.getOrPut(season) { ArrayList() }.add(v)
            }
        }
        if (affectedBySeason.isEmpty()) return RepairOutcome(repaired = false, definite = true)

        val seasonsToProbe = ArrayList<Pair<Int, List<String>>>()
        val brokenSeasons = LinkedHashSet<Int>()

        for ((season, list) in affectedBySeason) {
            val key = "$id:$season"
            val cached = if (forceNetwork) null else seasonStatus[key]
            when (cached) {
                "ok" -> Unit
                "broken" -> brokenSeasons.add(season)
                else -> {
                    val urls = listOf(
                        list.first().optString("thumbnail"),
                        list.last().optString("thumbnail"),
                    ).distinct()
                    seasonsToProbe.add(season to urls)
                }
            }
        }

        var indeterminate = false
        if (seasonsToProbe.isNotEmpty()) {
            val probeSem = Semaphore(6)
            val results = coroutineScope {
                seasonsToProbe.map { (season, urls) ->
                    async {
                        // (true: both load; false: one doesn't; null: one didn't answer in time)
                        val ok: Boolean? = probeSem.withPermit {
                            coroutineScope {
                                val r = urls.map { url ->
                                    async(Dispatchers.IO) {
                                        VeraHttp.headOrRangeProbe(
                                            url = url,
                                            timeoutMs = 10_000,
                                            clientOverride = clientOverride,
                                        )
                                    }
                                }.awaitAll()
                                if (false in r) false else if (null in r) null else true
                            }
                        }
                        season to ok
                    }
                }.awaitAll()
            }
            for ((season, ok) in results) {
                // A check that timed out or failed isn't kept: the next time the series is shown asks again (as JS)
                if (ok == null) {
                    indeterminate = true
                    continue
                }
                seasonStatus["$id:$season"] = if (ok) "ok" else "broken"
                if (!ok) brokenSeasons.add(season)
            }
        }

        if (brokenSeasons.isEmpty()) return RepairOutcome(repaired = false, definite = !indeterminate)

        // (only a list with pictures is kept: an empty one can be addons that didn't answer in time, and keeping it left
        // the pictures broken until a restart)
        val fallbacks = (if (forceNetwork) null else seriesFallbacks[id])
            ?: loadSeriesFallbacks(addons, id, sourceAddonId, forceNetwork = forceNetwork, prefetched = prefetched).also {
                if (it.isNotEmpty()) seriesFallbacks[id] = it
            }
        if (fallbacks.isEmpty()) return RepairOutcome(repaired = false, definite = false)

        var replacedAny = false
        for (season in brokenSeasons) {
            val affected = affectedBySeason[season] ?: continue
            val expectedCount = primaryCounts[season] ?: continue
            val sameCountFallbacks = fallbacks.filter { fb ->
                fb.addonId != sourceAddonId && fb.counts[season] == expectedCount
            }
            if (sameCountFallbacks.isEmpty()) continue
            for (v in affected) {
                val vidId = if (v.isNull("id")) "" else v.optString("id", "")
                if (vidId.isEmpty()) continue
                val replacement = sameCountFallbacks.firstNotNullOfOrNull { it.pics[vidId] }
                if (replacement != null) {
                    v.put("thumbnail", replacement)
                    replacedAny = true
                }
            }
        }
        return RepairOutcome(repaired = replacedAny, definite = !indeterminate)
    }

    private suspend fun loadSeriesFallbacks(
        addons: List<AddonDescriptor>,
        id: String,
        sourceAddonId: String?,
        forceNetwork: Boolean,
        prefetched: Map<String, Deferred<JSONObject?>> = emptyMap(),
    ): List<FallbackPics> {
        val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 900, staleOnErrorSeconds = 604800)
        val candidates = addons.mapNotNull { addon ->
            if (addon.id == sourceAddonId || addon.id == CINEMETA_ID || !addonServes(addon, "meta", "series", id)) {
                return@mapNotNull null
            }
            val url = buildResourceUrl(addon.transportUrl, "meta", "series", id) ?: return@mapNotNull null
            addon to url
        }
        if (candidates.isEmpty()) return emptyList()
        return coroutineScope {
            candidates.map { (addon, url) ->
                async {
                    val inFlight = prefetched[url]
                    val meta = if (inFlight != null) {
                        withTimeoutOrNull(10_000) {
                            try {
                                inFlight.await()
                            } catch (_: CancellationException) {
                                currentCoroutineContext().ensureActive()
                                null
                            }
                        }
                    } else {
                        val resp = safeGetCached(url, policy, forceNetwork = forceNetwork, timeoutMs = 10_000, maxBytes = META_MAX_BYTES)
                        if (resp != null && resp.code == 200) {
                            runCatching { JSONObject(resp.body).optJSONObject("meta") }.getOrNull()
                        } else {
                            null
                        }
                    }
                    val videos = meta?.optJSONArray("videos") ?: return@async null

                    val pics = HashMap<String, String>()
                    val counts = HashMap<Int, Int>()
                    for (i in 0 until videos.length()) {
                        val v = videos.optJSONObject(i) ?: continue
                        val vidId = if (v.isNull("id")) "" else v.optString("id", "")
                        if (vidId.isEmpty()) continue
                        val seriesInfo = v.optJSONObject("seriesInfo")
                        val seasonFromId = SEASON_FROM_ID_RE.find(vidId)?.groupValues?.get(1)
                        val season = epNum(v.opt("season").takeUnless { v.isNull("season") }, seriesInfo?.opt("season")?.takeUnless { seriesInfo.isNull("season") }, seasonFromId)
                        if (season != null) {
                            counts[season] = (counts[season] ?: 0) + 1
                        }
                        val thumb = if (v.isNull("thumbnail")) "" else v.optString("thumbnail", "")
                        if (thumb.startsWith("https://") && !METAHUB_EPISODE_RE.containsMatchIn(thumb)) {
                            pics[vidId] = thumb
                        }
                    }
                    if (pics.isNotEmpty()) FallbackPics(addonId = addon.id, pics = pics, counts = counts) else null
                }
            }.awaitAll().filterNotNull()
        }
    }

    private fun normalizeMetaJson(rawMeta: JSONObject, fallbackType: String, fallbackId: String): JSONObject {
        val out = JSONObject()
        val keys = rawMeta.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            out.put(k, rawMeta.opt(k))
        }
        if (out.isNull("id") || out.optString("id", "").isEmpty()) out.put("id", fallbackId)
        if (out.isNull("type") || out.optString("type", "").isEmpty()) out.put("type", fallbackType)
        if (!IMDB_ID_RE.matches(fallbackId)) VeraTitleIdentity.note(out, fallbackId)

        if (!out.isNull("name")) {
            val name = out.optString("name", "")
            out.put("name", decodeHtmlEntities(name) ?: name)
        }
        if (!out.isNull("description")) {
            val desc = out.optString("description", "")
            out.put("description", decodeHtmlEntities(desc) ?: desc)
        }

        val rawVideos = rawMeta.optJSONArray("videos")
        if (rawVideos != null) {
            val videosOut = JSONArray()
            val seenVideoIds = HashSet<String>(rawVideos.length())
            for (i in 0 until rawVideos.length()) {
                val v = rawVideos.optJSONObject(i) ?: continue
                val vidId = if (v.isNull("id")) "" else v.optString("id", "")
                if (vidId.isNotBlank() && !seenVideoIds.add(vidId)) continue
                val vo = JSONObject()
                val vKeys = v.keys()
                while (vKeys.hasNext()) {
                    val vk = vKeys.next()
                    vo.put(vk, v.opt(vk))
                }
                val seriesInfo = v.optJSONObject("seriesInfo")
                val seasonFromId = SEASON_FROM_ID_RE.find(vidId)?.groupValues?.get(1)
                val episodeFromId = EPISODE_FROM_ID_RE.find(vidId)?.groupValues?.get(1)
                val season = epNum(
                    if (v.isNull("season")) null else v.opt("season"),
                    if (seriesInfo == null || seriesInfo.isNull("season")) null else seriesInfo.opt("season"),
                    seasonFromId,
                )
                val episode = epNum(
                    if (v.isNull("episode")) null else v.opt("episode"),
                    if (v.isNull("number")) null else v.opt("number"),
                    if (seriesInfo == null || seriesInfo.isNull("episode")) null else seriesInfo.opt("episode"),
                    episodeFromId,
                )
                vo.put("season", season ?: JSONObject.NULL)
                vo.put("episode", episode ?: JSONObject.NULL)

                val rawTitle = (if (v.isNull("title")) "" else v.optString("title", ""))
                    .ifEmpty { if (v.isNull("name")) "" else v.optString("name", "") }
                vo.put("title", decodeHtmlEntities(rawTitle) ?: rawTitle)

                val rawOverview = (if (v.isNull("overview")) "" else v.optString("overview", ""))
                    .ifEmpty { if (v.isNull("description")) "" else v.optString("description", "") }
                if (rawOverview.isNotEmpty()) {
                    vo.put("overview", decodeHtmlEntities(rawOverview) ?: rawOverview)
                }
                videosOut.put(vo)
            }
            out.put("videos", videosOut)
        }
        return out
    }

    /** ARM's numbers for an anime [id] (arm.haglund.dev, which Skip intro asks too); null when it can't say */
    private suspend fun askIdList(id: String): Map<String, String>? {
        val (source, number) = VeraTitleIdentity.listPlace(id) ?: return null
        val url = "${armBase.trimEnd('/')}/ids?source=$source&id=$number"
        suspend fun ask(again: Boolean): VeraHttp.VeraHttpResponse? =
            safeGetCached(url, ID_LIST_POLICY, forceNetwork = again, timeoutMs = ID_LIST_MS, maxBytes = 64L * 1024)?.takeIf { it.code == 200 }
        fun read(resp: VeraHttp.VeraHttpResponse) = runCatching { JSONObject(resp.body) }.getOrNull()?.takeIf { VeraTitleIdentity.about(it, id) }
        val first = ask(false) ?: return null
        // (one that isn't about this id was kept too: it isn't believed for the week. "null" is ARM not having it.)
        val answer = read(first) ?: if (first.fromCache && first.body.trim() != "null") ask(true)?.let(::read) else null
        return answer?.let { VeraTitleIdentity.list(it, id) }
    }

    private suspend fun fetchCatalog(
        url: String?,
        policy: VeraHttp.VeraCachePolicy,
        forceNetwork: Boolean,
        timeoutMs: Int,
        staleOnForcedError: Boolean = false,
        airingNow: Boolean = false,
    ): ParsedCatalog {
        if (url == null) return ParsedCatalog(Load.Err, emptyList(), errorCode = null, unexpectedResponse = false)
        val resp = safeGetCached(url, policy, forceNetwork, timeoutMs, staleOnForcedError)
        return parseCatalogResponse(resp, airingNow)
    }

    private suspend fun safeGetCached(
        url: String,
        policy: VeraHttp.VeraCachePolicy,
        forceNetwork: Boolean,
        timeoutMs: Int,
        staleOnForcedError: Boolean = false,
        maxBytes: Long = 4L * 1024 * 1024,
    ): VeraHttp.VeraHttpResponse? = suspendCancellableCoroutine { cont ->
        val activeCall = AtomicReference<Call?>(null)
        cont.invokeOnCancellation {
            activeCall.get()?.cancel()
        }
        Dispatchers.IO.dispatch(cont.context) {
            try {
                val res = VeraHttp.getCached(
                    url = url,
                    policy = policy,
                    forceNetwork = forceNetwork,
                    timeoutMs = timeoutMs,
                    clientOverride = clientOverride,
                    staleOnForcedError = staleOnForcedError,
                    maxBytes = maxBytes,
                    onCall = { call ->
                        activeCall.set(call)
                        if (!cont.isActive) call.cancel()
                    },
                    isCallerCancelled = { !cont.isActive },
                )
                if (cont.isActive) cont.resume(res)
            } catch (e: CancellationException) {
                if (cont.isActive) cont.cancel(e)
            } catch (_: IOException) {
                if (cont.isActive) cont.resume(null)
            } catch (t: Throwable) {
                if (cont.isActive) cont.resumeWithException(t)
            } finally {
                activeCall.set(null)
            }
        }
    }

    private fun parseCatalogResponse(resp: VeraHttp.VeraHttpResponse?, airingNow: Boolean = false): ParsedCatalog {
        if (resp == null) {
            return ParsedCatalog(Load.Err, emptyList(), errorCode = null, unexpectedResponse = false)
        }
        if (resp.code != 200) {
            return ParsedCatalog(Load.Err, emptyList(), errorCode = resp.code, unexpectedResponse = false)
        }
        val trimmed = resp.body.trim()
        if (!trimmed.startsWith("{")) {
            return ParsedCatalog(Load.Err, emptyList(), errorCode = null, unexpectedResponse = true)
        }
        val obj = runCatching { JSONObject(trimmed) }.getOrNull()
            ?: return ParsedCatalog(Load.Err, emptyList(), errorCode = null, unexpectedResponse = true)
        if (!obj.has("metas") || obj.isNull("metas")) {
            return ParsedCatalog(Load.Ready, emptyList(), errorCode = null, unexpectedResponse = false)
        }
        val metas = obj.optJSONArray("metas")
            ?: return ParsedCatalog(Load.Err, emptyList(), errorCode = null, unexpectedResponse = true)
        val items = ArrayList<JSONObject>(metas.length())
        val seenKeys = HashSet<String>(metas.length())
        val today = if (airingNow) VeraSeriesMerge.isoOfDay(VeraSeriesMerge.todayEpochDay()) else ""
        for (i in 0 until metas.length()) {
            val raw = metas.optJSONObject(i) ?: continue
            if (airingNow && !VeraAiringNow.isOut(raw, today)) continue
            val item = previewJson(raw)
            val type = if (item.isNull("type")) "" else item.optString("type", "")
            val id = if (item.isNull("id")) "" else item.optString("id", "")
            if (type.isNotBlank() && id.isNotBlank() && !seenKeys.add("$type:$id")) continue
            items.add(item)
        }
        return ParsedCatalog(Load.Ready, items, errorCode = null, unexpectedResponse = false, sent = metas.length())
    }

    private fun skeletonRow(index: Int, ref: AddonCatalogRef): RawCatalogRow = RawCatalogRow(
        index = index,
        key = catalogKey(ref.addon.id, ref.catalog.type, ref.catalog.id),
        id = ref.catalog.id,
        name = ref.catalog.name,
        type = ref.catalog.type,
        addonId = ref.addon.id,
        addonName = ref.addon.name,
        discover = discoverLink(ref.addon.transportUrl, ref.catalog.type, ref.catalog.id),
        state = Load.Loading,
        rawItems = emptyList(),
        errorCode = null,
    )

    private fun resolveItemGenres(item: JSONObject): List<String>? {
        val arr = item.optJSONArray("genres")
        if (arr != null && arr.length() > 0) {
            val list = ArrayList<String>(arr.length())
            for (i in 0 until arr.length()) {
                if (arr.isNull(i)) continue
                val g = (arr.opt(i) as? String)?.trim()
                if (!g.isNullOrEmpty()) list.add(g)
            }
            if (list.isNotEmpty()) return list
        }
        val type = if (item.isNull("type")) "" else item.optString("type", "")
        val id = if (item.isNull("id")) "" else item.optString("id", "")
        if (type.isBlank() || id.isBlank()) return null
        return ageLookup.knownGenres(type, id)
    }

    /**
     * Best-effort typo-tolerant candidate retrieval from IMDb's public suggestion endpoint. Null when it failed
     * (its row then reports [Load.Err]). Never throws or registers an addon error; results flow through the same kids age/genre filter
     * and `VeraSearchRankingCore` as ordinary addon catalogs.
     */
    private suspend fun fetchImdbSuggestions(
        base: String,
        query: String,
        policy: VeraHttp.VeraCachePolicy,
        forceNetwork: Boolean,
    ): List<JSONObject>? {
        val clean = java.text.Normalizer.normalize(query, java.text.Normalizer.Form.NFD)
            .replace(IMDB_MARKS_RE, "")
            .lowercase(java.util.Locale.ROOT)
            .replace(IMDB_NON_ALNUM_RE, " ")
            .replace(IMDB_SPACE_RE, " ")
            .trim()
            .take(60)
        if (clean.length < 2) return emptyList()
        val first = clean[0]
        val bucket = if (first in 'a'..'z' || first in '0'..'9') first else 'x'
        val encoded = java.net.URLEncoder.encode(clean, "UTF-8").replace("+", "%20")
        val url = "${base.trimEnd('/')}/suggestion/$bucket/$encoded.json"
        val resp = safeGetCached(url, policy, forceNetwork, timeoutMs = 3500) ?: return null
        if (resp.code != 200) return null
        val root = runCatching { JSONObject(resp.body) }.getOrNull() ?: return null
        val arr = root.optJSONArray("d") ?: return emptyList()
        val out = ArrayList<JSONObject>(arr.length())
        for (i in 0 until arr.length()) {
            val d = arr.optJSONObject(i) ?: continue
            val id = d.optString("id", "").trim()
            if (!IMDB_ID_RE.matches(id)) continue
            val qid = d.optString("qid", "").trim()
            val type = when (qid) {
                "movie", "tvMovie" -> "movie"
                "tvSeries", "tvMiniSeries" -> "series"
                else -> continue
            }
            val name = d.optString("l", "").trim()
            if (name.isEmpty()) continue
            val rawPoster = d.optJSONObject("i")?.optString("imageUrl", "")?.trim().orEmpty()
            val poster = if (rawPoster.startsWith("https://")) {
                rawPoster.replace("._V1_.", "._V1_QL75_UX380_.")
            } else ""
            val year = d.optInt("y", 0).takeIf { it in 1880..2100 }?.toString()
            val raw = JSONObject()
                .put("id", id)
                .put("type", type)
                .put("name", name)
            if (poster.isNotEmpty()) raw.put("poster", poster)
            if (year != null) raw.put("releaseInfo", year)
            out.add(previewJson(raw))
        }
        return out
    }

    private fun isLoopbackUrl(url: String): Boolean {
        val low = url.trim().lowercase(java.util.Locale.ROOT)
        return low.startsWith("http://127.0.0.1") || low.startsWith("http://localhost") || low.startsWith("http://[::1]")
    }

    companion object {
        private const val DEFAULT_IMDB_SUGGEST_BASE = "https://v3.sg.media-imdb.com"
        private val IMDB_MARKS_RE = Regex("\\p{M}+")
        private val IMDB_NON_ALNUM_RE = Regex("[^a-z0-9 ]+")
        private val IMDB_SPACE_RE = Regex("\\s+")
        private const val CINEMETA_ID = "com.linvo.cinemeta"
        // (search.js POSTER_BUDGET: the addons asked for one poster, all together)
        private const val POSTER_BUDGET_MS = 6_000L
        private val IMDB_ID_RE = Regex("^tt\\d+$")
        private val SEASON_FROM_ID_RE = Regex(":(\\d+):\\d+$")
        private val EPISODE_FROM_ID_RE = Regex(":\\d+:(\\d+)$")
        /** A very long series' meta (thousands of episodes with overviews) passes getCached's 4 MB cap */
        private const val META_MAX_BYTES = 16L * 1024 * 1024
        private const val ID_LIST_MS = 4_000
        private val ID_LIST_POLICY = VeraHttp.VeraCachePolicy(maxAgeSeconds = 7 * 86_400, staleOnErrorSeconds = 30 * 86_400)
        private val METAHUB_EPISODE_RE = Regex("^https://episodes\\.metahub\\.space/")
        private val METAHUB_ANY_RE = Regex("metahub\\.space")
        private val PLACEHOLDER_RE = Regex("missing|placeholder|no[-_]?(poster|image|img|art)|default[-_]?poster", RegexOption.IGNORE_CASE)
        /** Series title page: how long after the first meta answer the other addons still count (REV 205) */
        const val SERIES_WAIT_MS = 2_000L
        /** Set on a merged show's meta when its name came from an addon other than Cinemeta (display only) */
        const val MERGED_NAME_KEY = "veraMergedName"

        /**
         * Folds the other addons' answers for one series into the kept one ([kept], already normalized, changed in
         * place): blank episode fields filled from [others] in install order (never overwriting, equal-count seasons
         * only), and for a [mergedParent] the name rule: the first non-Cinemeta answer that names the show differently
         * from Cinemeta wins, else Cinemeta's name. Returns how many episode fields were filled.
         */
        internal fun mergeSeriesAnswers(
            keptAddonId: String?,
            kept: JSONObject,
            others: List<Pair<String, JSONObject>>,
            mergedParent: Boolean,
        ): Int {
            var filled = 0
            val mine = kept.optJSONArray("videos")
            if (mine != null) {
                for ((_, meta) in others) {
                    val theirs = meta.optJSONArray("videos") ?: continue
                    filled += VeraSeriesMerge.fillGaps(mine, theirs)
                }
            }
            if (mergedParent) {
                fun nameOf(m: JSONObject): String? =
                    if (m.isNull("name")) null else m.optString("name", "").trim().takeIf { it.isNotEmpty() }
                val all = listOf((keptAddonId ?: "") to kept) + others
                val cinemeta = all.firstOrNull { it.first == CINEMETA_ID }?.second?.let(::nameOf)
                val alt = all.filter { it.first != CINEMETA_ID }
                    .mapNotNull { nameOf(it.second) }
                    .firstOrNull { cinemeta == null || !it.equals(cinemeta, ignoreCase = true) }
                if (cinemeta != null && alt != null) {
                    kept.put("name", alt)
                    kept.put(MERGED_NAME_KEY, true)
                } else if (cinemeta != null) {
                    kept.put("name", cinemeta)
                }
            }
            return filled
        }
    }
}
