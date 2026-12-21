package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.BuildConfig
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import kotlin.math.roundToInt

/**
 * Native Tier-1 client for Vera's pre-pooled multi-DB catalog Worker (`vera-catalog` / `vera-catalog-beta`).
 * Mirrors `vera/reco/catalog.js` for:
 * 1. Layer 2 cross-DB neighbors (`GET /v1/neighbors/:media::tmdbId?media=...`) used by native phone More Like This.
 * 2. Single-request title intelligence prefill (`GET /v1/title/:id`) used by About & Reviews to skip sequential
 *    IMDb -> TMDB/TVDB ID lookups and provide instant calibrated fallback metadata without overriding rich photos/logos.
 */
class VeraCatalogClient(
    private val diskCache: VeraDiskCache?,
    baseUrl: String = if (BuildConfig.IS_BETA) BETA_BASE_URL else PROD_BASE_URL,
    origin: String = if (BuildConfig.IS_BETA) BETA_ORIGIN else PROD_ORIGIN,
    private val clientOverride: OkHttpClient? = null,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    data class CatalogNeighbor(
        val tmdbId: Int,
        val media: String,
        val imdbId: String?,
        val title: String,
        val releaseDate: String,
        val posterPath: String?,
        val genreIds: List<Int>,
        val voteAverage: Double,
        val voteCount: Int,
        val sim: Int,
        val rel: String? = null,
        val why: List<String> = emptyList(),
        val isAdult: Boolean = false,
    ) {
        /** Converts to the TMDB-shaped JSONObject expected by `VeraMoreLikeEngine` (1:1 with JS `neighborRow`). */
        fun toTmdbRow(): JSONObject {
            val obj = JSONObject()
                .put("id", tmdbId)
                .put("adult", isAdult)
                .put("vote_average", voteAverage)
                .put("vote_count", voteCount)
                .put("genre_ids", JSONArray(genreIds))
            if (!posterPath.isNullOrEmpty()) obj.put("poster_path", posterPath)
            if (media == "movie") {
                obj.put("title", title)
                obj.put("release_date", releaseDate)
            } else {
                obj.put("name", title)
                obj.put("first_air_date", releaseDate)
            }
            return obj
        }
    }

    data class NeighborResult(
        val items: List<CatalogNeighbor>,
        val failed: Boolean,
    )

    data class TitleIntelResult(
        val title: JSONObject?,
        val failed: Boolean,
    )

    data class FranchiseItem(
        val id: String,
        val type: String,
        val tmdbId: Int,
        val name: String,
        val year: String?,
        val releaseDate: String?,
        val posterPath: String?,
        val posterUrl: String?,
        val tmdbCol: String? = null,
        val isAdult: Boolean = false,
    )

    data class FranchiseResult(
        val collectionId: String?,
        val name: String?,
        val items: List<FranchiseItem>,
        val failed: Boolean,
    )

    private val normalizedBase = baseUrl.trim().trimEnd('/')
    private val normalizedOrigin = origin.trim()
    private val titleCache = CoalescedCache<String, JSONObject>(
        maxSize = TITLE_RAM_MAX_ENTRIES,
        defaultTtlMs = TITLE_RAM_TTL_MS,
        mode = CoalescingMode.DETACHED_SHARED,
        clock = clock,
    )

    @Volatile
    private var cooldownUntilMs: Long = 0L

    fun enabled(nowMs: Long = clock()): Boolean = normalizedBase.isNotEmpty() && nowMs >= cooldownUntilMs

    fun resetCooldown() {
        cooldownUntilMs = 0L
    }

    /** Clears in-memory title cache, cancels pending coalesced requests, and resets cooldown. */
    fun clearMemory() {
        cooldownUntilMs = 0L
        titleCache.clear(cancelInFlight = true)
    }

    /** Non-blocking RAM lookup for a title's cached `/v1/title/:id` payload (returns null on miss/expiry). */
    fun cachedTitleIntel(id: String, episodes: Boolean = false): JSONObject? {
        val clean = normalizeTitleId(id) ?: return null
        val memKey = if (episodes) "$clean:ep" else clean
        return titleCache.get(memKey)
    }

    /** Non-blocking RAM lookup for a cached TMDB ID verified against the requested catalog `media` ("movie" | "tv"). */
    fun cachedTmdbId(id: String, media: String): Int? =
        cachedTitleIntel(id)
            ?.takeIf { it.optStr("media") == media }
            ?.optInt("tmdbId", 0)
            ?.takeIf { it > 0 }

    /** Fetches single-request Layer 2 title intelligence (`GET /v1/title/:id`), returning only the `title` object. */
    suspend fun fetchTitleIntel(
        id: String,
        episodes: Boolean = false,
        timeoutMs: Long = TITLE_TIMEOUT_MS,
    ): JSONObject? = fetchTitleIntelStatus(id, episodes, timeoutMs).title

    /**
     * Fetches single-request Layer 2 title intelligence (`GET /v1/title/:id`) with RAM + 6-hour disk cache
     * and in-flight coalescing. Distinguishes a genuine 404 (`failed = false`) from transient network,
     * timeout, cooldown, or 5xx failures (`failed = true`) so callers avoid long-caching incomplete prefills.
     */
    suspend fun fetchTitleIntelStatus(
        id: String,
        episodes: Boolean = false,
        timeoutMs: Long = TITLE_TIMEOUT_MS,
    ): TitleIntelResult {
        val clean = normalizeTitleId(id) ?: return TitleIntelResult(null, failed = false)
        if (normalizedBase.isEmpty()) return TitleIntelResult(null, failed = false)
        val memKey = if (episodes) "$clean:ep" else clean
        cachedTitleIntel(clean, episodes)?.let { return TitleIntelResult(it, failed = false) }

        val diskKey = "$TITLE_DISK_PREFIX$memKey"
        withContext(Dispatchers.IO) { diskCache?.getJsonObject(diskKey) }?.let { saved ->
            titleCache.put(memKey, saved)
            return TitleIntelResult(saved, failed = false)
        }
        if (!enabled()) return TitleIntelResult(null, failed = true)

        return try {
            titleCache.getOrFetchMapped(
                key = memKey,
                fromCached = { TitleIntelResult(it, failed = false) },
                extractCacheValue = { it.title },
                onFlightCancelled = { TitleIntelResult(null, failed = true) },
            ) { startGen ->
                val query = if (episodes) "?episodes=1" else ""
                val url = "$normalizedBase/v1/title/$clean$query"
                val res = fetchTitleBlocking(url, timeoutMs)
                if (res.title != null && titleCache.generation() == startGen) {
                    diskCache?.put(diskKey, res.title, TITLE_DISK_TTL_MS)
                }
                res
            }
        } catch (ce: CancellationException) {
            currentCoroutineContext().ensureActive()
            TitleIntelResult(null, failed = true)
        } catch (_: Throwable) {
            TitleIntelResult(null, failed = true)
        }
    }

    /**
     * Fetches precomputed canonical D1/R2 franchise roster (`GET /v1/franchise/:idOrCid`) by either
     * collectionId or title IMDb/catalog ID. Reports transient/cooldown failures via `failed = true`
     * (never on 404 misses or unconfigured endpoint).
     */
    suspend fun fetchFranchise(
        collectionOrTitleId: String,
        timeoutMs: Long = FRANCHISE_TIMEOUT_MS,
        kidsSafe: Boolean = false,
        maxAge: Int? = null,
        includeAdult: Boolean = false,
    ): FranchiseResult {
        if (normalizedBase.isEmpty()) return FranchiseResult(null, null, emptyList(), failed = false)
        val clean = collectionOrTitleId.trim()
        if (clean.isEmpty() || clean.length > 64) return FranchiseResult(null, null, emptyList(), failed = false)
        if (!enabled()) return FranchiseResult(null, null, emptyList(), failed = true)

        val encoded = java.net.URLEncoder.encode(clean, "UTF-8").replace("+", "%20")
        val (audienceParam, noCache) = audienceQuery(kidsSafe = kidsSafe, maxAge = maxAge, includeAdult = includeAdult)
        val url = if (audienceParam.isEmpty()) "$normalizedBase/v1/franchise/$encoded"
        else "$normalizedBase/v1/franchise/$encoded?$audienceParam"
        val cachePolicy = if (noCache) VeraHttp.VeraCachePolicy(maxAgeSeconds = 0, staleOnErrorSeconds = 0)
        else VeraHttp.VeraCachePolicy(maxAgeSeconds = 1800, staleOnErrorSeconds = 0)
        return withContext(Dispatchers.IO) {
            var failureCause: String? = null
            val resp = try {
                VeraHttp.getCached(
                    url = url,
                    policy = cachePolicy,
                    headers = requestHeaders(),
                    forceNetwork = noCache,
                    timeoutMs = timeoutMs.toInt().coerceAtLeast(250),
                    clientOverride = clientOverride,
                    onFailureCause = { failureCause = it },
                )
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: IOException) {
                if (!isTimeoutException(e)) cooldownUntilMs = clock() + COOLDOWN_MS
                return@withContext FranchiseResult(null, null, emptyList(), failed = true)
            }
            if (resp == null) {
                if (failureCause != "timed out") cooldownUntilMs = clock() + COOLDOWN_MS
                return@withContext FranchiseResult(null, null, emptyList(), failed = true)
            }
            when {
                resp.code == 404 -> FranchiseResult(null, null, emptyList(), failed = false)
                resp.code == 429 || resp.code >= 500 -> {
                    cooldownUntilMs = clock() + COOLDOWN_MS
                    FranchiseResult(null, null, emptyList(), failed = true)
                }
                resp.code !in 200..299 -> FranchiseResult(null, null, emptyList(), failed = true)
                else -> {
                    val body = parseJsonObjectOrNull(resp.body)
                        ?: return@withContext FranchiseResult(null, null, emptyList(), failed = true)
                    val cid = body.optNonBlank("collectionId")
                    val name = body.optNonBlank("name")
                    val arr = body.optJSONArray("items")
                    val out = ArrayList<FranchiseItem>(arr?.length() ?: 0)
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val obj = arr.optJSONObject(i) ?: continue
                            val imdb = obj.optNonBlank("imdbId") ?: obj.optNonBlank("id") ?: continue
                            if (!IMDB_ID_RE.matches(imdb)) continue
                            val itType = if (obj.optStr("type") == "movie" || obj.optStr("media") == "movie") "movie" else "series"
                            val yearRaw = if (obj.isNull("year")) null else obj.optInt("year", 0).takeIf { it > 0 }?.toString()
                            out.add(
                                FranchiseItem(
                                    id = imdb,
                                    type = itType,
                                    tmdbId = obj.optInt("tmdbId", 0),
                                    name = obj.optStr("title").ifEmpty { obj.optStr("name") },
                                    year = yearRaw,
                                    releaseDate = obj.optNonBlank("releaseDate"),
                                    posterPath = obj.optNonBlank("posterPath"),
                                    posterUrl = obj.optNonBlank("posterUrl"),
                                    tmdbCol = obj.optNonBlank("tmdbCol"),
                                    isAdult = obj.optBoolean("isAdult", false),
                                ),
                            )
                        }
                    }
                    FranchiseResult(cid, name, out, failed = false)
                }
            }
        }
    }

    /**
     * Fetches Layer 2 precomputed cross-DB neighbors (`GET /v1/neighbors/:media::tmdbId?media=...`)
     * hydrated live from D1 by the Worker. Sets `failed = true` on transient network/5xx/429/timeout
     * errors or active cooldown so callers like `VeraTmdbClient.moreLike` do not permanently cache an
     * incomplete neighbor set. Client-side timeouts never trip the 60 s global cooldown.
     */
    suspend fun fetchNeighbors(
        media: String,
        tmdbId: Int,
        limit: Int = 18,
        timeoutMs: Long = NEIGHBORS_TIMEOUT_MS,
        kidsSafe: Boolean = false,
        maxAge: Int? = null,
        includeAdult: Boolean = false,
    ): NeighborResult {
        if (normalizedBase.isEmpty()) return NeighborResult(emptyList(), failed = false)
        val m = if (media == "tv" || media == "series") "tv" else "movie"
        if (tmdbId <= 0) return NeighborResult(emptyList(), failed = false)
        if (!enabled()) return NeighborResult(emptyList(), failed = true)

        val lim = limit.coerceIn(1, 24)
        val (audienceParam, noCache) = audienceQuery(kidsSafe = kidsSafe, maxAge = maxAge, includeAdult = includeAdult)
        val url = if (audienceParam.isEmpty()) "$normalizedBase/v1/neighbors/$m:$tmdbId?limit=$lim&media=$m"
        else "$normalizedBase/v1/neighbors/$m:$tmdbId?limit=$lim&media=$m&$audienceParam"
        val cachePolicy = if (noCache) VeraHttp.VeraCachePolicy(maxAgeSeconds = 0, staleOnErrorSeconds = 0)
        else VeraHttp.VeraCachePolicy(maxAgeSeconds = 1800, staleOnErrorSeconds = 0)
        return withContext(Dispatchers.IO) {
            var failureCause: String? = null
            val resp = try {
                VeraHttp.getCached(
                    url = url,
                    policy = cachePolicy,
                    headers = requestHeaders(),
                    forceNetwork = noCache,
                    timeoutMs = timeoutMs.toInt(),
                    clientOverride = clientOverride,
                    onFailureCause = { failureCause = it },
                )
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: IOException) {
                if (!isTimeoutException(e)) cooldownUntilMs = clock() + COOLDOWN_MS
                return@withContext NeighborResult(emptyList(), failed = true)
            }
            if (resp == null) {
                if (failureCause != "timed out") cooldownUntilMs = clock() + COOLDOWN_MS
                return@withContext NeighborResult(emptyList(), failed = true)
            }
            when {
                resp.code == 404 -> NeighborResult(emptyList(), failed = false)
                resp.code == 429 || resp.code >= 500 -> {
                    cooldownUntilMs = clock() + COOLDOWN_MS
                    NeighborResult(emptyList(), failed = true)
                }
                resp.code !in 200..299 -> NeighborResult(emptyList(), failed = true)
                else -> {
                    val body = parseJsonObjectOrNull(resp.body)
                        ?: return@withContext NeighborResult(emptyList(), failed = true)
                    val arr = body.optJSONArray("neighbors")
                    val out = ArrayList<CatalogNeighbor>(arr?.length() ?: 0)
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val row = parseNeighborRow(arr.optJSONObject(i)) ?: continue
                            if (row.media == m) out.add(row)
                        }
                    }
                    NeighborResult(out, failed = false)
                }
            }
        }
    }

    /**
     * Titles in the catalog's index near [query] (`GET /v1/vibe?q=`: Layer 3 vectors, else Layer 1 FTS5), for typed
     * Search's "Close to" rows when nothing matched (main quest phase 2, frame 4b). Raw catalog rows (`title`,
     * `origTitle`, `year`, `type`, `id`, `posterPath`); the caller keeps only the ones spelled close ([SearchCloseTo]).
     * Empty on any failure: the section just hides.
     */
    suspend fun fetchNear(query: String, kidsSafe: Boolean, maxAge: Int? = null, limit: Int = 24): List<JSONObject> {
        val clean = query.trim()
        if (normalizedBase.isEmpty() || clean.length < 2 || !enabled()) return emptyList()
        val (audienceParam, noCache) = audienceQuery(kidsSafe = kidsSafe, maxAge = maxAge, includeAdult = false)
        val encoded = java.net.URLEncoder.encode(clean, "UTF-8").replace("+", "%20")
        val url = "$normalizedBase/v1/vibe?q=$encoded&limit=${limit.coerceIn(1, 50)}" + (if (audienceParam.isEmpty()) "" else "&$audienceParam")
        return withContext(Dispatchers.IO) {
            val resp = try {
                VeraHttp.getCached(
                    url = url,
                    policy = if (noCache) VeraHttp.VeraCachePolicy(maxAgeSeconds = 0, staleOnErrorSeconds = 0)
                        else VeraHttp.VeraCachePolicy(maxAgeSeconds = 1800, staleOnErrorSeconds = 0),
                    headers = requestHeaders(),
                    forceNetwork = noCache,
                    timeoutMs = NEIGHBORS_TIMEOUT_MS.toInt(),
                    clientOverride = clientOverride,
                )
            } catch (ce: CancellationException) {
                throw ce
            } catch (_: IOException) {
                return@withContext emptyList()
            }
            if (resp == null || resp.code !in 200..299) return@withContext emptyList()
            val items = parseJsonObjectOrNull(resp.body)?.optJSONArray("items") ?: return@withContext emptyList()
            (0 until items.length()).mapNotNull { items.optJSONObject(it) }
        }
    }

    private fun fetchTitleBlocking(url: String, timeoutMs: Long): TitleIntelResult {
        var failureCause: String? = null
        val resp = try {
            VeraHttp.getCached(
                url = url,
                policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 1800, staleOnErrorSeconds = 0),
                headers = requestHeaders(),
                timeoutMs = timeoutMs.toInt(),
                clientOverride = clientOverride,
                onFailureCause = { failureCause = it },
            )
        } catch (ce: CancellationException) {
            throw ce
        } catch (e: IOException) {
            if (!isTimeoutException(e)) cooldownUntilMs = clock() + COOLDOWN_MS
            return TitleIntelResult(null, failed = true)
        }
        if (resp == null) {
            if (failureCause != "timed out") cooldownUntilMs = clock() + COOLDOWN_MS
            return TitleIntelResult(null, failed = true)
        }
        return when {
            resp.code == 404 -> TitleIntelResult(null, failed = false)
            resp.code == 429 || resp.code >= 500 -> {
                cooldownUntilMs = clock() + COOLDOWN_MS
                TitleIntelResult(null, failed = true)
            }
            resp.code !in 200..299 -> TitleIntelResult(null, failed = true)
            else -> {
                val parsed = parseJsonObjectOrNull(resp.body)
                    ?: return TitleIntelResult(null, failed = true)
                TitleIntelResult(parsed.optJSONObject("title"), failed = false)
            }
        }
    }

    private fun audienceQuery(kidsSafe: Boolean, maxAge: Int?, includeAdult: Boolean): Pair<String, Boolean> {
        val effMaxAge = maxAge?.takeIf { it > 0 }?.coerceAtMost(21)
        val effIncludeAdult = includeAdult && !kidsSafe && maxAge == null
        val param = when {
            effMaxAge != null -> "maxAge=$effMaxAge"
            kidsSafe -> "kidsSafe=1"
            effIncludeAdult -> "includeAdult=1"
            else -> ""
        }
        val noCache = effIncludeAdult || kidsSafe || maxAge != null
        return param to noCache
    }

    private fun requestHeaders(): Map<String, String> = buildMap {
        put("Accept", "application/json")
        if (normalizedOrigin.isNotEmpty()) put("Origin", normalizedOrigin)
    }

    private fun parseNeighborRow(n: JSONObject?): CatalogNeighbor? {
        if (n == null) return null
        val tmdbId = n.optInt("tmdbId", 0)
        if (tmdbId <= 0) return null
        val media = if (n.optStr("media") == "tv") "tv" else "movie"
        val title = n.optStr("title").trim()
        val releaseDate = n.optStr("releaseDate").trim()
        val posterPath = n.optNonBlank("posterPath")
        val genreIds = ArrayList<Int>()
        n.optJSONArray("genreIds")?.let { arr ->
            for (i in 0 until arr.length()) {
                val g = arr.optInt(i, 0)
                if (g > 0) genreIds.add(g)
            }
        }
        val scores = n.optJSONObject("scores")
        val tmdbObj = scores?.optJSONObject("tmdb")
        val imdbObj = scores?.optJSONObject("imdb")
        val alObj = scores?.optJSONObject("al")
        val tmdbV = tmdbObj?.optInt("v", 0) ?: 0
        val imdbV = imdbObj?.optInt("v", 0) ?: 0
        val alV = alObj?.optInt("v", 0) ?: 0
        val voteCount = when {
            tmdbV > 0 -> tmdbV
            imdbV > 0 -> (imdbV / 10.0).roundToInt()
            else -> alV
        }
        val rawScore = n.optDouble("score", 0.0)
        val score10 = if (rawScore.isFinite() && rawScore > 0.0) rawScore.roundToInt() / 100.0 else 0.0
        val tmdbR = tmdbObj?.optDouble("r", 0.0)?.takeIf { it.isFinite() && it > 0.0 } ?: 0.0
        val voteAverage = if (score10 > 0.0) score10 else tmdbR
        val imdbId = n.optNonBlank("imdbId")?.takeIf { IMDB_ID_RE.matches(it) }
        val sim = n.optInt("sim", 0).coerceAtLeast(0)
        val rel = n.optNonBlank("rel")
        val why = ArrayList<String>()
        n.optJSONArray("why")?.let { arr ->
            for (i in 0 until arr.length()) {
                val w = arr.optString(i).trim()
                if (w.isNotEmpty()) why.add(w)
            }
        }
        return CatalogNeighbor(
            tmdbId = tmdbId,
            media = media,
            imdbId = imdbId,
            title = title,
            releaseDate = releaseDate,
            posterPath = posterPath,
            genreIds = genreIds,
            voteAverage = voteAverage,
            voteCount = voteCount,
            sim = sim,
            rel = rel,
            why = why,
            isAdult = n.optBoolean("isAdult", false),
        )
    }

    companion object {
        const val PROD_BASE_URL = "https://vera-catalog.vera-sync.workers.dev"
        const val BETA_BASE_URL = "https://vera-catalog-beta.vera-sync.workers.dev"
        const val PROD_ORIGIN = "https://vera-web-cxg.pages.dev"
        const val BETA_ORIGIN = "https://beta.vera-web-cxg.pages.dev"

        private const val COOLDOWN_MS = 60_000L
        private const val TITLE_TIMEOUT_MS = 2_200L
        private const val NEIGHBORS_TIMEOUT_MS = 2_500L
        private const val FRANCHISE_TIMEOUT_MS = 2_000L
        private const val TITLE_RAM_MAX_ENTRIES = 128
        private const val TITLE_RAM_TTL_MS = 30L * 60L * 1000L
        private const val TITLE_DISK_TTL_MS = 6L * 3600L * 1000L
        private const val TITLE_DISK_PREFIX = "veraCatalogTitle:v1:"

        private val VALID_TITLE_ID_RE = Regex("^(?:tt\\d{5,12}|(?:movie|tv):\\d+)$")

        internal fun normalizeTitleId(raw: String?): String? {
            val s = raw?.trim() ?: return null
            return if (VALID_TITLE_ID_RE.matches(s)) s else null
        }

        private fun isTimeoutException(e: Throwable): Boolean {
            var cur: Throwable? = e
            while (cur != null) {
                if (cur is SocketTimeoutException || cur is InterruptedIOException) return true
                cur = cur.cause
            }
            return false
        }
    }
}
