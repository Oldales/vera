package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Leaf TheTVDB v4 HTTP client owning in-memory JWT authentication (20h, never written to disk),
 * remote-ID lookup, extended metadata, English aired-order episode fills, and franchise collections.
 */
class VeraTvdbClient(
    private val settings: () -> PluginSettings,
    private val diskCache: VeraDiskCache?,
    baseUrl: String = "https://api4.thetvdb.com/v4",
    private val clientOverride: OkHttpClient? = null,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private data class TvdbJwt(val fp: String, val token: String, val expMs: Long)

    private val normalizedTvdb = baseUrl.trimEnd('/')
    private val jwtLock = Any()
    private var cachedTvdbJwt: TvdbJwt? = null

    fun isConfigured(): Boolean = settings().tvdbKey.trim().isNotEmpty()

    /** Clears the in-memory TheTVDB JWT cache. */
    fun clearMemory() {
        synchronized(jwtLock) {
            cachedTvdbJwt = null
        }
    }

    /**
     * Fetches TheTVDB v4 extended record (`data`) for an IMDb id, optionally trying a pre-known
     * [catalogTvdbIdProvider] ID first before falling back to `/search/remoteid`.
     */
    suspend fun tvdbLookup(
        type: String,
        cleanId: String,
        shaky: AtomicBoolean,
        catalogTvdbIdProvider: (suspend () -> Int?)? = null,
    ): JSONObject? {
        val tvdbKey = settings().tvdbKey.trim()
        if (tvdbKey.isEmpty()) return null
        val tvdbFp = VeraPluginSettings.fingerprint(tvdbKey)
        return try {
            val jwt = getTvdbJwt(tvdbKey, tvdbFp, shaky) ?: return null
            val hdrs = mapOf("Authorization" to "Bearer $jwt", "Accept" to "application/json")
            val endpoint = if (type == "series") "series" else "movies"
            val catTvdbId = catalogTvdbIdProvider?.invoke()?.takeIf { it > 0 }
            val fromCat = if (catTvdbId != null) {
                getJsonObject("$normalizedTvdb/$endpoint/$catTvdbId/extended", headers = hdrs, timeoutMs = 4500, shaky = shaky)
                    ?.optJSONObject("data")
            } else null
            if (fromCat != null) {
                fromCat
            } else {
                val tvdbId = tvdbIdFor(type, cleanId, hdrs, shaky)
                if (tvdbId == null || tvdbId == catTvdbId) null
                else getJsonObject("$normalizedTvdb/$endpoint/$tvdbId/extended", headers = hdrs, timeoutMs = 4500, shaky = shaky)
                    ?.optJSONObject("data")
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Throwable) {
            shaky.set(true)
            null
        }
    }

    /** Resolves TheTVDB numeric id for an IMDb id (`series` or `movie`), or null. */
    internal suspend fun tvdbIdFor(
        type: String,
        cleanId: String,
        hdrs: Map<String, String>,
        shaky: AtomicBoolean,
    ): Int? {
        val sr = getJsonObject(
            "$normalizedTvdb/search/remoteid/${pctEncode(cleanId)}",
            headers = hdrs,
            timeoutMs = 4000,
            shaky = shaky,
        )
        val hits = sr?.optJSONArray("data") ?: return null
        val targetKey = if (type == "series") "series" else "movie"
        for (i in 0 until hits.length()) {
            val idNum = hits.optJSONObject(i)?.optJSONObject(targetKey)?.optInt("id", 0) ?: 0
            if (idNum > 0) return idNum
        }
        return null
    }

    /**
     * A series' episodes from TVDB in aired order, in English (`"season:episode" -> {name, image, aired}`),
     * cached 1 day on disk. Returns null without a TVDB key, for non-IMDb ids, or on TVDB failure.
     */
    suspend fun tvdbEpisodes(id: String): JSONObject? {
        val cleanId = id.trim()
        if (!IMDB_ID_RE.matches(cleanId)) return null
        val tvdbKey = settings().tvdbKey.trim()
        if (tvdbKey.isEmpty()) return null
        val tvdbFp = VeraPluginSettings.fingerprint(tvdbKey)
        val cacheKey = "veraTvdbEpisodes:v1:$cleanId:$tvdbFp"
        withContext(Dispatchers.IO) { diskCache?.getJsonObject(cacheKey) }?.let { return it }
        val shaky = AtomicBoolean(false)
        val jwt = getTvdbJwt(tvdbKey, tvdbFp, shaky) ?: return null
        val hdrs = mapOf("Authorization" to "Bearer $jwt", "Accept" to "application/json")
        val tvdbId = tvdbIdFor("series", cleanId, hdrs, shaky) ?: return null
        val out = JSONObject()
        for (page in 0 until EPISODE_PAGES) {
            val res = getJsonObject(
                "$normalizedTvdb/series/$tvdbId/episodes/default/eng?page=$page",
                headers = hdrs,
                timeoutMs = 6000,
                shaky = shaky,
            ) ?: return null
            val eps = res.optJSONObject("data")?.optJSONArray("episodes") ?: break
            for (i in 0 until eps.length()) {
                val e = eps.optJSONObject(i) ?: continue
                val season = intOrNull(e, "seasonNumber") ?: continue
                val number = intOrNull(e, "number") ?: continue
                val entry = JSONObject()
                e.optNonBlank("name")?.takeUnless { veraPlaceholderEpisodeName(it) }?.let { entry.put("name", it) }
                tvdbImageUrl(e.optStr("image"))?.let { entry.put("image", it) }
                e.optNonBlank("aired")?.let { entry.put("aired", it) }
                if (entry.length() > 0) out.put("$season:$number", entry)
            }
            if (res.optJSONObject("links")?.isNull("next") != false) break
        }
        if (!shaky.get()) diskCache?.put(cacheKey, out, EPISODES_TTL_MS)
        return out
    }

    /**
     * TheTVDB v4 franchise collection for a series or movie, matching `vera/reco/more-like.js`
     * `tvdbCollection` and `VeraCollectionRules.pickTightestTvdbList`.
     * When [officialOnly] is true, unofficial user-created fallback lists are ignored.
     */
    suspend fun tvdbCollection(
        type: String,
        imdbId: String,
        currentName: String,
        currentDate: String?,
        currentPoster: String?,
        todayIso: String,
        timeoutMs: Long = 5_500L,
        officialOnly: Boolean = false,
    ): Pair<VeraCollectionRules.CollectionRaw?, Boolean> {
        val cleanId = imdbId.trim()
        if (!IMDB_ID_RE.matches(cleanId) || (type != "movie" && type != "series")) return null to true
        val tvdbKey = settings().tvdbKey.trim()
        if (tvdbKey.isEmpty()) return null to true
        val tvdbFp = VeraPluginSettings.fingerprint(tvdbKey)
        val shaky = AtomicBoolean(false)
        var timedOut = true
        val budgetMs = timeoutMs.coerceAtLeast(500L)
        val deadline = System.currentTimeMillis() + budgetMs
        fun remMs(cap: Int = 2500): Int = (deadline - System.currentTimeMillis()).toInt().coerceIn(200, cap)
        val result = withTimeoutOrNull(budgetMs) {
            val jwt = getTvdbJwt(tvdbKey, tvdbFp, shaky) ?: run { timedOut = false; return@withTimeoutOrNull null }
            val hdrs = mapOf("Authorization" to "Bearer $jwt", "Accept" to "application/json")
            val curTvdbId = tvdbIdFor(type, cleanId, hdrs, shaky) ?: run { timedOut = false; return@withTimeoutOrNull null }
            val endpoint = if (type == "series") "series" else "movies"
            val ext = getJsonObject("$normalizedTvdb/$endpoint/$curTvdbId/extended?short=true", headers = hdrs, timeoutMs = remMs(), shaky = shaky)
                ?.optJSONObject("data") ?: run { timedOut = false; return@withTimeoutOrNull null }
            val listsArr = ext.optJSONArray("lists") ?: run { timedOut = false; return@withTimeoutOrNull null }
            val curResolvedName = currentName.ifEmpty { ext.optStr("name") }
            val official = ArrayList<Triple<Int, String, List<String>>>(VeraCollectionRules.TVDB_LIST_CANDIDATES_MAX)
            val fallback = ArrayList<Triple<Int, String, List<String>>>(4)
            for (i in 0 until listsArr.length()) {
                val l = listsArr.optJSONObject(i) ?: continue
                val lid = l.optInt("id", 0).takeIf { it > 0 } ?: continue
                val lName = l.optNonBlank("name") ?: continue
                val tags = ArrayList<String>()
                l.optJSONArray("tags")?.let { arr ->
                    for (j in 0 until arr.length()) {
                        val t = arr.optJSONObject(j) ?: continue
                        t.optNonBlank("name")?.let(tags::add)
                        t.optNonBlank("tagName")?.let(tags::add)
                    }
                }
                if (l.optBoolean("isOfficial", false)) {
                    if (official.size < VeraCollectionRules.TVDB_LIST_CANDIDATES_MAX && !VeraCollectionRules.isTvdbEditorialList(lName, tags)) {
                        official.add(Triple(lid, lName, tags))
                    }
                } else if (!officialOnly && VeraCollectionRules.isTvdbNamedFranchiseFallback(lName, false, tags, curResolvedName)) {
                    fallback.add(Triple(lid, lName, tags))
                }
            }
            val topFallback = if (officialOnly) {
                emptyList()
            } else {
                fallback
                    .sortedByDescending { (_, n, tg) -> VeraCollectionRules.tvdbNamedFranchiseTier(n, false, tg, curResolvedName) }
                    .take(4)
            }
            suspend fun fetchGroup(
                group: List<Triple<Int, String, List<String>>>,
                isOff: Boolean,
            ): List<VeraCollectionRules.TvdbListCandidate> = coroutineScope {
                group.map { (lid, lName, tags) ->
                    async(Dispatchers.IO) {
                        val lr = getJsonObject("$normalizedTvdb/lists/$lid/extended", headers = hdrs, timeoutMs = remMs(), shaky = shaky)
                            ?.optJSONObject("data") ?: return@async null
                        val entsArr = lr.optJSONArray("entities") ?: return@async null
                        val ents = ArrayList<VeraCollectionRules.TvdbEntityRef>(entsArr.length())
                        for (j in 0 until entsArr.length()) {
                            val e = entsArr.optJSONObject(j) ?: continue
                            val sid = e.optInt("seriesId", 0)
                            val mid = e.optInt("movieId", 0)
                            if (sid > 0 || mid > 0) {
                                ents.add(VeraCollectionRules.TvdbEntityRef(sid, mid, e.optInt("order", j)))
                            }
                        }
                        VeraCollectionRules.TvdbListCandidate(
                            id = lid,
                            name = lr.optNonBlank("name") ?: lName,
                            isOfficial = isOff,
                            tags = tags,
                            entities = ents,
                        )
                    }
                }.awaitAll().filterNotNull()
            }
            var best = if (official.isNotEmpty()) VeraCollectionRules.pickTightestTvdbList(fetchGroup(official, true)) else null
            if (best == null && topFallback.isNotEmpty()) {
                best = VeraCollectionRules.pickTvdbList(fetchGroup(topFallback, false), curResolvedName)
            }
            if (best == null) {
                timedOut = false
                return@withTimeoutOrNull null
            }
            val orderedEnts = best.entities.sortedBy { it.order }
            val curResolvedPoster = currentPoster ?: tvdbImageUrl(ext.optStr("image"))
            val curResolvedDate = currentDate
                ?: ext.optNonBlank("firstAired")
                ?: ext.optJSONObject("first_release")?.optNonBlank("date")
                ?: ext.optNonBlank("year")
            val sem = Semaphore(8)
            val entries = coroutineScope {
                orderedEnts.map { ent ->
                    async(Dispatchers.IO) {
                        sem.withPermit {
                            currentCoroutineContext().ensureActive()
                            val isSeries = ent.seriesId > 0
                            val eid = if (isSeries) ent.seriesId else ent.movieId
                            val eType = if (isSeries) "series" else "movie"
                            if (eType == type && eid == curTvdbId) {
                                return@withPermit VeraCollectionRules.CollectionEntryInput(
                                    id = cleanId,
                                    type = eType,
                                    name = curResolvedName,
                                    releaseDate = curResolvedDate,
                                    poster = curResolvedPoster,
                                )
                            }
                            val detail = getJsonObject(
                                "$normalizedTvdb/${if (isSeries) "series" else "movies"}/$eid/extended?short=true",
                                headers = hdrs,
                                timeoutMs = remMs(),
                                shaky = shaky,
                            )?.optJSONObject("data") ?: return@withPermit null
                            val tt = tvdbImdbId(detail) ?: return@withPermit null
                            val date = detail.optNonBlank("firstAired")
                                ?: detail.optJSONObject("first_release")?.optNonBlank("date")
                                ?: detail.optNonBlank("year")
                            VeraCollectionRules.CollectionEntryInput(
                                id = tt,
                                type = eType,
                                name = detail.optStr("name"),
                                year = detail.optNonBlank("year"),
                                releaseDate = date,
                                poster = tvdbImageUrl(detail.optStr("image")),
                            )
                        }
                    }
                }.awaitAll().filterNotNull()
            }
            timedOut = false
            VeraCollectionRules.buildCollection(
                name = best.name,
                currentType = type,
                currentId = cleanId,
                todayIso = todayIso,
                rawEntries = entries,
                maxItems = VeraCollectionRules.COLLECTION_RAW_MAX_ITEMS,
                requireCurrent = true,
            )
        }
        if (timedOut) shaky.set(true)
        return result to !shaky.get()
    }

    internal suspend fun getTvdbJwt(tvdbKey: String, tvdbFp: String, shaky: AtomicBoolean): String? {
        val now = clock()
        synchronized(jwtLock) {
            val hit = cachedTvdbJwt
            if (hit != null && hit.fp == tvdbFp && now < hit.expMs) return hit.token
        }
        // JWT is a credential: keep in memory only and purge legacy disk entries.
        diskCache?.let { d -> withContext(Dispatchers.IO) { d.remove("veraAbout:tvdbJwt:$tvdbFp") } }
        val loginBody = JSONObject().put("apikey", tvdbKey).toString()
        val resp = withContext(Dispatchers.IO) {
            currentCoroutineContext().ensureActive()
            try {
                VeraHttp.postJson(
                    url = "$normalizedTvdb/login",
                    jsonBody = loginBody,
                    headers = mapOf("Accept" to "application/json"),
                    timeoutMs = 4000,
                    clientOverride = clientOverride,
                )
            } catch (ce: CancellationException) {
                throw ce
            } catch (_: IOException) {
                null
            }
        }
        // Refused keys (401/403) are definitive answers, not transient flakiness.
        if (resp == null || (resp.code !in 200..299 && resp.code != 401 && resp.code != 403)) shaky.set(true)
        if (resp == null || resp.code !in 200..299) return null
        val jwt = parseJsonObjectOrNull(resp.body)?.optJSONObject("data")?.optNonBlank("token") ?: return null
        val exp = clock() + TVDB_JWT_TTL_MS
        synchronized(jwtLock) {
            cachedTvdbJwt = TvdbJwt(tvdbFp, jwt, exp)
        }
        return jwt
    }

    private suspend fun getJsonObject(
        url: String,
        headers: Map<String, String>,
        timeoutMs: Int,
        shaky: AtomicBoolean,
    ): JSONObject? = withContext(Dispatchers.IO) {
        currentCoroutineContext().ensureActive()
        val resp = try {
            VeraHttp.getCached(
                url = url,
                policy = VeraHttp.VeraCachePolicy(0, 0),
                headers = headers,
                timeoutMs = timeoutMs,
                clientOverride = clientOverride,
            )
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: IOException) {
            null
        }
        if (resp == null || (resp.code !in 200..299 && resp.code != 404)) shaky.set(true)
        if (resp == null || resp.code !in 200..299) null else parseJsonObjectOrNull(resp.body)
    }

    companion object {
        private const val TVDB_JWT_TTL_MS = 20L * 3_600_000L
        private const val EPISODE_PAGES = 6
        private const val EPISODES_TTL_MS = 86_400_000L

        private val PLACEHOLDER_EPISODE =
            Regex("^\\s*(?:(?:episode|ep\\.?|e)\\s*\\d+|tba|tbd|to be announced)\\s*$", RegexOption.IGNORE_CASE)

        /** Matches stand-in episode titles ("Episode 12", "Ep. 3", "E4", "TBA"). */
        fun veraPlaceholderEpisodeName(name: String): Boolean = PLACEHOLDER_EPISODE.matches(name)

        /** Resolves relative TVDB artwork paths ("/banners/…") to full HTTPS URLs. */
        internal fun tvdbImageUrl(raw: String): String? = when {
            raw.startsWith("https://") -> raw
            raw.startsWith("/banners/") -> "https://artworks.thetvdb.com$raw"
            else -> null
        }

        internal fun tvdbImdbId(d: JSONObject): String? {
            val ids = d.optJSONArray("remoteIds") ?: return null
            var fallback: String? = null
            for (i in 0 until ids.length()) {
                val r = ids.optJSONObject(i) ?: continue
                val raw = r.optStr("id").trim()
                if (!IMDB_ID_RE.matches(raw)) continue
                if (r.optInt("type", 0) == 2 || r.optStr("sourceName").equals("IMDB", ignoreCase = true)) {
                    return raw
                }
                if (fallback == null) fallback = raw
            }
            return fallback
        }

        internal fun intOrNull(obj: JSONObject, key: String): Int? {
            if (obj.isNull(key)) return null
            return when (val raw = obj.opt(key)) {
                is Int -> raw
                is Long -> raw.toInt()
                else -> null
            }
        }
    }
}
