package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.text.Normalizer
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal val IMDB_ID_RE = Regex("^tt\\d+$")
internal val TMDB_PATH_RE = Regex("^/[\\w.-]+$")

internal fun JSONObject.optStr(key: String): String =
    if (isNull(key)) "" else optString(key, "")

internal fun JSONObject.optRawStrOrNull(key: String): String? =
    if (isNull(key)) null else opt(key) as? String

internal fun JSONObject.optNonBlank(key: String): String? =
    optStr(key).trim().takeIf { it.isNotEmpty() }

internal fun JSONArray?.firstJsonObject(): JSONObject? {
    if (this == null) return null
    for (i in 0 until length()) {
        optJSONObject(i)?.let { return it }
    }
    return null
}

internal fun safeHttpsUrl(url: String?): String? {
    val u = url?.trim() ?: return null
    return if (u.startsWith("https://")) u else null
}

internal fun parseJsonObjectOrNull(body: String): JSONObject? {
    val t = body.trim()
    if (!t.startsWith("{")) return null
    return runCatching { JSONObject(t) }.getOrNull()
}

internal fun parseJsonArrayOrNull(body: String): JSONArray? {
    val t = body.trim()
    if (!t.startsWith("[")) return null
    return runCatching { JSONArray(t) }.getOrNull()
}

/** Thrown when TMDB rejects the configured key/token with HTTP 401. */
class TmdbUnauthorizedException : IOException("TMDB didn't accept your key")

/**
 * Native TMDB API client (Domain 1: HTTP, auth, and entity lookups) matching `vera/search.js`
 * and `dxbi.plugin.js` (`ages.tmdb` / `reviews.tmdb`). Supports unified v3 `api_key` vs v4 JWT
 * `Authorization: Bearer` auth, key-change cache eviction, leader-driven coalescing, and bounded
 * LRU caches via [CoalescedCache] without leaking URLs or keys in errors.
 */
