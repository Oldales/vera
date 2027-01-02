package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.atomic.AtomicReferenceArray

/** Internal provider port for precomputed catalog franchises (`GET /v1/franchise/:id`). */
internal interface FranchiseCatalogPort {
    fun isStaticEnabled(): Boolean = false
    suspend fun fetchFranchise(collectionOrTitleId: String, timeoutMs: Long): VeraCatalogClient.FranchiseResult
    suspend fun fetchFranchise(
        collectionOrTitleId: String,
        timeoutMs: Long,
        kidsSafe: Boolean,
        maxAge: Int?,
        includeAdult: Boolean,
    ): VeraCatalogClient.FranchiseResult = fetchFranchise(collectionOrTitleId, timeoutMs)
}

/** Internal provider port for TheTVDB v4 franchise collections. */
internal interface FranchiseTvdbPort {
    fun isConfigured(): Boolean
    suspend fun fetchCollection(
        type: String,
        imdbId: String,
        currentName: String,
        currentDate: String?,
        currentPoster: String?,
        todayIso: String,
        timeoutMs: Long,
        officialOnly: Boolean,
    ): Pair<VeraCollectionRules.CollectionRaw?, Boolean>
}

/** Internal provider port for TMDB collection, search, find, and external-ID lookups. */
internal interface FranchiseTmdbPort {
    val imageBase: String
    suspend fun softGet(path: String, params: Map<String, String> = emptyMap()): JSONObject?
    suspend fun searchMedia(media: String, query: String): Pair<JSONObject?, Boolean>
    suspend fun findByImdb(imdbId: String): Pair<JSONObject?, Int>
    suspend fun resolveImdbId(media: String, tmdbId: Int, imdbDeadlineMs: Long = Long.MAX_VALUE): Pair<String?, Boolean>
}

/** Internal provider port for AniList anime relation lookups. */
internal interface FranchiseAnilistPort {
    suspend fun queryRelations(searchTitle: String, timeoutMs: Int): Pair<JSONObject?, Boolean>
}

internal class HttpFranchiseAnilistPort(
    private val anilistUrl: String = "https://graphql.anilist.co",
    private val clientOverride: OkHttpClient? = null,
) : FranchiseAnilistPort {
    override suspend fun queryRelations(searchTitle: String, timeoutMs: Int): Pair<JSONObject?, Boolean> {
        val query = "query(\$search:String){Media(search:\$search,type:ANIME){id title{english romaji}startDate{year month day}format coverImage{large}relations{edges{relationType node{id title{english romaji}startDate{year month day}format coverImage{large}isAdult}}}}}"
        val body = JSONObject().put("query", query).put("variables", JSONObject().put("search", searchTitle)).toString()
        val resp = withContext(Dispatchers.IO) {
            currentCoroutineContext().ensureActive()
            try {
                VeraHttp.postJson(
                    url = anilistUrl,
                    jsonBody = body,
                    headers = mapOf("Accept" to "application/json"),
                    timeoutMs = timeoutMs,
                    clientOverride = clientOverride,
                )
            } catch (ce: CancellationException) {
                throw ce
            } catch (_: IOException) {
                null
            }
        }
        if (resp == null || (resp.code !in 200..299 && resp.code != 404)) return null to false
        if (resp.code == 404) return null to true
        val parsed = parseJsonObjectOrNull(resp.body) ?: return null to false
        return parsed to true
    }
}

/**
 * Multi-provider Franchise/Collection resolver (Domain 2):
 * Catalog -> TMDB (+ official TVDB race/merge) -> TVDB -> AniList -> 2-pass Series anchor &
 * same-creator/same-stem discovery, preserving [VeraCollectionRules] 1:1 with `CollectionSpec.lean`.
 */
