package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.Review
import com.notdxbi.dxbi.tv.phone.Reviews
import com.notdxbi.dxbi.tv.phone.Score
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Locale
import kotlin.math.floor

/**
 * Native mobile Reviews aggregator matching `dxbi.plugin.js` (`reviews` & `phone.reviews`):
 * Stage 1 fetches Wikidata and MDBList in parallel (with 3-day disk caching), backfills IDs,
 * and Stage 2 fetches Wikipedia critic paragraphs and TMDB audience reviews in parallel.
 */
class VeraReviewsClient(
    private val settings: () -> PluginSettings,
    private val diskCache: VeraDiskCache?,
    private val kitsuToMal: suspend (String) -> Int?,
    private val tmdbReviews: suspend (media: String, imdbId: String?, knownTmdbId: Int?) -> Triple<JSONObject?, Int?, String?>,
    private val wikidataUrl: String = "https://query.wikidata.org/sparql",
    private val mdblistBase: String = "https://api.mdblist.com",
    private val wikipediaApiUrl: String = "https://en.wikipedia.org/w/api.php",
    private val clientOverride: OkHttpClient? = null,
    private val catalog: VeraCatalogClient? = null,
) {
    private data class TitleIds(
        val type: String,
        val imdb: String? = null,
        val tmdb: String? = null,
        val mal: String? = null,
    )

    private data class WikidataResult(
        val scores: List<Score>,
        val article: String?,
        val imdb: String?,
        val mal: String?,
        val anilist: String?,
    )

    private data class MdblistResult(
        val scores: List<Score> = emptyList(),
        val imdb: String? = null,
        val error: String? = null,
    )

    private data class WikipediaResult(
        val text: List<String>,
        val url: String,
    )

    private data class TmdbResult(
        val reviews: List<Review> = emptyList(),
        val total: Int = 0,
        val url: String? = null,
        val error: String? = null,
    )

    private data class MdblistSourceSpec(
        val source: String,
        val name: String,
        val note: String,
        val format: (JSONObject) -> String,
    )

    private data class ReviewsFetch(val reviews: Reviews, val cacheable: Boolean)

    private val workScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val reviewsCache = CoalescedCache<String, Reviews>(
        maxSize = REVIEWS_RAM_MAX_ENTRIES,
        defaultTtlMs = REVIEWS_RAM_TTL_MS,
        mode = CoalescingMode.DETACHED_SHARED,
        clock = ::nowMs,
        workScope = workScope,
    )

    private fun nowMs(): Long = diskCache?.nowMs() ?: System.currentTimeMillis()

    /** Clears RAM review cache and bumps generation so in-flight calls cannot repopulate stale entries. */
    fun clearMemory() {
        reviewsCache.clear(cancelInFlight = false)
    }

    /**
     * Fetches critic scores, Wikipedia critic consensus paragraphs, and TMDB audience reviews for [type] and [id].
     * Returns `null` when reviews are disabled in settings. Runs on [Dispatchers.IO]: the disk-cache reads and
     * writes along the way are blocking, and the title page calls this from the main thread.
     */
    suspend fun reviews(
        type: String,
        id: String,
        knownImdbId: String? = null,
        onScores: ((List<Score>) -> Unit)? = null,
    ): Reviews? = withContext(Dispatchers.IO) {
        val currentSettings = settings()
        if (!currentSettings.reviews) return@withContext null

        val mdblistKey = currentSettings.mdblistKey.trim()
        val tmdbKey = currentSettings.tmdbKey.trim()
        val cacheKey = buildString {
            append(type).append('|').append(id).append('|').append(knownImdbId?.trim().orEmpty())
            append('|').append(keyFingerprint(mdblistKey)).append('|').append(keyFingerprint(tmdbKey))
        }
        reviewsCache.getOrFetchMapped(
            key = cacheKey,
            fromCached = { cached ->
                if (cached.scores.isNotEmpty()) onScores?.invoke(cached.scores)
                ReviewsFetch(cached, cacheable = true)
            },
            extractCacheValue = { if (it.cacheable) it.reviews else null },
            onSharedResult = { shared ->
                if (shared.reviews.scores.isNotEmpty()) onScores?.invoke(shared.reviews.scores)
            },
        ) {
            reviewsBlocking(type, id, knownImdbId, mdblistKey, tmdbKey, onScores)
        }.reviews
    }

    /**
     * Looks up [type] [id] on Wikidata ahead (its article and scores, kept on disk 3 days), for a title likely to be
     * opened (VeraTitlePrefetch.kt): Wikidata took about 2 s on a first visit, and the reviews waited for it. Not
     * MDBList, whose daily quota is the viewer's.
     */
    suspend fun warm(type: String, id: String) = withContext(Dispatchers.IO) {
        if (!settings().reviews) return@withContext
        runCatchingNonCancel { fetchWikidata(resolveIds(type, id, null)) }
    }

    private suspend fun reviewsBlocking(
        type: String,
        id: String,
        knownImdbId: String?,
        mdblistKey: String,
        tmdbKey: String,
        onScores: ((List<Score>) -> Unit)?,
    ): ReviewsFetch {
        val initialIds = resolveIds(type, id, knownImdbId)
        var ids = initialIds

        val mediaKind = if (ids.type == "movie") "movie" else "tv"
        val catCached = ids.imdb?.let { imdbId ->
            catalog?.cachedTitleIntel(imdbId)?.takeIf { it.optStr("media") == mediaKind }
        }
        val preTmdbId = ids.imdb?.let { catalog?.cachedTmdbId(it, mediaKind) }?.toString()
        if (ids.tmdb == null && preTmdbId != null) ids = ids.copy(tmdb = preTmdbId)

        // (TMDB's audience reviews don't need Wikidata when the IMDb or TMDB id is known: asked alongside it, REV 118)
        val stage1 = coroutineScope {
            val catDeferred = if (catCached == null && ids.imdb != null && catalog != null) {
                val imdbId = ids.imdb
                workScope.async {
                    val res = catalog.fetchTitleIntelStatus(imdbId)
                    VeraCatalogClient.TitleIntelResult(res.title?.takeIf { it.optStr("media") == mediaKind }, res.failed)
                }
            } else null
            val wdDeferred = async {
                runCatchingNonCancel { fetchWikidata(ids) }.getOrNull()
            }
            val mdbDeferred = async {
                (if (mdblistKey.isEmpty()) null else fetchMdblist(ids, mdblistKey))
                    // (MDBList's scores go to the ratings row at once: it answers in a quarter second, Wikidata can take 2)
                    ?.also { r -> if (r.scores.isNotEmpty()) onScores?.invoke(r.scores) }
            }
            val earlyTmdb = if (tmdbKey.isNotEmpty() && (ids.imdb != null || ids.tmdb != null)) {
                val known = ids
                async { fetchTmdb(known, tmdbKey) }
            } else null
            val wd = wdDeferred.await()
            val mdb = mdbDeferred.await()
            // Only wait briefly for catalog if neither MDBList nor Wikidata returned scores (or TMDB id is still missing)
            val needCat = (mdb?.scores.isNullOrEmpty() && wd?.scores.isNullOrEmpty()) || (ids.tmdb == null && earlyTmdb == null)
            val catRes = when {
                catCached != null -> VeraCatalogClient.TitleIntelResult(catCached, failed = false)
                catDeferred == null -> VeraCatalogClient.TitleIntelResult(null, failed = false)
                !needCat -> {
                    if (catDeferred.isCompleted) runCatchingNonCancel { catDeferred.await() }.getOrNull() ?: VeraCatalogClient.TitleIntelResult(null, failed = false)
                    else VeraCatalogClient.TitleIntelResult(null, failed = false)
                }
                else -> withTimeoutOrNull(350L) { runCatchingNonCancel { catDeferred.await() }.getOrNull() }
                    ?: VeraCatalogClient.TitleIntelResult(null, failed = true)
            }
            ReviewsStage1(wd, mdb, catRes, earlyTmdb)
        }
        val wd = stage1.wd
        val mdb = stage1.mdb
        val catTitle = stage1.cat.title
        val early = stage1.early

        val resolvedImdb = ids.imdb ?: wd?.imdb ?: mdb?.imdb?.takeIf { IMDB_RE.matches(it) }
        val resolvedMal = ids.mal ?: wd?.mal
        val resolvedTmdb = ids.tmdb ?: catTitle?.optInt("tmdbId", 0)?.takeIf { it > 0 }?.toString()
        ids = ids.copy(imdb = resolvedImdb, tmdb = resolvedTmdb, mal = resolvedMal)

        val mdbScores = mdb?.scores.orEmpty()
        val wdScores = wd?.scores.orEmpty()
        val catScores = extractCatalogCriticScores(catTitle)
        val scores = when {
            mdbScores.isNotEmpty() -> mdbScores
            wdScores.isNotEmpty() -> wdScores
            else -> catScores
        }
        val scoresFrom = when {
            mdbScores.isNotEmpty() -> "MDBList"
            wdScores.isNotEmpty() -> "Wikidata"
            catScores.isNotEmpty() -> "Vera Catalog"
            else -> null
        }

        val article = wd?.article
        val (wiki, tmdb) = coroutineScope {
            val wikiDeferred = async {
                if (!article.isNullOrBlank()) runCatchingNonCancel { fetchWikipedia(article) }.getOrNull() else null
            }
            val tmdbDeferred = async {
                when {
                    early != null -> early.await()
                    tmdbKey.isNotEmpty() && (ids.imdb != null || ids.tmdb != null) -> fetchTmdb(ids, tmdbKey)
                    else -> null
                }
            }
            wikiDeferred.await() to tmdbDeferred.await()
        }

        val hasCritics = wiki != null && wiki.text.isNotEmpty()
        val missing = buildList {
            if (tmdbKey.isEmpty()) add("tmdb")
            if (mdblistKey.isEmpty()) add("mdblist")
        }

        val reviews = Reviews(
            scores = scores,
            scoresFrom = scoresFrom,
            problem = mdb?.error,
            critics = if (hasCritics) wiki!!.text else emptyList(),
            criticsUrl = if (hasCritics) wiki!!.url else null,
            audience = tmdb?.reviews.orEmpty(),
            audienceTotal = tmdb?.total ?: 0,
            audienceUrl = tmdb?.url,
            audienceProblem = tmdb?.error,
            missing = missing,
        )
        val kitsuUnresolved = id.startsWith("kitsu:") && initialIds.mal == null && initialIds.imdb == null
        val wdExpected = initialIds.imdb != null || initialIds.tmdb != null || initialIds.mal != null
        val wikiExpected = !article.isNullOrBlank() && article.substringAfter("/wiki/", missingDelimiterValue = "").isNotEmpty()
        val catFallbackFailed = mdbScores.isEmpty() && wdScores.isEmpty() && stage1.cat.failed
        val cacheable = !kitsuUnresolved &&
            (!wdExpected || wd != null) &&
            (!wikiExpected || wiki != null) &&
            !catFallbackFailed &&
            mdb?.error == null &&
            tmdb?.error == null
        return ReviewsFetch(reviews = reviews, cacheable = cacheable)
    }

    private suspend fun resolveIds(type: String, id: String, knownImdbId: String?): TitleIds {
        val mediaType = if (type != "movie") "series" else "movie"
        val parts = id.split(":")
        var imdb: String? = null
        var tmdb: String? = null
        var mal: String? = null

        val head = parts.getOrNull(0).orEmpty()
        val second = parts.getOrNull(1).orEmpty()
        when {
            IMDB_RE.matches(head) -> imdb = head
            head == "tmdb" && DIGITS_RE.matches(second) -> tmdb = second
            head == "mal" && DIGITS_RE.matches(second) -> mal = second
            head == "kitsu" && DIGITS_RE.matches(second) -> {
                mal = runCatchingNonCancel { kitsuToMal(second) }.getOrNull()?.takeIf { it > 0 }?.toString()
            }
        }
        val cleanKnown = knownImdbId?.trim()
        if (imdb == null && cleanKnown != null && IMDB_RE.matches(cleanKnown)) {
            imdb = cleanKnown
        }
        return TitleIds(type = mediaType, imdb = imdb, tmdb = tmdb, mal = mal)
    }

    private suspend fun fetchWikidata(ids: TitleIds): WikidataResult? {
        // (a bare number is another title on each site, and TMDB numbers films and series apart)
        val idKey = ids.imdb ?: ids.tmdb?.let { "tmdb:${ids.type}:$it" } ?: ids.mal?.let { "mal:$it" } ?: return null
        val cacheKey = "reviews:wd2:$idKey"
        diskCache?.getJsonObject(cacheKey)?.let { cached ->
            return WikidataResult(
                scores = decodeScores(cached.optJSONArray("scores")),
                article = cached.veraOptText("article"),
                imdb = cached.veraOptText("imdb"),
                mal = cached.veraOptText("mal"),
                anilist = cached.veraOptText("anilist"),
            )
        }

        val match = when {
            ids.imdb != null -> """wdt:P345 "${ids.imdb}""""
            ids.tmdb != null -> """wdt:${if (ids.type == "movie") "P4947" else "P4983"} "${ids.tmdb}""""
            ids.mal != null -> """wdt:P4086 "${ids.mal}""""
            else -> return null
        }
        val query = """
            SELECT ?score ?by ?method ?when ?article ?imdb ?mal ?anilist WHERE {
              ?f $match.
              OPTIONAL { ?f wdt:P345 ?imdb }
              OPTIONAL { ?f wdt:P4086 ?mal }
              OPTIONAL { ?f wdt:P8729 ?anilist }
              OPTIONAL { ?f p:P444 ?s. ?s ps:P444 ?score; pq:P447 ?by. VALUES ?by { wd:$WIKIDATA_RT wd:$WIKIDATA_MC }
                OPTIONAL { ?s pq:P459 ?method } OPTIONAL { ?s pq:P585 ?when } }
              OPTIONAL { ?article schema:about ?f; schema:isPartOf <https://en.wikipedia.org/> }
            } LIMIT 60
        """.trimIndent()

        val sep = if ('?' in wikidataUrl) "&" else "?"
        val url = "$wikidataUrl${sep}format=json&query=${veraPctEncode(query)}"
        val resp = fetchGet(
            url = url,
            headers = VeraNet.userAgentHeaders(mapOf("Accept" to "application/sparql-results+json")),
            timeoutMs = 12_000,
        ) ?: return null
        if (resp.code !in 200..299) return null

        val json = runCatching { JSONObject(resp.body) }.getOrNull() ?: return null
        val rows = json.optJSONObject("results")?.optJSONArray("bindings") ?: JSONArray()

        fun bindingValue(row: JSONObject, key: String): String =
            row.optJSONObject(key)?.veraOptText("value")?.removePrefix(WIKIDATA_ENTITY_PREFIX).orEmpty()

        fun latestRow(by: String, method: String, shape: Regex): JSONObject? {
            var best: JSONObject? = null
            var bestWhen = ""
            for (i in 0 until rows.length()) {
                val row = rows.optJSONObject(i) ?: continue
                if (bindingValue(row, "by") != by) continue
                val m = bindingValue(row, "method")
                val score = bindingValue(row, "score")
                if (!(m == method || (m.isEmpty() && shape.matches(score)))) continue
                val whenStr = bindingValue(row, "when")
                if (best == null || whenStr > bestWhen) {
                    best = row
                    bestWhen = whenStr
                }
            }
            return best
        }

        val scores = ArrayList<Score>(2)
        latestRow(WIKIDATA_RT, WIKIDATA_TOMATOMETER, RT_SCORE_SHAPE)?.let { rt ->
            val formatted = pct(bindingValue(rt, "score"))
            if (formatted.isNotEmpty()) {
                scores.add(Score("tomatoes", "Rotten Tomatoes", "Critics", formatted, 0, null))
            }
        }
        latestRow(WIKIDATA_MC, WIKIDATA_METASCORE, MC_SCORE_SHAPE)?.let { mc ->
            val formatted = num(bindingValue(mc, "score"), 0)
            if (formatted.isNotEmpty()) {
                scores.add(Score("metacritic", "Metacritic", "Critics", formatted, 0, null))
            }
        }

        fun lowestNumeric(key: String): String? {
            var best: Long? = null
            for (i in 0 until rows.length()) {
                val row = rows.optJSONObject(i) ?: continue
                val s = bindingValue(row, key)
                if (!DIGITS_RE.matches(s)) continue
                val n = s.toLongOrNull() ?: continue
                if (best == null || n < best) best = n
            }
            return best?.toString()
        }

        val first = rows.optJSONObject(0)
        val article = first?.let { bindingValue(it, "article").takeIf { s -> s.isNotEmpty() } }
        val imdb = first?.let { bindingValue(it, "imdb").takeIf { s -> s.isNotEmpty() } }
        val mal = lowestNumeric("mal")
        val anilist = lowestNumeric("anilist")

        val cachedJson = JSONObject()
            .put("scores", encodeScores(scores))
            .put("article", article ?: JSONObject.NULL)
            .put("imdb", imdb ?: JSONObject.NULL)
            .put("mal", mal ?: JSONObject.NULL)
            .put("anilist", anilist ?: JSONObject.NULL)
        diskCache?.put(cacheKey, cachedJson, TTL_MS)

        return WikidataResult(scores = scores, article = article, imdb = imdb, mal = mal, anilist = anilist)
    }

    private suspend fun fetchMdblist(ids: TitleIds, mdblistKey: String): MdblistResult? {
        val by = when {
            ids.imdb != null -> "imdb" to ids.imdb
            ids.tmdb != null -> "tmdb" to ids.tmdb
            ids.mal != null -> "mal" to ids.mal
            else -> return null
        }
        val mdbFp = VeraPluginSettings.fingerprint(mdblistKey)
        val kindKey = if (by.first == "tmdb") "tmdb:${ids.type}" else by.first
        val cacheKey = "reviews:mdb:$kindKey:${by.second}:m$mdbFp"
        diskCache?.getJsonObject(cacheKey)?.let { cached ->
            return MdblistResult(
                scores = decodeScores(cached.optJSONArray("scores")),
                imdb = cached.veraOptText("imdb"),
            )
        }

        val kind = if (by.first == "mal") "any" else if (ids.type == "movie") "movie" else "show"
        val url = "${mdblistBase.trimEnd('/')}/${by.first}/$kind/${veraPctEncode(by.second)}/?apikey=${veraPctEncode(mdblistKey)}"
        val resp = fetchGet(url, timeoutMs = 12_000)
            ?: return MdblistResult(error = "MDBList request failed")

        when (resp.code) {
            401, 403 -> return MdblistResult(error = "MDBList didn't accept your key")
            429 -> return MdblistResult(error = "MDBList's daily limit is used up")
            404 -> {
                diskCache?.put(cacheKey, JSONObject().put("scores", JSONArray()), TTL_MS)
                return MdblistResult(scores = emptyList())
            }
            !in 200..299 -> return MdblistResult(error = "MDBList ${resp.code}")
        }

        val json = runCatching { JSONObject(resp.body) }.getOrNull()
            ?: return MdblistResult(error = "MDBList invalid response")
        val ratings = json.optJSONArray("ratings") ?: JSONArray()

        val scores = ArrayList<Score>()
        for (spec in MDBLIST_SOURCES) {
            var matched: JSONObject? = null
            for (i in 0 until ratings.length()) {
                val item = ratings.optJSONObject(i) ?: continue
                val src = item.veraOptText("source") ?: continue
                if (src == spec.source || (spec.source == "myanimelist" && src == "mal")) {
                    matched = item
                    break
                }
            }
            if (matched == null) continue
            val value = spec.format(matched)
            if (value.isEmpty()) continue
            val votes = when (val rawVotes = if (matched.isNull("votes")) null else matched.opt("votes")) {
                is Number -> rawVotes.toInt()
                is String -> rawVotes.trim().toIntOrNull() ?: 0
                else -> 0
            }
            val itemUrl = matched.veraOptText("url")?.takeIf { it.startsWith("https://") }
            scores.add(Score(spec.source, spec.name, spec.note, value, votes, itemUrl))
        }

        val imdb = json.veraOptText("imdb_id")
        val cachedJson = JSONObject()
            .put("scores", encodeScores(scores))
            .put("imdb", imdb ?: JSONObject.NULL)
        diskCache?.put(cacheKey, cachedJson, TTL_MS)
        return MdblistResult(scores = scores, imdb = imdb)
    }

    private suspend fun fetchWikipedia(article: String): WikipediaResult? {
        val rawTitle = article.substringAfter("/wiki/", missingDelimiterValue = "")
        if (rawTitle.isEmpty()) return null
        val title = veraDecodeUriComponent(rawTitle)
        if (title.isEmpty()) return null

        val cacheKey = "reviews:wp:$title"
        diskCache?.getJsonObject(cacheKey)?.let { cached ->
            val arr = cached.optJSONArray("text")
            val text = if (arr == null) emptyList() else (0 until arr.length()).mapNotNull { i ->
                if (arr.isNull(i)) null else arr.opt(i) as? String
            }
            val cachedUrl = cached.veraOptText("url") ?: article
            return WikipediaResult(text = text, url = cachedUrl)
        }

        val sep = if ('?' in wikipediaApiUrl) "&" else "?"
        val apiBase = "${wikipediaApiUrl}${sep}format=json&formatversion=2&redirects=1&action=parse"
        val headers = VeraNet.userAgentHeaders(mapOf("Api-User-Agent" to VeraNet.USER_AGENT))

        val secResp = fetchGet(
            url = "$apiBase&prop=sections&page=${veraPctEncode(title)}",
            headers = headers,
            timeoutMs = 12_000,
        ) ?: return null
        if (secResp.code !in 200..299) return null

        val secJson = runCatching { JSONObject(secResp.body) }.getOrNull() ?: return null
        val sections = secJson.optJSONObject("parse")?.optJSONArray("sections") ?: JSONArray()
        val picked = pickReceptionSection(sections)

        var resultText: List<String> = emptyList()
        var sectionLine: String? = null
        var resultUrl = article

        if (picked != null) {
            val indexStr = if (picked.isNull("index")) "" else picked.opt("index")?.toString().orEmpty()
            val textResp = fetchGet(
                url = "$apiBase&prop=text&disableeditsection=1&disablelimitreport=1&page=${veraPctEncode(title)}&section=${veraPctEncode(indexStr)}",
                headers = headers,
                timeoutMs = 12_000,
            ) ?: return null
            if (textResp.code !in 200..299) return null

            val textJson = runCatching { JSONObject(textResp.body) }.getOrNull() ?: return null
            val html = textJson.optJSONObject("parse")?.veraOptText("text").orEmpty()
            resultText = extractWikipediaParagraphs(html)
            sectionLine = picked.veraOptText("line")
            val anchor = (picked.veraOptText("anchor") ?: sectionLine ?: "").replace(' ', '_')
            resultUrl = "$article#${veraPctEncode(anchor)}"
        }

        val cachedJson = JSONObject()
            .put("text", JSONArray(resultText))
            .put("section", sectionLine ?: JSONObject.NULL)
            .put("url", resultUrl)
        diskCache?.put(cacheKey, cachedJson, TTL_MS)
        return WikipediaResult(text = resultText, url = resultUrl)
    }

    private fun mappedTmdbReviewsDiskKey(kind: String, idKey: String, tmdbFp: String): String =
        "reviews:tmdb:v2:$kind:$idKey:t$tmdbFp"

    private suspend fun fetchTmdb(ids: TitleIds, tmdbKey: String): TmdbResult {
        val kind = if (ids.type == "movie") "movie" else "tv"
        val idKey = ids.tmdb ?: ids.imdb ?: return TmdbResult()
        val tmdbFp = VeraPluginSettings.fingerprint(tmdbKey)
        val cacheKey = mappedTmdbReviewsDiskKey(kind, idKey, tmdbFp)

        diskCache?.getJsonObject(cacheKey)?.let { cached ->
            return TmdbResult(
                reviews = decodeReviews(cached.optJSONArray("reviews")),
                total = cached.optInt("total", 0),
                url = cached.veraOptText("url"),
            )
        }

        val (json, resolvedId, err) = try {
            tmdbReviews(kind, ids.imdb, ids.tmdb?.toIntOrNull())
        } catch (t: Throwable) {
            if (t is CancellationException) throw t
            return TmdbResult(error = safeTmdbError(t.message, tmdbKey))
        }

        if (err != null) {
            return TmdbResult(error = safeTmdbError(err, tmdbKey))
        }
        if (resolvedId == null || json == null) {
            return TmdbResult()
        }

        val rawResults = json.optJSONArray("results") ?: JSONArray()
        val mapped = ArrayList<Review>(minOf(8, rawResults.length()))
        val limit = minOf(8, rawResults.length())
        for (i in 0 until limit) {
            val item = rawResults.optJSONObject(i) ?: continue
            val text = item.veraOptText("content")
                .orEmpty()
                .replace("\r", "")
                .replace(TMDB_MARKDOWN_RE, "$1")
                .trim()
            if (text.isEmpty()) continue

            val details = item.optJSONObject("author_details")
            val author = details?.veraOptText("name")
                ?: details?.veraOptText("username")
                ?: item.veraOptText("author")
                ?: "TMDB user"
            val rating = details?.let { d ->
                if (d.isNull("rating")) null
                else (d.opt("rating") as? Number)?.toDouble()?.takeIf { it.isFinite() }
            }
            val date = item.veraOptText("created_at") ?: ""
            val reviewUrl = item.veraOptText("url")?.takeIf { it.startsWith("https://") }
            mapped.add(Review(author = author, rating = rating, date = date, text = text, url = reviewUrl))
        }

        val rawTotal = (json.opt("total_results") as? Number)?.toInt() ?: 0
        val total = if (rawTotal > 0) rawTotal else mapped.size
        val url = "https://www.themoviedb.org/$kind/$resolvedId/reviews"

        val cachedJson = JSONObject()
            .put("reviews", encodeReviews(mapped))
            .put("total", total)
            .put("url", url)
        diskCache?.put(cacheKey, cachedJson, TTL_MS)
        return TmdbResult(reviews = mapped, total = total, url = url)
    }

    private suspend fun fetchGet(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int,
    ): VeraHttp.VeraHttpResponse? = withContext(Dispatchers.IO) {
        try {
            VeraHttp.getCached(
                url = url,
                headers = headers,
                forceNetwork = true,
                timeoutMs = timeoutMs,
                clientOverride = clientOverride,
            )
        } catch (t: Throwable) {
            if (t is CancellationException) throw t
            null
        }
    }

    private inline fun <T> runCatchingNonCancel(block: () -> T): Result<T> = try {
        Result.success(block())
    } catch (t: Throwable) {
        if (t is CancellationException) throw t
        Result.failure(t)
    }

    companion object {
        private const val TTL_MS = 3L * 86400_000L
        private const val WIKIDATA_RT = "Q105584"
        private const val WIKIDATA_MC = "Q150248"
        private const val WIKIDATA_TOMATOMETER = "Q108403393"
        private const val WIKIDATA_METASCORE = "Q106515043"
        private const val WIKIDATA_ENTITY_PREFIX = "http://www.wikidata.org/entity/"

        private val IMDB_RE = Regex("^tt\\d+$")
        private val DIGITS_RE = Regex("^\\d+$")
        private val FLOAT_PREFIX_RE = Regex("^\\s*([+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?)")
        private val TRAILING_DOT_ZEROS_RE = Regex("\\.0+$")
        private val RT_SCORE_SHAPE = Regex("^\\d+\\s*%$")
        private val MC_SCORE_SHAPE = Regex("^\\d+\\s*/\\s*100$")
        private val TMDB_MARKDOWN_RE = Regex("[*_]{1,2}([^*_\\n]+)[*_]{1,2}")

        private val SECTION_RE_1 = Regex("^critical (response|reception)$", RegexOption.IGNORE_CASE)
        private val SECTION_RE_2 = Regex("^(critical|critics)", RegexOption.IGNORE_CASE)
        private val SECTION_RE_3 = Regex("^reception", RegexOption.IGNORE_CASE)

        private val CLASS_ATTR_RE = Regex(
            """(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))""",
            RegexOption.IGNORE_CASE,
        )
        private val SUPPRESSED_CLASS_TOKEN_RE = Regex(
            """(?:^|\s)(?:reference|mw-ref|noprint)(?:\s|$)""",
            RegexOption.IGNORE_CASE,
        )
        private val COLLAPSE_WS_RE = Regex("[\\s\\u00A0\\u2007\\u202F]+")
        private val SUPPRESSED_TAGS = setOf("sup", "style", "table", "figure", "blockquote")
        private val VOID_HTML_TAGS = setOf(
            "area", "base", "br", "col", "embed", "hr", "img", "input",
            "link", "meta", "param", "source", "track", "wbr",
        )

        private val MDBLIST_SOURCES = listOf(
            MdblistSourceSpec("tomatoes", "Rotten Tomatoes", "Critics") { r -> pct(r.optValueOrScore()) },
            MdblistSourceSpec("popcorn", "Rotten Tomatoes", "Audience") { r -> pct(r.optValueOrScore()) },
            MdblistSourceSpec("metacritic", "Metacritic", "Critics") { r -> num(r.optValueOrScore(), 0) },
            MdblistSourceSpec("metacriticuser", "Metacritic", "Users") { r -> num(r.optOrNull("value"), 1) },
            MdblistSourceSpec("letterboxd", "Letterboxd", "Members") { r -> num(r.optOrNull("value"), 1, "/5") },
            MdblistSourceSpec("trakt", "Trakt", "Members") { r -> pct(r.optScoreOrValue()) },
            MdblistSourceSpec("tmdb", "TMDB", "Members") { r -> pct(r.optScoreOrValue()) },
            MdblistSourceSpec("rogerebert", "Roger Ebert", "Critic") { r -> num(r.optOrNull("value"), 1, "/4") },
            MdblistSourceSpec("myanimelist", "MyAnimeList", "Members") { r -> num(r.optOrNull("value"), 2) },
        )

        private fun JSONObject.optOrNull(key: String): Any? =
            if (isNull(key)) null else opt(key)

        private fun JSONObject.optValueOrScore(): Any? =
            optOrNull("value") ?: optOrNull("score")

        private fun JSONObject.optScoreOrValue(): Any? =
            optOrNull("score") ?: optOrNull("value")

        private fun parseFloatPrefix(raw: Any?): Double? = when (raw) {
            is Number -> raw.toDouble().takeIf { it.isFinite() }
            is String -> FLOAT_PREFIX_RE.find(raw)?.groupValues?.get(1)?.toDoubleOrNull()?.takeIf { it.isFinite() }
            else -> null
        }

        internal fun pct(raw: Any?): String {
            val n = parseFloatPrefix(raw) ?: return ""
            if (n <= 0.0) return ""
            return String.format(Locale.US, "%d%%", floor(n + 0.5).toLong())
        }

        internal fun num(raw: Any?, digits: Int, suffix: String = ""): String {
            val n = parseFloatPrefix(raw) ?: return ""
            if (n <= 0.0) return ""
            val formatted = String.format(Locale.US, "%.${digits}f", n)
                .replace(TRAILING_DOT_ZEROS_RE, "")
            return formatted + suffix
        }

        private fun safeTmdbError(raw: String?, tmdbKey: String): String {
            val msg = raw?.trim().orEmpty()
            if (msg.isEmpty()) return "TMDB request failed"
            if (tmdbKey.isNotEmpty() && msg.contains(tmdbKey)) return "TMDB request failed"
            if (msg.contains("http://", ignoreCase = true) || msg.contains("https://", ignoreCase = true)) {
                return "TMDB request failed"
            }
            return msg
        }

        private fun pickReceptionSection(sections: JSONArray): JSONObject? {
            val patterns = listOf(SECTION_RE_1, SECTION_RE_2, SECTION_RE_3)
            for (re in patterns) {
                for (i in 0 until sections.length()) {
                    val sec = sections.optJSONObject(i) ?: continue
                    val line = sec.veraOptText("line") ?: continue
                    if (re.containsMatchIn(line)) return sec
                }
            }
            return null
        }

        private data class HtmlStackEntry(
            val tag: String,
            val suppressed: Boolean,
            val paragraphStart: Boolean,
        )

        /**
         * Pure-Kotlin HTML paragraph extractor for Wikipedia critic sections:
         * strips `<style>`, `<sup>`, `<table>`, `<figure>`, `<blockquote>`, HTML comments, and any elements
         * with `reference`/`mw-ref`/`noprint` classes (handling nested spans cleanly via an element stack),
         * then extracts up to 3 `<p>` paragraphs (>= 60 chars, stopping once total > 900 chars).
         */
        internal fun extractWikipediaParagraphs(html: String): List<String> {
            if (html.isEmpty()) return emptyList()
            val out = ArrayList<String>(3)
            var totalLen = 0

            val stack = ArrayList<HtmlStackEntry>()
            var suppressedDepth = 0
            var paragraphBuf: StringBuilder? = null

            fun pushTag(tag: String, suppressed: Boolean, isP: Boolean) {
                if (suppressed) suppressedDepth++
                stack.add(HtmlStackEntry(tag, suppressed, isP))
            }

            fun popMatching(tag: String) {
                val idx = stack.indexOfLast { it.tag == tag }
                if (idx < 0) return
                for (i in stack.lastIndex downTo idx) {
                    val popped = stack.removeAt(i)
                    if (popped.suppressed) suppressedDepth = (suppressedDepth - 1).coerceAtLeast(0)
                    if (popped.paragraphStart) {
                        val buf = paragraphBuf
                        paragraphBuf = null
                        if (buf != null && buf.isNotEmpty()) {
                            val decoded = decodeHtmlEntities(buf.toString()).orEmpty()
                            val collapsed = COLLAPSE_WS_RE.replace(decoded, " ")
                                .trim { it.isWhitespace() || it == '\u00A0' }
                            if (collapsed.length >= 60) {
                                out.add(collapsed)
                                totalLen += collapsed.length
                            }
                        }
                    }
                }
            }

            var i = 0
            val len = html.length
            while (i < len) {
                if (out.size >= 3 || totalLen > 900) break
                val lt = html.indexOf('<', i)
                if (lt < 0) {
                    if (suppressedDepth == 0) {
                        paragraphBuf?.append(html, i, len)
                    }
                    break
                }
                if (lt > i && suppressedDepth == 0) {
                    paragraphBuf?.append(html, i, lt)
                }

                // HTML comments <!-- ... -->
                if (html.startsWith("<!--", lt)) {
                    val endComment = html.indexOf("-->", lt + 4)
                    i = if (endComment < 0) len else endComment + 3
                    continue
                }

                // Find end of tag, respecting quoted attribute values
                val gt = findTagEnd(html, lt + 1)
                if (gt < 0) break

                val rawTag = html.substring(lt + 1, gt).trim()
                i = gt + 1
                if (rawTag.isEmpty() || rawTag.startsWith("!") || rawTag.startsWith("?")) continue

                val isClosing = rawTag.startsWith("/")
                if (isClosing) {
                    val name = readTagName(rawTag, 1)
                    if (name.isNotEmpty()) popMatching(name)
                    continue
                }

                val name = readTagName(rawTag, 0)
                if (name.isEmpty()) continue
                val selfClosing = rawTag.endsWith("/") || name in VOID_HTML_TAGS

                // Skip raw <style>...</style> or <script>...</script> bodies directly
                if (!selfClosing && (name == "style" || name == "script")) {
                    val closeIdx = findClosingTag(html, i, name)
                    i = if (closeIdx < 0) len else closeIdx
                    continue
                }

                if (selfClosing) continue

                val hasSuppressedClass = hasSuppressedClass(rawTag)
                val suppressThis = (name in SUPPRESSED_TAGS) || hasSuppressedClass
                if (name == "p" && suppressedDepth == 0 && !suppressThis) {
                    // Auto-close unclosed <p> if nested <p> appears at active level
                    if (paragraphBuf != null) popMatching("p")
                    paragraphBuf = StringBuilder()
                    pushTag(name, suppressed = false, isP = true)
                } else {
                    pushTag(name, suppressed = suppressThis, isP = false)
                }
            }

            if (out.size < 3 && totalLen <= 900 && paragraphBuf != null) {
                popMatching("p")
            }
            return out
        }

        private fun findTagEnd(html: String, start: Int): Int {
            var quote: Char = '\u0000'
            var i = start
            while (i < html.length) {
                val c = html[i]
                if (quote != '\u0000') {
                    if (c == quote) quote = '\u0000'
                } else {
                    when (c) {
                        '"', '\'' -> quote = c
                        '>' -> return i
                    }
                }
                i++
            }
            return -1
        }

        private fun readTagName(rawTag: String, start: Int): String {
            var idx = start
            while (idx < rawTag.length && rawTag[idx].isWhitespace()) idx++
            val begin = idx
            while (idx < rawTag.length) {
                val c = rawTag[idx]
                if (c.isWhitespace() || c == '/' || c == '>') break
                idx++
            }
            return if (idx > begin) rawTag.substring(begin, idx).lowercase(Locale.US) else ""
        }

        private fun findClosingTag(html: String, start: Int, tagName: String): Int {
            val needle = "</$tagName"
            var pos = start
            while (pos < html.length) {
                val hit = html.indexOf(needle, pos, ignoreCase = true)
                if (hit < 0) return -1
                val after = hit + needle.length
                if (after >= html.length) return html.length
                val nextCh = html[after]
                if (nextCh == '>' || nextCh.isWhitespace()) {
                    val gt = html.indexOf('>', after)
                    return if (gt < 0) html.length else gt + 1
                }
                pos = after
            }
            return -1
        }

        private fun hasSuppressedClass(rawTag: String): Boolean {
            val m = CLASS_ATTR_RE.find(rawTag) ?: return false
            val classValue = m.groupValues[1].ifEmpty { m.groupValues[2] }.ifEmpty { m.groupValues[3] }
            return classValue.isNotEmpty() && SUPPRESSED_CLASS_TOKEN_RE.containsMatchIn(classValue)
        }

        private fun encodeScores(scores: List<Score>): JSONArray = JSONArray().apply {
            for (s in scores) {
                put(
                    JSONObject()
                        .put("source", s.source)
                        .put("name", s.name)
                        .put("note", s.note)
                        .put("value", s.value)
                        .put("votes", s.votes)
                        .put("url", s.url ?: JSONObject.NULL),
                )
            }
        }

        private fun decodeScores(arr: JSONArray?): List<Score> {
            if (arr == null) return emptyList()
            return (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                Score(
                    source = o.optString("source"),
                    name = o.optString("name"),
                    note = o.optString("note"),
                    value = o.optString("value"),
                    votes = o.optInt("votes", 0),
                    url = o.veraOptText("url"),
                )
            }
        }

        private fun encodeReviews(reviews: List<Review>): JSONArray = JSONArray().apply {
            for (r in reviews) {
                put(
                    JSONObject()
                        .put("author", r.author)
                        .put("rating", r.rating ?: JSONObject.NULL)
                        .put("when", r.date)
                        .put("text", r.text)
                        .put("url", r.url ?: JSONObject.NULL),
                )
            }
        }

        private data class ReviewsStage1(
            val wd: WikidataResult?,
            val mdb: MdblistResult?,
            val cat: VeraCatalogClient.TitleIntelResult,
            val early: Deferred<TmdbResult?>?,
        )

        private fun extractCatalogCriticScores(title: JSONObject?): List<Score> {
            val s = title?.optJSONObject("scores") ?: return emptyList()
            val out = ArrayList<Score>(3)
            val rtObj = s.optJSONObject("rt")
            val rtCritic = rtObj?.optDouble("critic", Double.NaN)?.takeIf { it.isFinite() && it > 0.0 }
            if (rtCritic != null) {
                out.add(Score(source = "tomatoes", name = "Rotten Tomatoes", note = "Critics", value = "${Math.round(rtCritic)}%", votes = 0, url = null))
            }
            val rtAudience = rtObj?.optDouble("audience", Double.NaN)?.takeIf { it.isFinite() && it > 0.0 }
            if (rtAudience != null) {
                out.add(Score(source = "popcorn", name = "Rotten Tomatoes", note = "Audience", value = "${Math.round(rtAudience)}%", votes = 0, url = null))
            }
            val mc = s.optDouble("mc", Double.NaN).takeIf { it.isFinite() && it > 0.0 }
            if (mc != null) {
                out.add(Score(source = "metacritic", name = "Metacritic", note = "Critics", value = Math.round(mc).toString(), votes = 0, url = null))
            }
            return out
        }

        private const val REVIEWS_RAM_MAX_ENTRIES = 48
        private const val REVIEWS_RAM_TTL_MS = 15L * 60_000L

        private fun keyFingerprint(raw: String): String {
            if (raw.isEmpty()) return ""
            val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
            return buildString(16) {
                for (i in 0 until 8) {
                    val b = digest[i].toInt() and 0xFF
                    append("0123456789abcdef"[b ushr 4])
                    append("0123456789abcdef"[b and 0x0F])
                }
            }
        }

        private fun decodeReviews(arr: JSONArray?): List<Review> {
            if (arr == null) return emptyList()
            return (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                Review(
                    author = o.optString("author"),
                    rating = if (o.isNull("rating")) null else (o.opt("rating") as? Number)?.toDouble(),
                    date = o.optString("when"),
                    text = o.optString("text"),
                    url = o.veraOptText("url"),
                )
            }
        }
    }
}