class VeraTmdbClient(
    private val settings: () -> PluginSettings,
    private val diskCache: VeraDiskCache?,
    baseUrl: String = "https://api.themoviedb.org/3",
    imageBase: String = "https://image.tmdb.org/t/p",
    private val clientOverride: OkHttpClient? = null,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    data class EnrichSummary(val tmdb: Boolean, val failed: Int, val total: Int)

    internal data class TmdbFetchResult(
        val json: JSONObject?,
        val code: Int,
        val errorText: String?,
    ) {
        val ok: Boolean get() = code == 200 && json != null
    }

    internal data class AuthSnapshot(val token: String, val fp: String, val gen: Long)

    private val normalizedBase = baseUrl.trimEnd('/')
    internal val normalizedImageBase = imageBase.trimEnd('/')

    private val authLock = Any()
    private var lastKeyFp: String = ""
    private var authGen: Long = 0L

    private val findCache = CoalescedCache<String, JSONObject>(
        maxSize = 3000,
        mode = CoalescingMode.LEADER_DRIVEN,
        clock = clock,
    )
    private val genreCache = CoalescedCache<String, Map<Int, String>>(
        maxSize = 4,
        defaultTtlMs = GENRE_TTL_MS,
        mode = CoalescingMode.LEADER_DRIVEN,
        clock = clock,
    )
    private val logosCache = CoalescedCache<String, List<String>>(maxSize = 300, clock = clock)
    private val personCache = CoalescedCache<Int, JSONObject>(maxSize = 80, clock = clock)
    private val brandCache = CoalescedCache<String, JSONObject>(maxSize = 80, clock = clock)
    private val imdbExtCache = CoalescedCache<String, String>(maxSize = 5000, clock = clock)
    private val moreBundleCache = CoalescedCache<String, JSONObject>(
        maxSize = 8,
        defaultTtlMs = MORE_BUNDLE_TTL_MS,
        mode = CoalescingMode.REF_COUNTED,
        clock = clock,
    )

    /** Clears all in-memory TMDB caches. */
    fun clearMemory() {
        synchronized(authLock) {
            clearCachesLocked()
        }
    }

    private fun clearCachesLocked() {
        authGen++
        findCache.clear()
        genreCache.clear()
        logosCache.clear()
        personCache.clear()
        brandCache.clear()
        imdbExtCache.clear()
        moreBundleCache.clear(cancelInFlight = false)
    }

    internal fun authState(): AuthSnapshot? {
        val token = settings().tmdbKey.trim()
        val fp = VeraPluginSettings.fingerprint(token)
        var evictHttp = false
        var persistFpChange = false
        val gen = synchronized(authLock) {
            if (fp != lastKeyFp) {
                if (lastKeyFp.isNotEmpty()) evictHttp = true
                clearCachesLocked()
                lastKeyFp = fp
                persistFpChange = true
            }
            if (!evictHttp && persistFpChange) {
                val diskFp = diskCache?.getJsonObject("tmdb:last-fp")?.optStr("fp").orEmpty()
                if (diskFp.isNotEmpty() && diskFp != fp) evictHttp = true
            }
            authGen
        }
        if (persistFpChange) {
            diskCache?.put("tmdb:last-fp", JSONObject().put("fp", fp), 30L * 86400_000L)
        }
        if (evictHttp) VeraHttp.evictApiCache()
        return if (token.isEmpty()) null else AuthSnapshot(token, fp, gen)
    }

    private fun isCurrentAuth(fp: String, gen: Long): Boolean = synchronized(authLock) {
        lastKeyFp == fp && authGen == gen
    }

    /**
     * Picks the preferred TMDB `/find` hit (`tv_results` for series, `movie_results` for movies),
     * falling back to the other list when the preferred one is empty.
     */
    fun pickFindHit(findObj: JSONObject?, preferSeries: Boolean): Pair<String, JSONObject>? {
        if (findObj == null) return null
        val tv = findObj.optJSONArray("tv_results").firstJsonObject()
        val movie = findObj.optJSONArray("movie_results").firstJsonObject()
        return if (preferSeries) {
            when {
                tv != null -> "tv" to tv
                movie != null -> "movie" to movie
                else -> null
            }
        } else {
            when {
                movie != null -> "movie" to movie
                tv != null -> "tv" to tv
                else -> null
            }
        }
    }

    private fun orderedFindHits(findObj: JSONObject?, preferSeries: Boolean): List<JSONObject> {
        if (findObj == null) return emptyList()
        val first = findObj.optJSONArray(if (preferSeries) "tv_results" else "movie_results")
        val second = findObj.optJSONArray(if (preferSeries) "movie_results" else "tv_results")
        val out = ArrayList<JSONObject>()
        for (arr in listOf(first, second)) {
            if (arr == null) continue
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let { out.add(it) }
            }
        }
        return out
    }

    internal suspend fun fetchTmdbJson(
        token: String,
        path: String,
        params: Map<String, String> = emptyMap(),
        policy: VeraHttp.VeraCachePolicy = VeraHttp.VeraCachePolicy(1800, 0),
        timeoutMs: Int = 12_000,
    ): TmdbFetchResult = withContext(Dispatchers.IO) {
        currentCoroutineContext().ensureActive()
        val isBearer = token.contains('.')
        val cleanPath = path.trimStart('/')
        val queryParts = ArrayList<String>(params.size + 1)
        for ((k, v) in params) {
            if (v.isNotEmpty()) queryParts.add("${pctEncode(k)}=${pctEncode(v)}")
        }
        if (!isBearer) {
            queryParts.add("api_key=${pctEncode(token)}")
        }
        val url = buildString {
            append(normalizedBase).append('/').append(cleanPath)
            if (queryParts.isNotEmpty()) {
                append('?').append(queryParts.joinToString("&"))
            }
        }
        val headers = if (isBearer) mapOf("Authorization" to "Bearer $token") else emptyMap()
        val resp = try {
            suspendCancellableCoroutine<VeraHttp.VeraHttpResponse?> { cont ->
                val activeCall = AtomicReference<Call?>(null)
                cont.invokeOnCancellation {
                    activeCall.get()?.cancel()
                }
                Dispatchers.IO.dispatch(cont.context) {
                    try {
                        val r = VeraHttp.getCached(
                            url = url,
                            policy = policy,
                            headers = headers,
                            timeoutMs = timeoutMs,
                            clientOverride = clientOverride,
                            onCall = { call ->
                                activeCall.set(call)
                                if (!cont.isActive) call.cancel()
                            },
                            isCallerCancelled = { !cont.isActive },
                        )
                        if (cont.isActive) cont.resume(r)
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
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: IOException) {
            null
        } catch (_: IllegalArgumentException) {
            // OkHttp rejects non-ASCII characters in Authorization headers: report invalid key cleanly.
            return@withContext TmdbFetchResult(null, 401, "TMDB didn't accept your key")
        }
        if (resp == null) return@withContext TmdbFetchResult(null, 0, "TMDB could not be reached")
        if (resp.code == 401) return@withContext TmdbFetchResult(null, 401, "TMDB didn't accept your key")
        if (resp.code != 200) return@withContext TmdbFetchResult(null, resp.code, "TMDB ${resp.code}")
        val obj = parseJsonObjectOrNull(resp.body)
            ?: return@withContext TmdbFetchResult(null, 200, "TMDB returned invalid JSON")
        TmdbFetchResult(obj, 200, null)
    }

    internal suspend fun findByImdbDetailed(imdbId: String): TmdbFetchResult {
        val clean = imdbId.trim()
        if (!IMDB_ID_RE.matches(clean)) return TmdbFetchResult(null, 0, "Invalid IMDb id")
        val (token, fp, gen) = authState() ?: return TmdbFetchResult(null, 0, null)
        return findCache.getOrFetchMapped(
            key = clean,
            flightKey = "$fp:$gen|$clean",
            fromCached = { TmdbFetchResult(it, 200, null) },
            extractCacheValue = { if (it.ok && isCurrentAuth(fp, gen)) it.json else null },
        ) {
            fetchTmdbJson(
                token = token,
                path = "find/${pctEncode(clean)}",
                params = mapOf("external_source" to "imdb_id"),
                policy = VeraHttp.VeraCachePolicy(1800, 0),
            ).also { res ->
                if (res.ok && res.json != null && isCurrentAuth(fp, gen)) {
                    withContext(Dispatchers.IO) { persistFindIds(clean, res.json) }
                }
            }
        }
    }

    private fun persistFindIds(imdbId: String, findJson: JSONObject) {
        val disk = diskCache ?: return
        val mId = findJson.optJSONArray("movie_results").firstJsonObject()?.takeUnless(::titleMarkedAdult)?.optInt("id", 0)?.takeIf { it > 0 }
        val tId = findJson.optJSONArray("tv_results").firstJsonObject()?.takeUnless(::titleMarkedAdult)?.optInt("id", 0)?.takeIf { it > 0 }
        if (mId == null && tId == null) return
        val obj = JSONObject()
        if (mId != null) obj.put("movie", mId)
        if (tId != null) obj.put("tv", tId)
        disk.put("tmdb:find-id-v2:$imdbId", obj, IMDB_CACHE_TTL_MS)
    }

    /** RAM-first, disk-backed lookup of a previously resolved TMDB id for [imdbId] and [media] ("movie" | "tv"). */
    internal suspend fun cachedTmdbIdForImdb(imdbId: String, media: String): Int? {
        val clean = imdbId.trim()
        if (!IMDB_ID_RE.matches(clean)) return null
        val m = if (media == "movie") "movie" else "tv"
        findCache.get(clean)?.let { cached ->
            val key = if (m == "movie") "movie_results" else "tv_results"
            return cached.optJSONArray(key).firstJsonObject()?.takeUnless(::titleMarkedAdult)?.optInt("id", 0)?.takeIf { it > 0 }
        }
        val saved = withContext(Dispatchers.IO) { diskCache?.getJsonObject("tmdb:find-id-v2:$clean") } ?: return null
        return saved.optInt(m, 0).takeIf { it > 0 }
    }

    /** Coalesced TMDB `/find/{imdbId}` lookup, cached in memory only on HTTP 200 successes. */
    suspend fun findByImdb(imdbId: String): JSONObject? = findByImdbDetailed(imdbId).let {
        if (it.ok) it.json else null
    }

    /**
     * Resolves IMDb id for a TMDB entity via `/external_ids`, backed by RAM + 30-day disk cache.
     * Returns `imdbId to ok`, where `ok = false` indicates a transient HTTP/parse failure.
     */
    internal suspend fun resolveImdbExternalId(
        auth: AuthSnapshot,
        media: String,
        tmdbId: Int,
        imdbDeadlineMs: Long = Long.MAX_VALUE,
    ): Pair<String?, Boolean> {
        if (tmdbId <= 0) return null to true
        val memKey = "$media:$tmdbId"
        if (isCurrentAuth(auth.fp, auth.gen)) {
            imdbExtCache.get(memKey)?.let { return it to true }
        }
        val diskKey = "tmdb:imdb:$media:$tmdbId"
        diskCache?.getString(diskKey)?.takeIf { IMDB_ID_RE.matches(it) }?.let { cached ->
            if (isCurrentAuth(auth.fp, auth.gen)) imdbExtCache.put(memKey, cached)
            return cached to true
        }
        val timeoutMs = if (imdbDeadlineMs == Long.MAX_VALUE) {
            12_000
        } else {
            val rem = imdbDeadlineMs - System.currentTimeMillis()
            if (rem < 50L) return null to false
            rem.coerceAtMost(12_000L).toInt()
        }
        val res = fetchTmdbJson(
            token = auth.token,
            path = "$media/$tmdbId/external_ids",
            policy = VeraHttp.VeraCachePolicy(1800, 0),
            timeoutMs = timeoutMs,
        )
        if (!res.ok || res.json == null) return null to false
        val tt = res.json.optStr("imdb_id")
        if (!IMDB_ID_RE.matches(tt)) return null to true
        if (isCurrentAuth(auth.fp, auth.gen)) imdbExtCache.put(memKey, tt)
        diskCache?.put(diskKey, tt, IMDB_CACHE_TTL_MS)
        return tt to true
    }

    /** Returns TMDB genre id-to-name map for `"movie"` or `"tv"`, cached for 1 hour; empty when TMDB didn't answer. */
    suspend fun genres(media: String): Map<Int, String> {
        val m = if (media == "movie") "movie" else "tv"
        val (token, fp, gen) = authState() ?: return emptyMap()
        return genreCache.getOrFetch(
            key = m,
            flightKey = "$fp:$gen|$m",
            shouldCache = { it.isNotEmpty() && isCurrentAuth(fp, gen) },
        ) {
            val res = fetchTmdbJson(
                token = token,
                path = "genre/$m/list",
                policy = VeraHttp.VeraCachePolicy(3600, 0),
            )
            val arr = if (res.ok) res.json?.optJSONArray("genres") else null
            if (arr == null) {
                emptyMap()
            } else {
                val parsed = LinkedHashMap<Int, String>(arr.length())
                for (i in 0 until arr.length()) {
                    val g = arr.optJSONObject(i) ?: continue
                    val id = g.optInt("id", 0)
                    val name = g.optNonBlank("name") ?: continue
                    if (id > 0) parsed[id] = name
                }
                parsed.toMap()
            }
        }
    }

    /** English and language-free PNG logos for [imdbId], best voted first, up to 6 URLs. */
    suspend fun logos(type: String, imdbId: String): List<String> = logosOrNull(type, imdbId).orEmpty()

    /** Whether there is a TMDB key to ask with */
    val keyed: Boolean get() = settings().tmdbKey.isNotBlank()

    /** [logos], null when TMDB couldn't be asked or didn't answer: empty means it has none */
    suspend fun logosOrNull(type: String, imdbId: String): List<String>? {
        val clean = imdbId.trim()
        if (!IMDB_ID_RE.matches(clean)) return emptyList()
        val (token, fp, gen) = authState() ?: return null
        val key = "$type:$clean"
        if (isCurrentAuth(fp, gen)) logosCache.get(key)?.let { return it }
        val diskKey = "tmdb:logos:$key"
        diskCache?.getJsonArray(diskKey)?.let { arr ->
            val cached = List(arr.length()) { arr.optString(it) }.filter { it.startsWith("http") }
            if (isCurrentAuth(fp, gen)) logosCache.put(key, cached)
            return cached
        }
        val foundRes = findByImdbDetailed(clean)
        if (!foundRes.ok) return null
        val (kind, hit) = pickFindHit(foundRes.json, preferSeries = (type != "movie")) ?: return emptyList()
        val tmdbId = hit.optInt("id", 0)
        if (tmdbId <= 0) return emptyList()
        val imgRes = fetchTmdbJson(
            token = token,
            path = "$kind/$tmdbId/images",
            params = mapOf("include_image_language" to "en,null"),
            policy = VeraHttp.VeraCachePolicy(1800, 0),
        )
        if (!imgRes.ok || imgRes.json == null) return null
        val rawLogos = imgRes.json.optJSONArray("logos") ?: return emptyList()
        val candidates = ArrayList<Triple<Int, Double, String>>()
        for (i in 0 until rawLogos.length()) {
            val l = rawLogos.optJSONObject(i) ?: continue
            val path = l.optStr("file_path")
            if (!TMDB_PATH_RE.matches(path) || !path.endsWith(".png", ignoreCase = true)) continue
            val langRank = if (l.optStr("iso_639_1") == "en") 0 else 1
            val voteAvg = l.optDouble("vote_average", 0.0).let { if (it.isFinite()) it else 0.0 }
            candidates.add(Triple(langRank, voteAvg, "$normalizedImageBase/w500$path"))
        }
        val sorted = candidates
            .sortedWith(compareBy<Triple<Int, Double, String>> { it.first }.thenByDescending { it.second })
            .take(6)
            .map { it.third }
        if (isCurrentAuth(fp, gen)) logosCache.put(key, sorted)
        diskCache?.put(diskKey, JSONArray(sorted), LOGOS_CACHE_TTL_MS)
        return sorted
    }

    private suspend fun resolvePersonId(token: String, id: Int?, name: String, includeAdult: Boolean): Int? {
        if (id != null && id > 0) return id
        val q = name.trim()
        if (q.isEmpty()) return null
        val r = fetchTmdbJson(
            token = token,
            path = "search/person",
            params = mapOf("query" to q, "include_adult" to includeAdult.toString()),
            policy = VeraHttp.VeraCachePolicy(1800, 0),
        )
        val list = if (r.ok) r.json?.optJSONArray("results") else null
        if (list == null || list.length() == 0) return null
        var exact: JSONObject? = null
        var first: JSONObject? = null
        for (i in 0 until list.length()) {
            val p = list.optJSONObject(i) ?: continue
            if (!includeAdult && titleMarkedAdult(p)) continue
            if (first == null) first = p
            if (p.optStr("name").equals(q, ignoreCase = true)) {
                exact = p
                break
            }
        }
        val chosen = exact ?: first
        return chosen?.optInt("id", 0)?.takeIf { it > 0 }
    }

    /** TMDB person bio and portrait (`w300`), resolving by [name] when [id] is omitted. */
    suspend fun personInfo(id: Int?, name: String, includeAdult: Boolean = false): JSONObject? {
        val (token, fp, gen) = authState() ?: return null
        val pid = resolvePersonId(token, id, name, includeAdult) ?: return null
        if (isCurrentAuth(fp, gen)) personCache.get(pid)?.let { return it.takeIf { p -> includeAdult || !titleMarkedAdult(p) } }
        val dRes = fetchTmdbJson(token, "person/$pid", policy = VeraHttp.VeraCachePolicy(1800, 0))
        val d = if (dRes.ok) dRes.json else null
        val dId = d?.optInt("id", 0) ?: 0
        if (d == null || dId <= 0 || (!includeAdult && titleMarkedAdult(d))) return null
        val photoPath = d.optStr("profile_path")
        val out = JSONObject()
            .put("id", dId)
            .put("name", d.optStr("name").ifEmpty { name })
            .put("department", d.optStr("known_for_department"))
            .put("birthday", d.optStr("birthday").ifEmpty { null } ?: JSONObject.NULL)
            .put("deathday", d.optStr("deathday").ifEmpty { null } ?: JSONObject.NULL)
            .put("place", d.optStr("place_of_birth").ifEmpty { null } ?: JSONObject.NULL)
            .put("bio", d.optStr("biography").trim().ifEmpty { null } ?: JSONObject.NULL)
            .put(
                "photo",
                if (TMDB_PATH_RE.matches(photoPath)) "$normalizedImageBase/w300$photoPath" else JSONObject.NULL,
            )
        if (titleMarkedAdult(d)) out.put("adult", true)
        if (isCurrentAuth(fp, gen)) personCache.put(pid, out)
        return out
    }

    /** TMDB network or studio info and logo (`w300`). */
    suspend fun brandInfo(kind: String, id: Int?, name: String): JSONObject? {
        val (token, fp, gen) = authState() ?: return null
        val isNet = kind == "network"
        var bid = id?.takeIf { it > 0 }
        val cleanName = name.trim()
        if (bid == null && !isNet && cleanName.isNotEmpty()) {
            val r = fetchTmdbJson(
                token = token,
                path = "search/company",
                params = mapOf("query" to cleanName),
                policy = VeraHttp.VeraCachePolicy(1800, 0),
            )
            val list = if (r.ok) r.json?.optJSONArray("results") else null
            if (list != null) {
                var hit: JSONObject? = null
                for (i in 0 until list.length()) {
                    val c = list.optJSONObject(i) ?: continue
                    if (c.optStr("name").equals(cleanName, ignoreCase = true)) {
                        hit = c
                        break
                    }
                }
                val chosen = hit ?: list.firstJsonObject()
                bid = chosen?.optInt("id", 0)?.takeIf { it > 0 }
            }
        }
        val resolvedId = bid ?: return null
        val key = (if (isNet) "n:" else "c:") + resolvedId
        if (isCurrentAuth(fp, gen)) brandCache.get(key)?.let { return it }
        val dRes = fetchTmdbJson(
            token = token,
            path = (if (isNet) "network/" else "company/") + resolvedId,
            policy = VeraHttp.VeraCachePolicy(1800, 0),
        )
        val d = if (dRes.ok) dRes.json else null
        val dId = d?.optInt("id", 0) ?: 0
        if (d == null || dId <= 0) return null
        val logoPath = d.optStr("logo_path")
        val out = JSONObject()
            .put("id", dId)
            .put("kind", if (isNet) "network" else "studio")
            .put("name", d.optStr("name").ifEmpty { name })
            .put("headquarters", d.optStr("headquarters").trim().ifEmpty { null } ?: JSONObject.NULL)
            .put("country", d.optStr("origin_country").trim().ifEmpty { null } ?: JSONObject.NULL)
            .put("description", d.optStr("description").trim().ifEmpty { null } ?: JSONObject.NULL)
            .put(
                "logo",
                if (TMDB_PATH_RE.matches(logoPath)) "$normalizedImageBase/w300$logoPath" else JSONObject.NULL,
            )
        if (isCurrentAuth(fp, gen)) brandCache.put(key, out)
        return out
    }

    /** Up to 2 notable people matching [query] using NFKC token-sequence matching and `popularity >= 3.0`. */
    suspend fun searchShortcuts(query: String): List<JSONObject> {
        val (token, _) = authState() ?: return emptyList()
        val needle = unicodeWords(query)
        if (needle.isEmpty()) return emptyList()
        val res = fetchTmdbJson(
            token = token,
            path = "search/person",
            params = mapOf("query" to query, "include_adult" to "false"),
            policy = VeraHttp.VeraCachePolicy(1800, 0),
        )
        val results = if (res.ok) res.json?.optJSONArray("results") else null
        if (results == null) return emptyList()
        val seen = HashSet<String>()
        val out = ArrayList<JSONObject>(2)
        for (i in 0 until results.length()) {
            val p = results.optJSONObject(i) ?: continue
            if (titleMarkedAdult(p)) continue
            val pName = p.optStr("name")
            val nameWords = unicodeWords(pName)
            if (!hasContiguousWords(nameWords, needle)) continue
            val popularity = p.optDouble("popularity", 0.0)
            if (!popularity.isFinite() || popularity < 3.0) continue
            val dedupKey = nameWords.joinToString(" ")
            if (!seen.add(dedupKey)) continue
            val profilePath = p.optStr("profile_path")
            val photo: Any = if (TMDB_PATH_RE.matches(profilePath)) {
                "$normalizedImageBase/w185$profilePath"
            } else {
                JSONObject.NULL
            }
            out.add(
                JSONObject()
                    .put("id", p.optInt("id", 0))
                    .put("name", pName)
                    .put("role", p.optStr("known_for_department").ifEmpty { "Person" })
                    .put("photo", photo),
            )
            if (out.size >= 2) break
        }
        return out
    }

    /**
     * Enriches `(type, id)` items concurrently (`Semaphore(8)`) with TMDB genres, rating, anime flag,
     * votes, and popularity, streaming completed entries via [onBatch].
     */
    suspend fun enrichSearch(
        items: List<Pair<String, String>>,
        onBatch: (Map<String, JSONObject?>) -> Unit,
    ): EnrichSummary {
        if (authState() == null) return EnrichSummary(tmdb = false, failed = 0, total = 0)
        val queue = items.mapNotNull { (type, rawId) ->
            val id = rawId.trim()
            if (IMDB_ID_RE.matches(id)) type to id else null
        }
        if (queue.isEmpty()) return EnrichSummary(tmdb = true, failed = 0, total = 0)
        val genreNames = coroutineScope {
            val movieDef = async { genres("movie") }
            val tvDef = async { genres("tv") }
            val movieMap = movieDef.await()
            val tvMap = tvDef.await()
            if (movieMap.isEmpty() || tvMap.isEmpty()) null
            else HashMap<Int, String>(movieMap.size + tvMap.size).apply {
                putAll(movieMap)
                putAll(tvMap)
            }
        } ?: return EnrichSummary(tmdb = true, failed = queue.size, total = queue.size)
        val failed = AtomicInteger(0)
        val sem = Semaphore(8)
        val batchMutex = Mutex()
        val pendingBatch = LinkedHashMap<String, JSONObject?>()
        var lastFlushAt = System.currentTimeMillis()
        coroutineScope {
            queue.map { (type, id) ->
                async(Dispatchers.IO) {
                    sem.withPermit {
                        currentCoroutineContext().ensureActive()
                        val res = findByImdbDetailed(id)
                        currentCoroutineContext().ensureActive()
                        if (!res.ok) {
                            failed.incrementAndGet()
                            return@withPermit
                        }
                        val hit = pickFindHit(res.json, preferSeries = (type != "movie"))?.second
                        val entry: JSONObject? = if (hit == null) {
                            null
                        } else {
                            val idsArr = hit.optJSONArray("genre_ids")
                            val idList = ArrayList<Int>(idsArr?.length() ?: 0)
                            val expandedGenres = LinkedHashSet<String>()
                            if (idsArr != null) {
                                for (i in 0 until idsArr.length()) {
                                    val gid = idsArr.optInt(i, 0)
                                    if (gid > 0) {
                                        idList.add(gid)
                                        val gName = genreNames[gid]
                                        if (gName != null) {
                                            val parts = SPLIT_GENRES[gName]
                                            if (parts != null) expandedGenres.addAll(parts) else expandedGenres.add(gName)
                                        }
                                    }
                                }
                            }
                            val voteCount = hit.optInt("vote_count", 0)
                            val rawAvg = if (!hit.isNull("vote_average") && hit.opt("vote_average") is Number) {
                                hit.optDouble("vote_average", Double.NaN)
                            } else {
                                Double.NaN
                            }
                            val ratingVal: Any = if (voteCount >= 10 && rawAvg.isFinite()) {
                                Math.round(rawAvg * 10.0) / 10.0
                            } else {
                                JSONObject.NULL
                            }
                            val anime = 16 in idList && hit.optStr("original_language") == "ja"
                            val popularity = hit.optDouble("popularity", 0.0).let { if (it.isFinite()) it else 0.0 }
                            JSONObject()
                                .put("genres", JSONArray(expandedGenres.toList()))
                                .put("rating", ratingVal)
                                .put("anime", anime)
                                .put("votes", voteCount)
                                .put("popularity", popularity)
                        }
                        batchMutex.withLock {
                            pendingBatch[id] = entry
                            val now = System.currentTimeMillis()
                            if (pendingBatch.size >= 8 || now - lastFlushAt >= 120L) {
                                val flush = HashMap(pendingBatch)
                                pendingBatch.clear()
                                lastFlushAt = now
                                onBatch(flush)
                            }
                        }
                    }
                }
            }.awaitAll()
        }
        batchMutex.withLock {
            if (pendingBatch.isNotEmpty()) {
                val flush = HashMap(pendingBatch)
                pendingBatch.clear()
                onBatch(flush)
            }
        }
        return EnrichSummary(tmdb = true, failed = failed.get(), total = queue.size)
    }

    /** Returns `$imageBase/w342{poster_path}` from TMDB `/find/{imdbId}`, or null. */
    suspend fun posterUrl(
        type: String,
        imdbId: String,
        includeAdult: Boolean = false,
        failed: Set<String> = emptySet(),
        fallback: suspend () -> String? = { null },
    ): String? {
        val clean = imdbId.trim()
        if (!IMDB_ID_RE.matches(clean)) return null
        val found = findByImdb(clean) ?: return fallback()
        val hits = orderedFindHits(found, preferSeries = (type != "movie"))
        // A known restriction also rules out the add-on fallback.
        if (!includeAdult && hits.any(::titleMarkedAdult)) return null
        for (hit in hits) {
            val path = hit.optStr("poster_path")
            if (TMDB_PATH_RE.matches(path)) return "$normalizedImageBase/w342$path".takeUnless { it in failed } ?: fallback()
        }
        return fallback()
    }

    /**
     * Coalesced TMDB title bundle shared by More Like This, `videosFor`, and `videosRaw`:
     * `GET /3/{media}/{tmdbId}?append_to_response=keywords,credits,recommendations,similar,videos&include_video_language=en,null`.
     * Uses `REF_COUNTED` coalescing so concurrent callers share one request without cancelling each other, and
     * clears with `cancelInFlight = false` on auth/memory reset so active UI waiters never receive a surprise cancel.
     */
    internal suspend fun moreDetailBundle(
        auth: AuthSnapshot,
        media: String,
        tmdbId: Int,
    ): TmdbFetchResult {
        if (tmdbId <= 0) return TmdbFetchResult(null, 0, "Invalid TMDB id")
        val m = if (media == "movie") "movie" else "tv"
        return moreBundleCache.getOrFetchMapped(
            key = "$m:$tmdbId",
            flightKey = "${auth.fp}:${auth.gen}|$m:$tmdbId",
            fromCached = { TmdbFetchResult(it, 200, null) },
            extractCacheValue = { if (it.ok && isCurrentAuth(auth.fp, auth.gen)) it.json else null },
        ) {
            fetchTmdbJson(
                token = auth.token,
                path = "$m/$tmdbId",
                params = mapOf(
                    "append_to_response" to "keywords,credits,recommendations,similar,videos",
                    "include_video_language" to "en,null",
                ),
                policy = VeraHttp.VeraCachePolicy(1800, 0),
                timeoutMs = 12_000,
            )
        }
    }

    /** Fetches `/3/{media}/{tmdbId}?append_to_response=credits,images,{release_dates|content_ratings}&include_image_language=en,null`. */
    suspend fun detailForAbout(media: String, tmdbId: Int, timeoutMs: Int = 5000): JSONObject? {
        if (tmdbId <= 0) return null
        val (token, _) = authState() ?: return null
        val m = if (media == "movie") "movie" else "tv"
        val extra = if (m == "tv") "credits,images,content_ratings" else "credits,images,release_dates"
        val res = fetchTmdbJson(
            token = token,
            path = "$m/$tmdbId",
            params = mapOf(
                "append_to_response" to extra,
                "include_image_language" to "en,null",
            ),
            policy = VeraHttp.VeraCachePolicy(1800, 0),
            timeoutMs = timeoutMs,
        )
        return if (res.ok) res.json else null
    }

    private fun rawTmdbReviewsDiskKey(kind: String, resolvedId: Int, fp: String): String =
        "tmdb:reviews:v1:$kind:$resolvedId:t$fp"

    /**
     * Resolves TMDB id (when [knownTmdbId] is null) and fetches TMDB user reviews.
     * On a 404 for a caller-supplied [knownTmdbId] (e.g. stale catalog ID), falls back once to `/find`
     * when [imdbId] is available. Maps HTTP 401 to `"TMDB didn't accept your key"` and other non-200 codes to `"TMDB $code"`.
     */
    suspend fun lookupTmdbIdAndReviews(
        media: String,
        imdbId: String?,
        knownTmdbId: Int?,
    ): Triple<JSONObject?, Int?, String?> {
        val (token, fp) = authState() ?: return Triple(null, knownTmdbId, null)
        val kind = if (media == "movie") "movie" else "tv"
        val cleanImdb = imdbId?.trim()?.takeIf { IMDB_ID_RE.matches(it) }

        suspend fun resolveViaFind(): Pair<Int?, String?> {
            if (cleanImdb == null) return null to null
            val findRes = findByImdbDetailed(cleanImdb)
            if (!findRes.ok) return null to (findRes.errorText ?: "TMDB could not be reached")
            val hit = findRes.json
                ?.optJSONArray(if (kind == "movie") "movie_results" else "tv_results")
                .firstJsonObject()
            return hit?.optInt("id", 0)?.takeIf { it > 0 } to null
        }

        suspend fun fetchForId(resolvedId: Int): Pair<TmdbFetchResult?, JSONObject?> {
            val diskKey = rawTmdbReviewsDiskKey(kind, resolvedId, fp)
            diskCache?.getJsonObject(diskKey)?.let { cached ->
                return null to cached
            }
            val revRes = fetchTmdbJson(
                token = token,
                path = "$kind/$resolvedId/reviews",
                params = mapOf("language" to "en-US", "page" to "1"),
                policy = VeraHttp.VeraCachePolicy(1800, 0),
            )
            if (revRes.ok && revRes.json != null) {
                diskCache?.put(diskKey, revRes.json, REVIEWS_CACHE_TTL_MS)
                return revRes to revRes.json
            }
            return revRes to null
        }

        val suppliedId = knownTmdbId?.takeIf { it > 0 }
        if (suppliedId != null) {
            val (revRes, json) = fetchForId(suppliedId)
            if (json != null) return Triple(json, suppliedId, null)
            if (revRes?.code == 404 && cleanImdb != null) {
                val (foundId, findErr) = resolveViaFind()
                if (findErr != null) return Triple(null, null, findErr)
                if (foundId == null) return Triple(null, null, null)
                if (foundId != suppliedId) {
                    val (retryRes, retryJson) = fetchForId(foundId)
                    if (retryJson != null) return Triple(retryJson, foundId, null)
                    return Triple(null, foundId, retryRes?.errorText ?: "TMDB could not be reached")
                }
            }
            return Triple(null, suppliedId, revRes?.errorText ?: "TMDB could not be reached")
        }

        val (foundId, findErr) = resolveViaFind()
        if (findErr != null) return Triple(null, null, findErr)
        val resolvedId = foundId ?: return Triple(null, null, null)
        val (revRes, json) = fetchForId(resolvedId)
        if (json != null) return Triple(json, resolvedId, null)
        return Triple(null, resolvedId, revRes?.errorText ?: "TMDB could not be reached")
    }

    /**
     * Resolves minimum content age (`US` then `GB`) via `ratingAge`, supporting `tt\d+` and `tmdb:<n>`.
     * Throws [IOException] on transient 401/429/5xx/network failure so callers don't mistake outages for Unrated;
     * another 4xx (such as 404) is treated as no rating (`null`).
     */
    suspend fun contentAge(type: String, id: String): Int? {
        val clean = id.trim()
        val (token, _) = authState() ?: return null
        val direct = TMDB_ID_RE.matchEntire(clean)
        val kind: String
        val tmdbId: Int
        if (direct != null) {
            kind = if (type == "movie") "movie" else "tv"
            tmdbId = direct.groupValues[1].toIntOrNull()?.takeIf { it > 0 } ?: return null
        } else if (IMDB_ID_RE.matches(clean)) {
            val findRes = findByImdbDetailed(clean)
            if (!findRes.ok) {
                if (ageNoData(findRes)) return null
                throw failureException(findRes)
            }
            val hit = pickFindHit(findRes.json, preferSeries = (type != "movie")) ?: return null
            kind = hit.first
            tmdbId = hit.second.optInt("id", 0).takeIf { it > 0 } ?: return null
        } else {
            return null
        }
        return if (kind == "tv") {
            val r = fetchTmdbJson(token, "tv/$tmdbId/content_ratings", policy = VeraHttp.VeraCachePolicy(1800, 0))
            if (!r.ok || r.json == null) {
                if (ageNoData(r)) return null
                throw failureException(r)
            }
            val rows = r.json.optJSONArray("results") ?: return null
            var usRow: JSONObject? = null
            var gbRow: JSONObject? = null
            for (i in 0 until rows.length()) {
                val row = rows.optJSONObject(i) ?: continue
                val cc = row.optStr("iso_3166_1")
                if (cc == "US" && usRow == null) usRow = row
                else if (cc == "GB" && gbRow == null) gbRow = row
            }
            when {
                usRow != null -> ratingAge("us", usRow.optStr("rating"))
                gbRow != null -> ratingAge("uk", gbRow.optStr("rating"))
                else -> null
            }
        } else {
            val r = fetchTmdbJson(token, "movie/$tmdbId/release_dates", policy = VeraHttp.VeraCachePolicy(1800, 0))
            if (!r.ok || r.json == null) {
                if (ageNoData(r)) return null
                throw failureException(r)
            }
            val countries = r.json.optJSONArray("results") ?: return null
            fun pickCert(cc: String): String? {
                for (i in 0 until countries.length()) {
                    val country = countries.optJSONObject(i) ?: continue
                    if (country.optStr("iso_3166_1") != cc) continue
                    val dates = country.optJSONArray("release_dates") ?: continue
                    for (j in 0 until dates.length()) {
                        val rel = dates.optJSONObject(j) ?: continue
                        val cert = rel.optStr("certification")
                        if (cert.isNotEmpty()) return cert
                    }
                }
                return null
            }
            val us = pickCert("US")
            if (us != null) ratingAge("us", us) else pickCert("GB")?.let { ratingAge("uk", it) }
        }
    }

    private fun ageNoData(res: TmdbFetchResult): Boolean =
        res.code in 400..499 && res.code != 401 && res.code != 429

    private fun failureException(res: TmdbFetchResult): IOException = when {
        res.code == 401 -> TmdbUnauthorizedException()
        res.code > 0 -> IOException("TMDB ${res.code}")
        else -> IOException("TMDB could not be reached")
    }

    companion object {
        private const val GENRE_TTL_MS = 3_600_000L
        private const val REVIEWS_CACHE_TTL_MS = 3L * 86_400_000L
        private const val IMDB_CACHE_TTL_MS = 30L * 86_400_000L
        private const val LOGOS_CACHE_TTL_MS = 7L * 86_400_000L
        private const val MORE_BUNDLE_TTL_MS = 5L * 60_000L

        private val WORD_TOKENS_RE = Regex("[\\p{L}\\p{Nd}\\p{Nl}\\p{No}]+")
        private val TMDB_ID_RE = Regex("^tmdb:(\\d+)$")

        private val SPLIT_GENRES = mapOf(
            "Action & Adventure" to listOf("Action", "Adventure"),
            "Sci-Fi & Fantasy" to listOf("Science Fiction", "Fantasy"),
            "War & Politics" to listOf("War", "Politics"),
        )

        private fun unicodeWords(value: String): List<String> {
            val normalized = Normalizer.normalize(value, Normalizer.Form.NFKC).lowercase(Locale.US)
            return WORD_TOKENS_RE.findAll(normalized).map { it.value }.toList()
        }

        private fun hasContiguousWords(haystack: List<String>, needle: List<String>): Boolean {
            if (needle.isEmpty() || haystack.size < needle.size) return false
            for (start in 0..(haystack.size - needle.size)) {
                var ok = true
                for (j in needle.indices) {
                    if (haystack[start + j] != needle[j]) {
                        ok = false
                        break
                    }
                }
                if (ok) return true
            }
            return false
        }
    }
}