class VeraFranchiseResolver internal constructor(
    private val catalogPort: FranchiseCatalogPort?,
    private val tvdbPort: FranchiseTvdbPort?,
    private val anilistPort: FranchiseAnilistPort,
    imageBase: String = "https://image.tmdb.org/t/p",
) {
    constructor(
        catalog: VeraCatalogClient? = null,
        tvdb: VeraTvdbClient? = null,
        imageBase: String = "https://image.tmdb.org/t/p",
        anilistUrl: String = "https://graphql.anilist.co",
        clientOverride: OkHttpClient? = null,
    ) : this(
        catalogPort = catalog?.let { c ->
            object : FranchiseCatalogPort {
                override fun isStaticEnabled(): Boolean = c.staticEnabled()
                override suspend fun fetchFranchise(collectionOrTitleId: String, timeoutMs: Long) =
                    c.fetchFranchise(collectionOrTitleId, timeoutMs)
                override suspend fun fetchFranchise(
                    collectionOrTitleId: String,
                    timeoutMs: Long,
                    kidsSafe: Boolean,
                    maxAge: Int?,
                    includeAdult: Boolean,
                ) = c.fetchFranchise(
                    collectionOrTitleId,
                    timeoutMs = timeoutMs,
                    kidsSafe = kidsSafe,
                    maxAge = maxAge,
                    includeAdult = includeAdult,
                )
            }
        },
        tvdbPort = tvdb?.let { t ->
            object : FranchiseTvdbPort {
                override fun isConfigured(): Boolean = t.isConfigured()
                override suspend fun fetchCollection(
                    type: String,
                    imdbId: String,
                    currentName: String,
                    currentDate: String?,
                    currentPoster: String?,
                    todayIso: String,
                    timeoutMs: Long,
                    officialOnly: Boolean,
                ) = t.tvdbCollection(type, imdbId, currentName, currentDate, currentPoster, todayIso, timeoutMs, officialOnly)
            }
        },
        anilistPort = HttpFranchiseAnilistPort(anilistUrl, clientOverride),
        imageBase = imageBase,
    )

    data class CollectionResolveResult(
        val collection: VeraCollectionRules.CollectionRaw?,
        val tmdbIds: Set<Int>,
        val rawParts: JSONArray? = null,
        val tmdbByImdb: Map<String, Int> = emptyMap(),
        val fromCatalog: Boolean = false,
        val evidence: VeraCatalogClient.FranchiseEvidence = VeraCatalogClient.FranchiseEvidence.UNAVAILABLE,
    )

    internal data class SeriesExpansionOutcome(
        val collection: VeraCollectionRules.CollectionRaw?,
        val excludedImdbIds: Set<String>,
        val excludedTmdbIds: Set<Int>,
        val tmdbByImdb: Map<String, Int>,
    )

    private val normalizedImageBase = imageBase.trimEnd('/')

    /** Detached scope for racing blocking TVDB HTTP lookups so a timed-out TVDB call never holds back TMDB collections. */
    private val raceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    internal val hasCatalog: Boolean get() = catalogPort != null

    internal val hasStaticCatalog: Boolean get() = catalogPort?.isStaticEnabled() == true

    internal fun hasTvdbConfigured(): Boolean = tvdbPort?.isConfigured() == true

    /** Resolves a franchise directly from precomputed catalog when no TMDB key is configured. */
    suspend fun resolveKeylessCatalog(
        type: String,
        imdbId: String,
        today: String,
        deadlineMs: Long,
        completeFlag: AtomicBoolean,
        kidsSafe: Boolean = false,
        maxAge: Int? = null,
        includeAdult: Boolean = false,
    ): CollectionResolveResult = catalogFranchiseCollection(
        type,
        imdbId,
        today,
        deadlineMs,
        completeFlag,
        kidsSafe = kidsSafe,
        maxAge = maxAge,
        includeAdult = includeAdult,
    )

    /**
     * Pre-fetches a default-audience static catalog franchise for [imdbId] before TMDB `/find` and details finish,
     * returning `(result, failed)` so the caller only folds failures into `completeFlag` if used.
     * Callers gate this on default audience + [hasStaticCatalog] (`CatalogStaticSpec.prestartStaticAllowed`).
     */
    internal suspend fun prefetchCatalogFranchise(
        type: String,
        imdbId: String,
        today: String,
        colDeadlineMs: Long,
        imgBase: String = normalizedImageBase,
    ): Pair<CollectionResolveResult, Boolean> {
        val localComplete = AtomicBoolean(true)
        val res = catalogFranchiseCollection(
            type = type,
            imdbId = imdbId,
            today = today,
            deadlineMs = colDeadlineMs,
            completeFlag = localComplete,
            imgBase = imgBase,
            kidsSafe = false,
            maxAge = null,
            includeAdult = false,
        )
        return res to !localComplete.get()
    }

    internal suspend fun resolveCollection(
        tmdbPort: FranchiseTmdbPort,
        type: String,
        tmdbId: Int,
        imdbId: String,
        details: JSONObject,
        collectionId: Int?,
        fallbackColName: String?,
        isAnime: Boolean,
        today: String,
        colDeadlineMs: Long,
        completeFlag: AtomicBoolean,
        tmdbResultRef: AtomicReference<CollectionResolveResult?>? = null,
        kidsSafe: Boolean = false,
        maxAge: Int? = null,
        includeAdult: Boolean = false,
        prestartedCatalog: Deferred<Pair<CollectionResolveResult, Boolean>>? = null,
        skipLiveAnilist: Boolean = false,
    ): CollectionResolveResult {
        val imgBase = tmdbPort.imageBase.trimEnd('/')
        val allowAdult = includeAdult && !kidsSafe && maxAge == null

        suspend fun resolveTmdbCol(cid: Int): CollectionResolveResult {
            val col = tmdbPort.softGet("collection/$cid") ?: return CollectionResolveResult(null, emptySet())
            val partsArr = col.optJSONArray("parts") ?: return CollectionResolveResult(null, emptySet())
            val parts = ArrayList<JSONObject>(partsArr.length())
            for (i in 0 until partsArr.length()) {
                val p = partsArr.optJSONObject(i) ?: continue
                if (p.optInt("id", 0) > 0 && (!p.optBoolean("adult", false) || allowAdult)) parts.add(p)
            }
            val sortedParts = parts.sortedWith(
                Comparator { a, b ->
                    val da = VeraCollectionRules.parseDateNum(a.optStr("release_date"))
                    val db = VeraCollectionRules.parseDateNum(b.optStr("release_date"))
                    when {
                        da != null && db != null -> if (da != db) da.compareTo(db) else a.optInt("id").compareTo(b.optInt("id"))
                        da != null -> -1
                        db != null -> 1
                        else -> a.optInt("id").compareTo(b.optInt("id"))
                    }
                },
            )
            val windowedParts = VeraCollectionRules.selectWindow(
                maxItems = VeraCollectionRules.COLLECTION_RAW_MAX_ITEMS,
                sorted = sortedParts,
                isCurrent = { it.optInt("id", 0) == tmdbId },
                isUpcoming = { p ->
                    val rd = VeraCollectionRules.normalizeReleaseDate(p.optStr("release_date"))
                    rd != null && rd.length == 10 && rd > today
                },
            )
            val imdbSem = Semaphore(TMDB_ID_LOOKUPS)
            val partImdbs = coroutineScope {
                windowedParts.map { p ->
                    async(Dispatchers.IO) {
                        val pid = p.optInt("id", 0)
                        if (pid == tmdbId && IMDB_ID_RE.matches(imdbId)) {
                            imdbId
                        } else {
                            imdbSem.withPermit {
                                currentCoroutineContext().ensureActive()
                                resolveImdb(tmdbPort, "movie", pid, completeFlag, colDeadlineMs)
                            }
                        }
                    }
                }.awaitAll()
            }
            val raw = ArrayList<VeraCollectionRules.CollectionEntryInput>(windowedParts.size)
            val tmdbByImdb = HashMap<String, Int>(windowedParts.size)
            for (i in windowedParts.indices) {
                val tt = partImdbs[i] ?: continue
                if (!IMDB_ID_RE.matches(tt)) continue
                val p = windowedParts[i]
                tmdbByImdb[tt] = p.optInt("id", 0)
                val posterPath = p.optStr("poster_path")
                raw.add(
                    VeraCollectionRules.CollectionEntryInput(
                        id = tt,
                        type = "movie",
                        name = p.optStr("title").ifEmpty { p.optStr("name") },
                        releaseDate = p.optNonBlank("release_date"),
                        poster = if (TMDB_PATH_RE.matches(posterPath)) "$imgBase/w342$posterPath" else null,
                    ),
                )
            }
            val colName = col.optNonBlank("name") ?: fallbackColName
            val built = VeraCollectionRules.buildCollection(
                name = colName,
                currentType = type,
                currentId = imdbId,
                todayIso = today,
                rawEntries = raw,
                maxItems = VeraCollectionRules.COLLECTION_RAW_MAX_ITEMS,
                requireCurrent = true,
            )
            val shownIds = HashSet<Int>()
            VeraCollectionRules.previewCollectionWindow(built).forEach { item ->
                tmdbByImdb[item.id]?.takeIf { it > 0 }?.let(shownIds::add)
            }
            return CollectionResolveResult(built, shownIds, partsArr, tmdbByImdb)
        }

        val curName = details.optStr("title").ifEmpty { details.optStr("name") }
        val curDate = details.optNonBlank("release_date") ?: details.optNonBlank("first_air_date")
        val curPoster = details.optStr("poster_path").takeIf { TMDB_PATH_RE.matches(it) }?.let { "$imgBase/w342$it" }
        val canAskTvdb = tvdbPort != null && tvdbPort.isConfigured() && IMDB_ID_RE.matches(imdbId)

        if (prestartedCatalog != null) {
            val (catRes, catFailed) = prestartedCatalog.await()
            if (catFailed) completeFlag.set(false)
            if (catRes.collection != null) return catRes
        } else if (catalogPort != null && IMDB_ID_RE.matches(imdbId)) {
            val catRes = catalogFranchiseCollection(
                type,
                imdbId,
                today,
                colDeadlineMs,
                completeFlag,
                imgBase,
                kidsSafe = kidsSafe,
                maxAge = maxAge,
                includeAdult = allowAdult,
            )
            if (catRes.collection != null) return catRes
        }

        suspend fun resolveTvdbCol(officialOnly: Boolean, tvdbCompleteFlag: AtomicBoolean): CollectionResolveResult =
            resolveTvdbCollectionFor(
                tmdbPort = tmdbPort,
                targetType = type,
                targetImdbId = imdbId,
                targetTmdbId = tmdbId,
                targetName = curName,
                targetDate = curDate,
                targetPoster = curPoster,
                today = today,
                isAnime = isAnime && !skipLiveAnilist,
                officialOnly = officialOnly,
                deadlineMs = colDeadlineMs,
                tvdbCompleteFlag = tvdbCompleteFlag,
            )

        if (collectionId != null) {
            if (!canAskTvdb) {
                val tmdbRes = resolveTmdbCol(collectionId)
                tmdbResultRef?.set(tmdbRes)
                return tmdbRes
            }
            val tvdbComplete = AtomicBoolean(true)
            val tvdbJob = raceScope.async { resolveTvdbCol(officialOnly = true, tvdbCompleteFlag = tvdbComplete) }
            val tmdbRes: CollectionResolveResult
            val tvdbRes: CollectionResolveResult?
            try {
                tmdbRes = resolveTmdbCol(collectionId).also { tmdbResultRef?.set(it) }
                val tvdbWaitMs = minOf(COLLECTION_DEADLINE_MS, (colDeadlineMs - System.currentTimeMillis() - 300L).coerceAtLeast(0L))
                tvdbRes = if (tvdbWaitMs >= 150L) {
                    withTimeoutOrNull(tvdbWaitMs) { tvdbJob.await() }
                } else null
            } finally {
                tvdbJob.cancel()
            }
            if (tvdbRes == null) {
                completeFlag.set(false)
                return tmdbRes
            }
            val merged = VeraCollectionRules.mergeMovieCollections(
                tmdbCol = tmdbRes.collection,
                tvdbOfficialCol = tvdbRes.collection,
                currentType = type,
                currentId = imdbId,
                todayIso = today,
                maxItems = VeraCollectionRules.COLLECTION_RAW_MAX_ITEMS,
            )
            if (!tvdbComplete.get() && (tvdbRes.collection == null || merged !== tmdbRes.collection)) {
                completeFlag.set(false)
            }
            val combinedMap = HashMap<String, Int>(tmdbRes.tmdbByImdb.size + tvdbRes.tmdbByImdb.size).apply {
                putAll(tvdbRes.tmdbByImdb)
                putAll(tmdbRes.tmdbByImdb)
            }
            val shownIds = HashSet<Int>()
            VeraCollectionRules.previewCollectionWindow(merged).forEach { item ->
                if (item.type == type) combinedMap[item.id]?.takeIf { it > 0 }?.let(shownIds::add)
            }
            return CollectionResolveResult(merged, shownIds, tmdbRes.rawParts, combinedMap)
        }
        val remForAni = colDeadlineMs - System.currentTimeMillis()
        val wantsLiveAni = !skipLiveAnilist && isAnime && IMDB_ID_RE.matches(imdbId)
        val canAskAni = wantsLiveAni && remForAni >= 500L
        if (canAskTvdb && canAskAni) {
            val tvdbComplete = AtomicBoolean(true)
            val aniComplete = AtomicBoolean(true)
            val aniJob = raceScope.async {
                try {
                    withTimeoutOrNull(remForAni) {
                        anilistCollection(tmdbPort, type, imdbId, curName, curDate, curPoster, today, aniComplete, allowAdult = allowAdult)
                    }
                } catch (ce: CancellationException) {
                    throw ce
                } catch (_: Throwable) {
                    aniComplete.set(false)
                    null
                }
            }
            try {
                val tvdbRes = resolveTvdbCol(officialOnly = false, tvdbCompleteFlag = tvdbComplete)
                if (!tvdbComplete.get()) completeFlag.set(false)
                if (tvdbRes.collection != null) {
                    return tvdbRes
                }
                val leftMs = (colDeadlineMs - System.currentTimeMillis()).coerceAtLeast(0L)
                val ani = if (aniJob.isCompleted) aniJob.await()
                else if (leftMs >= 100L) withTimeoutOrNull(leftMs) { aniJob.await() }
                else null
                if (ani == null) completeFlag.set(false)
                else {
                    if (!aniComplete.get()) completeFlag.set(false)
                    if (ani.collection != null) return ani
                }
            } finally {
                aniJob.cancel()
            }
            return CollectionResolveResult(null, emptySet())
        }
        if (canAskTvdb) {
            val tvdbRes = resolveTvdbCol(officialOnly = false, tvdbCompleteFlag = completeFlag)
            if (tvdbRes.collection != null) return tvdbRes
        }
        if (canAskAni) {
            val ani = withTimeoutOrNull(remForAni) {
                anilistCollection(tmdbPort, type, imdbId, curName, curDate, curPoster, today, completeFlag, allowAdult = allowAdult)
            }
            if (ani == null) completeFlag.set(false)
            else if (ani.collection != null) return ani
        } else if (wantsLiveAni) {
            // Budget was below the 500 ms floor to ask AniList: never cache this miss as complete.
            completeFlag.set(false)
        }
        return CollectionResolveResult(
            null,
            emptySet(),
            evidence = if (skipLiveAnilist && !canAskTvdb) VeraCatalogClient.FranchiseEvidence.STATIC_MISS else VeraCatalogClient.FranchiseEvidence.UNAVAILABLE,
        )
    }

    /**
     * Anchor-canonical series franchise resolution (1:1 with `vera/reco/more-like.js` & `CollectionSpec.lean`):
     * Pass 1 discovers same-creator same-stem siblings when no external list exists and adopts an earlier anchor's
     * catalog/TVDB franchise; Pass 2 scans one peer series's creators across franchise stems and merges sequels.
     */
    internal suspend fun expandSeriesFranchise(
        tmdbPort: FranchiseTmdbPort,
        tmdbId: Int,
        imdbId: String,
        details: JSONObject,
        genreSet: Set<Int>,
        makers: List<Int>,
        madeList: List<JSONObject?>,
        catNeighbors: List<VeraCatalogClient.CatalogNeighbor>,
        initialCollection: VeraCollectionRules.CollectionRaw?,
        initialExcludedTmdbIds: Set<Int>,
        initialExcludedImdbIds: Set<String>,
        initialTmdbByImdb: Map<String, Int>,
        today: String,
        moreDeadlineMs: Long,
        deadlineMs: Long,
        completeFlag: AtomicBoolean,
        kidsSafe: Boolean = false,
        maxAge: Int? = null,
        includeAdult: Boolean = false,
    ): SeriesExpansionOutcome {
        val allowAdult = includeAdult && !kidsSafe && maxAge == null
        data class ExtraSeriesCand(
            val tmdbId: Int,
            val name: String,
            val releaseDate: String?,
            val posterPath: String,
            val imdbId: String?,
        )
        data class ResolvedExtras(
            val entries: List<VeraCollectionRules.CollectionEntryInput>,
            val byImdb: Map<String, Int>,
        )

        val imgBase = tmdbPort.imageBase.trimEnd('/')
        var builtCollection = initialCollection
        val excludedTmdbIds = HashSet(initialExcludedTmdbIds)
        val excludedImdbIds = HashSet(initialExcludedImdbIds)
        val tmdbByImdb = HashMap(initialTmdbByImdb)

        val targetTitleForCol = details.optStr("title").ifEmpty { details.optStr("name") }
        val targetExactForCol = VeraMoreLikeEngine.normalizeMoreTitle(targetTitleForCol)
        val targetStemForCol = VeraMoreLikeEngine.franchiseStem(targetTitleForCol)

        val extraReserveMs = minOf(4_000L, (moreDeadlineMs * 35L) / 100L)
        val extraWaitTotalMs = minOf(
            3_500L,
            (moreDeadlineMs * 3L) / 10L,
            (deadlineMs - extraReserveMs - System.currentTimeMillis()).coerceAtLeast(0L),
        )
        val extraDeadlineMs = System.currentTimeMillis() + extraWaitTotalMs
        fun remExtraMs(): Long = (extraDeadlineMs - System.currentTimeMillis()).coerceAtLeast(0L)

        val exactTitles = HashSet<String>().apply {
            if (targetExactForCol.isNotEmpty()) add(targetExactForCol)
        }
        fun addCollectionExactTitles(col: VeraCollectionRules.CollectionRaw?) {
            col?.items?.forEach {
                val nt = VeraMoreLikeEngine.normalizeMoreTitle(it.name)
                if (nt.isNotEmpty()) exactTitles.add(nt)
            }
        }
        addCollectionExactTitles(builtCollection)

        fun jsonIntList(arr: JSONArray?): List<Int> {
            if (arr == null || arr.length() == 0) return emptyList()
            val out = ArrayList<Int>(arr.length())
            for (i in 0 until arr.length()) {
                val v = arr.optInt(i, 0)
                if (v > 0) out.add(v)
            }
            return out
        }

        fun collectExtras(creditsList: List<JSONObject?>, stems: List<String>): LinkedHashMap<Int, ExtraSeriesCand> {
            val extraByTmdb = LinkedHashMap<Int, ExtraSeriesCand>()
            if (stems.isEmpty()) return extraByTmdb
            fun considerExtra(candId: Int, name: String, date: String?, posterPath: String, adult: Boolean, knownImdb: String?) {
                if (candId <= 0 || candId == tmdbId || (adult && !allowAdult) || candId in excludedTmdbIds) return
                if (knownImdb != null && knownImdb in excludedImdbIds) return
                val cStem = VeraMoreLikeEngine.franchiseStem(name) ?: return
                if (stems.none { st -> VeraCollectionRules.stemMatches(cStem, st) }) return
                val prev = extraByTmdb[candId]
                if (prev == null || (prev.imdbId == null && knownImdb != null) || (prev.posterPath.isEmpty() && posterPath.isNotEmpty())) {
                    extraByTmdb[candId] = ExtraSeriesCand(
                        tmdbId = candId,
                        name = name.ifEmpty { prev?.name.orEmpty() },
                        releaseDate = date ?: prev?.releaseDate,
                        posterPath = posterPath.ifEmpty { prev?.posterPath.orEmpty() },
                        imdbId = knownImdb ?: prev?.imdbId,
                    )
                }
            }
            for (made in creditsList) {
                val crew = made?.optJSONArray("crew") ?: continue
                for (i in 0 until crew.length()) {
                    val c = crew.optJSONObject(i) ?: continue
                    val job = c.optStr("job")
                    val epCount = if (c.isNull("episode_count")) null else c.optDouble("episode_count", 0.0)
                    val cName = c.optStr("name").ifEmpty { c.optStr("title") }
                    val cExact = VeraMoreLikeEngine.normalizeMoreTitle(cName)
                    val sameExact = cExact.isNotEmpty() && cExact in exactTitles
                    val candGenres = jsonIntList(c.optJSONArray("genre_ids"))
                    if (!VeraCollectionRules.seriesCreditEligible(job, epCount, genreSet, candGenres, sameExact)) continue
                    considerExtra(
                        candId = c.optInt("id", 0),
                        name = cName,
                        date = c.optNonBlank("first_air_date") ?: c.optNonBlank("release_date"),
                        posterPath = c.optStr("poster_path"),
                        adult = c.optBoolean("adult", false),
                        knownImdb = null,
                    )
                }
            }
            for (nb in catNeighbors) {
                val hasCatMaker = nb.why.any { it.startsWith("Creator: ") || it.startsWith("Director: ") }
                if (!hasCatMaker) continue
                if (!VeraCollectionRules.seriesCreditEligible("Creator", null, genreSet, nb.genreIds, false)) continue
                considerExtra(
                    candId = nb.tmdbId,
                    name = nb.title,
                    date = nb.releaseDate.ifEmpty { null },
                    posterPath = nb.posterPath.orEmpty(),
                    adult = nb.isAdult,
                    knownImdb = nb.imdbId?.takeIf { IMDB_ID_RE.matches(it) },
                )
            }
            return extraByTmdb
        }

        suspend fun resolveExtraEntries(extraByTmdb: Map<Int, ExtraSeriesCand>): ResolvedExtras {
            if (extraByTmdb.isEmpty()) return ResolvedExtras(emptyList(), emptyMap())
            val extras = extraByTmdb.values.take(8)
            val sem = Semaphore(3)
            val resolvedImdbs = AtomicReferenceArray<String?>(extras.size)
            val extrasToResolve = ArrayList<Pair<Int, Int>>()
            for (i in extras.indices) {
                val known = extras[i].imdbId
                if (known != null) {
                    resolvedImdbs.set(i, known)
                } else {
                    extrasToResolve.add(i to extras[i].tmdbId)
                }
            }
            if (extrasToResolve.isNotEmpty()) {
                val waitMs = remExtraMs()
                if (waitMs == 0L) {
                    completeFlag.set(false)
                } else {
                    val allExtrasResolved = withTimeoutOrNull(waitMs) {
                        coroutineScope {
                            for ((idx, exTmdbId) in extrasToResolve) {
                                launch(Dispatchers.IO) {
                                    sem.withPermit {
                                        currentCoroutineContext().ensureActive()
                                        val tt = resolveImdb(tmdbPort, "tv", exTmdbId, completeFlag, extraDeadlineMs)
                                        resolvedImdbs.set(idx, tt)
                                    }
                                }
                            }
                        }
                        true
                    }
                    if (allExtrasResolved == null) completeFlag.set(false)
                }
            }
            val entries = ArrayList<VeraCollectionRules.CollectionEntryInput>()
            val byImdb = HashMap<String, Int>()
            for (i in extras.indices) {
                val tt = resolvedImdbs.get(i) ?: continue
                if (!IMDB_ID_RE.matches(tt) || tt in excludedImdbIds) continue
                val ex = extras[i]
                byImdb[tt] = ex.tmdbId
                entries.add(
                    VeraCollectionRules.CollectionEntryInput(
                        id = tt,
                        type = "series",
                        name = ex.name,
                        releaseDate = ex.releaseDate,
                        poster = if (TMDB_PATH_RE.matches(ex.posterPath)) "$imgBase/w342${ex.posterPath}" else null,
                    ),
                )
            }
            return ResolvedExtras(entries, byImdb)
        }

        val curPosterForCol = details.optStr("poster_path").takeIf { TMDB_PATH_RE.matches(it) }?.let { "$imgBase/w342$it" }
        val currentEntry = VeraCollectionRules.CollectionEntryInput(
            id = imdbId,
            type = "series",
            name = targetTitleForCol,
            releaseDate = details.optNonBlank("first_air_date") ?: details.optNonBlank("release_date"),
            poster = curPosterForCol,
        )

        var hasExternalCollection = builtCollection != null
        // Pass 1: discover same-creator same-stem siblings and adopt earlier anchor's catalog/TVDB franchise.
        if (builtCollection == null && targetStemForCol != null) {
            val initialCands = collectExtras(madeList, listOf(targetStemForCol))
            val resolved = resolveExtraEntries(initialCands)
            if (resolved.entries.isNotEmpty()) {
                tmdbByImdb.putAll(resolved.byImdb)
                val sortedAll = (listOf(currentEntry) + resolved.entries).sortedWith(
                    Comparator { a, b ->
                        val da = VeraCollectionRules.parseDateNum(a.releaseDate)
                        val db = VeraCollectionRules.parseDateNum(b.releaseDate)
                        when {
                            da != null && db != null -> if (da != db) da.compareTo(db) else a.id.compareTo(b.id)
                            da != null -> -1
                            db != null -> 1
                            else -> a.id.compareTo(b.id)
                        }
                    },
                )
                val earliest = sortedAll.firstOrNull()
                val fallbackBase = (earliest?.name?.ifEmpty { targetTitleForCol } ?: targetTitleForCol)
                    .substringBefore(':').trim().ifEmpty { targetTitleForCol }
                val fallbackName = "$fallbackBase Collection"
                var anchorCol: VeraCollectionRules.CollectionRaw? = null
                val canAskTvdbForAnchor = tvdbPort != null && tvdbPort.isConfigured()
                if (earliest != null && earliest.id != imdbId) {
                    if (catalogPort != null) {
                        val anchorCatWaitMs = remExtraMs()
                        if (anchorCatWaitMs >= 250L) {
                            val anchorCatFlag = AtomicBoolean(true)
                            val anchorCat = withTimeoutOrNull(anchorCatWaitMs) {
                                catalogFranchiseCollection(
                                    "series",
                                    earliest.id,
                                    today,
                                    extraDeadlineMs,
                                    anchorCatFlag,
                                    imgBase,
                                    kidsSafe = kidsSafe,
                                    maxAge = maxAge,
                                    includeAdult = allowAdult,
                                )
                            }
                            if (anchorCat == null || !anchorCatFlag.get()) completeFlag.set(false)
                            if (anchorCat?.collection != null) {
                                anchorCol = anchorCat.collection
                                hasExternalCollection = true
                                excludedTmdbIds.addAll(anchorCat.tmdbIds)
                                tmdbByImdb.putAll(anchorCat.tmdbByImdb)
                            }
                        } else {
                            completeFlag.set(false)
                        }
                    }
                    if (anchorCol == null && canAskTvdbForAnchor) {
                        val anchorWaitMs = remExtraMs()
                        if (anchorWaitMs >= 800L) {
                            val anchorTmdbId = resolved.byImdb[earliest.id] ?: 0
                            val anchorTvdbFlag = AtomicBoolean(true)
                            val anchorJob = raceScope.async {
                                resolveTvdbCollectionFor(
                                    tmdbPort = tmdbPort,
                                    targetType = "series",
                                    targetImdbId = earliest.id,
                                    targetTmdbId = anchorTmdbId,
                                    targetName = earliest.name,
                                    targetDate = earliest.releaseDate,
                                    targetPoster = earliest.poster,
                                    today = today,
                                    isAnime = false,
                                    officialOnly = false,
                                    deadlineMs = extraDeadlineMs,
                                    tvdbCompleteFlag = anchorTvdbFlag,
                                )
                            }
                            val anchorRes = try {
                                withTimeoutOrNull(anchorWaitMs) { anchorJob.await() }
                            } finally {
                                anchorJob.cancel()
                            }
                            if (anchorRes == null || !anchorTvdbFlag.get()) completeFlag.set(false)
                            if (anchorRes?.collection != null) {
                                anchorCol = anchorRes.collection
                                hasExternalCollection = true
                                excludedTmdbIds.addAll(anchorRes.tmdbIds)
                                tmdbByImdb.putAll(anchorRes.tmdbByImdb)
                            }
                        } else {
                            completeFlag.set(false)
                        }
                    }
                }
                val adopted = VeraCollectionRules.adoptAnchorTvdbCollection(
                    anchorCol = anchorCol,
                    anchorId = earliest?.id ?: imdbId,
                    fallbackName = fallbackName,
                    currentEntry = currentEntry,
                    extras = resolved.entries,
                    currentId = imdbId,
                    todayIso = today,
                    maxItems = VeraCollectionRules.COLLECTION_RAW_MAX_ITEMS,
                )
                if (adopted != null) {
                    builtCollection = adopted
                    addCollectionExactTitles(builtCollection)
                    for (item in VeraCollectionRules.previewCollectionWindow(adopted)) {
                        excludedImdbIds.add(item.id)
                        tmdbByImdb[item.id]?.let(excludedTmdbIds::add)
                    }
                }
            }
        }

        // Pass 2: scan current + peer creators across all franchise stems.
        val curCol = builtCollection
        if (curCol != null) {
            val anchor = VeraCollectionRules.pickAnchorSeries(curCol)
            val stemInputs = listOfNotNull(
                targetTitleForCol,
                VeraCollectionRules.stripCollectionSuffix(curCol.name),
                anchor?.name,
            )
            val franchiseStems = ArrayList<String>(3)
            for (s in stemInputs) {
                val st = VeraMoreLikeEngine.franchiseStem(s)
                if (st != null && st !in franchiseStems) franchiseStems.add(st)
            }
            val creatorCredits = ArrayList<JSONObject?>(madeList.size + 2).apply { addAll(madeList) }
            val seenMakerIds = makers.toHashSet()
            val newestOtherSeries = if (hasExternalCollection) curCol.items.lastOrNull { it.type == "series" && it.id != imdbId } else null
            val peerSeries = anchor?.takeIf { it.id != imdbId } ?: newestOtherSeries
            val peerTmdbId = peerSeries?.let { tmdbByImdb[it.id] }
            if (peerTmdbId != null && peerTmdbId > 0) {
                val peerDetWaitMs = remExtraMs()
                if (peerDetWaitMs >= 250L) {
                    val peerDet = withTimeoutOrNull(peerDetWaitMs) { tmdbPort.softGet("tv/$peerTmdbId") }
                    if (peerDet == null) completeFlag.set(false)
                    val peerMakerIds = ArrayList<Int>(2)
                    peerDet?.optJSONArray("created_by")?.let { arr ->
                        for (i in 0 until arr.length()) {
                            val cid = arr.optJSONObject(i)?.optInt("id", 0) ?: 0
                            if (cid > 0 && cid !in seenMakerIds && cid !in peerMakerIds) {
                                peerMakerIds.add(cid)
                                if (peerMakerIds.size >= 2) break
                            }
                        }
                    }
                    if (peerMakerIds.isNotEmpty()) {
                        val peerMadeWaitMs = remExtraMs()
                        if (peerMadeWaitMs > 0L) {
                            val peerMade = withTimeoutOrNull(peerMadeWaitMs) {
                                coroutineScope {
                                    peerMakerIds.map { mkId -> async { tmdbPort.softGet("person/$mkId/tv_credits") } }.awaitAll()
                                }
                            }
                            if (peerMade == null) {
                                completeFlag.set(false)
                            } else {
                                creatorCredits.addAll(peerMade)
                            }
                        } else {
                            completeFlag.set(false)
                        }
                    }
                } else {
                    completeFlag.set(false)
                }
            }
            if (franchiseStems.isNotEmpty()) {
                val extraCands = collectExtras(creatorCredits, franchiseStems)
                val resolved = resolveExtraEntries(extraCands)
                if (resolved.entries.isNotEmpty()) {
                    val baseEntries = curCol.items.map {
                        VeraCollectionRules.CollectionEntryInput(
                            id = it.id,
                            type = it.type,
                            name = it.name,
                            year = it.year,
                            releaseDate = it.releaseDate,
                            poster = it.poster,
                        )
                    }
                    val merged = VeraCollectionRules.buildCollection(
                        name = curCol.name,
                        currentType = "series",
                        currentId = imdbId,
                        todayIso = today,
                        rawEntries = baseEntries + resolved.entries,
                        maxItems = VeraCollectionRules.COLLECTION_RAW_MAX_ITEMS,
                        isExtraPinned = { "${it.type}:${it.id}" in curCol.extraPinnedKeys },
                    )
                    if (merged != null) {
                        builtCollection = merged
                        tmdbByImdb.putAll(resolved.byImdb)
                    }
                }
            }
        }

        // Recompute final preview-window exclusions cleanly so a shifted window never hides an item from both rows.
        excludedImdbIds.clear()
        excludedTmdbIds.clear()
        if (IMDB_ID_RE.matches(imdbId)) excludedImdbIds.add(imdbId)
        VeraCollectionRules.previewCollectionWindow(builtCollection).forEach { item ->
            excludedImdbIds.add(item.id)
            if (item.type == "series") tmdbByImdb[item.id]?.takeIf { it > 0 }?.let(excludedTmdbIds::add)
        }
        return SeriesExpansionOutcome(
            collection = builtCollection,
            excludedImdbIds = excludedImdbIds,
            excludedTmdbIds = excludedTmdbIds,
            tmdbByImdb = tmdbByImdb,
        )
    }

    private suspend fun resolveTvdbCollectionFor(
        tmdbPort: FranchiseTmdbPort,
        targetType: String,
        targetImdbId: String,
        targetTmdbId: Int,
        targetName: String,
        targetDate: String?,
        targetPoster: String?,
        today: String,
        isAnime: Boolean,
        officialOnly: Boolean,
        deadlineMs: Long,
        tvdbCompleteFlag: AtomicBoolean,
    ): CollectionResolveResult {
        val port = tvdbPort ?: return CollectionResolveResult(null, emptySet())
        val imgBase = tmdbPort.imageBase.trimEnd('/')
        val remForTvdb = (deadlineMs - System.currentTimeMillis()).coerceAtLeast(500L)
        val tvdbBudget = when {
            officialOnly -> minOf(COLLECTION_DEADLINE_MS, (remForTvdb - 350L).coerceAtLeast(500L))
            isAnime -> maxOf(1_200L, (remForTvdb * 6L) / 10L)
            else -> minOf(COLLECTION_DEADLINE_MS, remForTvdb)
        }
        val (tvdbCol, tvdbOk) = try {
            port.fetchCollection(targetType, targetImdbId, targetName, targetDate, targetPoster, today, tvdbBudget, officialOnly)
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Throwable) {
            null to false
        }
        if (!tvdbOk) tvdbCompleteFlag.set(false)
        if (tvdbCol == null) return CollectionResolveResult(null, emptySet())
        val tmdbIds = HashSet<Int>()
        val tmdbByImdb = HashMap<String, Int>()
        if (targetTmdbId > 0) tmdbByImdb[targetImdbId] = targetTmdbId
        val findSem = Semaphore(8)
        val enrichReserve = if (officialOnly) 350L else 100L
        val enrichBudget = minOf(COLLECTION_ENRICH_DEADLINE_MS, (deadlineMs - System.currentTimeMillis() - enrichReserve).coerceAtLeast(0L))
        val partialItems = AtomicReferenceArray<VeraCollectionRules.CollectionItemRaw>(tvdbCol.items.size)
        for (i in tvdbCol.items.indices) partialItems.set(i, tvdbCol.items[i])
        val enrichedAll = if (enrichBudget >= 250L) {
            withTimeoutOrNull(enrichBudget) {
                coroutineScope {
                    tvdbCol.items.indices.map { idx ->
                        val item = tvdbCol.items[idx]
                        async(Dispatchers.IO) {
                            if (item.type == targetType && item.id == targetImdbId) return@async
                            findSem.withPermit {
                                val (findJson, code) = tmdbPort.findByImdb(item.id)
                                if (code != 200 || findJson == null) {
                                    if (code != 404) tvdbCompleteFlag.set(false)
                                    return@withPermit
                                }
                                val hit = findJson.optJSONArray(if (item.type == "movie") "movie_results" else "tv_results").firstJsonObject()
                                    ?: return@withPermit
                                val hid = hit.optInt("id", 0)
                                if (item.type == targetType && hid > 0) {
                                    synchronized(tmdbIds) {
                                        tmdbIds.add(hid)
                                        tmdbByImdb[item.id] = hid
                                    }
                                }
                                val tName = hit.optStr("title").ifEmpty { hit.optStr("name") }.trim()
                                val tPoster = hit.optStr("poster_path").takeIf { TMDB_PATH_RE.matches(it) }?.let { "$imgBase/w342$it" }
                                val tDate = hit.optNonBlank("release_date") ?: hit.optNonBlank("first_air_date")
                                val bestDate = VeraCollectionRules.preferMorePreciseDate(tDate, item.releaseDate)
                                val bestUpcoming = bestDate != null && bestDate.length == 10 && bestDate > today
                                partialItems.set(
                                    idx,
                                    item.copy(
                                        name = if (tName.isNotEmpty()) tName else item.name,
                                        year = bestDate?.take(4) ?: item.year,
                                        releaseDate = bestDate,
                                        poster = tPoster ?: item.poster,
                                        upcoming = bestUpcoming,
                                    ),
                                )
                            }
                        }
                    }.awaitAll()
                }
                true
            }
        } else null
        if (enrichedAll == null && tvdbCol.items.any { !(it.type == targetType && it.id == targetImdbId) }) {
            tvdbCompleteFlag.set(false)
        }
        val mergedItems = List(partialItems.length()) { partialItems.get(it) }
        val snapMap = synchronized(tmdbIds) { tmdbByImdb.toMap() }
        val reordered = VeraCollectionRules.buildCollection(
            name = tvdbCol.name,
            currentType = targetType,
            currentId = targetImdbId,
            todayIso = today,
            rawEntries = mergedItems.map {
                VeraCollectionRules.CollectionEntryInput(
                    id = it.id,
                    type = it.type,
                    name = it.name,
                    year = it.year,
                    releaseDate = it.releaseDate,
                    poster = it.poster,
                )
            },
            maxItems = VeraCollectionRules.COLLECTION_RAW_MAX_ITEMS,
            requireCurrent = true,
        ) ?: VeraCollectionRules.CollectionRaw(tvdbCol.name, mergedItems)
        val shownIds = HashSet<Int>()
        VeraCollectionRules.previewCollectionWindow(reordered).forEach { item ->
            if (item.type == targetType) snapMap[item.id]?.takeIf { it > 0 }?.let(shownIds::add)
        }
        return CollectionResolveResult(reordered, shownIds, tmdbByImdb = snapMap)
    }

    private suspend fun catalogFranchiseCollection(
        type: String,
        imdbId: String,
        today: String,
        deadlineMs: Long,
        completeFlag: AtomicBoolean,
        imgBase: String = normalizedImageBase,
        kidsSafe: Boolean = false,
        maxAge: Int? = null,
        includeAdult: Boolean = false,
    ): CollectionResolveResult {
        val catPort = catalogPort ?: return CollectionResolveResult(null, emptySet())
        if (!IMDB_ID_RE.matches(imdbId)) return CollectionResolveResult(null, emptySet())
        val catWaitMs = minOf(2_000L, (deadlineMs - System.currentTimeMillis()).coerceAtLeast(0L))
        if (catWaitMs < 250L) {
            completeFlag.set(false)
            return CollectionResolveResult(null, emptySet())
        }
        val fr = catPort.fetchFranchise(
            imdbId,
            timeoutMs = catWaitMs,
            kidsSafe = kidsSafe,
            maxAge = maxAge,
            includeAdult = includeAdult && !kidsSafe && maxAge == null,
        )
        if (fr.failed) {
            completeFlag.set(false)
            return CollectionResolveResult(null, emptySet(), evidence = VeraCatalogClient.FranchiseEvidence.UNAVAILABLE)
        }
        if (fr.name.isNullOrEmpty() || fr.items.size < 2) {
            val ev = if (fr.name != null || fr.items.isNotEmpty()) {
                VeraCatalogClient.FranchiseEvidence.UNBUILDABLE
            } else {
                fr.evidence
            }
            return CollectionResolveResult(null, emptySet(), evidence = ev)
        }
        val tmdbByImdb = HashMap<String, Int>(fr.items.size)
        val tmdbColByKey = HashMap<String, String>()
        var curTmdbCol: String? = null
        val entries = ArrayList<VeraCollectionRules.CollectionEntryInput>(fr.items.size)
        for (it in fr.items) {
            if (it.type == type && it.tmdbId > 0) tmdbByImdb[it.id] = it.tmdbId
            if (!it.tmdbCol.isNullOrEmpty()) {
                tmdbColByKey["${it.type}:${it.id}"] = it.tmdbCol
                if (it.type == type && it.id == imdbId) curTmdbCol = it.tmdbCol
            }
            val poster = it.posterPath?.takeIf { p -> TMDB_PATH_RE.matches(p) }?.let { p -> "$imgBase/w342$p" }
                ?: safeHttpsUrl(it.posterUrl)
            entries.add(
                VeraCollectionRules.CollectionEntryInput(
                    id = it.id,
                    type = it.type,
                    name = it.name,
                    year = it.year,
                    releaseDate = it.releaseDate,
                    poster = poster,
                ),
            )
        }
        val built = VeraCollectionRules.buildCollection(
            name = fr.name,
            currentType = type,
            currentId = imdbId,
            todayIso = today,
            rawEntries = entries,
            maxItems = VeraCollectionRules.COLLECTION_RAW_MAX_ITEMS,
            isExtraPinned = { x -> curTmdbCol != null && tmdbColByKey["${x.type}:${x.id}"] == curTmdbCol },
            requireCurrent = true,
        ) ?: return CollectionResolveResult(null, emptySet(), evidence = VeraCatalogClient.FranchiseEvidence.UNBUILDABLE)
        val shownIds = HashSet<Int>()
        VeraCollectionRules.previewCollectionWindow(built).forEach { item ->
            if (item.type == type) tmdbByImdb[item.id]?.takeIf { it > 0 }?.let(shownIds::add)
        }
        return CollectionResolveResult(
            collection = built,
            tmdbIds = shownIds,
            tmdbByImdb = tmdbByImdb,
            fromCatalog = true,
            evidence = VeraCatalogClient.FranchiseEvidence.BUILT,
        )
    }

    private suspend fun anilistCollection(
        tmdbPort: FranchiseTmdbPort,
        type: String,
        imdbId: String,
        curName: String,
        curDate: String?,
        curPoster: String?,
        today: String,
        completeFlag: AtomicBoolean,
        allowAdult: Boolean = false,
    ): CollectionResolveResult {
        val cleanTitle = curName.trim()
        if (cleanTitle.isEmpty()) return CollectionResolveResult(null, emptySet())
        val imgBase = tmdbPort.imageBase.trimEnd('/')
        val curYear = curDate?.take(4)?.toIntOrNull() ?: 0
        val (parsed, ok) = anilistPort.queryRelations(cleanTitle, timeoutMs = 2800)
        if (!ok) {
            completeFlag.set(false)
            return CollectionResolveResult(null, emptySet())
        }
        val media = parsed?.optJSONObject("data")?.optJSONObject("Media") ?: return CollectionResolveResult(null, emptySet())
        val mYear = media.optJSONObject("startDate")?.optInt("year", 0) ?: 0
        if (curYear > 0 && mYear > 0 && kotlin.math.abs(curYear - mYear) > 2) return CollectionResolveResult(null, emptySet())
        val edgesArr = media.optJSONObject("relations")?.optJSONArray("edges") ?: return CollectionResolveResult(null, emptySet())
        val edges = ArrayList<JSONObject>(12)
        for (i in 0 until edgesArr.length()) {
            val e = edgesArr.optJSONObject(i) ?: continue
            val relType = e.optStr("relationType")
            val node = e.optJSONObject("node") ?: continue
            if (relType in ANILIST_REL_TYPES && (!node.optBoolean("isAdult", false) || allowAdult) && node.optStr("format") in ANILIST_FORMATS) {
                edges.add(node)
                if (edges.size >= 12) break
            }
        }
        if (edges.isEmpty()) return CollectionResolveResult(null, emptySet())
        fun fmtDate(sd: JSONObject?): String? {
            if (sd == null) return null
            val y = sd.optInt("year", 0).takeIf { it > 0 } ?: return null
            val mo = sd.optInt("month", 0)
            val da = sd.optInt("day", 0)
            return if (mo in 1..12 && da in 1..31) String.format(Locale.US, "%04d-%02d-%02d", y, mo, da) else y.toString()
        }
        val entries = ArrayList<VeraCollectionRules.CollectionEntryInput>(edges.size + 1)
        entries.add(
            VeraCollectionRules.CollectionEntryInput(
                id = imdbId,
                type = type,
                name = cleanTitle,
                releaseDate = curDate ?: fmtDate(media.optJSONObject("startDate")),
                poster = curPoster ?: safeHttpsUrl(media.optJSONObject("coverImage")?.optStr("large")),
            ),
        )
        val tmdbByKey = ConcurrentHashMap<String, Int>()
        val sem = Semaphore(3)
        val resolved = coroutineScope {
            edges.map { n ->
                async(Dispatchers.IO) {
                    sem.withPermit {
                        currentCoroutineContext().ensureActive()
                        val tObj = n.optJSONObject("title")
                        val nEng = tObj?.optNonBlank("english")
                        val nRom = tObj?.optNonBlank("romaji")
                        val nName = nEng ?: nRom ?: return@withPermit null
                        val nType = if (n.optStr("format") == "MOVIE") "movie" else "series"
                        val nMedia = if (nType == "movie") "movie" else "tv"
                        val nYear = n.optJSONObject("startDate")?.optInt("year", 0) ?: 0
                        val (srJson, srOk) = tmdbPort.searchMedia(nMedia, nName)
                        if (!srOk || srJson == null) {
                            completeFlag.set(false)
                            return@withPermit null
                        }
                        val results = srJson.optJSONArray("results") ?: return@withPermit null
                        val wantNorm = normColTitle(nName)
                        val wantRom = nRom?.let(::normColTitle).orEmpty()
                        if (wantNorm.length < 2 && wantRom.length < 2) return@withPermit null
                        var pick: JSONObject? = null
                        for (j in 0 until results.length()) {
                            val cand = results.optJSONObject(j) ?: continue
                            if (cand.optInt("id", 0) <= 0 || (cand.optBoolean("adult", false) && !allowAdult)) continue
                            val cNorm = normColTitle(cand.optStr("title").ifEmpty { cand.optStr("name") })
                            val cOrig = normColTitle(cand.optStr("original_title").ifEmpty { cand.optStr("original_name") })
                            val cYear = cand.optStr("release_date").ifEmpty { cand.optStr("first_air_date") }.take(4).toIntOrNull() ?: 0
                            val exact = (wantNorm.length >= 2 && cNorm == wantNorm) ||
                                (wantRom.length >= 2 && (cNorm == wantRom || cOrig == wantRom))
                            val okMatch = if (exact) {
                                nYear == 0 || cYear == 0 || kotlin.math.abs(nYear - cYear) <= 1
                            } else {
                                wantNorm.length >= 2 && cNorm.length >= 2 && nYear > 0 && cYear > 0 && kotlin.math.abs(nYear - cYear) <= 1 &&
                                    (cNorm.contains(wantNorm) || wantNorm.contains(cNorm))
                            }
                            if (okMatch) {
                                pick = cand
                                break
                            }
                        }
                        val chosen = pick ?: return@withPermit null
                        val chosenId = chosen.optInt("id", 0)
                        val tt = resolveImdb(tmdbPort, nMedia, chosenId, completeFlag) ?: return@withPermit null
                        if (nType == type && chosenId > 0) tmdbByKey["$nType:$tt"] = chosenId
                        val posterPath = chosen.optStr("poster_path")
                        val poster = if (TMDB_PATH_RE.matches(posterPath)) "$imgBase/w342$posterPath"
                        else safeHttpsUrl(n.optJSONObject("coverImage")?.optStr("large"))
                        VeraCollectionRules.CollectionEntryInput(
                            id = tt,
                            type = nType,
                            name = chosen.optStr("title").ifEmpty { chosen.optStr("name").ifEmpty { nName } },
                            releaseDate = chosen.optNonBlank("release_date") ?: chosen.optNonBlank("first_air_date") ?: fmtDate(n.optJSONObject("startDate")),
                            poster = poster,
                        )
                    }
                }
            }.awaitAll().filterNotNull()
        }
        entries.addAll(resolved)
        val mTitle = media.optJSONObject("title")?.let { it.optNonBlank("english") ?: it.optNonBlank("romaji") } ?: cleanTitle
        val baseTitle = mTitle.substringBefore(":").trim().ifEmpty { cleanTitle }
        val built = VeraCollectionRules.buildCollection(
            name = "$baseTitle Collection",
            currentType = type,
            currentId = imdbId,
            todayIso = today,
            rawEntries = entries,
            maxItems = VeraCollectionRules.COLLECTION_RAW_MAX_ITEMS,
            requireCurrent = true,
        )
        val tmdbIds = HashSet<Int>()
        val tmdbByImdb = HashMap<String, Int>()
        VeraCollectionRules.previewCollectionWindow(built).forEach { item ->
            tmdbByKey["${item.type}:${item.id}"]?.let { tid ->
                tmdbIds.add(tid)
                if (item.type == type) tmdbByImdb[item.id] = tid
            }
        }
        return CollectionResolveResult(built, tmdbIds, tmdbByImdb = tmdbByImdb)
    }

    private suspend fun resolveImdb(
        tmdbPort: FranchiseTmdbPort,
        media: String,
        tmdbId: Int,
        completeFlag: AtomicBoolean,
        imdbDeadlineMs: Long = Long.MAX_VALUE,
    ): String? {
        val (tt, ok) = tmdbPort.resolveImdbId(media, tmdbId, imdbDeadlineMs)
        if (!ok) {
            completeFlag.set(false)
            return null
        }
        return tt
    }

    companion object {
        internal const val COLLECTION_DEADLINE_MS = 5_500L
        internal const val COLLECTION_ENRICH_DEADLINE_MS = 1_500L

        private val ANILIST_REL_TYPES = setOf("PREQUEL", "SEQUEL", "SIDE_STORY", "SPIN_OFF", "PARENT", "ALTERNATIVE", "SUMMARY")
        private val ANILIST_FORMATS = setOf("TV", "TV_SHORT", "MOVIE", "OVA", "ONA")
        private val NON_ALNUM_COL_RE = Regex("[^a-z0-9]+")

        private fun normColTitle(s: String): String = NON_ALNUM_COL_RE.replace(s.lowercase(Locale.US), " ").trim()
    }
}
