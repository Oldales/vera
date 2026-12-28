package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.atomic.AtomicReferenceArray
import kotlin.math.log10

/** TMDB id lookups one title page runs at once (`RESOLVERS` in `vera/search/index.js`). */
internal const val TMDB_ID_LOOKUPS = 8

/** Internal provider port for TMDB entity/discovery/video/external-ID lookups used by [VeraMoreLikeEngine]. */
internal interface MoreLikeTmdbPort {
    val imageBase: String
    fun authState(): VeraTmdbClient.AuthSnapshot?
    suspend fun cachedTmdbIdForImdb(imdbId: String, media: String): Int? = null
    suspend fun findByImdbDetailed(imdbId: String): VeraTmdbClient.TmdbFetchResult
    suspend fun fetchJson(
        auth: VeraTmdbClient.AuthSnapshot,
        path: String,
        params: Map<String, String> = emptyMap(),
    ): VeraTmdbClient.TmdbFetchResult
    suspend fun resolveImdbExternalId(
        auth: VeraTmdbClient.AuthSnapshot,
        media: String,
        tmdbId: Int,
        imdbDeadlineMs: Long = Long.MAX_VALUE,
    ): Pair<String?, Boolean>
}

/** Internal provider port for Layer 2 catalog neighbors and cached TMDB IDs. */
internal interface MoreLikeCatalogPort {
    fun isStaticEnabled(): Boolean = false
    fun cachedTmdbId(id: String, media: String): Int?
    suspend fun resolveCachedTmdbId(id: String, media: String): Int? = cachedTmdbId(id, media)
    suspend fun resolveCachedTitleIntel(id: String): JSONObject? = null
    suspend fun fetchTitleIntelStatic(id: String): JSONObject? = resolveCachedTitleIntel(id)
    suspend fun ensureStaticIdMap(): Boolean = false
    fun lookupStaticImdbId(media: String, tmdbId: Int): String? = null
    suspend fun resolveCachedOrDiskStaticTmdbId(media: String, imdbId: String): Int? = null
    suspend fun fetchNeighbors(media: String, tmdbId: Int, limit: Int): VeraCatalogClient.NeighborResult
    suspend fun fetchNeighbors(
        media: String,
        tmdbId: Int,
        limit: Int,
        kidsSafe: Boolean,
        maxAge: Int?,
        includeAdult: Boolean,
    ): VeraCatalogClient.NeighborResult = fetchNeighbors(media, tmdbId, limit)
}

/**
 * More-Like-This pool assembly, Bayesian scoring, trailer ranking, and franchise coordination
 * (Domain 3), mirroring `vera/reco/more-like.js` and `CatalogVectorSpec.lean`.
 */
