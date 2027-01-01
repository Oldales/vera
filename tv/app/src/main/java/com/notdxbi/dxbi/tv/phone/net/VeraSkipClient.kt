package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge
import com.notdxbi.dxbi.tv.ranking.VeraSkipNumbers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLDecoder
import java.nio.charset.StandardCharsets

/**
 * Tier-1 skip segment client for native mobile playback, matching `dxbi.plugin.js` (`skip.fetchSegments`,
 * `skip.malId`, `skip.veraMal`, `skip.veraEpisodes`, `skip.aniskip`), with immediate emission of TheIntroDB
 * segments before AniSkip lookup completes.
 */
class VeraSkipClient(
    private val settings: () -> PluginSettings,
    private val diskCache: VeraDiskCache?,
    private val theIntroDbBase: String = "https://api.theintrodb.org/v3",
    private val armBase: String = "https://arm.haglund.dev/api/v2",
    private val jikanBase: String = "https://api.jikan.moe/v4",
    private val aniSkipBase: String = "https://api.aniskip.com/v2",
    private val kitsuBase: String = "https://kitsu.app/api/edge",
    private val cinemetaBase: String = "https://v3-cinemeta.strem.io",
    private val anilistUrl: String = "https://graphql.anilist.co",
    private val clientOverride: OkHttpClient? = null,
) {
    private val TTL_MS = 3L * 86400_000L

    private val segmentCache = CoalescedCache<String, List<JSONObject>>(maxSize = MAX_MEMORY_ENTRIES)

    private data class KitsuResult(val ok: Boolean, val mal: Int?)
    private data class MalTarget(val id: Int, val episode: Int)
    private data class EpisodesResult(val ok: Boolean, val episodes: Int)
    private sealed class MalLookup {
        data class Found(val target: MalTarget) : MalLookup()
        data object NotAnime : MalLookup()
        data object RetryableError : MalLookup()
    }

    fun clearMemory() {
        segmentCache.clear()
    }

    fun cached(videoId: String): List<JSONObject>? = segmentCache.get(videoId)?.toList()

    private fun putMemory(videoId: String, segments: List<JSONObject>) {
        segmentCache.put(videoId, segments.toList())
    }

    /**
     * Resolves a Kitsu anime ID to its MyAnimeList ID via Kitsu mappings, caching valid JSON responses
     * (including `{"mal": null}` sentinels for missing mappings) under `malmap:{kitsuId}` for 3 days,
     * while returning `null` without caching on network or server failures.
     */
    suspend fun kitsuToMal(kitsuId: String): Int? = kitsuToMalResult(kitsuId).mal

    private suspend fun kitsuToMalResult(kitsuId: String): KitsuResult {
        val cleanId = kitsuId.trim()
        if (cleanId.isEmpty()) return KitsuResult(ok = false, mal = null)
        val cacheKey = "malmap:$cleanId"
        withContext(Dispatchers.IO) { diskCache?.getJsonObject(cacheKey) }?.let { cached ->
            val mal = if (cached.isNull("mal")) null else cached.optInt("mal", 0).takeIf { it > 0 }
            return KitsuResult(ok = true, mal = mal)
        }

        val url = "${kitsuBase.trimEnd('/')}/anime/${veraPctEncode(cleanId)}/mappings?filter[externalSite]=myanimelist/anime"
        val resp = fetchGet(url, timeoutMs = 10_000) ?: return KitsuResult(ok = false, mal = null)
        if (resp.code !in 200..299) return KitsuResult(ok = false, mal = null)

        val json = runCatching { JSONObject(resp.body) }.getOrNull() ?: return KitsuResult(ok = false, mal = null)
        val rawExt = json.optJSONArray("data")
            ?.optJSONObject(0)
            ?.optJSONObject("attributes")
            ?.let { attrs -> if (attrs.isNull("externalId")) null else attrs.opt("externalId") }
        val mal = when (rawExt) {
            is Number -> rawExt.toInt().takeIf { it > 0 }
            is String -> rawExt.trim().toIntOrNull()?.takeIf { it > 0 }
            else -> null
        }
        withContext(Dispatchers.IO) {
            diskCache?.put(cacheKey, JSONObject().put("mal", mal ?: JSONObject.NULL), TTL_MS)
        }
        return KitsuResult(ok = true, mal = mal)
    }

    /**
     * Fetches skip segments for [videoId]. Emits cached results immediately if present; otherwise queries
     * AniSkip for `kitsu:` titles or TheIntroDB (emitted immediately without waiting for AniSkip) followed
     * by ARM + Jikan + AniSkip for missing intro/credits on `tt` series.
     */
    suspend fun fetchSegments(
        type: String,
        metaId: String,
        videoId: String,
        onSegments: (List<JSONObject>) -> Unit,
    ) {
        if (!settings().skipButtons || videoId.isBlank()) return
        cached(videoId)?.let { hit ->
            if (hit.isNotEmpty()) onSegments(hit)
            return
        }

        val parts = videoId.split(":")
        if (KITSU_RE.matches(metaId)) {
            val kitsu = kitsuToMalResult(metaId.substring(6))
            val mal = kitsu.mal
            if (mal == null) {
                if (kitsu.ok) putMemory(videoId, emptyList())
                return
            }
            val episode = parts.getOrNull(2)?.toIntOrNull()?.takeIf { it > 0 } ?: 1
            val segs = queryAniSkip(mal, episode) ?: return
            putMemory(videoId, segs)
            if (segs.isNotEmpty()) onSegments(segs)
            return
        }

        val isImdb = IMDB_RE.matches(metaId)
        val isTmdb = TMDB_RE.matches(metaId)
        if (!isImdb && !isTmdb) return

        val queryBuilder = StringBuilder()
        if (isImdb) {
            queryBuilder.append("imdb_id=").append(metaId)
        } else {
            queryBuilder.append("tmdb_id=").append(metaId.substring(5))
        }

        var season: Int? = null
        var episode: Int? = null
        if (type == "series") {
            if (parts.size < 2) return
            season = parts[parts.size - 2].toIntOrNull() ?: return
            episode = parts[parts.size - 1].toIntOrNull() ?: return
            queryBuilder.append("&season=").append(season).append("&episode=").append(episode)
        }

        val introDbUrl = "${theIntroDbBase.trimEnd('/')}/media?$queryBuilder"
        val (introDbOk, introDbList) = queryTheIntroDb(introDbUrl)
        // (shown at once, but kept in memory only once AniSkip's part is settled too: a second play while AniSkip is
        // still out would take TheIntroDB's half as final)
        if (introDbList.isNotEmpty()) onSegments(introDbList)

        val haveTypes = HashSet<String>(introDbList.size).apply {
            for (seg in introDbList) add(seg.optString("type"))
        }
        val needAniSkip = type == "series" &&
            isImdb &&
            parts.size >= 3 &&
            season != null &&
            episode != null &&
            season >= 1 &&
            episode >= 1 &&
            ("intro" !in haveTypes || "credits" !in haveTypes)

        if (!needAniSkip) {
            if (introDbList.isNotEmpty() || introDbOk) {
                putMemory(videoId, introDbList)
            }
            return
        }

        val malTarget = when (val lookup = veraMal(metaId, season!!, episode!!)) {
            is MalLookup.Found -> lookup.target
            MalLookup.NotAnime -> {
                if (introDbList.isNotEmpty() || introDbOk) {
                    putMemory(videoId, introDbList)
                }
                return
            }
            MalLookup.RetryableError -> return
        }

        val aniSkipSegs = queryAniSkip(malTarget.id, malTarget.episode)
        if (aniSkipSegs == null) {
            return
        }

        val aniSkipMissing = aniSkipSegs.filter { it.optString("type") !in haveTypes }
        if (aniSkipMissing.isNotEmpty()) {
            onSegments(aniSkipMissing)
        }
        val combined = introDbList + aniSkipMissing
        if (combined.isNotEmpty() || introDbOk) {
            putMemory(videoId, combined)
        }
    }

    /** Extracts the URL-decoded media type (segment index 4) from a `#/player/<stream>/<sAddon>/<mAddon>/<type>/<metaId>/<videoId>` hash. */
    fun parseTypeFromRoute(hash: String): String? {
        val clean = hash.trim().removePrefix("#").removePrefix("/")
        val parts = clean.split("/")
        if (parts.getOrNull(0) != "player" || parts.size <= 4) return null
        return veraDecodeUriComponent(parts[4]).takeIf { it.isNotEmpty() }
    }

    private suspend fun queryTheIntroDb(url: String): Pair<Boolean, List<JSONObject>> {
        val resp = fetchGet(url, timeoutMs = 10_000) ?: return false to emptyList()
        if (resp.code == 404) return true to emptyList()
        if (resp.code != 200) return false to emptyList()
        val json = runCatching { JSONObject(resp.body) }.getOrNull() ?: return false to emptyList()

        val out = ArrayList<JSONObject>()
        for (segType in INTRODB_TYPES) {
            val arr = json.optJSONArray(segType) ?: continue
            for (i in 0 until arr.length()) {
                val seg = arr.optJSONObject(i) ?: continue
                val startMs = (seg.opt("start_ms") as? Number)?.toDouble() ?: 0.0
                if (!startMs.isFinite()) continue
                val start = startMs / 1000.0
                val end: Double? = if (seg.isNull("end_ms")) {
                    null
                } else {
                    val endMs = (seg.opt("end_ms") as? Number)?.toDouble()
                    if (endMs == null || !endMs.isFinite()) continue
                    endMs / 1000.0
                }
                if (end == null || end > start + 1.0) {
                    out.add(
                        JSONObject()
                            .put("type", segType)
                            .put("start", start)
                            .put("end", end ?: JSONObject.NULL),
                    )
                }
            }
        }
        return true to out
    }

    private suspend fun veraMal(imdb: String, season: Int, episode: Int): MalLookup {
        // (veramal3 keeps the entries without a season too, and which are series: VeraSkipNumbers)
        val cacheKey = "veramal3:$imdb"
        var list = withContext(Dispatchers.IO) { diskCache?.getJsonArray(cacheKey) }
        if (list == null) {
            val url = "${armBase.trimEnd('/')}/imdb?id=${veraPctEncode(imdb)}"
            val resp = fetchGet(url, timeoutMs = 6_000) ?: return MalLookup.RetryableError
            if (resp.code != 404 && resp.code !in 200..299) return MalLookup.RetryableError

            val filtered = JSONArray()
            if (resp.code in 200..299) {
                val rawArr = try {
                    JSONArray(resp.body)
                } catch (_: Throwable) {
                    // Preserve JS `Array.isArray(j) ? j : []` when ARM returns a valid non-array JSON payload,
                    // without caching malformed/non-JSON responses.
                    if (runCatching { JSONObject(resp.body) }.isSuccess) JSONArray() else return MalLookup.RetryableError
                }
                for (i in 0 until rawArr.length()) {
                    val entry = rawArr.optJSONObject(i) ?: continue
                    val mal = optStrictInt(entry, "myanimelist") ?: continue
                    filtered.put(
                        JSONObject().put("mal", mal)
                            .put("season", optStrictInt(entry, "thetvdb-season") ?: JSONObject.NULL)
                            .put("tv", entry.veraOptText("media") in SERIES_MEDIA),
                    )
                }
            }
            withContext(Dispatchers.IO) { diskCache?.put(cacheKey, filtered, TTL_MS) }
            list = filtered
        }

        val entries = (0 until list.length()).mapNotNull { i ->
            val entry = list.optJSONObject(i) ?: return@mapNotNull null
            val mal = optStrictInt(entry, "mal") ?: return@mapNotNull null
            VeraSkipNumbers.Entry(mal, optStrictInt(entry, "season"), entry.optBoolean("tv"))
        }
        val inSeason = entries.filter { it.season == season }.map { it.mal }.sorted()
        if (inSeason.isEmpty()) {
            val only = entries.singleOrNull()?.takeIf { season == 1 && it.season == null }
            return if (only != null) MalLookup.Found(MalTarget(only.mal, episode)) else runOn(imdb, entries, season, episode)
        }
        if (inSeason.size == 1) return MalLookup.Found(MalTarget(inSeason[0], episode))

        var left = episode
        for (i in inSeason.indices) {
            val mal = inSeason[i]
            val epResult = veraEpisodes(mal)
            val count = epResult.episodes
            if (count <= 0) {
                if (!epResult.ok) return MalLookup.RetryableError
                return if (i == inSeason.lastIndex) MalLookup.Found(MalTarget(mal, left)) else MalLookup.NotAnime
            }
            if (left <= count) return MalLookup.Found(MalTarget(mal, left))
            left -= count
        }
        return MalLookup.NotAnime
    }

    /** A season without an entry of its own: the episode's number in the entry that runs on through it */
    private suspend fun runOn(imdb: String, entries: List<VeraSkipNumbers.Entry>, season: Int, episode: Int): MalLookup {
        val runs = VeraSkipNumbers.runs(entries, season)
        if (runs.isEmpty()) return MalLookup.NotAnime
        val (episodes, counts) = coroutineScope {
            val shown = async { shownEpisodes(imdb) }
            val counted = async { entryCounts(runs.flatMap { it.entries }.distinct().sorted().take(50)) }
            shown.await() to counted.await()
        }
        if (episodes == null || counts == null) return MalLookup.RetryableError
        for (run in runs) {
            VeraSkipNumbers.place(run, episodes, counts, season, episode)?.let { return MalLookup.Found(MalTarget(it.mal, it.number)) }
        }
        return MalLookup.NotAnime
    }

    /** The show's episodes as Cinemeta cuts them, which is how the ids are numbered. Null: it didn't answer */
    private suspend fun shownEpisodes(imdb: String): List<VeraSkipNumbers.Episode>? {
        val resp = fetchGet("${cinemetaBase.trimEnd('/')}/meta/series/$imdb.json", timeoutMs = 6_000, policy = SHOWN_POLICY, maxBytes = 16L * 1024 * 1024)
            ?: return null
        if (resp.code == 404) return emptyList()
        if (resp.code !in 200..299) return null
        val meta = runCatching { JSONObject(resp.body) }.getOrNull() ?: return null
        val videos = meta.optJSONObject("meta")?.optJSONArray("videos") ?: return emptyList()
        val today = VeraSeriesMerge.isoOfDay(VeraSeriesMerge.todayEpochDay())
        return (0 until videos.length()).mapNotNull { i ->
            val v = videos.optJSONObject(i) ?: return@mapNotNull null
            val season = optStrictInt(v, "season") ?: return@mapNotNull null
            val number = optStrictInt(v, "episode") ?: optStrictInt(v, "number") ?: return@mapNotNull null
            VeraSkipNumbers.Episode(season, number, aired = v.veraOptText("released")?.take(10)?.let { it <= today } ?: false)
        }
    }

    /** How many episodes each MyAnimeList entry has, all in one question to AniList. Null: it didn't answer */
    private suspend fun entryCounts(mals: List<Int>): Map<Int, VeraSkipNumbers.Count>? {
        val cacheKey = "veramalcounts:${mals.joinToString(",")}"
        var saved = withContext(Dispatchers.IO) { diskCache?.getJsonArray(cacheKey) }
        if (saved == null) {
            val body = JSONObject()
                .put("query", "query(\$ids:[Int]){Page(perPage:50){media(idMal_in:\$ids,type:ANIME){idMal episodes nextAiringEpisode{episode}}}}")
                .put("variables", JSONObject().put("ids", JSONArray(mals)))
            val resp = withContext(Dispatchers.IO) {
                try {
                    VeraHttp.postJson(anilistUrl, body.toString(), mapOf("Accept" to "application/json"), timeoutMs = 6_000, clientOverride = clientOverride)
                } catch (t: Throwable) {
                    if (t is CancellationException) throw t
                    null
                }
            }
            if (resp == null || resp.code !in 200..299) return null
            val media = runCatching { JSONObject(resp.body) }.getOrNull()?.optJSONObject("data")?.optJSONObject("Page")?.optJSONArray("media") ?: return null
            saved = JSONArray()
            for (i in 0 until media.length()) {
                val m = media.optJSONObject(i) ?: continue
                val next = m.optJSONObject("nextAiringEpisode")?.let { optStrictInt(it, "episode") }
                saved.put(JSONObject().put("mal", m.opt("idMal")).put("total", m.opt("episodes")).put("aired", next?.let { it - 1 } ?: JSONObject.NULL))
            }
            val fresh = saved
            withContext(Dispatchers.IO) { diskCache?.put(cacheKey, fresh, TTL_MS) }
        }
        return (0 until saved.length()).mapNotNull { i ->
            val o = saved.optJSONObject(i) ?: return@mapNotNull null
            val mal = optStrictInt(o, "mal") ?: return@mapNotNull null
            mal to VeraSkipNumbers.Count(optStrictInt(o, "total")?.takeIf { it > 0 }, optStrictInt(o, "aired"))
        }.toMap()
    }

    private suspend fun veraEpisodes(mal: Int): EpisodesResult {
        val cacheKey = "veramaleps:$mal"
        withContext(Dispatchers.IO) { diskCache?.getJsonObject(cacheKey) }?.let { cached ->
            val n = optStrictInt(cached, "episodes") ?: 0
            if (n > 0) return EpisodesResult(ok = true, episodes = n)
        }

        val url = "${jikanBase.trimEnd('/')}/anime/$mal"
        val resp = fetchGet(url, timeoutMs = 6_000) ?: return EpisodesResult(ok = false, episodes = 0)
        if (resp.code == 404) return EpisodesResult(ok = true, episodes = 0)
        if (resp.code !in 200..299) return EpisodesResult(ok = false, episodes = 0)
        val json = runCatching { JSONObject(resp.body) }.getOrNull() ?: return EpisodesResult(ok = false, episodes = 0)
        val data = json.optJSONObject("data") ?: return EpisodesResult(ok = true, episodes = 0)
        val n = optStrictInt(data, "episodes") ?: 0
        if (n > 0) {
            withContext(Dispatchers.IO) { diskCache?.put(cacheKey, JSONObject().put("episodes", n), TTL_MS) }
        }
        return EpisodesResult(ok = true, episodes = n)
    }

    private suspend fun queryAniSkip(mal: Int, episode: Int): List<JSONObject>? {
        val url = "${aniSkipBase.trimEnd('/')}/skip-times/$mal/$episode?$ANISKIP_TYPES_QUERY&episodeLength=0"
        val resp = fetchGet(url, timeoutMs = 10_000) ?: return null
        if (resp.code == 429 || resp.code in 500..599) return null
        if (resp.code !in 200..299) return emptyList()
        val json = runCatching { JSONObject(resp.body) }.getOrNull() ?: return null
        val results = json.optJSONArray("results") ?: return emptyList()

        val out = ArrayList<JSONObject>(results.length())
        for (i in 0 until results.length()) {
            val item = results.optJSONObject(i) ?: continue
            val mappedType = ANISKIP_TYPE_MAP[item.veraOptText("skipType")] ?: continue
            val interval = item.optJSONObject("interval") ?: continue
            val start = (interval.opt("startTime") as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: continue
            val end = (interval.opt("endTime") as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: continue
            if (end > start + 1.0) {
                out.add(
                    JSONObject()
                        .put("type", mappedType)
                        .put("start", start)
                        .put("end", end),
                )
            }
        }
        return out
    }

    private suspend fun fetchGet(
        url: String,
        timeoutMs: Int,
        policy: VeraHttp.VeraCachePolicy? = null,
        maxBytes: Long = 4L * 1024 * 1024,
    ): VeraHttp.VeraHttpResponse? =
        withContext(Dispatchers.IO) {
            try {
                if (policy != null) {
                    VeraHttp.getCached(url = url, policy = policy, timeoutMs = timeoutMs, clientOverride = clientOverride, maxBytes = maxBytes)
                } else VeraHttp.getCached(
                    url = url,
                    forceNetwork = true,
                    timeoutMs = timeoutMs,
                    clientOverride = clientOverride,
                )
            } catch (t: Throwable) {
                if (t is CancellationException) throw t
                null
            }
        }

    private companion object {
        private const val MAX_MEMORY_ENTRIES = 200
        private val SERIES_MEDIA = setOf("TV", "ONA")

        /** (the title page just asked for the same list) */
        private val SHOWN_POLICY = VeraHttp.VeraCachePolicy(maxAgeSeconds = 900, staleOnErrorSeconds = 604_800)
        private val KITSU_RE = Regex("^kitsu:\\d+$")
        private val IMDB_RE = Regex("^tt\\d+$")
        private val TMDB_RE = Regex("^tmdb:\\d+$")
        private val INTRODB_TYPES = listOf("intro", "recap", "credits", "preview")
        private const val ANISKIP_TYPES_QUERY =
            "types[]=op&types[]=ed&types[]=recap&types[]=mixed-op&types[]=mixed-ed"
        private val ANISKIP_TYPE_MAP = mapOf(
            "op" to "intro",
            "mixed-op" to "intro",
            "ed" to "credits",
            "mixed-ed" to "credits",
            "recap" to "recap",
        )

        private fun optStrictInt(obj: JSONObject, key: String): Int? {
            if (obj.isNull(key)) return null
            return when (val v = obj.opt(key)) {
                is Int -> v
                is Long -> if (v in Int.MIN_VALUE..Int.MAX_VALUE) v.toInt() else null
                is Double -> if (v.isFinite() && v % 1.0 == 0.0 && v >= Int.MIN_VALUE && v <= Int.MAX_VALUE) v.toInt() else null
                else -> null
            }
        }
    }
}

private const val VERA_HEX_DIGITS = "0123456789ABCDEF"

/** Percent-encodes UTF-8 bytes matching JS `encodeURIComponent`. */
internal fun veraPctEncode(value: String): String {
    val bytes = value.toByteArray(StandardCharsets.UTF_8)
    val sb = StringBuilder(bytes.size)
    for (b in bytes) {
        val u = b.toInt() and 0xFF
        val unescaped = (u in 'a'.code..'z'.code) ||
            (u in 'A'.code..'Z'.code) ||
            (u in '0'.code..'9'.code) ||
            u == '-'.code || u == '_'.code || u == '.'.code ||
            u == '!'.code || u == '~'.code || u == '*'.code ||
            u == '\''.code || u == '('.code || u == ')' .code
        if (unescaped) {
            sb.append(Char(u))
        } else {
            sb.append('%')
            sb.append(VERA_HEX_DIGITS[u ushr 4])
            sb.append(VERA_HEX_DIGITS[u and 0x0F])
        }
    }
    return sb.toString()
}

/** Decodes percent-encoded UTF-8 sequences matching JS `decodeURIComponent` (preserving `+`). */
internal fun veraDecodeUriComponent(value: String): String =
    try {
        URLDecoder.decode(value.replace("+", "%2B"), "UTF-8")
    } catch (_: IllegalArgumentException) {
        value
    }

/** Reads a non-null, non-empty string field without coercing `JSONObject.NULL` into `"null"`. */
internal fun JSONObject.veraOptText(key: String): String? =
    if (isNull(key)) null else (opt(key) as? String)?.takeIf { it.isNotEmpty() }
