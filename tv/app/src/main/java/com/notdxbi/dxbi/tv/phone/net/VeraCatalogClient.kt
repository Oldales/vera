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
    staticBaseUrl: String = if (baseUrl.trim().trimEnd('/') == PROD_BASE_URL || baseUrl.trim().trimEnd('/') == BETA_BASE_URL) STATIC_BASE_URL else "",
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
        val semantic: List<CatalogNeighbor> = emptyList(),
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

    /** Typed franchise lookup evidence matching `CatalogStaticSpec.FranchiseEvidence`. */
    enum class FranchiseEvidence {
        BUILT,
        STATIC_MISS,
        UNBUILDABLE,
        NOT_FOUND_BY_WORKER,
        UNAVAILABLE,
    }

    data class FranchiseResult(
        val collectionId: String?,
        val name: String?,
        val items: List<FranchiseItem>,
        val failed: Boolean,
        val evidence: FranchiseEvidence = when {
            failed -> FranchiseEvidence.UNAVAILABLE
            items.isNotEmpty() -> FranchiseEvidence.BUILT
            else -> FranchiseEvidence.UNAVAILABLE
        },
    )

    internal sealed interface ShardField {
        data class Present(val raw: String) : ShardField
        data object Missing : ShardField
        data object Corrupt : ShardField
    }

    private val normalizedBase = baseUrl.trim().trimEnd('/')
    private val normalizedStaticBase = staticBaseUrl.trim().trimEnd('/')
    private val normalizedOrigin = origin.trim()
    private val titleCache = CoalescedCache<String, JSONObject>(
        maxSize = TITLE_RAM_MAX_ENTRIES,
        defaultTtlMs = TITLE_RAM_TTL_MS,
        mode = CoalescingMode.DETACHED_SHARED,
        clock = clock,
    )
    private val shardCache = CoalescedCache<String, String>(
        maxSize = SHARD_RAM_MAX_ENTRIES,
        defaultTtlMs = SHARD_RAM_TTL_MS,
        mode = CoalescingMode.DETACHED_SHARED,
        clock = clock,
    )

    /** Compact sorted primitive IntArray bidirectional table (~864 KB for 54k titles, zero boxed Integers). */
    private class StaticIdTable(
        val t2iKeys: IntArray,
        val t2iVals: IntArray,
        val i2tKeys: IntArray,
        val i2tVals: IntArray,
    )

    private class StaticIdMap(
        val loadedAtMs: Long,
        val movie: StaticIdTable,
        val tv: StaticIdTable,
    )

    private val idMapCache = CoalescedCache<String, StaticIdMap>(
        maxSize = 1,
        defaultTtlMs = ID_MAP_TTL_MS,
        mode = CoalescingMode.DETACHED_SHARED,
        clock = clock,
    )

    private val idMapDiskCache = CoalescedCache<String, StaticIdMap>(
        maxSize = 1,
        defaultTtlMs = ID_MAP_TTL_MS,
        mode = CoalescingMode.DETACHED_SHARED,
        clock = clock,
    )

    @Volatile
    private var idMapSnap: StaticIdMap? = null

    @Volatile
    private var idMapBackoffUntilMs: Long = 0L

    @Volatile
    private var cooldownUntilMs: Long = 0L

    @Volatile
    private var staticCooldownUntilMs: Long = 0L

    fun enabled(nowMs: Long = clock()): Boolean = normalizedBase.isNotEmpty() && nowMs >= cooldownUntilMs

    fun staticEnabled(nowMs: Long = clock()): Boolean = normalizedStaticBase.isNotEmpty() && nowMs >= staticCooldownUntilMs

    fun resetCooldown() {
        cooldownUntilMs = 0L
        staticCooldownUntilMs = 0L
        idMapBackoffUntilMs = 0L
    }

    /** Clears in-memory title and static shard caches, cancels pending coalesced requests, and resets cooldowns. */
    fun clearMemory() {
        cooldownUntilMs = 0L
        staticCooldownUntilMs = 0L
        idMapBackoffUntilMs = 0L
        idMapSnap = null
        titleCache.clear(cancelInFlight = true)
        shardCache.clear(cancelInFlight = true)
        idMapCache.clear(cancelInFlight = true)
        idMapDiskCache.clear(cancelInFlight = true)
    }

    /** Non-blocking RAM lookup for a title's cached `/v1/title/:id` payload (returns null on miss/expiry). */
    fun cachedTitleIntel(id: String, episodes: Boolean = false): JSONObject? {
        val clean = normalizeTitleId(id) ?: return null
        if (episodes) return titleCache.get("$clean:ep")
        return titleCache.get(clean) ?: titleCache.get("$clean:ep")
    }

    /** Non-blocking RAM lookup for a cached TMDB ID verified against the requested catalog `media` ("movie" | "tv"). */
    fun cachedTmdbId(id: String, media: String): Int? =
        cachedTitleIntel(id)
            ?.takeIf { it.optStr("media") == media }
            ?.optInt("tmdbId", 0)
            ?.takeIf { it > 0 }

    /** RAM-first, disk-backed lookup for a cached title intel payload (`clean` or `clean:ep`). */
    suspend fun resolveCachedTitleIntel(id: String): JSONObject? {
        cachedTitleIntel(id)?.let { return it }
        val clean = normalizeTitleId(id) ?: return null
        val (memKey, saved) = withContext(Dispatchers.IO) {
            val plain = diskCache?.getJsonObject("$TITLE_DISK_PREFIX$clean")
            if (plain != null) clean to plain
            else {
                val withEp = diskCache?.getJsonObject("$TITLE_DISK_PREFIX$clean:ep")
                if (withEp != null) "$clean:ep" to withEp else null
            }
        } ?: return null
        titleCache.put(memKey, saved)
        return saved
    }

    /** RAM-first, disk-backed lookup for a cached TMDB ID verified against `media` ("movie" | "tv"). */
    suspend fun resolveCachedTmdbId(id: String, media: String): Int? =
        resolveCachedTitleIntel(id)
            ?.takeIf { it.optStr("media") == media }
            ?.optInt("tmdbId", 0)
            ?.takeIf { it > 0 }

    /** Non-blocking RAM lookup in the loaded static ID map (`tmdbId -> imdbId`). */
    fun lookupStaticImdbId(media: String, tmdbId: Int): String? {
        if (tmdbId <= 0) return null
        val snap = idMapSnap ?: return null
        if (clock() - snap.loadedAtMs >= ID_MAP_TTL_MS) return null
        val tbl = if (media == "tv" || media == "series") snap.tv else snap.movie
        val idx = binarySearchInt(tbl.t2iKeys, tmdbId)
        if (idx < 0) return null
        return formatImdbNum(tbl.t2iVals[idx])
    }

    /** Non-blocking RAM lookup in the loaded static ID map (`imdbId -> tmdbId`). */
    fun lookupStaticTmdbId(media: String, imdbId: String): Int? {
        val snap = idMapSnap ?: return null
        if (clock() - snap.loadedAtMs >= ID_MAP_TTL_MS) return null
        val num = parseImdbNum(imdbId) ?: return null
        val tbl = if (media == "tv" || media == "series") snap.tv else snap.movie
        val idx = binarySearchInt(tbl.i2tKeys, num)
        if (idx < 0) return null
        return tbl.i2tVals[idx]
    }

    /**
     * Loads the static ID map from RAM or 24h disk cache only (no network), coalesced via `DETACHED_SHARED`
     * so concurrent callers on cold restart share one disk read + parse and cancellation never discards it.
     */
    internal suspend fun loadCachedStaticIdMap(): Boolean {
        val cur = idMapSnap
        if (cur != null && clock() - cur.loadedAtMs < ID_MAP_TTL_MS) return true
        if (diskCache == null) return false
        idMapDiskCache.get("ids-disk")?.let {
            if (clock() - it.loadedAtMs >= ID_MAP_TTL_MS) idMapDiskCache.remove("ids-disk")
        }
        val startGen = idMapDiskCache.generation()
        val netGen = idMapCache.generation()
        val got = try {
            idMapDiskCache.getOrFetchMapped(
                key = "ids-disk",
                fromCached = { it },
                extractCacheValue = { null },
                onFlightCancelled = { null },
            ) {
                val raw = withContext(Dispatchers.IO) { diskCache.getString(ID_MAP_DISK_KEY) } ?: return@getOrFetchMapped null
                val nl = raw.indexOf('\n')
                if (nl <= 0) return@getOrFetchMapped null
                val fetchedAt = raw.substring(0, nl).toLongOrNull() ?: return@getOrFetchMapped null
                val remaining = fetchedAt + ID_MAP_TTL_MS - clock()
                if (remaining <= 0L) return@getOrFetchMapped null
                val body = raw.substring(nl + 1)
                val parsed = withContext(Dispatchers.Default) { parseStaticIdMap(body, fetchedAt) } ?: return@getOrFetchMapped null
                val remAfter = fetchedAt + ID_MAP_TTL_MS - clock()
                if (remAfter <= 0L) return@getOrFetchMapped null
                if (idMapDiskCache.generation() == startGen) {
                    idMapSnap = parsed
                    idMapDiskCache.put("ids-disk", parsed, ttlMs = remAfter, expectedGen = startGen)
                    idMapCache.put("ids", parsed, ttlMs = remAfter, expectedGen = netGen)
                }
                parsed
            }
        } catch (ce: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        } catch (_: Throwable) {
            null
        }
        return got != null && clock() - got.loadedAtMs < ID_MAP_TTL_MS
    }

    /**
     * Loads and caches the compact non-adult static TMDB<->IMDb ID map (`/s/v1/ids.json`, 24h TTL).
     * Uses an isolated backoff (`idMapBackoffUntilMs`) so a 404 before deploy never trips `staticCooldownUntilMs`
     * or hits the dynamic Worker (`CatalogStaticSpec.staticIdMapIncludes`).
     */
    internal suspend fun ensureStaticIdMap(timeoutMs: Long = ID_MAP_TIMEOUT_MS): Boolean {
        val cur = idMapSnap
        if (cur != null && clock() - cur.loadedAtMs < ID_MAP_TTL_MS) return true
        if (!staticEnabled() || clock() < idMapBackoffUntilMs) return false
        if (loadCachedStaticIdMap()) return true
        idMapCache.get("ids")?.let {
            if (clock() - it.loadedAtMs >= ID_MAP_TTL_MS) idMapCache.remove("ids")
        }
        val startGen = idMapCache.generation()
        val diskGen = idMapDiskCache.generation()
        val got = try {
            idMapCache.getOrFetchMapped(
                key = "ids",
                fromCached = { it },
                extractCacheValue = { null },
                onFlightCancelled = { null },
            ) {
                val url = "$normalizedStaticBase/s/v1/ids.json"
                var failureCause: String? = null
                val resp = withContext(Dispatchers.IO) {
                    try {
                        VeraHttp.getCached(
                            url = url,
                            policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = STATIC_HTTP_MAX_AGE_SEC, staleOnErrorSeconds = 0),
                            headers = mapOf("Accept" to "application/json"),
                            forceNetwork = false,
                            timeoutMs = timeoutMs.toInt().coerceAtLeast(300),
                            clientOverride = clientOverride,
                            onFailureCause = { failureCause = it },
                        )
                    } catch (ce: CancellationException) {
                        throw ce
                    } catch (e: IOException) {
                        idMapBackoffUntilMs = clock() + if (isTimeoutException(e)) ID_MAP_TIMEOUT_BACKOFF_MS else ID_MAP_BACKOFF_MS
                        null
                    }
                }
                if (resp == null) {
                    idMapBackoffUntilMs = clock() + if (failureCause == "timed out") ID_MAP_TIMEOUT_BACKOFF_MS else ID_MAP_BACKOFF_MS
                    return@getOrFetchMapped null
                }
                if (resp.code != 200) {
                    idMapBackoffUntilMs = clock() + ID_MAP_BACKOFF_MS
                    return@getOrFetchMapped null
                }
                val fetchedAt = clock()
                val parsed = withContext(Dispatchers.Default) { parseStaticIdMap(resp.body, fetchedAt) }
                if (parsed == null) {
                    idMapBackoffUntilMs = clock() + ID_MAP_BACKOFF_MS
                    return@getOrFetchMapped null
                }
                if (idMapCache.generation() == startGen) {
                    val remaining = (fetchedAt + ID_MAP_TTL_MS - clock()).coerceAtLeast(1L)
                    idMapSnap = parsed
                    idMapCache.put("ids", parsed, ttlMs = remaining, expectedGen = startGen)
                    idMapDiskCache.put("ids-disk", parsed, ttlMs = remaining, expectedGen = diskGen)
                    withContext(Dispatchers.IO) {
                        diskCache?.put(ID_MAP_DISK_KEY, "$fetchedAt\n${resp.body}", ID_MAP_TTL_MS)
                    }
                }
                parsed
            }
        } catch (ce: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        } catch (_: Throwable) {
            null
        }
        return got != null && clock() - got.loadedAtMs < ID_MAP_TTL_MS
    }

    internal suspend fun resolveStaticImdbId(media: String, tmdbId: Int, timeoutMs: Long = ID_MAP_TIMEOUT_MS): String? {
        lookupStaticImdbId(media, tmdbId)?.let { return it }
        if (!ensureStaticIdMap(timeoutMs)) return null
        return lookupStaticImdbId(media, tmdbId)
    }

    internal suspend fun resolveStaticTmdbId(media: String, imdbId: String, timeoutMs: Long = ID_MAP_TIMEOUT_MS): Int? {
        lookupStaticTmdbId(media, imdbId)?.let { return it }
        if (!ensureStaticIdMap(timeoutMs)) return null
        return lookupStaticTmdbId(media, imdbId)
    }

    internal suspend fun resolveCachedOrDiskStaticTmdbId(media: String, imdbId: String): Int? {
        lookupStaticTmdbId(media, imdbId)?.let { return it }
        if (!loadCachedStaticIdMap()) return null
        return lookupStaticTmdbId(media, imdbId)
    }

    /**
     * Static-only title intelligence lookup (RAM -> disk -> static `/s/v1/t/` shard) that NEVER falls back
     * to the dynamic Worker (`0` Worker invocations). Used by the default-audience Catalog Fast Path so
     * genre/title/collectionId metadata is available on cold opens while coalescing with About's `t` shard.
     */
    internal suspend fun fetchTitleIntelStatic(
        id: String,
        timeoutMs: Long = TITLE_TIMEOUT_MS,
    ): JSONObject? {
        resolveCachedTitleIntel(id)?.let { return it }
        if (!staticEnabled()) return null
        val clean = normalizeTitleId(id) ?: return null
        val startGen = titleCache.generation()
        val res = try {
            fetchTitleStatic(clean, episodes = false, timeoutMs = timeoutMs)
        } catch (ce: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        } catch (_: Throwable) {
            null
        } ?: return null
        val title = res.title ?: return null
        if (titleCache.generation() == startGen) {
            titleCache.put(clean, title)
            withContext(Dispatchers.IO) {
                diskCache?.put("$TITLE_DISK_PREFIX$clean", title, TITLE_DISK_TTL_MS)
            }
        }
        return title
    }

    /**
     * Static-only franchise shard warm for default-audience prefetch (`CatalogStaticSpec.staticPrefetchAllowed`).
     * Never falls back to the dynamic Worker.
     */
    internal suspend fun warmStaticFranchise(
        collectionOrTitleId: String,
        timeoutMs: Long = FRANCHISE_TIMEOUT_MS,
    ) {
        if (!staticEnabled()) return
        val clean = collectionOrTitleId.trim()
        if (clean.isEmpty() || clean.length > 64) return
        fetchFranchiseStatic(clean, timeoutMs)
    }

    /**
     * Static-only neighbors shard warm for default-audience prefetch (`CatalogStaticSpec.staticPrefetchAllowed`).
     * Never falls back to the dynamic Worker.
     */
    internal suspend fun warmStaticNeighbors(
        media: String,
        tmdbId: Int,
        limit: Int = 18,
        timeoutMs: Long = NEIGHBORS_TIMEOUT_MS,
    ) {
        if (!staticEnabled() || tmdbId <= 0) return
        val m = if (media == "tv" || media == "series") "tv" else "movie"
        fetchNeighborsStatic(m, tmdbId, limit.coerceIn(1, 24), timeoutMs)
    }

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
        if (normalizedBase.isEmpty() && normalizedStaticBase.isEmpty()) return TitleIntelResult(null, failed = false)
        val memKey = if (episodes) "$clean:ep" else clean
        cachedTitleIntel(clean, episodes)?.let { return TitleIntelResult(it, failed = false) }

        val diskKey = "$TITLE_DISK_PREFIX$memKey"
        withContext(Dispatchers.IO) { diskCache?.getJsonObject(diskKey) }?.let { saved ->
            titleCache.put(memKey, saved)
            return TitleIntelResult(saved, failed = false)
        }
        if (!enabled() && !staticEnabled()) return TitleIntelResult(null, failed = true)

        return try {
            titleCache.getOrFetchMapped(
                key = memKey,
                fromCached = { TitleIntelResult(it, failed = false) },
                extractCacheValue = { it.title },
                onFlightCancelled = { TitleIntelResult(null, failed = true) },
            ) { startGen ->
                val staticRes = if (staticEnabled()) fetchTitleStatic(clean, episodes, timeoutMs) else null
                val res = staticRes ?: if (enabled()) {
                    val query = if (episodes) "?episodes=1" else ""
                    val url = "$normalizedBase/v1/title/$clean$query"
                    fetchTitleBlocking(url, timeoutMs)
                } else {
                    TitleIntelResult(null, failed = true)
                }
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
        if (normalizedBase.isEmpty() && normalizedStaticBase.isEmpty()) return FranchiseResult(null, null, emptyList(), failed = false)
        val clean = collectionOrTitleId.trim()
        if (clean.isEmpty() || clean.length > 64) return FranchiseResult(null, null, emptyList(), failed = false)

        val (audienceParam, noCache) = audienceQuery(kidsSafe = kidsSafe, maxAge = maxAge, includeAdult = includeAdult)
        // Default audience reads free static shards (`CatalogStaticSpec.lean`); kids/maxAge/18+ stay on live D1.
        if (!noCache && staticEnabled()) {
            fetchFranchiseStatic(clean, timeoutMs)?.let { return it }
        }
        if (normalizedBase.isEmpty()) return FranchiseResult(null, null, emptyList(), failed = true)
        if (!enabled()) return FranchiseResult(null, null, emptyList(), failed = true)

        val encoded = java.net.URLEncoder.encode(clean, "UTF-8").replace("+", "%20")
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
                resp.code == 404 -> FranchiseResult(null, null, emptyList(), failed = false, evidence = FranchiseEvidence.NOT_FOUND_BY_WORKER)
                resp.code == 429 || resp.code >= 500 -> {
                    cooldownUntilMs = clock() + COOLDOWN_MS
                    FranchiseResult(null, null, emptyList(), failed = true, evidence = FranchiseEvidence.UNAVAILABLE)
                }
                resp.code !in 200..299 -> FranchiseResult(null, null, emptyList(), failed = true, evidence = FranchiseEvidence.UNAVAILABLE)
                else -> {
                    val body = parseJsonObjectOrNull(resp.body)
                        ?: return@withContext FranchiseResult(null, null, emptyList(), failed = true)
                    parseFranchiseBody(body)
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
        if (normalizedBase.isEmpty() && normalizedStaticBase.isEmpty()) return NeighborResult(emptyList(), failed = false)
        val m = if (media == "tv" || media == "series") "tv" else "movie"
        if (tmdbId <= 0) return NeighborResult(emptyList(), failed = false)

        val lim = limit.coerceIn(1, 24)
        val (audienceParam, noCache) = audienceQuery(kidsSafe = kidsSafe, maxAge = maxAge, includeAdult = includeAdult)
        // Default audience reads free static shards (`CatalogStaticSpec.lean`); kids/maxAge/18+ stay on live D1.
        if (!noCache && staticEnabled()) {
            fetchNeighborsStatic(m, tmdbId, lim, timeoutMs)?.let { return it }
        }
        if (normalizedBase.isEmpty()) return NeighborResult(emptyList(), failed = true)
        if (!enabled()) return NeighborResult(emptyList(), failed = true)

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

    private suspend fun fetchStaticShard(path: String, timeoutMs: Long): String? =
        fetchStaticShardAndField(path, targetKey = null, timeoutMs = timeoutMs)?.first

    private suspend fun fetchStaticShardAndField(
        path: String,
        targetKey: String?,
        timeoutMs: Long,
    ): Pair<String, ShardField?>? {
        if (!staticEnabled()) return null
        shardCache.get(path)?.let { cached ->
            val field = if (targetKey != null) withContext(Dispatchers.Default) { extractTopLevelJsonValue(cached, targetKey) } else null
            return cached to field
        }
        var extracted: ShardField? = null
        val shard = try {
            shardCache.getOrFetchMapped(
                key = path,
                fromCached = { it },
                extractCacheValue = { it },
                onFlightCancelled = { null },
            ) {
                val res = fetchStaticShardBlocking(path, targetKey, timeoutMs)
                if (res != null) extracted = res.second
                res?.first
            }
        } catch (ce: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        } catch (_: Exception) {
            null
        } ?: return null
        val field = extracted ?: if (targetKey != null) withContext(Dispatchers.Default) { extractTopLevelJsonValue(shard, targetKey) } else null
        return shard to field
    }

    private suspend fun fetchStaticShardBlocking(path: String, targetKey: String?, timeoutMs: Long): Pair<String, ShardField>? = withContext(Dispatchers.IO) {
        var failureCause: String? = null
        val resp = try {
            VeraHttp.getCached(
                url = "$normalizedStaticBase$path",
                policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = STATIC_HTTP_MAX_AGE_SEC, staleOnErrorSeconds = 0),
                headers = mapOf("Accept" to "application/json"),
                timeoutMs = timeoutMs.toInt().coerceAtLeast(250),
                clientOverride = clientOverride,
                onFailureCause = { failureCause = it },
            )
        } catch (ce: CancellationException) {
            throw ce
        } catch (e: IOException) {
            if (!isTimeoutException(e)) staticCooldownUntilMs = clock() + COOLDOWN_MS
            return@withContext null
        }
        if (resp == null) {
            if (failureCause != "timed out") staticCooldownUntilMs = clock() + COOLDOWN_MS
            return@withContext null
        }
        if (resp.code != 200) {
            staticCooldownUntilMs = clock() + COOLDOWN_MS
            return@withContext null
        }
        val scan = scanTopLevelObject(resp.body, targetKey, validateWhole = true)
        if (scan === ShardField.Corrupt) {
            staticCooldownUntilMs = clock() + COOLDOWN_MS
            return@withContext null
        }
        resp.body to scan
    }

    private fun failCorruptStatic(): Nothing? {
        staticCooldownUntilMs = clock() + COOLDOWN_MS
        return null
    }

    private sealed interface ParsedShardObj {
        data class Hit(val obj: JSONObject) : ParsedShardObj
        data object Missing : ParsedShardObj
        data object Corrupt : ParsedShardObj
    }

    private suspend fun parseShardObjectField(found: ShardField): ParsedShardObj = withContext(Dispatchers.Default) {
        when (found) {
            is ShardField.Missing -> ParsedShardObj.Missing
            is ShardField.Corrupt -> ParsedShardObj.Corrupt
            is ShardField.Present -> {
                val trimmed = found.raw.trim()
                if (trimmed.startsWith("{")) {
                    val obj = parseJsonObjectOrNull(trimmed)
                    if (obj != null) ParsedShardObj.Hit(obj) else ParsedShardObj.Corrupt
                } else {
                    if (isValidJsonValueLiteral(trimmed)) ParsedShardObj.Missing else ParsedShardObj.Corrupt
                }
            }
        }
    }

    private suspend fun fetchTitleStatic(cleanId: String, episodes: Boolean, timeoutMs: Long): TitleIntelResult? {
        val (_, rawField) = fetchStaticShardAndField("/s/v1/t/${shardOf(cleanId, 12)}.json", cleanId, timeoutMs) ?: return null
        val entry = when (val parsed = parseShardObjectField(rawField ?: ShardField.Corrupt)) {
            is ParsedShardObj.Missing -> return TitleIntelResult(null, failed = false)
            is ParsedShardObj.Corrupt -> return failCorruptStatic()
            is ParsedShardObj.Hit -> parsed.obj
        }
        if (!episodes || entry.optStr("media") != "tv") return TitleIntelResult(entry, failed = false)
        val catalogId = entry.optNonBlank("catalogId") ?: entry.optNonBlank("id") ?: return TitleIntelResult(entry, failed = false)
        val (_, epField) = fetchStaticShardAndField("/s/v1/ep/${shardOf(catalogId, 10)}.json", catalogId, timeoutMs) ?: return null
        val curve: Any = withContext(Dispatchers.Default) {
            when (val found = epField ?: ShardField.Corrupt) {
                is ShardField.Missing -> JSONObject.NULL
                is ShardField.Corrupt -> null
                is ShardField.Present -> {
                    val trimmed = found.raw.trim()
                    if (trimmed == "null") JSONObject.NULL else parseJsonValueOrNull(trimmed)
                }
            }
        } ?: return failCorruptStatic()
        entry.put("episodeCurve", curve)
        return TitleIntelResult(entry, failed = false)
    }

    private suspend fun fetchNeighborsStatic(media: String, tmdbId: Int, limit: Int, timeoutMs: Long): NeighborResult? {
        val key = "$media:$tmdbId"
        val (_, rawField) = fetchStaticShardAndField("/s/v1/nb/${shardOf(key, 12)}.json", key, timeoutMs) ?: return null
        val entry = when (val parsed = parseShardObjectField(rawField ?: ShardField.Corrupt)) {
            is ParsedShardObj.Missing -> return NeighborResult(emptyList(), failed = false)
            is ParsedShardObj.Corrupt -> return failCorruptStatic()
            is ParsedShardObj.Hit -> parsed.obj
        }
        fun parseList(arr: JSONArray?): List<CatalogNeighbor> {
            val out = ArrayList<CatalogNeighbor>(arr?.length() ?: 0)
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val row = parseNeighborRow(arr.optJSONObject(i)) ?: continue
                    if (row.media == media) {
                        out.add(row)
                        if (out.size >= limit) break
                    }
                }
            }
            return out
        }
        return NeighborResult(
            items = parseList(entry.optJSONArray("neighbors")),
            failed = false,
            semantic = parseList(entry.optJSONArray("semantic")),
        )
    }

    private suspend fun fetchFranchiseStatic(clean: String, timeoutMs: Long): FranchiseResult? {
        val isTitleLookup = VALID_TITLE_ID_RE.matches(clean)
        // Direct `/s/v1/fr/<shard>.json` shortcut when cached title intel already carries a canonical
        // (non-`tmdb_col:`) `collectionId`, skipping the `/s/v1/frt/` round-trip (`CatalogStaticSpec.directFranchiseTry`).
        if (isTitleLookup) {
            val directCid = cachedTitleIntel(clean)?.optNonBlank("collectionId")
            if (directCid != null && !directCid.startsWith("tmdb_col:")) {
                val directRes = fetchStaticShardAndField("/s/v1/fr/${shardOf(directCid, 10)}.json", directCid, timeoutMs)
                if (directRes != null) {
                    when (val parsed = parseShardObjectField(directRes.second ?: ShardField.Corrupt)) {
                        is ParsedShardObj.Hit -> return parseFranchiseBody(parsed.obj)
                        is ParsedShardObj.Corrupt -> return failCorruptStatic()
                        is ParsedShardObj.Missing -> { /* fall through to frt -> fr */ }
                    }
                }
            }
        }
        var targetCid = clean
        var mappedByFrt = false
        if (isTitleLookup || clean.startsWith("tmdb_col:")) {
            val (_, frtField) = fetchStaticShardAndField("/s/v1/frt/${shardOf(clean, 10)}.json", clean, timeoutMs) ?: return null
            val frtRes = withContext(Dispatchers.Default) {
                when (val found = frtField ?: ShardField.Corrupt) {
                    is ShardField.Missing -> false to null
                    is ShardField.Corrupt -> true to null
                    is ShardField.Present -> {
                        val trimmed = found.raw.trim()
                        if (trimmed == "null") false to null
                        else if (trimmed.startsWith("\"")) {
                            val decoded = parseJsonValueOrNull(trimmed) as? String
                            if (decoded == null) true to null else false to decoded.trim().takeIf { it.isNotEmpty() }
                        } else {
                            if (isValidJsonValueLiteral(trimmed)) false to null else true to null
                        }
                    }
                }
            }
            if (frtRes.first) return failCorruptStatic()
            val mapped = frtRes.second
            if (mapped != null) {
                targetCid = mapped
                mappedByFrt = true
            } else if (isTitleLookup) {
                return FranchiseResult(null, null, emptyList(), failed = false, evidence = FranchiseEvidence.STATIC_MISS)
            }
        }
        val (_, frField) = fetchStaticShardAndField("/s/v1/fr/${shardOf(targetCid, 10)}.json", targetCid, timeoutMs) ?: return null
        val body: JSONObject? = when (val parsed = parseShardObjectField(frField ?: ShardField.Corrupt)) {
            is ParsedShardObj.Missing -> null
            is ParsedShardObj.Corrupt -> return failCorruptStatic()
            is ParsedShardObj.Hit -> parsed.obj
        }
        if (body == null) {
            // Build-boundary skew between cached frt and newer fr: fail open to Worker instead of returning empty.
            return if (mappedByFrt) null else FranchiseResult(null, null, emptyList(), failed = false, evidence = FranchiseEvidence.UNBUILDABLE)
        }
        return parseFranchiseBody(body)
    }

    private fun parseFranchiseBody(body: JSONObject): FranchiseResult {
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
        return FranchiseResult(cid, name, out, failed = false)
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
        const val STATIC_BASE_URL = "https://vera-catalog-static.vera-sync.workers.dev"
        const val PROD_ORIGIN = "https://vera-web-cxg.pages.dev"
        const val BETA_ORIGIN = "https://beta.vera-web-cxg.pages.dev"

        private const val COOLDOWN_MS = 60_000L
        private const val TITLE_TIMEOUT_MS = 2_200L
        private const val NEIGHBORS_TIMEOUT_MS = 2_500L
        private const val FRANCHISE_TIMEOUT_MS = 2_000L
        private const val TITLE_RAM_MAX_ENTRIES = 128
        private const val TITLE_RAM_TTL_MS = 30L * 60L * 1000L
        private const val TITLE_DISK_TTL_MS = 6L * 3600L * 1000L
        private const val SHARD_RAM_MAX_ENTRIES = 64
        private const val SHARD_RAM_TTL_MS = 6L * 3600L * 1000L
        private const val ID_MAP_TTL_MS = 24L * 3600L * 1000L
        private const val ID_MAP_BACKOFF_MS = 10L * 60L * 1000L
        private const val ID_MAP_TIMEOUT_BACKOFF_MS = 60_000L
        private const val ID_MAP_TIMEOUT_MS = 2_500L
        private const val ID_MAP_DISK_KEY = "veraCatalogIds:v2"
        private const val STATIC_HTTP_MAX_AGE_SEC = 6 * 3600
        private const val TITLE_DISK_PREFIX = "veraCatalogTitle:v1:"

        private val VALID_TITLE_ID_RE = Regex("^(?:tt\\d{5,12}|(?:movie|tv):\\d+)$")
        private val STATIC_IMDB_NUM_RE = Regex("^tt\\d{7,10}$")

        private fun formatImdbNum(num: Int): String = "tt" + num.toString().padStart(7, '0')

        private fun parseImdbNum(imdbId: String): Int? {
            val s = imdbId.trim()
            if (!STATIC_IMDB_NUM_RE.matches(s)) return null
            val digits = s.substring(2)
            val num = digits.toLongOrNull() ?: return null
            if (num <= 0L || num > Int.MAX_VALUE.toLong()) return null
            val asInt = num.toInt()
            return if (asInt.toString().padStart(7, '0') == digits) asInt else null
        }

        private fun binarySearchInt(keys: IntArray, target: Int): Int {
            var lo = 0
            var hi = keys.size - 1
            while (lo <= hi) {
                val mid = (lo + hi) ushr 1
                val v = keys[mid]
                if (v == target) return mid
                if (v < target) lo = mid + 1 else hi = mid - 1
            }
            return -1
        }

        /**
         * Streaming flat JSON integer-pair array parser (`[tid, inum, ...]`), avoiding `JSONObject`/`JSONArray`
         * and 100k+ boxed `Integer` allocations. Returns null on syntax errors; skips out-of-range Int32 values.
         */
        private fun parseFlatIntPairTable(arrRaw: String): StaticIdTable? {
            val n = arrRaw.length
            var i = 0
            while (i < n && arrRaw[i] <= ' ') i++
            if (i >= n || arrRaw[i] != '[') return null
            i++
            while (i < n && arrRaw[i] <= ' ') i++
            if (i < n && arrRaw[i] == ']') {
                i++
                while (i < n && arrRaw[i] <= ' ') i++
                if (i != n) return null
                val empty = IntArray(0)
                return StaticIdTable(empty, empty, empty, empty)
            }
            // Estimate pair count from string length (~13 chars/pair) to minimize IntArray growth.
            var cap = maxOf(16, n / 13)
            var rawT = IntArray(cap)
            var rawI = IntArray(cap)
            var count = 0
            var sortedByT = true
            var prevT = 0
            var expectingFirst = true
            var pendingTid = -1L
            while (true) {
                while (i < n && arrRaw[i] <= ' ') i++
                if (i >= n) return null
                var neg = false
                if (arrRaw[i] == '-') {
                    neg = true
                    i++
                }
                val start = i
                var acc = 0L
                var overflow = false
                while (i < n) {
                    val ch = arrRaw[i]
                    if (ch in '0'..'9') {
                        if (!overflow) {
                            acc = acc * 10L + (ch.code - '0'.code)
                            if (acc > Int.MAX_VALUE.toLong()) overflow = true
                        }
                        i++
                    } else break
                }
                if (i == start) return null
                val num = if (neg || overflow) -1L else acc
                if (expectingFirst) {
                    pendingTid = num
                    expectingFirst = false
                } else {
                    if (pendingTid in 1L..Int.MAX_VALUE.toLong() && num in 1L..Int.MAX_VALUE.toLong()) {
                        val tid = pendingTid.toInt()
                        val inum = num.toInt()
                        if (count == cap) {
                            cap *= 2
                            rawT = rawT.copyOf(cap)
                            rawI = rawI.copyOf(cap)
                        }
                        if (tid < prevT) sortedByT = false
                        prevT = tid
                        rawT[count] = tid
                        rawI[count] = inum
                        count++
                    }
                    expectingFirst = true
                }
                while (i < n && arrRaw[i] <= ' ') i++
                if (i >= n) return null
                when (arrRaw[i]) {
                    ',' -> i++
                    ']' -> {
                        i++
                        while (i < n && arrRaw[i] <= ' ') i++
                        if (i != n) return null
                        break
                    }
                    else -> return null
                }
            }
            if (!expectingFirst) return null
            val t2iKeys: IntArray
            val t2iVals: IntArray
            if (sortedByT) {
                t2iKeys = if (count == rawT.size) rawT else rawT.copyOf(count)
                t2iVals = if (count == rawI.size) rawI else rawI.copyOf(count)
            } else {
                val packed = LongArray(count) { idx -> (rawT[idx].toLong() shl 32) or (rawI[idx].toLong() and 0xffffffffL) }
                packed.sort()
                t2iKeys = IntArray(count)
                t2iVals = IntArray(count)
                for (k in 0 until count) {
                    t2iKeys[k] = (packed[k] ushr 32).toInt()
                    t2iVals[k] = packed[k].toInt()
                }
            }
            val revPacked = LongArray(count) { idx -> (rawI[idx].toLong() shl 32) or (rawT[idx].toLong() and 0xffffffffL) }
            revPacked.sort()
            val i2tKeys = IntArray(count)
            val i2tVals = IntArray(count)
            var unique = 0
            var prevI = -1
            for (k in 0 until count) {
                val inum = (revPacked[k] ushr 32).toInt()
                if (inum == prevI) continue
                prevI = inum
                i2tKeys[unique] = inum
                i2tVals[unique] = revPacked[k].toInt()
                unique++
            }
            return StaticIdTable(
                t2iKeys = t2iKeys,
                t2iVals = t2iVals,
                i2tKeys = if (unique == count) i2tKeys else i2tKeys.copyOf(unique),
                i2tVals = if (unique == count) i2tVals else i2tVals.copyOf(unique),
            )
        }

        internal fun parseStaticIdMapForTest(raw: String, nowMs: Long): Boolean = parseStaticIdMap(raw, nowMs) != null

        private fun parseStaticIdMap(raw: String, nowMs: Long): StaticIdMap? {
            val mField = extractTopLevelJsonValue(raw, "m") as? ShardField.Present ?: return null
            val tField = extractTopLevelJsonValue(raw, "t") as? ShardField.Present ?: return null
            val mTable = parseFlatIntPairTable(mField.raw) ?: return null
            val tTable = parseFlatIntPairTable(tField.raw) ?: return null
            return StaticIdMap(nowMs, mTable, tTable)
        }

        internal fun normalizeTitleId(raw: String?): String? {
            val s = raw?.trim() ?: return null
            return if (VALID_TITLE_ID_RE.matches(s)) s else null
        }

        /** 3-hex-char deterministic shard hash (FNV-1a + Murmur3 finalizer), 1:1 with `tools/catalog-shared/taxonomy.mjs`. */
        internal fun shardOf(key: String, bits: Int = 10): String {
            var h = 0x811c9dc5.toInt()
            for (i in 0 until key.length) {
                h = h xor key[i].code
                h *= 0x01000193
            }
            h = h xor (h ushr 16)
            h *= 0x85ebca6b.toInt()
            h = h xor (h ushr 13)
            h *= 0xc2b2ae35.toInt()
            h = h xor (h ushr 16)
            val mask = if (bits == 12) 0xfff else 0x3ff
            return (h and mask).toString(16).padStart(3, '0')
        }

        private fun isTimeoutException(e: Throwable): Boolean {
            var cur: Throwable? = e
            while (cur != null) {
                if (cur is SocketTimeoutException || cur is InterruptedIOException) return true
                cur = cur.cause
            }
            return false
        }

        private fun skipWs(s: String, start: Int): Int {
            var i = start
            val n = s.length
            while (i < n) {
                val c = s[i]
                if (c == ' ' || c == '\n' || c == '\r' || c == '\t') i++ else break
            }
            return i
        }

        private fun skipJsonString(s: String, quoteIdx: Int): Int {
            val n = s.length
            if (quoteIdx >= n || s[quoteIdx] != '"') return -1
            var i = quoteIdx + 1
            while (i < n) {
                val c = s[i]
                if (c == '"') return i + 1
                if (c == '\\') {
                    i += 2
                    if (i > n) return -1
                    continue
                }
                if (c.code < 0x20) return -1
                i++
            }
            return -1
        }

        /** Skips a single JSON value starting at [start], validating structure without allocating objects. */
        private fun skipJsonValue(s: String, start: Int): Int {
            val n = s.length
            var i = skipWs(s, start)
            if (i >= n) return -1
            return when (s[i]) {
                '"' -> skipJsonString(s, i)
                '{', '[' -> {
                    // Track open delimiters ('{' vs '[') in a tiny primitive stack so mismatched braces fail open.
                    var stack = CharArray(32)
                    var depth = 0
                    var inStr = false
                    while (i < n) {
                        val c = s[i]
                        if (inStr) {
                            if (c == '\\') {
                                i += 2
                                if (i > n) return -1
                                continue
                            }
                            if (c == '"') inStr = false
                            else if (c.code < 0x20) return -1
                            i++
                            continue
                        }
                        when (c) {
                            '"' -> { inStr = true; i++ }
                            '{', '[' -> {
                                if (depth == stack.size) stack = stack.copyOf(stack.size * 2)
                                stack[depth++] = c
                                i++
                            }
                            '}' -> {
                                if (depth <= 0 || stack[--depth] != '{') return -1
                                i++
                                if (depth == 0) return i
                            }
                            ']' -> {
                                if (depth <= 0 || stack[--depth] != '[') return -1
                                i++
                                if (depth == 0) return i
                            }
                            else -> i++
                        }
                    }
                    -1
                }
                't' -> if (s.regionMatches(i, "true", 0, 4)) i + 4 else -1
                'f' -> if (s.regionMatches(i, "false", 0, 5)) i + 5 else -1
                'n' -> if (s.regionMatches(i, "null", 0, 4)) i + 4 else -1
                '-', in '0'..'9' -> {
                    if (s[i] == '-') i++
                    if (i >= n || s[i] !in '0'..'9') return -1
                    while (i < n && s[i] in '0'..'9') i++
                    if (i < n && s[i] == '.') {
                        i++
                        if (i >= n || s[i] !in '0'..'9') return -1
                        while (i < n && s[i] in '0'..'9') i++
                    }
                    if (i < n && (s[i] == 'e' || s[i] == 'E')) {
                        i++
                        if (i < n && (s[i] == '+' || s[i] == '-')) i++
                        if (i >= n || s[i] !in '0'..'9') return -1
                        while (i < n && s[i] in '0'..'9') i++
                    }
                    i
                }
                else -> -1
            }
        }

        private fun keyMatches(s: String, quoteStart: Int, afterCloseQuote: Int, target: String): Boolean {
            val contentStart = quoteStart + 1
            val contentEnd = afterCloseQuote - 1
            // Fast path: no backslash escapes in key (true for all ASCII IDs: tt..., movie:..., tvdb:...)
            var hasEscape = false
            for (k in contentStart until contentEnd) {
                if (s[k] == '\\') { hasEscape = true; break }
            }
            if (!hasEscape) {
                return (contentEnd - contentStart) == target.length &&
                    s.regionMatches(contentStart, target, 0, target.length)
            }
            val decoded = runCatching { JSONArray("[${s.substring(quoteStart, afterCloseQuote)}]").optString(0) }.getOrNull()
            return decoded == target
        }

        /**
         * Single-pass top-level JSON object scanner:
         * - When [targetKey] is null, validates the entire top-level object (`Missing` = valid, `Corrupt` = invalid).
         * - When [validateWhole] is true, validates the entire object while capturing [targetKey] in one pass.
         * - When [validateWhole] is false (already validated in cache), stops immediately once [targetKey] is found.
         */
        private fun scanTopLevelObject(raw: String, targetKey: String?, validateWhole: Boolean = false): ShardField {
            val n = raw.length
            var i = skipWs(raw, 0)
            if (i >= n || raw[i] != '{') return ShardField.Corrupt
            i = skipWs(raw, i + 1)
            if (i < n && raw[i] == '}') return if (skipWs(raw, i + 1) == n) ShardField.Missing else ShardField.Corrupt
            var foundStart = -1
            var foundEnd = -1
            while (i < n) {
                if (raw[i] != '"') return ShardField.Corrupt
                val keyEnd = skipJsonString(raw, i)
                if (keyEnd < 0) return ShardField.Corrupt
                val matched = foundStart < 0 && targetKey != null && keyMatches(raw, i, keyEnd, targetKey)
                i = skipWs(raw, keyEnd)
                if (i >= n || raw[i] != ':') return ShardField.Corrupt
                val valStart = skipWs(raw, i + 1)
                val valEnd = skipJsonValue(raw, valStart)
                if (valEnd < 0) return ShardField.Corrupt
                if (matched) {
                    if (!validateWhole) return ShardField.Present(raw.substring(valStart, valEnd))
                    foundStart = valStart
                    foundEnd = valEnd
                }
                i = skipWs(raw, valEnd)
                if (i >= n) return ShardField.Corrupt
                when (raw[i]) {
                    ',' -> i = skipWs(raw, i + 1)
                    '}' -> {
                        if (skipWs(raw, i + 1) != n) return ShardField.Corrupt
                        return if (foundStart >= 0) ShardField.Present(raw.substring(foundStart, foundEnd)) else ShardField.Missing
                    }
                    else -> return ShardField.Corrupt
                }
            }
            return ShardField.Corrupt
        }

        /** Validates top-level JSON object syntax in one allocation-free pass so corrupt shards fail open to Worker. */
        internal fun isValidTopLevelJsonObject(raw: String): Boolean =
            scanTopLevelObject(raw, null) === ShardField.Missing

        /**
         * Extracts the raw JSON value substring for [targetKey] from a validated top-level JSON object shard,
         * avoiding parsing all 15-30 sibling entries in 70-250 KB static shards.
         */
        internal fun extractTopLevelJsonValue(raw: String, targetKey: String): ShardField =
            scanTopLevelObject(raw, targetKey)

        private fun isValidJsonValueLiteral(raw: String): Boolean =
            runCatching { JSONArray("[$raw]").length() == 1 }.getOrDefault(false)

        private fun parseJsonValueOrNull(raw: String): Any? =
            runCatching { JSONArray("[$raw]").opt(0) }.getOrNull()
    }
}
