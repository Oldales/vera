package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native title-page "About & Cast" client mirroring `veraAbout` in `dxbi.plugin.js`:
 * Cinemeta base metadata (TMDB asked concurrently) -> TMDB enrichment -> [VeraTvdbClient] fallback ->
 * TVMaze series fallback -> Vera Catalog prefill, persisted to [diskCache] for 3 days when `keep == true`
 * and no source failed; answers made while a source failed are kept 30 minutes in RAM via [CoalescedCache].
 * For anime, AniList's main studio is moved to the front of `companies`.
 */
class VeraAboutClient(
    private val settings: () -> PluginSettings,
    private val tmdb: VeraTmdbClient,
    private val tvdb: VeraTvdbClient,
    private val diskCache: VeraDiskCache?,
    private val cinemetaBase: String = "https://v3-cinemeta.strem.io",
    private val tvmazeBase: String = "https://api.tvmaze.com",
    private val imageBase: String = "https://image.tmdb.org/t/p",
    private val anilistUrl: String = "https://graphql.anilist.co",
    private val clientOverride: OkHttpClient? = null,
    private val clock: () -> Long = System::currentTimeMillis,
    private val catalog: VeraCatalogClient? = null,
) {
    private val normalizedCinemeta = cinemetaBase.trimEnd('/')
    private val normalizedTvmaze = tvmazeBase.trimEnd('/')
    private val normalizedImageBase = imageBase.trimEnd('/')

    private data class AboutOutcome(val json: JSONObject?, val cacheInRecent: Boolean)

    private val workScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** Short-lived RAM cache (30 min, max 64) for shaky-but-keep answers, plus ref-counted flight coalescing. */
    private val recentCache = CoalescedCache<String, JSONObject>(
        maxSize = 64,
        defaultTtlMs = SHORT_TTL_MS,
        mode = CoalescingMode.REF_COUNTED,
        clock = clock,
        workScope = workScope,
    )

    /** Cached AniList main-studio lookups (7 days, RAM + disk) so anime cards don't re-hit AniList's 30 req/min limit. */
    private val aniStudioCache = CoalescedCache<String, List<String>>(
        maxSize = 128,
        defaultTtlMs = ANILIST_STUDIO_TTL_MS,
        mode = CoalescingMode.DETACHED_SHARED,
        clock = clock,
        workScope = workScope,
    )

    @Volatile
    private var anilistCooldownUntilMs: Long = 0L

    private val earlyLock = Any()
    private val earlyFetchSeq = java.util.concurrent.atomic.AtomicLong(0L)
    private val activeEarlyFetchId = HashMap<String, Long>()
    private val earlySnapshots = HashMap<String, JSONObject>()
    private val earlyListeners = HashMap<String, MutableList<(JSONObject) -> Unit>>()

    /** Clears short-lived in-memory About answers and cancels in-flight shared fetches. */
    fun clearMemory() {
        anilistCooldownUntilMs = 0L
        recentCache.clear(cancelInFlight = true)
        aniStudioCache.clear(cancelInFlight = true)
        synchronized(earlyLock) {
            activeEarlyFetchId.clear()
            earlySnapshots.clear()
            earlyListeners.clear()
        }
    }

    /**
     * Fetches and merges About metadata for `type` (`"movie"` or `"series"`) and IMDb `id` (`tt\d+`),
     * returning `null` for invalid inputs or when Cinemeta yields no `meta`.
     *
     * When [onEarly] is supplied and About is about to wait on secondary sources (TVDB, TVMaze, AniList)
     * after TMDB already answered, [onEarly] is invoked once with the TMDB snapshot (still gated by
     * [includeAdult] / [titleMarkedAdult]) so the title page can render its hero and metadata immediately.
     */
    suspend fun about(
        type: String,
        id: String,
        defaultAudience: Boolean = false,
        includeAdult: Boolean = false,
        onEarly: ((JSONObject) -> Unit)? = null,
    ): JSONObject? {
        val guardedEarly = onEarly?.let { cb ->
            { snap: JSONObject ->
                if (includeAdult || !titleMarkedAdult(snap)) cb(snap)
            }
        }
        // A shared fetch cancelled under us by clearMemory() on a key change retries once with fresh keys.
        val answer = try {
            aboutOnce(type, id, defaultAudience, guardedEarly)
        } catch (ce: CancellationException) {
            currentCoroutineContext().ensureActive()
            aboutOnce(type, id, defaultAudience, guardedEarly)
        }
        return answer?.takeIf { includeAdult || !titleMarkedAdult(it) }
    }

    private suspend fun aboutOnce(
        type: String,
        id: String,
        defaultAudience: Boolean = false,
        onEarly: ((JSONObject) -> Unit)? = null,
    ): JSONObject? {
        val cleanId = id.trim()
        if (!IMDB_ID_RE.matches(cleanId) || (type != "movie" && type != "series")) return null

        val cfg = settings()
        val tmdbToken = cfg.tmdbKey.trim()
        val tvdbKey = cfg.tvdbKey.trim()
        val tmdbFp = VeraPluginSettings.fingerprint(tmdbToken)
        val tvdbFp = VeraPluginSettings.fingerprint(tvdbKey)

        val cacheKey = buildString {
            append("veraAbout:v10:").append(type).append(':').append(cleanId)
            if (tmdbToken.isNotEmpty()) append(":t").append(tmdbFp)
            if (tvdbKey.isNotEmpty()) append(":v").append(tvdbFp)
        }
        withContext(Dispatchers.IO) { diskCache?.getJsonObject(cacheKey) }?.let { return it }

        var existingEarly: JSONObject? = null
        if (onEarly != null) {
            synchronized(earlyLock) {
                existingEarly = earlySnapshots[cacheKey]
                if (existingEarly == null) {
                    earlyListeners.getOrPut(cacheKey) { ArrayList() }.add(onEarly)
                }
            }
            existingEarly?.let { onEarly(it) }
        }
        return try {
            recentCache.getOrFetchMapped(
                key = cacheKey,
                fromCached = { AboutOutcome(it, cacheInRecent = true) },
                extractCacheValue = { outcome -> if (outcome.cacheInRecent) outcome.json else null },
            ) {
                fetch(type, cleanId, tmdbToken, tvdbKey, cacheKey, defaultAudience)
            }.json
        } finally {
            if (onEarly != null && existingEarly == null) {
                synchronized(earlyLock) {
                    val list = earlyListeners[cacheKey]
                    if (list != null) {
                        list.remove(onEarly)
                        if (list.isEmpty()) earlyListeners.remove(cacheKey)
                    }
                }
            }
        }
    }

    private fun publishEarly(cacheKey: String, fetchId: Long, snapshot: JSONObject) {
        val listeners = synchronized(earlyLock) {
            if (activeEarlyFetchId[cacheKey] != fetchId) return
            earlySnapshots[cacheKey] = snapshot
            earlyListeners[cacheKey]?.toList().orEmpty()
        }
        for (cb in listeners) {
            try {
                cb(snapshot)
            } catch (_: Throwable) {
                // Best-effort UI hint; never abort About fetch
            }
        }
    }

    private suspend fun fetch(
        type: String,
        cleanId: String,
        tmdbToken: String,
        tvdbKey: String,
        cacheKey: String,
        defaultAudience: Boolean,
    ): AboutOutcome = coroutineScope {
        val fetchId = earlyFetchSeq.incrementAndGet()
        synchronized(earlyLock) {
            activeEarlyFetchId[cacheKey] = fetchId
            earlySnapshots.remove(cacheKey)
        }
        val shaky = AtomicBoolean(false)
        val started = clock()
        val mediaKind = if (type == "movie") "movie" else "tv"
        val catalogAhead = catalog?.let { c ->
            workScope.async {
                val res = c.fetchTitleIntelStatus(cleanId)
                val matched = res.title?.takeIf { it.optStr("media") == mediaKind }
                VeraCatalogClient.TitleIntelResult(matched, res.failed)
            }
        }
        val tmdbAhead = if (tmdbToken.isNotEmpty()) workScope.async { tmdbLookup(type, cleanId, catalogAhead, defaultAudience) } else null
        val tvdbAhead = if (tvdbKey.isNotEmpty()) {
            workScope.async(start = CoroutineStart.LAZY) {
                tvdb.tvdbLookup(type, cleanId, shaky) {
                    catalogAhead?.let { def ->
                        withTimeoutOrNull(400L) { def.await() }?.title?.optInt("tvdbId", 0)?.takeIf { it > 0 }
                    }
                }
            }
        } else null
        // When static catalog title intel resolves early and reports `isAnime = true`, start TVDB immediately
        // in parallel with TMDB instead of waiting for TMDB or the 1.5 s hedge.
        val animeTvdbStart = if (tvdbAhead != null && tmdbAhead != null && catalogAhead != null) {
            launch {
                val isCatAnime = try {
                    catalogAhead.await().title?.optBoolean("isAnime", false) == true
                } catch (ce: CancellationException) {
                    throw ce
                } catch (_: Throwable) {
                    false
                }
                if (isCatAnime) tvdbAhead.start()
            }
        } else null
        val hedge = when {
            tvdbAhead == null -> null
            tmdbAhead == null -> launch { tvdbAhead.start() }
            else -> launch {
                delay(TMDB_SLOW_MS)
                if (!tmdbAhead.isCompleted) tvdbAhead.start()
            }
        }
        try {
            build(type, cleanId, cacheKey, fetchId, shaky, started, tmdbAhead, tvdbAhead, catalogAhead)
        } finally {
            animeTvdbStart?.cancel()
            hedge?.cancel()
            catalogAhead?.cancel()
            tmdbAhead?.cancel()
            tvdbAhead?.cancel()
            synchronized(earlyLock) {
                if (activeEarlyFetchId[cacheKey] == fetchId) {
                    activeEarlyFetchId.remove(cacheKey)
                    earlySnapshots.remove(cacheKey)
                }
            }
        }
    }

    /** A textless poster for the title page's hero, and a small copy of it to compare with the card's poster. */
    internal class HeroCandidate(val url: String, val thumb: String, val width: Double, val score: Double)

    private class TmdbLookup(val found: JSONObject?, val hitId: Int?, val info: JSONObject?)

    private suspend fun tmdbLookup(
        type: String,
        cleanId: String,
        catalogAhead: Deferred<VeraCatalogClient.TitleIntelResult>? = null,
        defaultAudience: Boolean = false,
    ): TmdbLookup = coroutineScope {
        val kind = if (type == "movie") "movie" else "tv"
        val cachedId = catalog?.resolveCachedTmdbId(cleanId, kind)
            ?: (if (defaultAudience && catalog?.staticEnabled() == true) catalog.resolveCachedOrDiskStaticTmdbId(kind, cleanId) else null)
            ?: tmdb.cachedTmdbIdForImdb(cleanId, kind)
        if (cachedId != null) {
            val info = tmdb.detailForAbout(kind, cachedId, timeoutMs = 5000)
            if (info != null) return@coroutineScope TmdbLookup(JSONObject(), cachedId, info)
            // Cached ID may be stale or deleted on TMDB: fall back once to `/find`.
        }
        // Warm `/s/v1/ids.json` lazily once per 24h for default audience only (`CatalogStaticSpec.staticIdMapAllowed`).
        val idMapWarmJob = if (defaultAudience && cachedId == null && catalog?.staticEnabled() == true) {
            launch { catalog.ensureStaticIdMap() }
        } else null
        try {
            val findDef = async { withTimeoutOrNull(FIND_TIMEOUT_MS) { tmdb.findByImdb(cleanId) } }
            var triedCatId: Int? = cachedId
            if (catalogAhead != null) {
                // Race static/catalog title intel against TMDB `/find`: whichever yields a valid TMDB ID first
                // immediately fires `detailForAbout`, cutting cold latency whenever Cloudflare edge beats `/find`.
                val first = select<Pair<String, Any?>> {
                    findDef.onAwait { "find" to it }
                    catalogAhead.onAwait { "cat" to it }
                }
                if (first.first == "cat") {
                    val catId = (first.second as? VeraCatalogClient.TitleIntelResult)?.title
                        ?.takeIf { it.optStr("media") == kind }
                        ?.optInt("tmdbId", 0)
                        ?.takeIf { it > 0 && it != triedCatId }
                    if (catId != null) {
                        triedCatId = catId
                        val info = tmdb.detailForAbout(kind, catId, timeoutMs = 5000)
                        if (info != null) {
                            findDef.cancel()
                            return@coroutineScope TmdbLookup(JSONObject(), catId, info)
                        }
                    }
                }
            }
            val found = findDef.await()
            val hit = found
                ?.optJSONArray(if (kind == "movie") "movie_results" else "tv_results")
                .firstJsonObject()
            val hitId = hit?.optInt("id", 0)?.takeIf { it > 0 }
            val info = if (hitId != null && hitId != triedCatId) tmdb.detailForAbout(kind, hitId, timeoutMs = 5000) else null
            TmdbLookup(found, hitId, info)
        } finally {
            idMapWarmJob?.cancel()
        }
    }

    private suspend fun build(
        type: String,
        cleanId: String,
        cacheKey: String,
        fetchId: Long,
        shaky: AtomicBoolean,
        started: Long,
        tmdbAhead: Deferred<TmdbLookup>?,
        tvdbAhead: Deferred<JSONObject?>?,
        catalogAhead: Deferred<VeraCatalogClient.TitleIntelResult>? = null,
    ): AboutOutcome {
        val cinemetaPolicy = VeraHttp.VeraCachePolicy(
            maxAgeSeconds = if (type == "series") 900 else 1800,
            staleOnErrorSeconds = 604800,
        )
        val cinemeta = getJsonObject("$normalizedCinemeta/meta/$type/$cleanId.json", timeoutMs = 7000, shaky = shaky, policy = cinemetaPolicy)
        val meta = cinemeta?.optJSONObject("meta") ?: return AboutOutcome(null, cacheInRecent = false)

        val writers = splitList(meta, "writer").take(4)
        var creators = if (type == "series") splitList(meta, "creator").take(8) else emptyList()
        var status = meta.optRawStrOrNull("status")
        var released = meta.optRawStrOrNull("released")
        var country = meta.optRawStrOrNull("country")
        val awards = meta.optRawStrOrNull("awards")

        val tmdbPosters = ArrayList<HeroCandidate>()
        var tvdbPosters: List<HeroCandidate> = emptyList()
        val posterText = JSONObject()
        var logo: String? = null
        var tmdbScore: String? = null
        var certification: String? = null
        val seasonPosters = LinkedHashMap<String, String>()
        val networks = ArrayList<JSONObject>()
        val companies = ArrayList<JSONObject>()
        var tmdbOriginCountries: List<String> = emptyList()
        var movieRelease: VeraTitleMetadata.ReleaseInfo? = null
        var directorItems: List<JSONObject> = emptyList()
        var creatorItems: List<JSONObject> = emptyList()
        var cast: List<JSONObject> = splitList(meta, "cast").take(15).map { name ->
            personJson(id = null, name = name, character = null, photo = null, includeCharacter = true)
        }

        var anime = splitList(meta, "genres").any { it.equals("animation", ignoreCase = true) } &&
            JAPAN_RE.containsMatchIn(country.orEmpty())

        var keep = true

        // 1st source: TMDB
        val ahead = when {
            tmdbAhead == null -> null
            tvdbAhead == null -> tmdbAhead.await()
            else -> withTimeoutOrNull((TMDB_PATIENCE_MS - (clock() - started)).coerceAtLeast(1L)) { tmdbAhead.await() }
                ?: run {
                    tmdbAhead.cancel()
                    shaky.set(true)
                    keep = false
                    null
                }
        }
        if (ahead != null) {
            val found = ahead.found
            val hitId = ahead.hitId
            val info = ahead.info
            val credits = info?.optJSONObject("credits")

            if (info != null) {
                val genres = info.optJSONArray("genres")
                val animation = genres != null && (0 until genres.length()).any { genres.optJSONObject(it)?.optInt("id", 0) == 16 }
                val oc = info.optJSONArray("origin_country")
                if (oc != null && oc.length() > 0) {
                    tmdbOriginCountries = (0 until oc.length()).mapNotNull {
                        if (oc.isNull(it)) null else oc.optString(it).trim().takeIf { s -> s.isNotEmpty() }
                    }
                }
                val japanese = info.optStr("original_language") == "ja" || (oc != null && (0 until oc.length()).any { oc.optString(it) == "JP" })
                anime = animation && japanese
                if (type == "movie") {
                    movieRelease = VeraTitleMetadata.extractMovieRelease(info, released)
                }
                val vc = info.optDouble("vote_count", 0.0)
                val va = info.optDouble("vote_average", 0.0)
                if (vc >= 10.0 && va.isFinite() && va > 0.0) {
                    val rounded = Math.round(va * 10.0) / 10.0
                    tmdbScore = String.format(Locale.US, "%.1f", rounded)
                }

                if (type == "series") {
                    val createdBy = info.optJSONArray("created_by")
                    if (createdBy != null && createdBy.length() > 0) {
                        val creatorNames = ArrayList<String>(createdBy.length())
                        val cItems = ArrayList<JSONObject>(6)
                        for (i in 0 until createdBy.length()) {
                            val p = createdBy.optJSONObject(i) ?: continue
                            val pName = p.optNonBlank("name") ?: continue
                            creatorNames.add(pName)
                            if (cItems.size < 6) {
                                val pp = p.optStr("profile_path")
                                cItems.add(
                                    personJson(
                                        id = p.optInt("id", 0).takeIf { it > 0 },
                                        name = pName,
                                        character = null,
                                        photo = if (TMDB_PATH_RE.matches(pp)) "$normalizedImageBase/w185$pp" else null,
                                        includeCharacter = false,
                                    ),
                                )
                            }
                        }
                        if (creatorNames.isNotEmpty()) creators = creatorNames
                        creatorItems = cItems
                    }
                    info.optRawStrOrNull("status")?.let { status = it }
                    if (released.isNullOrEmpty()) {
                        info.optRawStrOrNull("first_air_date")?.let { released = it }
                    }
                    if (country.isNullOrEmpty()) {
                        info.optJSONArray("origin_country")?.let { ocArr ->
                            country = (0 until ocArr.length())
                                .mapNotNull { if (ocArr.isNull(it)) null else ocArr.opt(it)?.toString() }
                                .joinToString(", ")
                        }
                    }
                    info.optJSONArray("seasons")?.let { seasons ->
                        for (i in 0 until seasons.length()) {
                            val s = seasons.optJSONObject(i) ?: continue
                            val num = VeraTvdbClient.intOrNull(s, "season_number") ?: continue
                            val pp = s.optStr("poster_path")
                            if (TMDB_PATH_RE.matches(pp)) {
                                seasonPosters[num.toString()] = "$normalizedImageBase/w342$pp"
                            }
                        }
                    }
                    info.optJSONArray("networks")?.let { nets ->
                        for (i in 0 until nets.length()) {
                            val n = nets.optJSONObject(i) ?: continue
                            val nName = n.optNonBlank("name") ?: continue
                            val lp = n.optStr("logo_path")
                            addBrand(
                                networks,
                                brandJson(
                                    id = n.optInt("id", 0).takeIf { it > 0 },
                                    kind = "network",
                                    name = nName,
                                    logo = if (TMDB_PATH_RE.matches(lp)) "$normalizedImageBase/w300$lp" else null,
                                    country = n.optStr("origin_country").ifEmpty { null },
                                ),
                            )
                        }
                    }
                }

                info.optJSONArray("production_companies")?.let { prod ->
                    val withLogos = ArrayList<JSONObject>()
                    val withoutLogos = ArrayList<JSONObject>()
                    for (i in 0 until prod.length()) {
                        val c = prod.optJSONObject(i) ?: continue
                        c.optNonBlank("name") ?: continue
                        val lp = c.optStr("logo_path")
                        if (TMDB_PATH_RE.matches(lp)) withLogos.add(c) else withoutLogos.add(c)
                    }
                    for (c in (withLogos + withoutLogos).take(6)) {
                        val cName = c.optStr("name")
                        val lp = c.optStr("logo_path")
                        addBrand(
                            companies,
                            brandJson(
                                id = c.optInt("id", 0).takeIf { it > 0 },
                                kind = "company",
                                name = cName,
                                logo = if (TMDB_PATH_RE.matches(lp)) "$normalizedImageBase/w300$lp" else null,
                                country = c.optStr("origin_country").ifEmpty { null },
                            ),
                        )
                    }
                }
            }

            if (found == null || (hitId != null && credits == null)) keep = false

            val posters = info?.optJSONObject("images")?.optJSONArray("posters")
            if (posters != null) {
                for (i in 0 until posters.length()) {
                    val p = posters.optJSONObject(i) ?: continue
                    val path = p.optStr("file_path")
                    if (!TMDB_PATH_RE.matches(path)) continue
                    val worded = p.optStr("iso_639_1").isNotEmpty()
                    if (posterText.length() < POSTER_TEXT_MAX) posterText.put(path.removePrefix("/"), worded)
                    if (worded) continue
                    val w = p.optDouble("width", 0.0)
                    val ar = p.optDouble("aspect_ratio", 0.0)
                    if (!w.isFinite() || w < 600.0 || !ar.isFinite() || ar <= 0.6 || ar >= 0.72) continue
                    val va = p.optDouble("vote_average", 0.0).let { if (it.isFinite()) it else 0.0 }
                    val vc = p.optDouble("vote_count", 0.0).let { if (it.isFinite()) it else 0.0 }
                    val score = (if (w >= 1000.0) 100.0 else 0.0) + (va * vc) / (vc + 3.0) + w / 1_000_000.0
                    tmdbPosters += HeroCandidate("$normalizedImageBase/w780$path", "$normalizedImageBase/w185$path", w, score)
                }
                tmdbPosters.sortByDescending { it.score }
            }

            val tmdbLogos = info?.optJSONObject("images")?.optJSONArray("logos")
            if (tmdbLogos != null) {
                val eligible = ArrayList<Triple<Int, Double, String>>()
                for (i in 0 until tmdbLogos.length()) {
                    val l = tmdbLogos.optJSONObject(i) ?: continue
                    val path = l.optStr("file_path")
                    val lang = l.optStr("iso_639_1")
                    if (!TMDB_PATH_RE.matches(path) || !path.endsWith(".png", ignoreCase = true)) continue
                    if (lang.isNotEmpty() && lang != "en") continue
                    val langRank = if (lang == "en") 0 else 1
                    val va = l.optDouble("vote_average", 0.0).let { if (it.isFinite()) it else 0.0 }
                    eligible.add(Triple(langRank, va, path))
                }
                eligible.sortWith(compareBy<Triple<Int, Double, String>> { it.first }.thenByDescending { it.second })
                eligible.firstOrNull()?.let { logo = "$normalizedImageBase/w500${it.third}" }
            }

            if (info != null) {
                certification = if (type == "series") {
                    val rows = info.optJSONObject("content_ratings")?.optJSONArray("results")
                    var usCert: String? = null
                    var anyCert: String? = null
                    if (rows != null) {
                        for (i in 0 until rows.length()) {
                            val r = rows.optJSONObject(i) ?: continue
                            val rating = r.optStr("rating").trim()
                            if (rating.isEmpty()) continue
                            if (r.optStr("iso_3166_1") == "US" && usCert == null) usCert = rating
                            if (anyCert == null) anyCert = rating
                        }
                    }
                    usCert ?: anyCert
                } else {
                    extractTmdbMovieCert(info.optJSONObject("release_dates")?.optJSONArray("results"))
                }
            }

            val rawCast = credits?.optJSONArray("cast")
            if (rawCast != null && rawCast.length() > 0) {
                val mappedCast = ArrayList<JSONObject>(18)
                for (i in 0 until minOf(rawCast.length(), 18)) {
                    val c = rawCast.optJSONObject(i) ?: continue
                    val cName = c.optStr("name")
                    if (cName.isEmpty()) continue
                    val pp = c.optStr("profile_path")
                    mappedCast.add(
                        personJson(
                            id = c.optInt("id", 0).takeIf { it > 0 },
                            name = cName,
                            character = c.optStr("character").ifEmpty { null },
                            photo = if (TMDB_PATH_RE.matches(pp)) "$normalizedImageBase/w185$pp" else null,
                            includeCharacter = true,
                        ),
                    )
                }
                cast = mappedCast
            }

            val rawCrew = credits?.optJSONArray("crew")
            if (rawCrew != null) {
                val dirs = ArrayList<JSONObject>(4)
                for (i in 0 until rawCrew.length()) {
                    val c = rawCrew.optJSONObject(i) ?: continue
                    if (c.optStr("job") != "Director") continue
                    val cName = c.optStr("name")
                    if (cName.isEmpty()) continue
                    val pp = c.optStr("profile_path")
                    dirs.add(
                        personJson(
                            id = c.optInt("id", 0).takeIf { it > 0 },
                            name = cName,
                            character = null,
                            photo = if (TMDB_PATH_RE.matches(pp)) "$normalizedImageBase/w185$pp" else null,
                            includeCharacter = false,
                        ),
                    )
                    if (dirs.size >= 4) break
                }
                if (dirs.isNotEmpty()) directorItems = dirs
            }
        }

        // 2nd source: TheTVDB v4
        val wideTmdbPosters = tmdbPosters.count { it.width >= 1000.0 }
        val weakPoster = wideTmdbPosters < 2
        val needsTvdb = weakPoster ||
            anime ||
            logo == null ||
            cast.none { !it.isNull("photo") } ||
            (type == "series" && (seasonPosters.isEmpty() || networks.isEmpty())) ||
            (type == "movie" && companies.isEmpty()) ||
            ahead == null
        val searchName = meta.optNonBlank("name")
        val willRunTvdb = tvdbAhead != null && needsTvdb
        val willRunTvMaze = type == "series" && (seasonPosters.isEmpty() || cast.none { !it.isNull("photo") } || networks.isEmpty())
        val willRunAniListEarly = anime && companies.size > 1 && searchName != null

        // Look up the main studio in parallel with TVDB / TVMaze instead of serially after them: from the static
        // catalog when it has it, else from AniList.
        val aniStudiosAhead = if (willRunAniListEarly) {
            workScope.async { mainStudiosOf(searchName!!, catalogAhead) }
        } else null

        // Start TVDB immediately once TMDB has answered so the 350 ms catalog adult-guard wait below
        // never delays TVDB (they overlap in parallel).
        if (willRunTvdb) tvdbAhead!!.start()

        // Two-step About: when TMDB already answered and we are about to wait on TVDB, TVMaze, or AniList,
        // wait briefly (up to 350 ms) for `catalogAhead` so a title marked adult only in the catalog never
        // flashes before being withheld when 18+ is off; if `catalogAhead` takes longer, emit as soon as
        // it completes (unless final About has already finished).
        val finalReached = AtomicBoolean(false)
        var lateEarlyJob: kotlinx.coroutines.Job? = null
        if (ahead?.info != null && (willRunTvdb || willRunTvMaze || willRunAniListEarly)) {
            if (catalogAhead != null && !catalogAhead.isCompleted) {
                withTimeoutOrNull(350L) { runCatching { catalogAhead.await() } }
            }
            if (catalogAhead == null || catalogAhead.isCompleted) {
                val completedCatTitle = if (catalogAhead != null) {
                    runCatching { catalogAhead.await().title }.getOrNull()
                } else null
                val earlyOut = buildEarlyAboutSnapshot(
                    type = type,
                    meta = meta,
                    ahead = ahead,
                    completedCatTitle = completedCatTitle,
                    writers = writers,
                    creators = creators,
                    status = status,
                    released = released,
                    country = country,
                    awards = awards,
                    tmdbPosters = tmdbPosters,
                    posterText = posterText,
                    logo = logo,
                    tmdbScore = tmdbScore,
                    certification = certification,
                    seasonPosters = seasonPosters,
                    anime = anime,
                    networks = networks,
                    companies = companies,
                    tmdbOriginCountries = tmdbOriginCountries,
                    directorItems = directorItems,
                    creatorItems = creatorItems,
                    cast = cast,
                    movieRelease = movieRelease,
                    includeHeroPosters = !willRunTvdb || !weakPoster,
                    tvdbPending = willRunTvdb,
                )
                publishEarly(cacheKey, fetchId, earlyOut)
            } else {
                // Snapshot pre-enrichment state before TVDB / TVMaze / AniList mutate lists so a slow
                // catalog shard can still emit an early About safely once it settles.
                val snapCreators = creators.toList()
                val snapStatus = status
                val snapReleased = released
                val snapCountry = country
                val snapTmdbPosters = tmdbPosters.toList()
                val snapPosterText = JSONObject(posterText.toString())
                val snapLogo = logo
                val snapSeasonPosters = LinkedHashMap(seasonPosters)
                val snapAnime = anime
                val snapNetworks = networks.toList()
                val snapCompanies = companies.toList()
                val snapCast = cast.toList()
                lateEarlyJob = workScope.launch {
                    val catRes = try {
                        catalogAhead.await()
                    } catch (ce: CancellationException) {
                        throw ce
                    } catch (_: Throwable) {
                        return@launch
                    }
                    if (finalReached.get()) return@launch
                    val earlyOut = buildEarlyAboutSnapshot(
                        type = type,
                        meta = meta,
                        ahead = ahead,
                        completedCatTitle = catRes.title,
                        writers = writers,
                        creators = snapCreators,
                        status = snapStatus,
                        released = snapReleased,
                        country = snapCountry,
                        awards = awards,
                        tmdbPosters = snapTmdbPosters,
                        posterText = snapPosterText,
                        logo = snapLogo,
                        tmdbScore = tmdbScore,
                        certification = certification,
                        seasonPosters = snapSeasonPosters,
                        anime = snapAnime,
                        networks = snapNetworks,
                        companies = snapCompanies,
                        tmdbOriginCountries = tmdbOriginCountries,
                        directorItems = directorItems,
                        creatorItems = creatorItems,
                        cast = snapCast,
                        movieRelease = movieRelease,
                        includeHeroPosters = !willRunTvdb || !weakPoster,
                        tvdbPending = willRunTvdb,
                    )
                    if (!finalReached.get()) publishEarly(cacheKey, fetchId, earlyOut)
                }
            }
        }
        try {

        val d = if (willRunTvdb) tvdbAhead!!.await() else null
        if (d != null) {
            val arts = d.optJSONArray("artworks")
            tvdbPosters = tvdbTextlessPosters(arts, series = type == "series")
            if (logo == null) {
                pickTvdbClearLogo(arts)?.let { logo = it }
            }
            if (type == "series") {
                fillTvdbSeasons(d.optJSONArray("seasons"), seasonPosters)
            }
            if (cast.none { !it.isNull("photo") }) {
                val tvdbCast = parseTvdbCast(d.optJSONArray("characters"))
                if (tvdbCast.isNotEmpty()) cast = tvdbCast
            }
            if (type == "series" && networks.isEmpty()) {
                for (n in listOfNotNull(d.optJSONObject("originalNetwork"), d.optJSONObject("latestNetwork"))) {
                    val nName = n.optNonBlank("name") ?: continue
                    addBrand(
                        networks,
                        brandJson(
                            id = null,
                            kind = "network",
                            name = nName,
                            logo = null,
                            country = n.optStr("country").ifEmpty { null },
                        ),
                    )
                }
            }
            if (companies.isEmpty()) {
                d.optJSONArray("companies")?.let { arr ->
                    var added = 0
                    for (i in 0 until arr.length()) {
                        val c = arr.optJSONObject(i) ?: continue
                        val cName = c.optNonBlank("name") ?: continue
                        addBrand(
                            companies,
                            brandJson(
                                id = null,
                                kind = "company",
                                name = cName,
                                logo = null,
                                country = c.optStr("country").ifEmpty { null },
                            ),
                        )
                        added++
                        if (added >= 4) break
                    }
                }
            }
            if (certification == null) {
                d.optJSONArray("contentRatings")?.let { ratings ->
                    var usa: String? = null
                    var any: String? = null
                    for (i in 0 until ratings.length()) {
                        val r = ratings.optJSONObject(i) ?: continue
                        val rName = r.optNonBlank("name") ?: continue
                        if (r.optStr("country") == "usa" && usa == null) usa = rName
                        if (any == null) any = rName
                    }
                    certification = usa ?: any
                }
            }
        }

        // 3rd fallback: TVMaze (series only)
        if (type == "series" && (seasonPosters.isEmpty() || cast.none { !it.isNull("photo") } || networks.isEmpty())) {
            val show = getJsonObject("$normalizedTvmaze/lookup/shows?imdb=${pctEncode(cleanId)}", timeoutMs = 3500, shaky = shaky)
            val showId = show?.optInt("id", 0)?.takeIf { it > 0 }
            if (show != null && showId != null) {
                val netObj = show.optJSONObject("network")
                val webObj = show.optJSONObject("webChannel")
                val netName = netObj?.optNonBlank("name") ?: webObj?.optNonBlank("name")
                if (netName != null && networks.isEmpty()) {
                    addBrand(
                        networks,
                        brandJson(
                            id = null,
                            kind = "network",
                            name = netName,
                            logo = null,
                            country = netObj?.optJSONObject("country")?.optNonBlank("code"),
                        ),
                    )
                }
                val needSeasons = seasonPosters.isEmpty()
                val needCast = cast.none { !it.isNull("photo") }
                val (mzSeasons, mzCast) = coroutineScope {
                    val sDef = async {
                        if (needSeasons) getJsonArray("$normalizedTvmaze/shows/$showId/seasons", timeoutMs = 3500, shaky = shaky) else null
                    }
                    val cDef = async {
                        if (needCast) getJsonArray("$normalizedTvmaze/shows/$showId/cast", timeoutMs = 3500, shaky = shaky) else null
                    }
                    sDef.await() to cDef.await()
                }
                if (mzSeasons != null) {
                    for (i in 0 until mzSeasons.length()) {
                        val s = mzSeasons.optJSONObject(i) ?: continue
                        val num = VeraTvdbClient.intOrNull(s, "number") ?: continue
                        val imgObj = s.optJSONObject("image")
                        val img = safeHttpsUrl(imgObj?.optStr("original")) ?: safeHttpsUrl(imgObj?.optStr("medium"))
                        if (img != null && !seasonPosters.containsKey(num.toString())) {
                            seasonPosters[num.toString()] = img
                        }
                    }
                }
                if (mzCast != null && mzCast.length() > 0) {
                    val seen = HashSet<String>()
                    val mapped = ArrayList<JSONObject>(18)
                    for (i in 0 until mzCast.length()) {
                        val c = mzCast.optJSONObject(i) ?: continue
                        val person = c.optJSONObject("person") ?: continue
                        val pName = person.optNonBlank("name") ?: continue
                        if (!seen.add(pName.lowercase(Locale.US))) continue
                        val pImg = person.optJSONObject("image")
                        val photo = safeHttpsUrl(pImg?.optStr("medium")) ?: safeHttpsUrl(pImg?.optStr("original"))
                        val charName = c.optJSONObject("character")?.optNonBlank("name")
                        mapped.add(personJson(id = null, name = pName, character = charName, photo = photo, includeCharacter = true))
                        if (mapped.size >= 18) break
                    }
                    if (mapped.isNotEmpty()) cast = mapped
                }
            }
        }

        // Stop any pending late early-About emit right after TVDB and TVMaze finish when AniList isn't
        // pending, so an early snapshot never fires right beside the final answer. When AniList is still
        // running (`putMainStudioFirst`), keep `lateEarlyJob` alive until AniList completes below.
        val willAwaitAniList = anime && companies.size > 1 && searchName != null
        if (!willAwaitAniList) {
            finalReached.set(true)
            lateEarlyJob?.cancel()
        }

        // Fill still-missing metadata from Vera Catalog `/v1/title/:id` without overriding TMDB/TVDB/TVMaze rich data.
        // Skip blocking up to 350 ms on a still-in-flight static shard when TMDB already filled every catalog fallback
        // field (the underlying DETACHED_SHARED catalog fetch still finishes warming titleCache for More Like This).
        val tmdbAnswered = ahead?.info != null
        val needsCatalogFill = !tmdbAnswered ||
            tmdbScore == null ||
            certification == null ||
            (type == "series" && status.isNullOrBlank()) ||
            released.isNullOrBlank() ||
            country.isNullOrBlank() ||
            (type == "series" && (networks.isEmpty() || creators.isEmpty())) ||
            companies.isEmpty() ||
            (type == "movie" && (directorItems.isEmpty() || movieRelease == null))
        val catRes = if (catalogAhead != null && (needsCatalogFill || catalogAhead.isCompleted)) {
            withTimeoutOrNull(350L) { catalogAhead.await() } ?: VeraCatalogClient.TitleIntelResult(null, failed = true)
        } else null
        if (catRes != null && catRes.failed && !tmdbAnswered) {
            shaky.set(true)
        }
        val catTitle = catRes?.title
        if (catTitle != null) {
            if (tmdbScore == null) {
                val tObj = catTitle.optJSONObject("scores")?.optJSONObject("tmdb")
                val r = tObj?.optDouble("r", 0.0) ?: 0.0
                val v = tObj?.optInt("v", 0) ?: 0
                if (v >= 10 && r.isFinite() && r > 0.0) {
                    tmdbScore = String.format(Locale.US, "%.1f", Math.round(r * 10.0) / 10.0)
                }
            }
            if (certification == null) catTitle.optNonBlank("cert")?.let { certification = it }
            if (status.isNullOrBlank()) catTitle.optNonBlank("status")?.let { status = it }
            if (released.isNullOrBlank()) catTitle.optNonBlank("releaseDate")?.let { released = it }
            if (country.isNullOrBlank()) catTitle.optNonBlank("country")?.let { country = it }
            if (!tmdbAnswered && !anime && catTitle.optBoolean("isAnime", false)) anime = true
            if (type == "series" && networks.isEmpty()) {
                catTitle.optNonBlank("net")?.let { nName ->
                    val netId = catTitle.optInt("netId", 0).takeIf { it > 0 }
                    addBrand(networks, brandJson(id = netId, kind = "network", name = nName, logo = null, country = null))
                }
            }
            val needCatCompanies = companies.isEmpty()
            val needCatNetworks = type == "series" && networks.isEmpty()
            val needCatDirs = directorItems.isEmpty()
            catTitle.optJSONArray("people")?.let { people ->
                val catDirs = ArrayList<JSONObject>()
                for (i in 0 until people.length()) {
                    val p = people.optJSONObject(i) ?: continue
                    val pName = p.optNonBlank("name") ?: continue
                    val role = p.optStr("role")
                    val rawId = p.optStr("id")
                    val numId = rawId.substringAfter(':', "").toIntOrNull()?.takeIf { it > 0 }
                    when {
                        role == "company" && needCatCompanies && companies.size < 6 -> addBrand(
                            companies,
                            brandJson(id = numId, kind = "company", name = pName, logo = null, country = null),
                        )
                        role == "network" && needCatNetworks -> addBrand(
                            networks,
                            brandJson(id = numId, kind = "network", name = pName, logo = null, country = null),
                        )
                        role == "director" && needCatDirs && catDirs.size < 4 -> catDirs.add(
                            personJson(id = numId, name = pName, character = null, photo = null, includeCharacter = false),
                        )
                    }
                }
                if (needCatDirs && catDirs.isNotEmpty()) directorItems = catDirs
            }
            if (type == "series" && creators.isEmpty()) {
                catTitle.optJSONArray("creators")?.let { arr ->
                    val names = (0 until arr.length()).mapNotNull { arr.optString(it).trim().takeIf { s -> s.isNotEmpty() } }
                    if (names.isNotEmpty()) creators = names.take(8)
                }
            }
            if (type == "movie" && movieRelease == null) {
                val relDate = VeraTitleMetadata.cleanIsoDate(catTitle.optNonBlank("releaseDate"))
                    ?: VeraTitleMetadata.cleanIsoDate(released)
                val digDate = VeraTitleMetadata.cleanIsoDate(catTitle.optNonBlank("digitalDate"))
                val theatrical = catTitle.optBoolean("theatricalConfirmed", false)
                if (relDate != null || digDate != null || theatrical) {
                    movieRelease = VeraTitleMetadata.ReleaseInfo(
                        status = catTitle.optNonBlank("status"),
                        theatricalDate = relDate,
                        onlineDate = digDate,
                        theatricalConfirmed = theatrical,
                    )
                }
            }
        }

        if (anime && companies.size > 1 && searchName != null) {
            putMainStudioFirst(companies, searchName, catTitle, aniStudiosAhead)
        } else {
            aniStudiosAhead?.cancel()
        }
        finalReached.set(true)
        lateEarlyJob?.cancel()

        val originCountries = tmdbOriginCountries.ifEmpty {
            country?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }.orEmpty()
        }
        val cleanNetworks = VeraTitleMetadata.dedupeBrandJson(networks, originCountries, isCompany = false)
        val cleanCompanies = VeraTitleMetadata.dedupeBrandJson(companies, originCountries, isCompany = true)
        if (type == "movie" && movieRelease == null && !released.isNullOrBlank()) {
            movieRelease = VeraTitleMetadata.extractMovieRelease(null, released)
        }

        val seasonObj = JSONObject()
        for ((k, v) in seasonPosters) seasonObj.put(k, v)

        val heroPosters = (tmdbPosters.filter { it.width >= 1000.0 } + tvdbPosters + tmdbPosters.filter { it.width < 1000.0 })
            .distinctBy { it.url }
            .take(HERO_POSTERS_MAX)

        val out = JSONObject()
            .put("writers", JSONArray(writers))
            .put("creators", JSONArray(creators))
            .put("status", status ?: JSONObject.NULL)
            .put("released", released ?: JSONObject.NULL)
            .put("country", country ?: JSONObject.NULL)
            .put("awards", awards ?: JSONObject.NULL)
            .put("heroPoster", heroPosters.firstOrNull()?.url ?: JSONObject.NULL)
            .put("heroPosters", JSONArray(heroPosters.map { JSONObject().put("url", it.url).put("thumb", it.thumb) }))
            .put("withoutTmdb", tmdbAhead != null && ahead == null)
            .put("posterText", posterText)
            .put("logo", logo ?: JSONObject.NULL)
            .put("tmdbScore", tmdbScore ?: JSONObject.NULL)
            .put("certification", certification ?: JSONObject.NULL)
            .put("seasonPosters", seasonObj)
            .put("anime", anime)
            .put("networks", JSONArray(cleanNetworks))
            .put("companies", JSONArray(cleanCompanies))
            .put("directorItems", JSONArray(directorItems))
            .put("creatorItems", JSONArray(creatorItems))
            .put("cast", JSONArray(cast))
            .put("release", movieRelease?.toJson() ?: JSONObject.NULL)

        // Preserve the mark through both shared caches, including when /find was
        // skipped and only details or Cinemeta knew the restriction.
        val hit = ahead?.found?.optJSONArray(if (type == "movie") "movie_results" else "tv_results").firstJsonObject()
        if (listOfNotNull(meta, hit, ahead?.info, catTitle).any(::titleMarkedAdult)) out.put("adult", true)
        if (keep && !shaky.get()) {
            val ttlMs = if (type == "movie" && movieRelease != null &&
                VeraTitleMetadata.classifyMovieRelease(movieRelease, VeraTitleMetadata.todayIsoUtc(clock())).kind != VeraTitleMetadata.ReleaseKind.ONLINE
            ) {
                minOf(ABOUT_TTL_MS, 12L * 3600L * 1000L)
            } else {
                ABOUT_TTL_MS
            }
            diskCache?.put(cacheKey, out, ttlMs)
            return AboutOutcome(out, cacheInRecent = false)
        }
        return AboutOutcome(out, cacheInRecent = keep)
        } finally {
            finalReached.set(true)
            lateEarlyJob?.cancel()
        }
    }

    private fun buildEarlyAboutSnapshot(
        type: String,
        meta: JSONObject,
        ahead: TmdbLookup,
        completedCatTitle: JSONObject?,
        writers: List<String>,
        creators: List<String>,
        status: String?,
        released: String?,
        country: String?,
        awards: String?,
        tmdbPosters: List<HeroCandidate>,
        posterText: JSONObject,
        logo: String?,
        tmdbScore: String?,
        certification: String?,
        seasonPosters: Map<String, String>,
        anime: Boolean,
        networks: List<JSONObject>,
        companies: List<JSONObject>,
        tmdbOriginCountries: List<String>,
        directorItems: List<JSONObject>,
        creatorItems: List<JSONObject>,
        cast: List<JSONObject>,
        movieRelease: VeraTitleMetadata.ReleaseInfo?,
        includeHeroPosters: Boolean,
        tvdbPending: Boolean,
    ): JSONObject {
        // When TVDB is still pending, only send wide TMDB posters (the exact prefix of the final
        // `wide ++ tvdb ++ narrow` list) and mark them provisional (`PrefetchQueueSpec.provisional_wide_prefix_is_first_in_full`).
        val earlyHeroPosters = if (includeHeroPosters) {
            val raw = if (tvdbPending) {
                tmdbPosters.filter { it.width >= 1000.0 }
            } else {
                tmdbPosters.filter { it.width >= 1000.0 } + tmdbPosters.filter { it.width < 1000.0 }
            }
            raw.distinctBy { it.url }.take(HERO_POSTERS_MAX)
        } else emptyList()
        val earlyOrigins = tmdbOriginCountries.ifEmpty {
            country?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }.orEmpty()
        }
        val earlySeasonObj = JSONObject()
        for ((k, v) in seasonPosters) earlySeasonObj.put(k, v)
        val earlyHit = ahead.found?.optJSONArray(if (type == "movie") "movie_results" else "tv_results").firstJsonObject()
        val earlyOut = JSONObject()
            .put("writers", JSONArray(writers))
            .put("creators", JSONArray(creators))
            .put("status", status ?: JSONObject.NULL)
            .put("released", released ?: JSONObject.NULL)
            .put("country", country ?: JSONObject.NULL)
            .put("awards", awards ?: JSONObject.NULL)
            .put("heroPoster", earlyHeroPosters.firstOrNull()?.url ?: JSONObject.NULL)
            .put("heroPosters", JSONArray(earlyHeroPosters.map { JSONObject().put("url", it.url).put("thumb", it.thumb) }))
            .put("heroProvisional", tvdbPending)
            .put("withoutTmdb", false)
            .put("posterText", JSONObject(posterText.toString()))
            .put("logo", logo ?: JSONObject.NULL)
            .put("tmdbScore", tmdbScore ?: JSONObject.NULL)
            .put("certification", certification ?: JSONObject.NULL)
            .put("seasonPosters", earlySeasonObj)
            .put("anime", anime)
            .put("networks", JSONArray(VeraTitleMetadata.dedupeBrandJson(networks, earlyOrigins, isCompany = false)))
            .put("companies", JSONArray(VeraTitleMetadata.dedupeBrandJson(companies, earlyOrigins, isCompany = true)))
            .put("directorItems", JSONArray(directorItems))
            .put("creatorItems", JSONArray(creatorItems))
            .put("cast", JSONArray(cast))
            .put("release", movieRelease?.toJson() ?: JSONObject.NULL)
        if (listOfNotNull(meta, earlyHit, ahead.info, completedCatTitle).any(::titleMarkedAdult)) earlyOut.put("adult", true)
        return earlyOut
    }

    /** Main studios from the static catalog's title entry, the main season's first. Empty on older catalog builds. */
    private fun catalogMainStudios(catTitle: JSONObject?): List<String> =
        catTitle?.let { splitList(it, "mainStudios") }.orEmpty()

    /**
     * Main studios of an anime: the catalog's when its title entry is there within [CATALOG_STUDIO_WAIT_MS] and
     * names them (no AniList request then), else AniList's. The wait runs beside About, never in front of it.
     */
    private suspend fun mainStudiosOf(
        name: String,
        catalogAhead: Deferred<VeraCatalogClient.TitleIntelResult>?,
    ): List<String> {
        val catTitle = try {
            if (catalogAhead == null) null else withTimeoutOrNull(CATALOG_STUDIO_WAIT_MS) { catalogAhead.await() }?.title
        } catch (ce: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        } catch (_: Throwable) {
            null
        }
        return catalogMainStudios(catTitle).ifEmpty { anilistMainStudios(name) }
    }

    /** Moves the main studio to the front of [companies]; with several, the first one named that TMDB lists too. */
    private suspend fun putMainStudioFirst(
        companies: MutableList<JSONObject>,
        name: String,
        catTitle: JSONObject?,
        studiosAhead: Deferred<List<String>>?,
    ) {
        val fromCatalog = catalogMainStudios(catTitle)
        val studios = if (fromCatalog.isNotEmpty()) {
            studiosAhead?.cancel()
            fromCatalog
        } else {
            try {
                studiosAhead?.await() ?: anilistMainStudios(name)
            } catch (ce: CancellationException) {
                throw ce
            } catch (_: Throwable) {
                emptyList()
            }
        }
        val names = companies.map { bareStudio(it.optStr("name")) }
        val at = studios.map(::bareStudio).filter { it.length >= 2 }.map { names.indexOf(it) }.firstOrNull { it >= 0 } ?: return
        if (at > 0) companies.add(0, companies.removeAt(at))
    }

    private suspend fun anilistMainStudios(name: String): List<String> {
        val norm = name.trim().lowercase(Locale.US)
        if (norm.isEmpty()) return emptyList()
        aniStudioCache.get(norm)?.let { return it }
        val diskKey = "$ANILIST_STUDIO_DISK_PREFIX$norm"
        val saved = withContext(Dispatchers.IO) { diskCache?.getJsonArray(diskKey) }
        if (saved != null) {
            val list = (0 until saved.length()).mapNotNull { saved.optString(it).trim().takeIf { s -> s.isNotEmpty() } }
            aniStudioCache.put(norm, list)
            return list
        }
        if (clock() < anilistCooldownUntilMs) return emptyList()
        val fetched = try {
            aniStudioCache.getOrFetchMapped<List<String>?>(
                key = norm,
                fromCached = { it },
                extractCacheValue = { it },
            ) { startGen ->
                if (clock() < anilistCooldownUntilMs) return@getOrFetchMapped null
                val body = JSONObject()
                    .put("query", "query(\$q:String){Media(search:\$q,type:ANIME,isAdult:false){studios(isMain:true){nodes{name}}}}")
                    .put("variables", JSONObject().put("q", name))
                    .toString()
                val resp = withContext(Dispatchers.IO) {
                    currentCoroutineContext().ensureActive()
                    try {
                        VeraHttp.postJson(
                            url = anilistUrl,
                            jsonBody = body,
                            headers = mapOf("Accept" to "application/json"),
                            timeoutMs = 3500,
                            clientOverride = clientOverride,
                        )
                    } catch (ce: CancellationException) {
                        throw ce
                    } catch (_: IOException) {
                        null
                    }
                }
                if (resp != null && resp.code == 429) {
                    anilistCooldownUntilMs = clock() + ANILIST_429_COOLDOWN_MS
                    return@getOrFetchMapped null
                }
                // Cosmetic studio ordering must never set `shaky` (which would block About's 3-day disk cache).
                if (resp == null || (resp.code !in 200..299 && resp.code != 404)) return@getOrFetchMapped null
                val nodes = if (resp.code == 404) null else {
                    parseJsonObjectOrNull(resp.body)?.optJSONObject("data")?.optJSONObject("Media")
                        ?.optJSONObject("studios")?.optJSONArray("nodes")
                }
                val out = if (nodes == null) emptyList() else {
                    (0 until nodes.length()).mapNotNull { nodes.optJSONObject(it)?.optNonBlank("name") }
                }
                if (aniStudioCache.generation() == startGen) {
                    withContext(Dispatchers.IO) { diskCache?.put(diskKey, JSONArray(out), ANILIST_STUDIO_TTL_MS) }
                }
                out
            }
        } catch (ce: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        } catch (_: Throwable) {
            null
        }
        return fetched ?: emptyList()
    }

    private suspend fun getJsonObject(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int,
        shaky: AtomicBoolean? = null,
        policy: VeraHttp.VeraCachePolicy = VeraHttp.VeraCachePolicy(0, 0),
    ): JSONObject? = getRawBody(url, headers, timeoutMs, shaky, policy)?.let(::parseJsonObjectOrNull)

    private suspend fun getJsonArray(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int,
        shaky: AtomicBoolean? = null,
    ): JSONArray? = getRawBody(url, headers, timeoutMs, shaky)?.let(::parseJsonArrayOrNull)

    private suspend fun getRawBody(
        url: String,
        headers: Map<String, String>,
        timeoutMs: Int,
        shaky: AtomicBoolean? = null,
        policy: VeraHttp.VeraCachePolicy = VeraHttp.VeraCachePolicy(0, 0),
    ): String? = withContext(Dispatchers.IO) {
        currentCoroutineContext().ensureActive()
        val resp = try {
            VeraHttp.getCached(
                url = url,
                policy = policy,
                headers = headers,
                timeoutMs = timeoutMs,
                clientOverride = clientOverride,
            )
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: IOException) {
            null
        }
        if (resp == null || (resp.code !in 200..299 && resp.code != 404)) shaky?.set(true)
        if (resp == null || resp.code !in 200..299) null else resp.body
    }

    companion object {
        private const val ABOUT_TTL_MS = 3L * 86_400_000L
        private const val SHORT_TTL_MS = 30L * 60_000L
        private const val ANILIST_STUDIO_TTL_MS = 7L * 86_400_000L
        private const val ANILIST_429_COOLDOWN_MS = 60_000L
        private const val CATALOG_STUDIO_WAIT_MS = 150L
        private const val ANILIST_STUDIO_DISK_PREFIX = "veraAniMainStudio:v1:"
        private const val FIND_TIMEOUT_MS = 5_000L
        internal const val TMDB_SLOW_MS = 1_500L
        internal const val TMDB_PATIENCE_MS = 4_000L

        /** Forwarding helper preserved for `VeraEpisodeFill`. */
        fun veraPlaceholderEpisodeName(name: String): Boolean = VeraTvdbClient.veraPlaceholderEpisodeName(name)

        private const val POSTER_TEXT_MAX = 80
        private const val HERO_POSTERS_MAX = 8

        private val JAPAN_RE = Regex("\\bjapan\\b", RegexOption.IGNORE_CASE)
        private val STUDIO_NON_ALNUM_RE = Regex("[^a-z0-9]+")
        private val STUDIO_PREFIX_SUFFIX_RE = Regex("^studio\\s+|\\s+studios?$")
        private val STUDIO_CORP_RE = Regex("\\s+(inc|co|ltd|llc|corp|corporation|company)\\b.*$")
        private val STUDIO_WS_RE = Regex("\\s+")
        private val CSV_SPLIT_RE = Regex(",\\s*")

        /** Studio name normalized without case, punctuation, "Studio", or corporate suffixes. */
        internal fun bareStudio(v: String): String = v.lowercase(Locale.US)
            .replace(STUDIO_NON_ALNUM_RE, " ").trim()
            .replace(STUDIO_PREFIX_SUFFIX_RE, "")
            .replace(STUDIO_CORP_RE, "")
            .replace(STUDIO_WS_RE, "")

        private fun splitList(obj: JSONObject, key: String): List<String> {
            if (obj.isNull(key)) return emptyList()
            return when (val v = obj.opt(key)) {
                is JSONArray -> (0 until v.length())
                    .mapNotNull { i -> if (v.isNull(i)) null else v.opt(i)?.toString()?.trim()?.takeIf { it.isNotEmpty() } }
                is String -> if (v.isEmpty()) emptyList() else v.split(CSV_SPLIT_RE).map { it.trim() }.filter { it.isNotEmpty() }
                else -> emptyList()
            }
        }

        private fun personJson(
            id: Int?,
            name: String,
            character: String?,
            photo: String?,
            includeCharacter: Boolean,
        ): JSONObject {
            val obj = JSONObject()
                .put("id", id ?: JSONObject.NULL)
                .put("name", name)
            if (includeCharacter) obj.put("character", character ?: JSONObject.NULL)
            obj.put("photo", photo ?: JSONObject.NULL)
            return obj
        }

        private fun brandJson(
            id: Int?,
            kind: String,
            name: String,
            logo: String?,
            country: String?,
        ): JSONObject = JSONObject()
            .put("id", id ?: JSONObject.NULL)
            .put("kind", kind)
            .put("name", name)
            .put("logo", logo ?: JSONObject.NULL)
            .put("country", country ?: JSONObject.NULL)

        private fun addBrand(list: MutableList<JSONObject>, item: JSONObject) {
            val name = item.optStr("name")
            if (name.isEmpty()) return
            val low = name.lowercase(Locale.US)
            val id = if (item.isNull("id")) null else item.optInt("id", 0).takeIf { it > 0 }
            val duplicate = list.any { existing ->
                existing.optStr("name").lowercase(Locale.US) == low ||
                    (id != null && !existing.isNull("id") && existing.optInt("id", 0) == id)
            }
            if (!duplicate) list.add(item)
        }

        private fun extractTmdbMovieCert(countries: JSONArray?): String? {
            if (countries == null) return null
            var usCountry: JSONObject? = null
            val allCountries = ArrayList<JSONObject>(countries.length())
            for (i in 0 until countries.length()) {
                val c = countries.optJSONObject(i) ?: continue
                allCountries.add(c)
                if (c.optStr("iso_3166_1") == "US" && usCountry == null) {
                    val rels = c.optJSONArray("release_dates")
                    if (rels != null) {
                        for (j in 0 until rels.length()) {
                            val d = rels.optJSONObject(j) ?: continue
                            if (d.optStr("certification").trim().isNotEmpty()) {
                                usCountry = c
                                break
                            }
                        }
                    }
                }
            }
            val scanList = if (usCountry != null) listOf(usCountry) else allCountries
            for (c in scanList) {
                val rels = c.optJSONArray("release_dates") ?: continue
                var type3: String? = null
                var fallback: String? = null
                for (j in 0 until rels.length()) {
                    val d = rels.optJSONObject(j) ?: continue
                    val cert = d.optStr("certification").trim()
                    if (cert.isEmpty()) continue
                    if (d.optInt("type", 0) == 3 && type3 == null) type3 = cert
                    if (fallback == null) fallback = cert
                }
                val chosen = type3 ?: fallback
                if (chosen != null) return chosen
            }
            return null
        }

        internal fun tvdbTextlessPosters(arts: JSONArray?, series: Boolean): List<HeroCandidate> {
            if (arts == null) return emptyList()
            val out = ArrayList<HeroCandidate>()
            for (i in 0 until arts.length()) {
                val a = arts.optJSONObject(i) ?: continue
                if (a.optInt("type", 0) != (if (series) 2 else 14)) continue
                val worded = if (a.has("includesText") && !a.isNull("includesText")) a.optBoolean("includesText")
                else a.optStr("language").isNotEmpty()
                if (worded) continue
                val url = safeHttpsUrl(a.optStr("image")) ?: continue
                val width = a.optDouble("width", 0.0).takeIf { it.isFinite() } ?: 0.0
                val score = a.optDouble("score", 0.0).takeIf { it.isFinite() } ?: 0.0
                out += HeroCandidate(url, safeHttpsUrl(a.optStr("thumbnail")) ?: url, width, score)
            }
            return out.sortedWith(compareByDescending<HeroCandidate> { it.score }.thenByDescending { it.width })
        }

        private fun pickTvdbClearLogo(arts: JSONArray?): String? {
            if (arts == null) return null
            for (i in 0 until arts.length()) {
                val a = arts.optJSONObject(i) ?: continue
                val t = a.optInt("type", 0)
                if (t != 23 && t != 25) continue
                val lang = a.optStr("language")
                if (lang.isNotEmpty() && lang != "eng") continue
                val url = safeHttpsUrl(a.optStr("image"))
                if (url != null) return url
            }
            return null
        }

        private fun fillTvdbSeasons(seasons: JSONArray?, seasonPosters: MutableMap<String, String>) {
            if (seasons == null) return
            for (i in 0 until seasons.length()) {
                val s = seasons.optJSONObject(i) ?: continue
                val num = VeraTvdbClient.intOrNull(s, "number") ?: continue
                if (seasonPosters.containsKey(num.toString())) continue
                val typeObj = s.optJSONObject("type")
                val isOfficial = typeObj == null || typeObj.optInt("id", 0) == 1 || typeObj.optString("type") == "official"
                if (!isOfficial) continue
                val img = safeHttpsUrl(s.optStr("image")) ?: continue
                seasonPosters[num.toString()] = img
            }
        }

        private fun parseTvdbCast(characters: JSONArray?): List<JSONObject> {
            if (characters == null) return emptyList()
            val out = ArrayList<JSONObject>(18)
            for (i in 0 until characters.length()) {
                val c = characters.optJSONObject(i) ?: continue
                val pName = c.optNonBlank("personName") ?: continue
                val pType = c.optStr("peopleType")
                if (pType.isNotEmpty() && pType != "Actor") continue
                val photo = safeHttpsUrl(c.optStr("personImgURL")) ?: safeHttpsUrl(c.optStr("image"))
                val charName = c.optNonBlank("name")
                out.add(personJson(id = null, name = pName, character = charName, photo = photo, includeCharacter = true))
                if (out.size >= 18) break
            }
            return out
        }
    }
}