class VeraMoreLikeEngine internal constructor(
    private val settings: () -> PluginSettings,
    private val tmdbPort: MoreLikeTmdbPort,
    private val franchises: VeraFranchiseResolver,
    private val catalogPort: MoreLikeCatalogPort?,
    private val moreDeadlineMs: Long = MORE_DEADLINE_MS,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    constructor(
        settings: () -> PluginSettings,
        tmdb: VeraTmdbClient,
        franchises: VeraFranchiseResolver,
        catalog: VeraCatalogClient? = null,
        moreDeadlineMs: Long = MORE_DEADLINE_MS,
        clock: () -> Long = System::currentTimeMillis,
    ) : this(
        settings = settings,
        tmdbPort = object : MoreLikeTmdbPort {
            override val imageBase: String get() = tmdb.normalizedImageBase
            override fun authState(): VeraTmdbClient.AuthSnapshot? = tmdb.authState()
            override suspend fun cachedTmdbIdForImdb(imdbId: String, media: String): Int? = tmdb.cachedTmdbIdForImdb(imdbId, media)
            override suspend fun findByImdbDetailed(imdbId: String) = tmdb.findByImdbDetailed(imdbId)
            override suspend fun fetchJson(
                auth: VeraTmdbClient.AuthSnapshot,
                path: String,
                params: Map<String, String>,
            ) = tmdb.fetchTmdbJson(auth.token, path, params, policy = VeraHttp.VeraCachePolicy(1800, 0))
            override suspend fun resolveImdbExternalId(
                auth: VeraTmdbClient.AuthSnapshot,
                media: String,
                tmdbId: Int,
                imdbDeadlineMs: Long,
            ) = tmdb.resolveImdbExternalId(auth, media, tmdbId, imdbDeadlineMs)
        },
        franchises = franchises,
        catalogPort = catalog?.let { c ->
            object : MoreLikeCatalogPort {
                override fun isStaticEnabled(): Boolean = c.staticEnabled()
                override fun cachedTmdbId(id: String, media: String): Int? = c.cachedTmdbId(id, media)
                override suspend fun resolveCachedTmdbId(id: String, media: String): Int? = c.resolveCachedTmdbId(id, media)
                override suspend fun resolveCachedTitleIntel(id: String): JSONObject? = c.resolveCachedTitleIntel(id)
                override suspend fun fetchTitleIntelStatic(id: String): JSONObject? = c.fetchTitleIntelStatic(id)
                override suspend fun ensureStaticIdMap(): Boolean = c.ensureStaticIdMap()
                override fun lookupStaticImdbId(media: String, tmdbId: Int): String? = c.lookupStaticImdbId(media, tmdbId)
                override suspend fun resolveCachedOrDiskStaticTmdbId(media: String, imdbId: String): Int? =
                    c.resolveCachedOrDiskStaticTmdbId(media, imdbId)
                override suspend fun fetchNeighbors(media: String, tmdbId: Int, limit: Int) =
                    c.fetchNeighbors(media, tmdbId, limit)
                override suspend fun fetchNeighbors(
                    media: String,
                    tmdbId: Int,
                    limit: Int,
                    kidsSafe: Boolean,
                    maxAge: Int?,
                    includeAdult: Boolean,
                ) = c.fetchNeighbors(
                    media,
                    tmdbId,
                    limit = limit,
                    kidsSafe = kidsSafe,
                    maxAge = maxAge,
                    includeAdult = includeAdult,
                )
            }
        },
        moreDeadlineMs = moreDeadlineMs,
        clock = clock,
    )

    data class MoreVideoRaw(val key: String, val name: String, val type: String)

    data class MoreLikeCandidate(
        val id: String,
        val type: String,
        val name: String,
        val year: String?,
        val poster: String,
        val own: List<String>,
    )

    data class MoreRaw(
        val tmdb: Boolean,
        val candidates: List<MoreLikeCandidate>,
        val videos: List<MoreVideoRaw>,
        val complete: Boolean,
        val collection: VeraCollectionRules.CollectionRaw? = null,
    )

    private data class MoreLikeOutcome(
        val candidates: List<MoreLikeCandidate>,
        val collection: VeraCollectionRules.CollectionRaw?,
        val complete: Boolean,
        val restricted: Boolean = false,
    )

    private data class PoolEntry(
        val x: JSONObject,
        val why: MutableMap<String, Double> = HashMap(),
        var hits: Int = 0,
        var catRel: String? = null,
        var catWhy: List<String> = emptyList(),
        var catSim: Int = 0,
        var semSim: Int = 0,
    )

    private data class ScoredCandidate(
        val x: JSONObject,
        val score: Double,
        val own: List<String>,
    )

    private data class CachedMore(
        val raw: MoreRaw,
        val day: String,
        val tmdbFp: String,
        val tvdbFp: String,
    )

    private data class MoreLikeSources(
        val colOutcome: VeraFranchiseResolver.CollectionResolveResult,
        val byStudio: JSONObject?,
        val byNetwork: JSONObject?,
        val madeList: List<JSONObject?>,
        val byWord: List<JSONObject?>,
        val catNeighbors: List<VeraCatalogClient.CatalogNeighbor>,
        val catSemantic: List<VeraCatalogClient.CatalogNeighbor>,
    )

    private val moreCache = CoalescedCache<String, CachedMore>(maxSize = 300, clock = clock)
    private val markedParents = CoalescedCache<String, Boolean>(maxSize = 300, defaultTtlMs = VIDEOS_TTL_MS, clock = clock)
    private val videoCache = CoalescedCache<String, List<MoreVideoRaw>>(
        maxSize = 300,
        defaultTtlMs = VIDEOS_TTL_MS,
        clock = clock,
    )

    /** Clears in-memory More Like This answers and videos. */
    fun clearMemory() {
        moreCache.clear()
        videoCache.clear()
        markedParents.clear()
    }

    /**
     * Trailers & Extras alone, for a page that shows them before the slower More Like This work is done.
     * [moreRaw] shares the same request. Null when they couldn't be read (no key, no answer).
     */
    suspend fun videosRaw(type: String, id: String, includeAdult: Boolean = false): List<MoreVideoRaw>? {
        val clean = id.trim()
        if (!IMDB_ID_RE.matches(clean) || (type != "movie" && type != "series")) return null
        val auth = tmdbPort.authState() ?: return null
        val media = if (type == "movie") "movie" else "tv"
        return withTimeoutOrNull(moreDeadlineMs) {
            val catalogId = catalogPort?.resolveCachedTmdbId(clean, media) ?: tmdbPort.cachedTmdbIdForImdb(clean, media)
            // A catalog ID can outlive the viewer and all the details that identified its parent.
            // A bare pointer cannot authorize the separate videos endpoint after an opt-out.
            val checkedId = if (catalogId == null || includeAdult) catalogId else {
                val key = "$media/$catalogId"
                val marked = markedParents.get(key) ?: run {
                    val details = tmdbPort.fetchJson(auth, key, emptyMap())
                    val parent = details.json?.takeIf { details.ok && it.optInt("id", 0) == catalogId }
                    parent?.let { titleMarkedAdult(it).also { mark -> markedParents.put(key, mark) } }
                }
                if (marked == true) return@withTimeoutOrNull emptyList()
                catalogId.takeIf { marked == false }
            }
            val fromCatalog = checkedId?.let { videosFor(auth, media, it, includeAdult) }
            if (!fromCatalog.isNullOrEmpty()) return@withTimeoutOrNull fromCatalog
            // No catalog id, or one that may be stale or deleted on TMDB: ask `/find`, as moreFresh does.
            val (foundId, findOk) = findTmdbId(type, clean, includeAdult)
            when {
                !findOk -> fromCatalog
                foundId == null -> emptyList()
                foundId == checkedId -> fromCatalog
                else -> videosFor(auth, media, foundId, includeAdult)
            }
        }
    }

    private suspend fun videosFor(
        auth: VeraTmdbClient.AuthSnapshot,
        media: String,
        tmdbId: Int,
        includeAdult: Boolean,
    ): List<MoreVideoRaw>? {
        val key = "$media/$tmdbId"
        if (!includeAdult && markedParents.get(key) == true) return emptyList()
        val videos = videoCache.getOrFetchMapped(
            key = "$key:${auth.fp}:$includeAdult",
            fromCached = { it },
            extractCacheValue = { it },
        ) { moreVideos(auth, media, tmdbId, includeAdult) }
        return if (!includeAdult && markedParents.get(key) == true) emptyList() else videos
    }

    /** The TMDB id `/find` has for an IMDb id, and whether TMDB answered. */
    private suspend fun findTmdbId(type: String, imdbId: String, includeAdult: Boolean): Pair<Int?, Boolean> {
        val findRes = tmdbPort.findByImdbDetailed(imdbId)
        if (!findRes.ok) return null to false
        val hit = findRes.json
            ?.optJSONArray(if (type == "movie") "movie_results" else "tv_results")
            .firstJsonObject()
        val id = hit?.optInt("id", 0)?.takeIf { it > 0 }
        if (hit != null && id != null && titleMarkedAdult(hit)) {
            val media = if (type == "movie") "movie" else "tv"
            markedParents.put("$media/$id", true)
            if (!includeAdult) return null to true
        }
        return id to true
    }

    /**
     * Deterministic More Like This + Trailers & Extras (`vera/reco/more-like.js` `moreOf`/`moreLike`/`moreVideos`).
     */
    suspend fun moreRaw(
        type: String,
        id: String,
        kidsSafe: Boolean = false,
        maxAge: Int? = null,
        includeAdult: Boolean = false,
    ): MoreRaw {
        val clean = id.trim()
        if (!IMDB_ID_RE.matches(clean) || (type != "movie" && type != "series")) {
            return MoreRaw(tmdb = true, candidates = emptyList(), videos = emptyList(), complete = true)
        }
        val allowAdult = includeAdult && !kidsSafe && maxAge == null
        val audTag = when {
            maxAge != null -> ":a$maxAge"
            kidsSafe -> ":k"
            allowAdult -> ":ad"
            else -> ""
        }
        val today = VeraCollectionRules.localTodayIso()
        val auth = tmdbPort.authState()
        if (auth == null) {
            if (!franchises.hasCatalog) {
                return MoreRaw(tmdb = false, candidates = emptyList(), videos = emptyList(), complete = true)
            }
            val key = "$type:$clean:keyless$audTag"
            moreCache.get(key)?.takeIf { it.day == today && it.tmdbFp.isEmpty() }?.let { return it.raw }
            val startGen = moreCache.generation()
            val budgetMs = minOf(2_500L, moreDeadlineMs)
            val deadlineMs = System.currentTimeMillis() + budgetMs
            val completeFlag = AtomicBoolean(true)
            val colRes = withTimeoutOrNull(budgetMs) {
                franchises.resolveKeylessCatalog(
                    type,
                    clean,
                    today,
                    deadlineMs,
                    completeFlag,
                    kidsSafe = kidsSafe,
                    maxAge = maxAge,
                    includeAdult = allowAdult,
                )
            }
            if (colRes == null) completeFlag.set(false)
            val ans = MoreRaw(
                tmdb = false,
                candidates = emptyList(),
                videos = emptyList(),
                complete = completeFlag.get(),
                collection = colRes?.collection,
            )
            if (ans.complete) {
                moreCache.put(key, CachedMore(ans, today, "", ""), expectedGen = startGen)
            }
            return ans
        }

        val rawTvdb = settings().tvdbKey.trim()
        val tvdbTag = if (rawTvdb.isNotEmpty()) ":tvdb" else ""
        val tvdbFp = VeraPluginSettings.fingerprint(rawTvdb)
        val key = "$type:$clean$tvdbTag$audTag"
        moreCache.get(key)?.takeIf { it.day == today && it.tmdbFp == auth.fp && it.tvdbFp == tvdbFp }?.let { return it.raw }

        val startGen = moreCache.generation()
        val deadlineMs = System.currentTimeMillis() + moreDeadlineMs
        val ans = withTimeoutOrNull(moreDeadlineMs) {
            moreFresh(type, clean, auth, deadlineMs, kidsSafe = kidsSafe, maxAge = maxAge, includeAdult = allowAdult)
        } ?: MoreRaw(tmdb = true, candidates = emptyList(), videos = emptyList(), complete = false)
        if (ans.complete && tmdbPort.authState()?.let { it.fp == auth.fp && it.gen == auth.gen } == true) {
            moreCache.put(key, CachedMore(ans, today, auth.fp, tvdbFp), expectedGen = startGen)
        }
        return ans
    }

    private suspend fun moreFresh(
        type: String,
        clean: String,
        auth: VeraTmdbClient.AuthSnapshot,
        deadlineMs: Long,
        kidsSafe: Boolean = false,
        maxAge: Int? = null,
        includeAdult: Boolean = false,
    ): MoreRaw = coroutineScope {
        val media = if (type == "movie") "movie" else "tv"
        val today = VeraCollectionRules.localTodayIso()
        // Only pre-fetch static-hosted default-audience assets before TMDB resolves so restricted/18+
        // or static-cooldown traffic is never spent on failed opens (`CatalogStaticSpec.prestartStaticAllowed`).
        val defaultAudience = !kidsSafe && maxAge == null && !includeAdult
        val canPrestartStatic = defaultAudience && catalogPort?.isStaticEnabled() == true
        // Start static franchise + ID map immediately BEFORE disk lookups so network I/O never waits on disk.
        val prestartedFranchise = if (defaultAudience && franchises.hasStaticCatalog && IMDB_ID_RE.matches(clean)) {
            val availableMs = deadlineMs - System.currentTimeMillis() - POST_COLLECTION_RESERVE_MS
            if (availableMs >= 400L) {
                val colBudgetMs = minOf(
                    VeraFranchiseResolver.COLLECTION_DEADLINE_MS + VeraFranchiseResolver.COLLECTION_ENRICH_DEADLINE_MS,
                    availableMs,
                )
                val colDeadlineMs = System.currentTimeMillis() + colBudgetMs
                async {
                    franchises.prefetchCatalogFranchise(
                        type = type,
                        imdbId = clean,
                        today = today,
                        colDeadlineMs = colDeadlineMs,
                        imgBase = tmdbPort.imageBase.trimEnd('/'),
                    )
                }
            } else null
        } else null
        val prestartedIdMap = if (canPrestartStatic) {
            async { catalogPort?.ensureStaticIdMap() == true }
        } else null
        try {
            // Resolve disk-cached title intel or coalesced 24h static ID map to skip TMDB `/find` on cold opens.
            val cachedCatId = catalogPort?.resolveCachedTmdbId(clean, media)
                ?: (if (canPrestartStatic) catalogPort?.resolveCachedOrDiskStaticTmdbId(media, clean) else null)
                ?: tmdbPort.cachedTmdbIdForImdb(clean, media)
            suspend fun runForId(tmdbId: Int): MoreRaw = coroutineScope {
                val likeDef = async {
                    moreLike(
                        auth,
                        type,
                        media,
                        tmdbId,
                        clean,
                        deadlineMs,
                        kidsSafe = kidsSafe,
                        maxAge = maxAge,
                        includeAdult = includeAdult,
                        prestartedFranchise = prestartedFranchise,
                        prestartedIdMap = prestartedIdMap,
                    )
                }
                val videosDef = async { videosFor(auth, media, tmdbId, includeAdult) }
                val likeRes = likeDef.await()
                val videosRes = videosDef.await()
                MoreRaw(
                    tmdb = true,
                    candidates = likeRes?.candidates ?: emptyList(),
                    videos = if (likeRes?.restricted == true) emptyList() else videosRes ?: emptyList(),
                    complete = likeRes != null && likeRes.complete && videosRes != null,
                    collection = likeRes?.collection,
                )
            }
            if (cachedCatId != null) {
                val fromCat = runForId(cachedCatId)
                if (fromCat.complete || fromCat.candidates.isNotEmpty() || fromCat.videos.isNotEmpty() || fromCat.collection != null) return@coroutineScope fromCat
                // Catalog ID may be stale or deleted on TMDB: fall back once to `/find`.
                val (foundId, findOk) = findTmdbId(type, clean, includeAdult)
                if (!findOk) return@coroutineScope MoreRaw(tmdb = true, candidates = emptyList(), videos = emptyList(), complete = false)
                if (foundId == null) return@coroutineScope MoreRaw(tmdb = true, candidates = emptyList(), videos = emptyList(), complete = true)
                return@coroutineScope if (foundId == cachedCatId) fromCat else runForId(foundId)
            }
            val (tmdbId, findOk) = findTmdbId(type, clean, includeAdult)
            if (!findOk) return@coroutineScope MoreRaw(tmdb = true, candidates = emptyList(), videos = emptyList(), complete = false)
            if (tmdbId == null) return@coroutineScope MoreRaw(tmdb = true, candidates = emptyList(), videos = emptyList(), complete = true)
            runForId(tmdbId)
        } finally {
            prestartedFranchise?.cancel()
            prestartedIdMap?.cancel()
        }
    }

    private fun franchisePortFor(
        auth: VeraTmdbClient.AuthSnapshot,
        softGet: suspend (String, Map<String, String>) -> JSONObject?,
        allowAdult: Boolean = false,
    ): FranchiseTmdbPort = object : FranchiseTmdbPort {
        override val imageBase: String get() = tmdbPort.imageBase
        override suspend fun softGet(path: String, params: Map<String, String>): JSONObject? = softGet(path, params)
        override suspend fun searchMedia(media: String, query: String): Pair<JSONObject?, Boolean> {
            val params = if (allowAdult) mapOf("query" to query, "include_adult" to "true") else mapOf("query" to query)
            val sr = tmdbPort.fetchJson(auth, "search/$media", params)
            return if (sr.ok && sr.json != null) sr.json to true else null to false
        }
        override suspend fun findByImdb(imdbId: String): Pair<JSONObject?, Int> {
            val r = tmdbPort.findByImdbDetailed(imdbId)
            return r.json to r.code
        }
        override suspend fun resolveImdbId(media: String, tmdbId: Int, imdbDeadlineMs: Long): Pair<String?, Boolean> =
            tmdbPort.resolveImdbExternalId(auth, media, tmdbId, imdbDeadlineMs)
    }

    private suspend fun moreLike(
        auth: VeraTmdbClient.AuthSnapshot,
        type: String,
        media: String,
        tmdbId: Int,
        imdbId: String,
        deadlineMs: Long,
        kidsSafe: Boolean = false,
        maxAge: Int? = null,
        includeAdult: Boolean = false,
        prestartedFranchise: Deferred<Pair<VeraFranchiseResolver.CollectionResolveResult, Boolean>>? = null,
        prestartedIdMap: Deferred<Boolean>? = null,
    ): MoreLikeOutcome? = coroutineScope {
        val allowAdult = includeAdult && !kidsSafe && maxAge == null
        val defaultAudience = !kidsSafe && maxAge == null && !allowAdult
        val wantSemantic = settings().veraVectorMoreLike
        val imgBase = tmdbPort.imageBase.trimEnd('/')
        val today = VeraCollectionRules.localTodayIso()
        // Start TMDB `$media/$tmdbId` detail immediately at t=0 in parallel with static `nb` + ID map.
        val detailDef = async {
            tmdbPort.fetchJson(
                auth = auth,
                path = "$media/$tmdbId",
                params = mapOf("append_to_response" to "keywords,credits,recommendations,similar"),
            )
        }
        // Start static-hosted default-audience neighbor fetch + ID map in parallel so static assets
        // never wait on TMDB details (`CatalogStaticSpec.prestartStaticAllowed`).
        val canUseStaticFast = defaultAudience && catalogPort?.isStaticEnabled() == true
        val catNeighborsDef = if (canUseStaticFast) {
            catalogPort?.let { c ->
                async {
                    c.fetchNeighbors(
                        media,
                        tmdbId,
                        limit = 18,
                        kidsSafe = kidsSafe,
                        maxAge = maxAge,
                        includeAdult = allowAdult,
                    )
                }
            }
        } else null
        val localIdMapDef = if (canUseStaticFast && prestartedIdMap == null) {
            catalogPort?.let { c -> async { c.ensureStaticIdMap() } }
        } else null
        val idMapDef = prestartedIdMap ?: localIdMapDef

        try {
            val dRes = detailDef.await()
            val d = if (dRes.ok) dRes.json else null
            if (d == null) {
                catNeighborsDef?.cancel()
                return@coroutineScope null
            }

            val parentAdult = titleMarkedAdult(d)
            markedParents.put("$media/$tmdbId", parentAdult)
            if (parentAdult) {
                if (!allowAdult) {
                    catNeighborsDef?.cancel()
                    return@coroutineScope MoreLikeOutcome(emptyList(), null, complete = true, restricted = true)
                }
            }
            val recObj = d.optJSONObject("recommendations")
            val simObj = d.optJSONObject("similar")
            val creditsObj = d.optJSONObject("credits")
            val keywordsObj = d.optJSONObject("keywords")
            val kwKey = if (type == "movie") "keywords" else "results"

            val detailRecsOk = d.optBoolean("success", true) &&
                recObj != null && recObj.optBoolean("success", true) && recObj.optJSONArray("results") != null &&
                simObj != null && simObj.optBoolean("success", true) && simObj.optJSONArray("results") != null

            val genres = ArrayList<Int>()
            d.optJSONArray("genres")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val gid = arr.optJSONObject(i)?.optInt("id", 0) ?: 0
                    if (gid > 0) genres.add(gid)
                }
            }
            val genreSet = genres.toHashSet()
            val belongsCol = if (type == "movie") d.optJSONObject("belongs_to_collection") else null
            val collectionId = belongsCol?.optInt("id", 0)?.takeIf { it > 0 }
            val isAnime = d.optStr("original_language") == "ja" && 16 in genreSet

            // C2 Fast Path (`CatalogStaticSpec.catalogFastPathAllowed`):
            // Blend static Layer 2 + Layer 3 catalog neighbors with TMDB `recommendations` + `similar`
            // already returned in `d`, skipping the 16x keyword discover, studio, network, and credits
            // fan-out. Resolves TMDB-only recs via `/s/v1/ids.json` in ~0.01 ms with a single parallel
            // `/external_ids` fallback only for missing titles.
            var preAwaitedNb: VeraCatalogClient.NeighborResult? = null
            var preAwaitedFr: Pair<VeraFranchiseResolver.CollectionResolveResult, Boolean>? = null
            if (canUseStaticFast && catNeighborsDef != null && detailRecsOk && genres.isNotEmpty()) {
                val nbRes = catNeighborsDef.await()
                preAwaitedNb = nbRes
                val hasCatalogNeighbors = nbRes.items.isNotEmpty() || (wantSemantic && nbRes.semantic.isNotEmpty())
                val hasCatalogFranchise = franchises.hasStaticCatalog && IMDB_ID_RE.matches(imdbId)
                val standaloneMovieSafe = type == "movie" && collectionId == null && !franchises.hasTvdbConfigured() && !isAnime
                if (!nbRes.failed && hasCatalogNeighbors && (hasCatalogFranchise || standaloneMovieSafe)) {
                    val targetTitle = d.optStr("title").ifEmpty { d.optStr("name") }
                    if (preCountFastEligible(type, tmdbId, imdbId, today, wantSemantic, nbRes, recObj, simObj, targetTitle, genres) >= FAST_CATALOG_MIN) {
                        val frPair = prestartedFranchise?.await() ?: if (hasCatalogFranchise) {
                            val availableMs = deadlineMs - System.currentTimeMillis() - POST_COLLECTION_RESERVE_MS
                            if (availableMs >= 400L) {
                                val colBudgetMs = minOf(
                                    VeraFranchiseResolver.COLLECTION_DEADLINE_MS + VeraFranchiseResolver.COLLECTION_ENRICH_DEADLINE_MS,
                                    availableMs,
                                )
                                franchises.prefetchCatalogFranchise(type, imdbId, today, System.currentTimeMillis() + colBudgetMs, imgBase)
                            } else VeraFranchiseResolver.CollectionResolveResult(null, emptySet()) to true
                        } else VeraFranchiseResolver.CollectionResolveResult(null, emptySet()) to false
                        preAwaitedFr = frPair
                        val builtCollection = frPair.first.collection
                        // Preserve TMDB/TVDB/AniList and series sibling Collection building: take C2 when
                        // catalog built a Collection, OR for a standalone movie with no TMDB collection, TVDB, or anime.
                        val collectionSafe = builtCollection != null || standaloneMovieSafe
                        if (!frPair.second && collectionSafe) {
                            val fastOutcome = tryFastCatalogMoreLike(
                                auth = auth,
                                type = type,
                                media = media,
                                tmdbId = tmdbId,
                                imdbId = imdbId,
                                today = today,
                                imgBase = imgBase,
                                deadlineMs = deadlineMs,
                                wantSemantic = wantSemantic,
                                nbRes = nbRes,
                                recObj = recObj,
                                simObj = simObj,
                                colOutcome = frPair.first,
                                targetTitle = targetTitle,
                                genres = genres,
                                idMapDef = idMapDef,
                            )
                            if (fastOutcome != null) {
                                return@coroutineScope fastOutcome
                            }
                        }
                    }
                }
            }

            val completeFlag = AtomicBoolean(
                detailRecsOk &&
                    creditsObj != null && creditsObj.optBoolean("success", true) && creditsObj.optJSONArray("crew") != null &&
                    keywordsObj != null && keywordsObj.optBoolean("success", true) && keywordsObj.optJSONArray(kwKey) != null,
            )

        val words = ArrayList<Int>()
        keywordsObj?.optJSONArray(kwKey)?.let { arr ->
            for (i in 0 until arr.length()) {
                val kid = arr.optJSONObject(i)?.optInt("id", 0) ?: 0
                if (kid > 0) {
                    words.add(kid)
                    if (words.size >= MORE_KEYWORDS) break
                }
            }
        }

        val makers = ArrayList<Int>(2)
        if (type == "movie") {
            val crew = creditsObj?.optJSONArray("crew")
            if (crew != null) {
                for (i in 0 until crew.length()) {
                    val c = crew.optJSONObject(i) ?: continue
                    val cid = c.optInt("id", 0)
                    if (cid > 0 && c.optStr("job") == "Director") {
                        makers.add(cid)
                        break
                    }
                }
            }
        } else {
            d.optJSONArray("created_by")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val cid = arr.optJSONObject(i)?.optInt("id", 0) ?: 0
                    if (cid > 0) {
                        makers.add(cid)
                        if (makers.size >= 2) break
                    }
                }
            }
        }

        var studioId: Int? = null
        d.optJSONArray("production_companies")?.let { arr ->
            for (i in 0 until arr.length()) {
                val cid = arr.optJSONObject(i)?.optInt("id", 0) ?: 0
                if (cid > 0) {
                    studioId = cid
                    break
                }
            }
        }

        var networkId: Int? = null
        if (type == "series") {
            d.optJSONArray("networks")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val nid = arr.optJSONObject(i)?.optInt("id", 0) ?: 0
                    if (nid > 0) {
                        networkId = nid
                        break
                    }
                }
            }
        }

        // `VeraHttp.client` sets `dispatcher.maxRequestsPerHost = 12`; 10 cuts 16-keyword discover from 4 waves to 2.
        val subSem = Semaphore(10)
        suspend fun softGet(path: String, params: Map<String, String> = emptyMap()): JSONObject? {
            return subSem.withPermit {
                currentCoroutineContext().ensureActive()
                val res = tmdbPort.fetchJson(auth, path, params)
                if (!res.ok || res.json == null) {
                    completeFlag.set(false)
                    null
                } else {
                    res.json
                }
            }
        }

        val franchiseTmdb = franchisePortFor(auth, ::softGet, allowAdult = allowAdult)

        val (colOutcome, byStudio, byNetwork, madeList, byWord, catNeighbors, catSemantic) = coroutineScope {
            val colDef = async {
                val availableMs = deadlineMs - System.currentTimeMillis() - POST_COLLECTION_RESERVE_MS
                if (availableMs < 400L) {
                    if (franchises.hasCatalog || collectionId != null || franchises.hasTvdbConfigured() || isAnime) {
                        completeFlag.set(false)
                    }
                    VeraFranchiseResolver.CollectionResolveResult(null, emptySet())
                } else {
                    val colBudgetMs = minOf(
                        VeraFranchiseResolver.COLLECTION_DEADLINE_MS + VeraFranchiseResolver.COLLECTION_ENRICH_DEADLINE_MS,
                        availableMs,
                    )
                    val colDeadlineMs = System.currentTimeMillis() + colBudgetMs
                    val tmdbResultRef = AtomicReference<VeraFranchiseResolver.CollectionResolveResult?>(null)
                    val bounded = withTimeoutOrNull(colBudgetMs + 200L) {
                        franchises.resolveCollection(
                            tmdbPort = franchiseTmdb,
                            type = type,
                            tmdbId = tmdbId,
                            imdbId = imdbId,
                            details = d,
                            collectionId = collectionId,
                            fallbackColName = belongsCol?.optNonBlank("name"),
                            isAnime = isAnime,
                            today = today,
                            colDeadlineMs = colDeadlineMs,
                            completeFlag = completeFlag,
                            tmdbResultRef = tmdbResultRef,
                            kidsSafe = kidsSafe,
                            maxAge = maxAge,
                            includeAdult = allowAdult,
                            prestartedCatalog = if (preAwaitedFr != null) CompletableDeferred(preAwaitedFr) else prestartedFranchise,
                        )
                    }
                    if (bounded == null) {
                        completeFlag.set(false)
                        tmdbResultRef.get() ?: VeraFranchiseResolver.CollectionResolveResult(null, emptySet())
                    } else {
                        bounded
                    }
                }
            }
            val adultDiscover = if (allowAdult) mapOf("include_adult" to "true") else emptyMap()
            val studioDef = async {
                studioId?.let { softGet("discover/$media", mapOf("with_companies" to it.toString(), "sort_by" to "vote_count.desc") + adultDiscover) }
            }
            val netDef = async {
                networkId?.let { softGet("discover/$media", mapOf("with_networks" to it.toString(), "sort_by" to "vote_count.desc") + adultDiscover) }
            }
            val madeDefs = makers.map { mk -> async { softGet("person/$mk/${media}_credits") } }
            val wordDefs = words.map { kw ->
                async { softGet("discover/$media", mapOf("with_keywords" to kw.toString(), "sort_by" to "vote_count.desc") + adultDiscover) }
            }
            val catDef = async {
                val res = preAwaitedNb ?: catNeighborsDef?.await() ?: catalogPort?.fetchNeighbors(
                    media,
                    tmdbId,
                    limit = 18,
                    kidsSafe = kidsSafe,
                    maxAge = maxAge,
                    includeAdult = allowAdult,
                )
                if (res != null) {
                    if (res.failed) completeFlag.set(false)
                    res.items to (if (wantSemantic) res.semantic else emptyList())
                } else emptyList<VeraCatalogClient.CatalogNeighbor>() to emptyList()
            }
            val (catNbItems, catSemItems) = catDef.await()
            MoreLikeSources(colDef.await(), studioDef.await(), netDef.await(), madeDefs.awaitAll(), wordDefs.awaitAll(), catNbItems, catSemItems)
        }

        var builtCollection = colOutcome.collection
        var excludedTmdbIds: Set<Int> = HashSet(colOutcome.tmdbIds)
        val initialTmdbByImdb = HashMap<String, Int>(colOutcome.tmdbByImdb).apply {
            if (tmdbId > 0 && IMDB_ID_RE.matches(imdbId)) put(imdbId, tmdbId)
        }
        var excludedImdbIds: Set<String> = HashSet<String>().apply {
            if (IMDB_ID_RE.matches(imdbId)) add(imdbId)
            VeraCollectionRules.previewCollectionWindow(builtCollection).forEach { add(it.id) }
        }

        if (type == "series" && IMDB_ID_RE.matches(imdbId) && !colOutcome.fromCatalog) {
            val expanded = franchises.expandSeriesFranchise(
                tmdbPort = franchiseTmdb,
                tmdbId = tmdbId,
                imdbId = imdbId,
                details = d,
                genreSet = genreSet,
                makers = makers,
                madeList = madeList,
                catNeighbors = catNeighbors,
                initialCollection = builtCollection,
                initialExcludedTmdbIds = excludedTmdbIds,
                initialExcludedImdbIds = excludedImdbIds,
                initialTmdbByImdb = initialTmdbByImdb,
                today = today,
                moreDeadlineMs = moreDeadlineMs,
                deadlineMs = deadlineMs,
                completeFlag = completeFlag,
                kidsSafe = kidsSafe,
                maxAge = maxAge,
                includeAdult = allowAdult,
            )
            builtCollection = expanded.collection
            excludedImdbIds = expanded.excludedImdbIds
            excludedTmdbIds = expanded.excludedTmdbIds
        }

        val pool = LinkedHashMap<Int, PoolEntry>()
        fun addItem(x: JSONObject?, i: Int, why: String, valueFn: (Int) -> Double): Boolean {
            if (x == null) return false
            val xId = x.optInt("id", 0)
            val date = x.optStr("release_date").ifEmpty { x.optStr("first_air_date") }
            val posterPath = x.optStr("poster_path")
            if (xId <= 0 || xId == tmdbId || xId in excludedTmdbIds || !TMDB_PATH_RE.matches(posterPath) ||
                (titleMarkedAdult(x) && !allowAdult) || date.isEmpty() || date > today
            ) {
                return false
            }
            val entry = pool.getOrPut(xId) { PoolEntry(x) }
            val v = valueFn(i)
            if (why == "words") {
                entry.why["words"] = (entry.why["words"] ?: 0.0) + v
                entry.hits += 1
            } else {
                entry.why[why] = maxOf(entry.why[why] ?: 0.0, v)
            }
            return true
        }

        fun addList(arr: JSONArray?, why: String, valueFn: (Int) -> Double) {
            if (arr == null) return
            for (i in 0 until arr.length()) addItem(arr.optJSONObject(i), i, why, valueFn)
        }

        fun addItems(items: List<JSONObject>, why: String, valueFn: (Int) -> Double) {
            for (i in items.indices) addItem(items[i], i, why, valueFn)
        }

        if (builtCollection == null && colOutcome.rawParts != null) addList(colOutcome.rawParts, "collection") { 1.0 }
        addList(recObj?.optJSONArray("results"), "recs") { i -> 1.0 - i / 40.0 }
        addList(simObj?.optJSONArray("results"), "similar") { i -> 1.0 - i / 40.0 }

        for (made in madeList) {
            val crew = made?.optJSONArray("crew") ?: continue
            val crewItems = (0 until crew.length()).mapNotNull { crew.optJSONObject(it) }
            if (type == "movie") {
                val theirs = crewItems
                    .filter { it.optStr("job") == "Director" }
                    .sortedByDescending { it.optDouble("vote_count", 0.0).let { v -> if (v.isFinite()) v else 0.0 } }
                    .take(15)
                addItems(theirs, "maker") { 1.0 }
            } else {
                val created = crewItems
                    .filter { it.optStr("job") == "Creator" }
                    .sortedByDescending { it.optDouble("vote_count", 0.0).let { v -> if (v.isFinite()) v else 0.0 } }
                    .take(15)
                addItems(created, "maker") { 1.0 }
                val runner = crewItems
                    .filter {
                        val job = it.optStr("job")
                        (job == "Executive Producer" || job == "Writer") &&
                            (it.isNull("episode_count") || it.optDouble("episode_count", 0.0) >= 2.0)
                    }
                    .sortedByDescending { it.optDouble("vote_count", 0.0).let { v -> if (v.isFinite()) v else 0.0 } }
                    .take(15)
                addItems(runner, "showrunner") { 0.75 }
            }
        }

        if (byStudio != null) {
            val total = byStudio.optInt("total_results", 0)
            if (total in 1..MORE_STUDIO_MAX) {
                addList(byStudio.optJSONArray("results"), "studio") { 1.0 / log10(10.0 + total) }
            }
        }
        if (byNetwork != null) {
            val total = byNetwork.optInt("total_results", 0)
            if (total in 1..MORE_NETWORK_MAX) {
                addList(byNetwork.optJSONArray("results"), "network") { 1.0 / log10(10.0 + total) }
            }
        }
        for (r in byWord) {
            if (r == null) continue
            val total = r.optInt("total_results", 0)
            if (total in 0..MORE_COMMON) {
                addList(r.optJSONArray("results"), "words") { 1.0 / log10(10.0 + total) }
            }
        }
        // Layer 2 precomputed cross-DB neighbors + Layer 3 semantic neighbors added last so native TMDB metadata
        // wins while carrying known IMDb IDs.
        val knownImdbByTmdb = HashMap<Int, String>(catNeighbors.size + catSemantic.size)
        for (i in catNeighbors.indices) {
            val nb = catNeighbors[i]
            if (!nb.imdbId.isNullOrEmpty() && nb.imdbId in excludedImdbIds) continue
            if (!nb.imdbId.isNullOrEmpty()) knownImdbByTmdb.putIfAbsent(nb.tmdbId, nb.imdbId)
            val simWeight = maxOf(0.2, minOf(1.0, (if (nb.sim > 0) nb.sim else 500) / 1000.0))
            if (addItem(nb.toTmdbRow(), i, "catalog") { simWeight }) {
                pool[nb.tmdbId]?.let { entry ->
                    if (entry.catRel == null && !nb.rel.isNullOrEmpty()) entry.catRel = nb.rel
                    if (entry.catWhy.isEmpty() && nb.why.isNotEmpty()) entry.catWhy = nb.why
                    if (nb.sim > entry.catSim) entry.catSim = nb.sim
                }
            }
        }
        if (wantSemantic && catSemantic.isNotEmpty()) {
            for (i in catSemantic.indices) {
                val nb = catSemantic[i]
                if (!nb.imdbId.isNullOrEmpty() && nb.imdbId in excludedImdbIds) continue
                if (!nb.imdbId.isNullOrEmpty()) knownImdbByTmdb.putIfAbsent(nb.tmdbId, nb.imdbId)
                val semWeight = semanticWeight(nb.sim)
                if (semWeight > 0.0 && addItem(nb.toTmdbRow(), i, "semantic") { semWeight }) {
                    pool[nb.tmdbId]?.let { entry ->
                        if (nb.sim > entry.semSim) entry.semSim = nb.sim
                    }
                }
            }
        }

        val m = if (type == "movie") MORE_VOTES_MOVIE else MORE_VOTES_SERIES
        val all = pool.values.toList()
        val rated = all.filter { it.x.optDouble("vote_count", 0.0) > 0.0 }
        val mean = if (rated.isNotEmpty()) {
            rated.sumOf { it.x.optDouble("vote_average", 0.0).let { v -> if (v.isFinite()) v else 0.0 } } / rated.size
        } else {
            6.0
        }
        val targetTitle = d.optStr("title").ifEmpty { d.optStr("name") }
        val targetExact = normalizeMoreTitle(targetTitle)
        val targetStem = franchiseStem(targetTitle)

        val scored = ArrayList<ScoredCandidate>(all.size)
        for (c in all) {
            val candTitle = c.x.optStr("title").ifEmpty { c.x.optStr("name") }
            val candExact = normalizeMoreTitle(candTitle)
            val candStem = franchiseStem(candTitle)
            val v = c.x.optDouble("vote_count", 0.0).let { if (it.isFinite()) it else 0.0 }
            val voteAvg = c.x.optDouble("vote_average", 0.0).let { if (it.isFinite()) it else 0.0 }
            val candGenres = c.x.optJSONArray("genre_ids")
            var shared = 0
            if (candGenres != null && genreSet.isNotEmpty()) {
                for (i in 0 until candGenres.length()) {
                    if (candGenres.optInt(i, 0) in genreSet) shared++
                }
            }
            val promoted = promoteMoreSignals(
                isSeries = type == "series",
                hasCollection = (c.why["collection"] ?: 0.0) > 0.0,
                hasMaker = (c.why["maker"] ?: 0.0) > 0.0,
                hasShowrunner = (c.why["showrunner"] ?: 0.0) > 0.0,
                hasCatalogRel = c.catRel != null && c.catRel in EXPLICIT_CATALOG_RELS,
                hasCatalogMaker = c.catWhy.any { it.startsWith("Creator: ") || it.startsWith("Director: ") },
                sameStem = targetStem != null && candStem == targetStem,
                sameExactTitle = targetExact.length >= 5 && candExact == targetExact,
                catalogSim = c.catSim,
                semanticSim = c.semSim,
                hasTmdbRecOrSim = (c.why["recs"] ?: 0.0) > 0.0 || ((c.why["similar"] ?: 0.0) > 0.0 && shared > 0),
            )
            if (promoted.collection && (c.why["collection"] ?: 0.0) <= 0.0) c.why["collection"] = 1.0
            if (promoted.maker && (c.why["maker"] ?: 0.0) <= 0.0) c.why["maker"] = 1.0
            if (promoted.remake) c.why["remake"] = 1.0
            val collectionScore = c.why["collection"] ?: 0.0
            val makerScore = c.why["maker"] ?: 0.0
            val showrunnerScore = c.why["showrunner"] ?: 0.0
            val remakeScore = c.why["remake"] ?: 0.0
            val studioRaw = c.why["studio"] ?: 0.0
            val networkRaw = c.why["network"] ?: 0.0
            val wordsRaw = c.why["words"] ?: 0.0
            val catalogScore = c.why["catalog"] ?: 0.0
            val semanticScore = c.why["semantic"] ?: 0.0
            val recsScore = c.why["recs"] ?: 0.0
            val similarScore = c.why["similar"] ?: 0.0

            val ownMatch = collectionScore > 0.0 || makerScore > 0.0 || remakeScore > 0.0
            val strongCatalog = catalogScore >= 0.45
            val hasSemantic = semanticScore > 0.0
            if (!ownMatch && !strongCatalog && !hasSemantic && (shared == 0 || v < m / 4.0)) continue

            val weighted = (v / (v + m)) * voteAvg + (m / (v + m)) * mean
            val makerBoost = maxOf(makerScore, showrunnerScore)
            val studioBoost = minOf(1.2, 2.0 * studioRaw)
            val networkBoost = minOf(0.8, 1.5 * networkRaw)
            val wordsScore = 2.0 * minOf(1.0, (wordsRaw * if (c.hits > 1) 1.0 else 0.5) / 1.2)
            val genreScore = if (genres.isNotEmpty()) shared.toDouble() / genres.size else 0.5
            val qualityScore = 1.5 * minOf(1.0, maxOf(0.0, (weighted - 5.5) / 2.5))

            val score = 3.0 * collectionScore +
                2.5 * makerBoost +
                3.0 * remakeScore +
                studioBoost +
                networkBoost +
                wordsScore +
                1.6 * catalogScore +
                semanticScore +
                1.5 * recsScore +
                0.8 * similarScore +
                genreScore +
                qualityScore

            val pure = recsScore == 0.0 && similarScore == 0.0 && wordsRaw == 0.0 && catalogScore == 0.0 && semanticScore == 0.0 && remakeScore == 0.0
            val own = buildList {
                if (collectionScore > 0.0 || remakeScore > 0.0) add("collection")
                if (makerScore > 0.0 || showrunnerScore > 0.0) add("maker")
                if (pure && studioRaw > 0.0) add("studio")
                if (pure && networkRaw > 0.0) add("network")
            }
            scored.add(ScoredCandidate(c.x, score, own))
        }
        scored.sortByDescending { it.score }

        val extraSlots = if (builtCollection != null && excludedTmdbIds.isEmpty()) minOf(8, builtCollection.items.size) else 0
        val targetKept = MORE_KEPT + extraSlots
        val groupCounts = HashMap<String, Int>()
        val ranked = ArrayList<ScoredCandidate>(targetKept)
        for (c in scored) {
            if (c.own.any { (groupCounts[it] ?: 0) >= MORE_SAME * 2 }) continue
            for (g in c.own) {
                groupCounts[g] = (groupCounts[g] ?: 0) + 1
            }
            ranked.add(c)
            if (ranked.size >= targetKept) break
        }

        val imdbSem = Semaphore(TMDB_ID_LOOKUPS)
        val resolvedIds = AtomicReferenceArray<String?>(ranked.size)
        val toResolve = ArrayList<Pair<Int, Int>>()
        for (i in ranked.indices) {
            val pickId = ranked[i].x.optInt("id", 0)
            val known = knownImdbByTmdb[pickId]
                ?: (if (canUseStaticFast) catalogPort?.lookupStaticImdbId(media, pickId) else null)
            if (known != null) {
                resolvedIds.set(i, known)
            } else {
                toResolve.add(i to pickId)
            }
        }
        if (toResolve.isNotEmpty()) {
            val softMarginMs = minOf(500L, moreDeadlineMs / 10L)
            val imdbDeadlineMs = deadlineMs - softMarginMs
            val imdbWaitMs = (imdbDeadlineMs - System.currentTimeMillis()).coerceAtLeast(0L)
            if (imdbWaitMs == 0L) {
                completeFlag.set(false)
            } else {
                val allResolved = withTimeoutOrNull(imdbWaitMs) {
                    coroutineScope {
                        for ((idx, pickId) in toResolve) {
                            launch(Dispatchers.IO) {
                                imdbSem.withPermit {
                                    currentCoroutineContext().ensureActive()
                                    val (tt, ok) = tmdbPort.resolveImdbExternalId(auth, media, pickId, imdbDeadlineMs)
                                    if (!ok) completeFlag.set(false)
                                    resolvedIds.set(idx, tt)
                                }
                            }
                        }
                    }
                    true
                }
                if (allResolved == null) completeFlag.set(false)
            }
        }

        val seenTt = HashSet<String>()
        val out = ArrayList<MoreLikeCandidate>(MORE_KEPT)
        for (i in ranked.indices) {
            val tt = resolvedIds.get(i) ?: continue
            if (!IMDB_ID_RE.matches(tt) || tt in excludedImdbIds || !seenTt.add(tt)) continue
            val x = ranked[i].x
            val date = x.optStr("release_date").ifEmpty { x.optStr("first_air_date") }
            val name = x.optStr("title").ifEmpty { x.optStr("name") }
            out.add(
                MoreLikeCandidate(
                    id = tt,
                    type = type,
                    name = name,
                    year = date.take(4).ifEmpty { null },
                    poster = "$imgBase/w342${x.optStr("poster_path")}",
                    own = ranked[i].own,
                ),
            )
            if (out.size >= MORE_KEPT) break
        }
        return@coroutineScope MoreLikeOutcome(candidates = out, collection = builtCollection, complete = completeFlag.get())
        } finally {
            localIdMapDef?.cancel()
        }
    }

    private fun buildFastPool(
        tmdbId: Int,
        today: String,
        wantSemantic: Boolean,
        nbRes: VeraCatalogClient.NeighborResult,
        recObj: JSONObject?,
        simObj: JSONObject?,
        excludedTmdbIds: Set<Int>,
        excludedImdbIds: Set<String>,
    ): Pair<LinkedHashMap<Int, PoolEntry>, HashMap<Int, String>> {
        val pool = LinkedHashMap<Int, PoolEntry>()
        val imdbByTmdb = HashMap<Int, String>()
        fun addTmdbList(arr: JSONArray?, whyKey: String) {
            if (arr == null) return
            for (i in 0 until arr.length()) {
                val x = arr.optJSONObject(i) ?: continue
                val xId = x.optInt("id", 0)
                val date = x.optStr("release_date").ifEmpty { x.optStr("first_air_date") }
                val posterPath = x.optStr("poster_path")
                if (xId <= 0 || xId == tmdbId || xId in excludedTmdbIds || !TMDB_PATH_RE.matches(posterPath) ||
                    x.optBoolean("adult", false) || date.isEmpty() || date > today
                ) continue
                val entry = pool.getOrPut(xId) { PoolEntry(x) }
                entry.why[whyKey] = maxOf(entry.why[whyKey] ?: 0.0, 1.0 - i / 40.0)
            }
        }
        fun addCatalogList(
            list: List<VeraCatalogClient.CatalogNeighbor>,
            whyKey: String,
            weightOf: (VeraCatalogClient.CatalogNeighbor) -> Double,
        ) {
            for (nb in list) {
                val tt = nb.imdbId
                val poster = nb.posterPath
                if (nb.tmdbId <= 0 || nb.tmdbId == tmdbId || nb.tmdbId in excludedTmdbIds || nb.isAdult) continue
                if (tt.isNullOrEmpty() || !IMDB_ID_RE.matches(tt) || tt in excludedImdbIds) continue
                if (poster.isNullOrEmpty() || !TMDB_PATH_RE.matches(poster)) continue
                if (nb.releaseDate.isEmpty() || nb.releaseDate > today) continue
                val w = weightOf(nb)
                if (w <= 0.0) continue
                imdbByTmdb.putIfAbsent(nb.tmdbId, tt)
                val entry = pool.getOrPut(nb.tmdbId) { PoolEntry(nb.toTmdbRow()) }
                entry.why[whyKey] = maxOf(entry.why[whyKey] ?: 0.0, w)
                if (whyKey == "catalog") {
                    if (entry.catRel == null && !nb.rel.isNullOrEmpty()) entry.catRel = nb.rel
                    if (entry.catWhy.isEmpty() && nb.why.isNotEmpty()) entry.catWhy = nb.why
                    if (nb.sim > entry.catSim) entry.catSim = nb.sim
                } else if (whyKey == "semantic") {
                    if (nb.sim > entry.semSim) entry.semSim = nb.sim
                }
            }
        }
        addTmdbList(recObj?.optJSONArray("results"), "recs")
        addTmdbList(simObj?.optJSONArray("results"), "similar")
        addCatalogList(nbRes.items, "catalog") { nb ->
            maxOf(0.2, minOf(1.0, (if (nb.sim > 0) nb.sim else 500) / 1000.0))
        }
        if (wantSemantic && nbRes.semantic.isNotEmpty()) {
            addCatalogList(nbRes.semantic, "semantic") { nb -> semanticWeight(nb.sim) }
        }
        return pool to imdbByTmdb
    }

    private data class FastCandidateSignals(
        val shared: Int,
        val votes: Double,
        val promoted: PromotedMoreSignals,
        val eligible: Boolean,
    )

    private fun fastSignals(
        c: PoolEntry,
        type: String,
        genreSet: Set<Int>,
        targetExact: String,
        targetStem: String?,
        m: Double,
    ): FastCandidateSignals {
        val candTitle = c.x.optStr("title").ifEmpty { c.x.optStr("name") }
        val candExact = normalizeMoreTitle(candTitle)
        val candStem = franchiseStem(candTitle)
        val v = c.x.optDouble("vote_count", 0.0).let { if (it.isFinite()) it else 0.0 }
        var shared = 0
        c.x.optJSONArray("genre_ids")?.let { arr ->
            for (i in 0 until arr.length()) if (arr.optInt(i, 0) in genreSet) shared++
        }
        val recsScore = c.why["recs"] ?: 0.0
        val simScore = c.why["similar"] ?: 0.0
        val promoted = promoteMoreSignals(
            isSeries = type == "series",
            hasCollection = false,
            hasMaker = false,
            hasShowrunner = false,
            hasCatalogRel = c.catRel != null && c.catRel in EXPLICIT_CATALOG_RELS,
            hasCatalogMaker = c.catWhy.any { it.startsWith("Creator: ") || it.startsWith("Director: ") },
            sameStem = targetStem != null && candStem == targetStem,
            sameExactTitle = targetExact.length >= 5 && candExact == targetExact,
            catalogSim = c.catSim,
            semanticSim = c.semSim,
            hasTmdbRecOrSim = recsScore > 0.0 || (simScore > 0.0 && shared > 0),
        )
        val ownMatch = promoted.collection || promoted.maker || promoted.remake
        val strongCatalog = (c.why["catalog"] ?: 0.0) >= 0.45
        val hasSemantic = (c.why["semantic"] ?: 0.0) > 0.0
        val eligible = ownMatch || strongCatalog || hasSemantic || (shared > 0 && v >= m / 4.0)
        return FastCandidateSignals(shared = shared, votes = v, promoted = promoted, eligible = eligible)
    }

    /** Fast upper-bound count before awaiting franchise so titles with < [FAST_CATALOG_MIN] skip waiting on `fr`. */
    private fun preCountFastEligible(
        type: String,
        tmdbId: Int,
        imdbId: String,
        today: String,
        wantSemantic: Boolean,
        nbRes: VeraCatalogClient.NeighborResult,
        recObj: JSONObject?,
        simObj: JSONObject?,
        targetTitle: String,
        genres: List<Int>,
    ): Int {
        val seedImdb = if (IMDB_ID_RE.matches(imdbId)) setOf(imdbId) else emptySet()
        val (pool, _) = buildFastPool(tmdbId, today, wantSemantic, nbRes, recObj, simObj, emptySet(), seedImdb)
        if (pool.size < FAST_CATALOG_MIN) return 0
        val genreSet = genres.toHashSet()
        val targetExact = normalizeMoreTitle(targetTitle)
        val targetStem = franchiseStem(targetTitle)
        val m = if (type == "movie") MORE_VOTES_MOVIE else MORE_VOTES_SERIES
        var eligible = 0
        for (c in pool.values) {
            if (fastSignals(c, type, genreSet, targetExact, targetStem, m).eligible) eligible++
        }
        return eligible
    }

    /**
     * Scores and returns More Like This by blending static Layer 2 + Layer 3 catalog shards with
     * TMDB `recommendations` + `similar` (C2), resolving TMDB-only IMDb IDs from `/s/v1/ids.json`
     * with a bounded parallel `/external_ids` fallback only for missing titles.
     */
    private suspend fun tryFastCatalogMoreLike(
        auth: VeraTmdbClient.AuthSnapshot,
        type: String,
        media: String,
        tmdbId: Int,
        imdbId: String,
        today: String,
        imgBase: String,
        deadlineMs: Long,
        wantSemantic: Boolean,
        nbRes: VeraCatalogClient.NeighborResult,
        recObj: JSONObject?,
        simObj: JSONObject?,
        colOutcome: VeraFranchiseResolver.CollectionResolveResult,
        targetTitle: String,
        genres: List<Int>,
        idMapDef: Deferred<Boolean>?,
    ): MoreLikeOutcome? {
        if (genres.isEmpty()) return null
        val builtCollection = colOutcome.collection
        val excludedTmdbIds = HashSet<Int>(colOutcome.tmdbIds)
        val excludedImdbIds = HashSet<String>().apply {
            if (IMDB_ID_RE.matches(imdbId)) add(imdbId)
            VeraCollectionRules.previewCollectionWindow(builtCollection).forEach { add(it.id) }
        }
        val (pool, imdbByTmdb) = buildFastPool(tmdbId, today, wantSemantic, nbRes, recObj, simObj, excludedTmdbIds, excludedImdbIds)
        if (pool.size < FAST_CATALOG_MIN) return null

        val genreSet = genres.toHashSet()
        val targetExact = normalizeMoreTitle(targetTitle)
        val targetStem = franchiseStem(targetTitle)
        val m = if (type == "movie") MORE_VOTES_MOVIE else MORE_VOTES_SERIES
        val all = pool.values.toList()
        val rated = all.filter { it.x.optDouble("vote_count", 0.0) > 0.0 }
        val mean = if (rated.isNotEmpty()) {
            rated.sumOf { it.x.optDouble("vote_average", 0.0).let { v -> if (v.isFinite()) v else 0.0 } } / rated.size
        } else 6.0

        val scored = ArrayList<ScoredCandidate>(all.size)
        for (c in all) {
            val sig = fastSignals(c, type, genreSet, targetExact, targetStem, m)
            if (!sig.eligible) continue
            if (sig.promoted.collection) c.why["collection"] = 1.0
            if (sig.promoted.maker) c.why["maker"] = 1.0
            if (sig.promoted.remake) c.why["remake"] = 1.0
            val voteAvg = c.x.optDouble("vote_average", 0.0).let { if (it.isFinite()) it else 0.0 }
            val collectionScore = c.why["collection"] ?: 0.0
            val makerScore = c.why["maker"] ?: 0.0
            val remakeScore = c.why["remake"] ?: 0.0
            val catalogScore = c.why["catalog"] ?: 0.0
            val semanticScore = c.why["semantic"] ?: 0.0
            val recsScore = c.why["recs"] ?: 0.0
            val similarScore = c.why["similar"] ?: 0.0
            val weighted = (sig.votes / (sig.votes + m)) * voteAvg + (m / (sig.votes + m)) * mean
            val genreScore = sig.shared.toDouble() / genres.size
            val qualityScore = 1.5 * minOf(1.0, maxOf(0.0, (weighted - 5.5) / 2.5))
            val score = 3.0 * collectionScore +
                2.5 * makerScore +
                3.0 * remakeScore +
                1.6 * catalogScore +
                semanticScore +
                1.5 * recsScore +
                0.8 * similarScore +
                genreScore +
                qualityScore
            val own = buildList {
                if (collectionScore > 0.0 || remakeScore > 0.0) add("collection")
                if (makerScore > 0.0) add("maker")
            }
            scored.add(ScoredCandidate(c.x, score, own))
        }
        scored.sortByDescending { it.score }

        val targetKept = MORE_KEPT + 6
        val groupCounts = HashMap<String, Int>()
        val chosen = ArrayList<ScoredCandidate>(targetKept)
        for (c in scored) {
            if (c.own.any { (groupCounts[it] ?: 0) >= MORE_SAME * 2 }) continue
            for (g in c.own) groupCounts[g] = (groupCounts[g] ?: 0) + 1
            chosen.add(c)
            if (chosen.size >= targetKept) break
        }
        if (chosen.size < FAST_CATALOG_MIN) return null

        // Reserve budget for the full path in case C2 resolves < FAST_CATALOG_MIN IDs.
        val softMarginMs = minOf(500L, moreDeadlineMs / 10L)
        val imdbDeadlineMs = maxOf(
            System.currentTimeMillis() + 300L,
            minOf(deadlineMs - softMarginMs, deadlineMs - POST_COLLECTION_RESERVE_MS),
        )
        val needsMap = chosen.any { imdbByTmdb[it.x.optInt("id", 0)] == null }
        if (needsMap && idMapDef != null) {
            val mapWaitMs = minOf(400L, (imdbDeadlineMs - System.currentTimeMillis()).coerceAtLeast(0L))
            if (mapWaitMs > 0L) {
                withTimeoutOrNull(mapWaitMs) { idMapDef.await() }
            }
        }

        var timedOut = false
        val resolvedIds = AtomicReferenceArray<String?>(chosen.size)
        val failedAt = AtomicReferenceArray<Boolean?>(chosen.size)
        val toResolve = ArrayList<Pair<Int, Int>>()
        for (i in chosen.indices) {
            val pickId = chosen[i].x.optInt("id", 0)
            val known = imdbByTmdb[pickId] ?: catalogPort?.lookupStaticImdbId(media, pickId)
            if (known != null && IMDB_ID_RE.matches(known)) {
                resolvedIds.set(i, known)
            } else if (pickId > 0) {
                toResolve.add(i to pickId)
            }
        }
        if (toResolve.isNotEmpty()) {
            val imdbWaitMs = (imdbDeadlineMs - System.currentTimeMillis()).coerceAtLeast(0L)
            if (imdbWaitMs == 0L) {
                timedOut = true
            } else {
                val imdbSem = Semaphore(TMDB_ID_LOOKUPS)
                val allResolved = withTimeoutOrNull(imdbWaitMs) {
                    coroutineScope {
                        for ((idx, pickId) in toResolve) {
                            launch(Dispatchers.IO) {
                                imdbSem.withPermit {
                                    currentCoroutineContext().ensureActive()
                                    val (tt, ok) = tmdbPort.resolveImdbExternalId(auth, media, pickId, imdbDeadlineMs)
                                    if (!ok) failedAt.set(idx, true)
                                    resolvedIds.set(idx, tt)
                                }
                            }
                        }
                    }
                    true
                }
                if (allResolved == null) timedOut = true
            }
        }

        val seenTt = HashSet<String>()
        val out = ArrayList<MoreLikeCandidate>(MORE_KEPT)
        var anyIncludedFailed = false
        for (i in chosen.indices) {
            if (out.size >= MORE_KEPT) break
            if (failedAt.get(i) == true) {
                anyIncludedFailed = true
                continue
            }
            val tt = resolvedIds.get(i)
            if (tt == null) {
                if (timedOut) anyIncludedFailed = true
                continue
            }
            if (!IMDB_ID_RE.matches(tt) || tt in excludedImdbIds || !seenTt.add(tt)) continue
            val x = chosen[i].x
            val date = x.optStr("release_date").ifEmpty { x.optStr("first_air_date") }
            val name = x.optStr("title").ifEmpty { x.optStr("name") }
            out.add(
                MoreLikeCandidate(
                    id = tt,
                    type = type,
                    name = name,
                    year = date.take(4).ifEmpty { null },
                    poster = "$imgBase/w342${x.optStr("poster_path")}",
                    own = chosen[i].own,
                ),
            )
        }
        val ok = !anyIncludedFailed && (out.size >= MORE_KEPT || !timedOut)
        return when {
            out.size >= FAST_CATALOG_MIN -> {
                val complete = ok && (settings().veraVectorMoreLike == wantSemantic)
                MoreLikeOutcome(candidates = out, collection = builtCollection, complete = complete)
            }
            out.isNotEmpty() && deadlineMs - System.currentTimeMillis() < 1_500L -> {
                MoreLikeOutcome(candidates = out, collection = builtCollection, complete = false)
            }
            else -> null
        }
    }

    private suspend fun moreVideos(
        auth: VeraTmdbClient.AuthSnapshot,
        media: String,
        tmdbId: Int,
        includeAdult: Boolean,
    ): List<MoreVideoRaw>? {
        val res = tmdbPort.fetchJson(
            auth = auth,
            path = "$media/$tmdbId/videos",
            params = mapOf("include_video_language" to "en,null"),
        )
        val results = if (res.ok) res.json?.optJSONArray("results") else null
        if (!res.ok || res.json == null) return null
        if (results == null || (!includeAdult && titleMarkedAdult(res.json))) return emptyList()

        val filtered = ArrayList<JSONObject>()
        for (i in 0 until results.length()) {
            val v = results.optJSONObject(i) ?: continue
            if (!includeAdult && titleMarkedAdult(v)) continue
            val site = v.optStr("site")
            val key = v.optStr("key")
            if (site == "YouTube" && YT_KEY_RE.matches(key)) {
                filtered.add(v)
            }
        }
        filtered.sortWith(
            compareBy<JSONObject> { videoRank(it.optStr("type")) }
                .thenBy { if (it.optBoolean("official", false)) 0 else 1 }
                .thenByDescending { it.optStr("published_at") },
        )
        val seen = HashSet<String>()
        val out = ArrayList<MoreVideoRaw>(20)
        for (v in filtered) {
            val key = v.optStr("key")
            if (!seen.add(key)) continue
            val vType = v.optStr("type").ifEmpty { "Video" }
            val vName = v.optStr("name").ifEmpty { vType }
            out.add(MoreVideoRaw(key = key, name = vName, type = vType))
            if (out.size >= 20) break
        }
        return out
    }

    companion object {
        private const val MORE_DEADLINE_MS = 12_000L
        private const val VIDEOS_TTL_MS = 30 * 60_000L
        private const val POST_COLLECTION_RESERVE_MS = 5_000L
        private const val MORE_VOTES_MOVIE = 200.0
        private const val MORE_VOTES_SERIES = 50.0
        private const val MORE_KEYWORDS = 16
        private const val MORE_COMMON = 1500
        private const val MORE_STUDIO_MAX = 600
        private const val MORE_NETWORK_MAX = 1200
        private const val MORE_KEPT = 30
        private const val MORE_SAME = 4
        private const val FAST_CATALOG_MIN = 12

        private val YT_KEY_RE = Regex("^[\\w-]{6,20}$")
        private val VIDEO_ORDER = listOf(
            "Trailer",
            "Teaser",
            "Clip",
            "Featurette",
            "Behind the Scenes",
            "Bloopers",
            "Opening Credits",
        )

        private val EXPLICIT_CATALOG_RELS = setOf("collection", "prequel", "sequel", "spin_off", "side_story")
        private val LEADING_ARTICLE_RE = Regex("^(?:the|a|an)\\s+")
        private val STEM_SPLIT_RE = Regex("\\s*(?::| - | \u2013 | \u2014 )\\s*")
        private val TRAILING_PART_RE = Regex("\\s+(?:part\\s*)?(?:\\d+|ii|iii|iv|v|vi|vii|viii|ix|x)$", RegexOption.IGNORE_CASE)
        private val NON_ALNUM_SPACE_RE = Regex("[^a-z0-9\\s]")
        private val MULTI_SPACE_RE = Regex("\\s+")
        private const val REMAKE_MIN_CATALOG_SIM = 300
        private const val REMAKE_MIN_SEMANTIC_SIM = 850
        private const val SEMANTIC_HIGH_SIM = 850

        internal data class PromotedMoreSignals(
            val collection: Boolean,
            val maker: Boolean,
            val remake: Boolean,
        )

        internal fun normalizeMoreTitle(title: String?): String =
            (title ?: "").lowercase(Locale.US)
                .replace(NON_ALNUM_SPACE_RE, "")
                .replace(MULTI_SPACE_RE, " ")
                .trim()

        internal fun franchiseStem(title: String?): String? {
            val base = (title ?: "").lowercase(Locale.US)
                .replace(LEADING_ARTICLE_RE, "")
                .split(STEM_SPLIT_RE, limit = 2)
                .firstOrNull()
                .orEmpty()
                .replace(TRAILING_PART_RE, "")
                .replace(NON_ALNUM_SPACE_RE, "")
                .replace(MULTI_SPACE_RE, " ")
                .trim()
            return if (base.length >= 4) base else null
        }

        /** 1:1 with `CatalogVectorSpec.lean` `semanticWeight` and JS `veraVectors.semanticWeight`. */
        internal fun semanticWeight(sim: Int): Double {
            val s = minOf(1000, sim)
            if (s <= 0) return 0.0
            val base = (1800 * s) / 1000
            val hi = if (s >= SEMANTIC_HIGH_SIM) {
                (400 * (s - SEMANTIC_HIGH_SIM)) / (1000 - SEMANTIC_HIGH_SIM)
            } else 0
            return (base + hi) / 1000.0
        }

        /** 1:1 with `CatalogVectorSpec.lean` `promoteMoreSignals` and JS `veraVectors.promoteMoreSignals`. */
        internal fun promoteMoreSignals(
            isSeries: Boolean,
            hasCollection: Boolean,
            hasMaker: Boolean,
            hasShowrunner: Boolean,
            hasCatalogRel: Boolean,
            hasCatalogMaker: Boolean,
            sameStem: Boolean,
            sameExactTitle: Boolean,
            catalogSim: Int,
            semanticSim: Int,
            hasTmdbRecOrSim: Boolean,
        ): PromotedMoreSignals {
            val maker = hasMaker || hasCatalogMaker
            val seriesFranchise = isSeries && sameStem && (maker || hasShowrunner)
            val collection = hasCollection || hasCatalogRel || seriesFranchise
            val corroborated = catalogSim >= REMAKE_MIN_CATALOG_SIM ||
                semanticSim >= REMAKE_MIN_SEMANTIC_SIM ||
                hasTmdbRecOrSim
            val remake = !collection && sameExactTitle && corroborated
            return PromotedMoreSignals(collection = collection, maker = maker, remake = remake)
        }

        private fun videoRank(type: String): Int {
            val idx = VIDEO_ORDER.indexOf(type)
            return if (idx < 0) VIDEO_ORDER.size else idx
        }
    }
}
