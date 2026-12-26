package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException

/**
 * Resolves and caches content age ratings (Wikidata -> Kitsu -> TMDB) and unrated genre
 * fallbacks (catalog genres -> Cinemeta) with in-memory + 30-day [VeraDiskCache] persistence
 * and concurrent request coalescing. Fails closed (leaves [AgeState.Unknown]) on transient errors.
 */
class VeraAgeLookup(
    private val diskCache: VeraDiskCache?,
    private val tmdbAgeLookup: suspend (String, String) -> Int?,
    private val wikidataUrl: String = "https://query.wikidata.org/sparql",
    private val kitsuBase: String = "https://kitsu.io/api/edge",
    private val cinemetaBase: String = "https://v3-cinemeta.strem.io",
    private val clientOverride: OkHttpClient? = null,
    // (Wikimedia asks every client to name itself: OkHttp's own "okhttp/<version>" can be refused)
    private val userAgent: String = WIKIDATA_USER_AGENT,
    /** Whether TMDB can be asked now: without a key, "no rating" only means the other sites had none */
    private val hasTmdbKey: () -> Boolean = { true },
) {
    private val ageCache = CoalescedCache<String, AgeState>(maxSize = MAX_MEMORY_ENTRIES)
    private val genreCache = CoalescedCache<String, List<String>>(maxSize = MAX_MEMORY_ENTRIES)
    val version = java.util.concurrent.atomic.AtomicLong(0L)
    private val batchCoalescer = BatchCoalescer<String>()
    // Titles kept as unrated while there was no TMDB key ([onKeysChanged] forgets them)
    private val unratedWithoutKey: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    /** Synchronous age state lookup checking memory first, then [diskCache], else [AgeState.Unknown]. */
    fun known(type: String, id: String): AgeState {
        if (type.isBlank() || id.isBlank()) return AgeState.Unknown
        val key = "$type:$id"
        ageCache.get(key)?.let { return it }
        val saved = diskCache?.getJsonObject("$AGE_CACHE_PREFIX$type:$id") ?: return AgeState.Unknown
        if (!saved.has("a")) return AgeState.Unknown
        val state = if (saved.isNull("a")) {
            // (one saved before this was kept could be either: asked for again once there's a key)
            if (saved.optBoolean(NO_KEY, true)) {
                if (hasTmdbKey()) return AgeState.Unknown
                unratedWithoutKey.add(key)
            }
            AgeState.Unrated
        } else {
            val age = (saved.opt("a") as? Number)?.toInt() ?: return AgeState.Unknown
            AgeState.Rated(age)
        }
        ageCache.put(key, state)
        return state
    }

    /** Synchronous genre fallback lookup checking memory first, then [diskCache], else `null`. */
    fun knownGenres(type: String, id: String): List<String>? {
        if (type.isBlank() || id.isBlank()) return null
        val key = "$type:$id"
        genreCache.get(key)?.let { return it }
        val saved = diskCache?.getJsonArray("$GENRE_CACHE_PREFIX$type:$id") ?: return null
        val list = ArrayList<String>(saved.length())
        for (i in 0 until saved.length()) {
            if (saved.isNull(i)) continue
            val g = saved.opt(i) as? String
            if (!g.isNullOrBlank()) list.add(g)
        }
        genreCache.put(key, list)
        return list
    }

    /** Stores known item genres when non-empty; ignores empty lists to avoid blocking Cinemeta fallback. */
    fun cacheGenres(type: String, id: String, genres: List<String>) {
        if (type.isBlank() || id.isBlank()) return
        val clean = normalizeGenreList(genres)
        if (clean.isEmpty()) return
        storeGenres(type, id, clean)
    }

    /**
     * Takes the ratings the page's own lookup found (`dxbi.age:*`, before REV 106 moved the lookup here) for
     * titles this lookup doesn't know: in memory, so a kids profile isn't empty after the upgrade or offline,
     * and the shared 600-entry [diskCache] isn't filled with them. Only real ages ([AgeState.Rated]): a saved
     * "no rating" may have been a failed lookup, so it's asked again. Returns how many were taken.
     */
    fun importKnown(entries: List<Pair<String, Int>>): Int {
        var taken = 0
        for ((key, age) in entries) {
            val type = key.substringBefore(':', "")
            val id = key.substringAfter(':', "")
            if (type.isBlank() || id.isBlank() || age !in 0..21) continue
            if (known(type, id) != AgeState.Unknown) continue
            if (ageCache.putIfAbsent(key, AgeState.Rated(age))) taken++
        }
        if (taken > 0) version.incrementAndGet()
        return taken
    }

    /** Clears in-memory age and genre maps while leaving [diskCache] intact. */
    fun clearMemory() {
        ageCache.clear(cancelInFlight = false)
        genreCache.clear(cancelInFlight = false)
        unratedWithoutKey.clear()
        version.incrementAndGet()
    }

    /** A TMDB key was added or changed: titles kept as unrated without one are looked up again. Real ages stay. */
    fun onKeysChanged() {
        if (!hasTmdbKey()) return
        val stale = unratedWithoutKey.toList()
        if (stale.isEmpty()) return
        for (key in stale) {
            unratedWithoutKey.remove(key)
            ageCache.remove(key)
        }
        version.incrementAndGet()
    }

    private data class Candidate(
        val key: String,
        val type: String,
        val id: String,
        val baseId: String,
        val passedGenres: List<String>,
        val needsAge: Boolean,
    )

    /**
     * Resolves missing age ratings and unrated genre fallbacks for [items] (`Triple(type, id, itemGenres)`),
     * coalescing concurrent lookups and leaving transiently failed entries as [AgeState.Unknown].
     */
    suspend fun resolveBatch(items: List<Triple<String, String, List<String>?>>) {
        if (items.isEmpty()) return

        val merged = LinkedHashMap<String, Triple<String, String, List<String>>>()
        for ((type, id, rawGenres) in items) {
            if (type.isBlank() || id.isBlank()) continue
            val key = "$type:$id"
            val cleanGenres = rawGenres?.let(::normalizeGenreList).orEmpty()
            val prev = merged[key]
            if (prev == null) {
                merged[key] = Triple(type, id, cleanGenres)
            } else if (prev.third.isEmpty() && cleanGenres.isNotEmpty()) {
                merged[key] = Triple(type, id, cleanGenres)
            }
        }
        if (merged.isEmpty()) return

        // Pre-populate passed non-empty genres so Unrated items skip redundant Cinemeta calls.
        for ((_, triple) in merged) {
            val (type, id, genres) = triple
            if (genres.isNotEmpty() && known(type, id) !is AgeState.Rated && knownGenres(type, id) == null) {
                storeGenres(type, id, genres)
            }
        }

        val needsAgeByKey = HashMap<String, Boolean>(merged.size)
        batchCoalescer.runBatch(
            keys = merged.keys.toList(),
            shouldClaim = { key ->
                val (type, id, _) = merged.getValue(key)
                val age = known(type, id)
                val genres = knownGenres(type, id)
                val needsAge = age == AgeState.Unknown
                val needsGenres = genres == null && (age == AgeState.Unknown || age == AgeState.Unrated)
                needsAgeByKey[key] = needsAge
                needsAge || needsGenres
            },
        ) { ownedKeys ->
            val toResolve = ownedKeys.map { key ->
                val (type, id, passedGenres) = merged.getValue(key)
                Candidate(
                    key = key,
                    type = type,
                    id = id,
                    baseId = id.substringBefore(':'),
                    passedGenres = passedGenres,
                    needsAge = needsAgeByKey[key] == true,
                )
            }
            resolveOwnedBatch(toResolve)
        }
    }

    private suspend fun resolveOwnedBatch(candidates: List<Candidate>) {
        val keyed = hasTmdbKey()
        val transientAgeErrors = HashSet<String>()
        val imdbNeed = ArrayList<Candidate>()
        val kitsuNeed = ArrayList<Pair<Candidate, String>>()
        val tmdbDirectNeed = ArrayList<Candidate>()

        for (c in candidates) {
            if (!c.needsAge) continue
            val kitsuMatch = KITSU_ID_RE.matchEntire(c.id)
            when {
                IMDB_ID_RE.matches(c.baseId) -> imdbNeed.add(c)
                kitsuMatch != null -> kitsuNeed.add(c to kitsuMatch.groupValues[1])
                TMDB_ID_RE.matches(c.id) -> tmdbDirectNeed.add(c)
                else -> storeUnrated(c, keyed)
            }
        }

        // 1 & 2. Run Wikidata (60/chunk, Semaphore(4)) and Kitsu (20/chunk, Semaphore(3)) concurrently.
        val unresolvedImdb = ArrayList<Candidate>()
        coroutineScope {
            val wikidataTask = async {
                if (imdbNeed.isEmpty()) return@async emptyList<Pair<List<Candidate>, Pair<Map<String, Int>, Boolean>>>()
                val wdSem = Semaphore(4)
                imdbNeed.chunked(60).map { chunk ->
                    async {
                        wdSem.withPermit {
                            chunk to fetchWikidataBatch(chunk.map { it.baseId }.distinct())
                        }
                    }
                }.awaitAll()
            }
            val kitsuTask = async {
                if (kitsuNeed.isEmpty()) return@async emptyList<Pair<List<Pair<Candidate, String>>, Pair<Map<String, Int>, Boolean>>>()
                val kitsuSem = Semaphore(3)
                kitsuNeed.chunked(20).map { chunk ->
                    async {
                        kitsuSem.withPermit {
                            chunk to fetchKitsuBatch(chunk.map { it.second }.distinct())
                        }
                    }
                }.awaitAll()
            }
            for ((chunk, res) in wikidataTask.await()) {
                val (foundByBase, failed) = res
                for (c in chunk) {
                    val age = foundByBase[c.baseId]
                    if (age != null) {
                        storeAge(c.type, c.id, AgeState.Rated(age))
                    } else {
                        if (failed) transientAgeErrors.add(c.key)
                        unresolvedImdb.add(c)
                    }
                }
            }
            for ((chunk, res) in kitsuTask.await()) {
                val (foundById, failed) = res
                for ((c, kitsuNum) in chunk) {
                    val age = foundById[kitsuNum]
                    if (age != null) {
                        storeAge(c.type, c.id, AgeState.Rated(age))
                    } else if (failed) {
                        transientAgeErrors.add(c.key)
                    } else {
                        storeUnrated(c, keyed)
                    }
                }
            }
        }

        // 3. TMDB fallback with bounded concurrency (Semaphore(8)) for remaining IMDb + direct tmdb:<n>.
        val tmdbCandidates = ArrayList<Pair<Candidate, String>>(unresolvedImdb.size + tmdbDirectNeed.size)
        for (c in unresolvedImdb) tmdbCandidates.add(c to c.baseId)
        for (c in tmdbDirectNeed) tmdbCandidates.add(c to c.id)

        if (tmdbCandidates.isNotEmpty()) {
            val tmdbSem = Semaphore(8)
            val byLookupKey = tmdbCandidates.groupBy { (c, lookupId) -> c.type to lookupId }
            val results = coroutineScope {
                byLookupKey.map { (typeAndId, group) ->
                    async {
                        tmdbSem.withPermit {
                            try {
                                val age = tmdbAgeLookup(typeAndId.first, typeAndId.second)
                                Triple(group, age, false)
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: IOException) {
                                Triple(group, null, true)
                            }
                        }
                    }
                }.awaitAll()
            }
            for ((group, age, ioFailed) in results) {
                for ((c, _) in group) {
                    if (age != null) {
                        storeAge(c.type, c.id, AgeState.Rated(age))
                    } else if (ioFailed) {
                        transientAgeErrors.add(c.key)
                    }
                }
            }
        }

        // 4. Mark remaining non-transient unresolved items as AgeState.Unrated.
        for (c in candidates) {
            if (!c.needsAge) continue
            if (known(c.type, c.id) == AgeState.Unknown && c.key !in transientAgeErrors) {
                storeUnrated(c, keyed)
            }
        }

        // 5. Genre fallback for items that are AgeState.Unrated and still lack known genres.
        val cinemetaQueue = ArrayList<Candidate>()
        for (c in candidates) {
            if (known(c.type, c.id) != AgeState.Unrated) continue
            if (knownGenres(c.type, c.id) != null) continue
            if (c.passedGenres.isNotEmpty()) {
                storeGenres(c.type, c.id, c.passedGenres)
            } else if (IMDB_ID_RE.matches(c.baseId) && (c.type == "movie" || c.type == "series")) {
                cinemetaQueue.add(c)
            } else {
                storeGenres(c.type, c.id, emptyList())
            }
        }

        if (cinemetaQueue.isNotEmpty()) {
            val cinemetaSem = Semaphore(4)
            coroutineScope {
                cinemetaQueue.map { c ->
                    async {
                        cinemetaSem.withPermit {
                            fetchAndStoreCinemetaGenres(c.type, c.id, c.baseId)
                        }
                    }
                }.awaitAll()
            }
        }
    }

    private suspend fun fetchWikidataBatch(imdbIds: List<String>): Pair<Map<String, Int>, Boolean> {
        if (imdbIds.isEmpty()) return emptyMap<String, Int>() to false
        val values = imdbIds.joinToString(" ") { "\"$it\"" }
        fun optLabel(prop: String, v: String) =
            "OPTIONAL { ?item wdt:$prop ?${v}i . ?${v}i rdfs:label ?$v FILTER(LANG(?$v) = \"en\") }"
        val query = "SELECT ?imdb ?mpa ?bbfc ?fsk ?ci WHERE { " +
            "VALUES ?imdb { $values } ?item wdt:P345 ?imdb . " +
            "${optLabel("P1657", "mpa")} ${optLabel("P2629", "bbfc")} " +
            "${optLabel("P1981", "fsk")} ${optLabel("P3216", "ci")} }"
        val url = wikidataUrl.trim().toHttpUrlOrNull()
            ?.newBuilder()
            ?.addQueryParameter("format", "json")
            ?.addQueryParameter("query", query)
            ?.build()
            ?.toString()
            ?: return emptyMap<String, Int>() to true

        val resp = withContext(Dispatchers.IO) {
            try {
                VeraHttp.getCached(
                    url = url,
                    policy = VeraHttp.VeraCachePolicy(0, 0),
                    headers = mapOf("Accept" to "application/sparql-results+json", "User-Agent" to userAgent),
                    forceNetwork = true,
                    timeoutMs = 15_000,
                    clientOverride = clientOverride,
                )
            } catch (e: CancellationException) {
                throw e
            } catch (_: IOException) {
                null
            }
        } ?: return emptyMap<String, Int>() to true

        if (resp.code != 200) return emptyMap<String, Int>() to true
        val bindings = runCatching {
            JSONObject(resp.body).optJSONObject("results")?.optJSONArray("bindings")
        }.getOrNull() ?: return emptyMap<String, Int>() to true

        val found = HashMap<String, Int>()
        for (i in 0 until bindings.length()) {
            val row = bindings.optJSONObject(i) ?: continue
            val tt = bindingValue(row, "imdb") ?: continue
            val us = ratingAge("us", bindingValue(row, "mpa"))
            val others = listOfNotNull(
                ratingAge("uk", bindingValue(row, "bbfc")),
                ratingAge("other", bindingValue(row, "fsk")),
                ratingAge("other", bindingValue(row, "ci")),
            )
            val age = us ?: others.maxOrNull() ?: continue
            val prev = found[tt]
            found[tt] = if (prev == null) age else maxOf(prev, age)
        }
        return found to false
    }

    private suspend fun fetchKitsuBatch(kitsuIds: List<String>): Pair<Map<String, Int>, Boolean> {
        if (kitsuIds.isEmpty()) return emptyMap<String, Int>() to false
        val base = kitsuBase.trim().trimEnd('/')
        if (base.isEmpty()) return emptyMap<String, Int>() to true
        val sep = if ('?' in base) "&" else "?"
        val url = "$base/anime${sep}filter[id]=${kitsuIds.joinToString(",")}&fields[anime]=ageRating&page[limit]=20"

        val resp = withContext(Dispatchers.IO) {
            try {
                VeraHttp.getCached(
                    url = url,
                    policy = VeraHttp.VeraCachePolicy(0, 0),
                    headers = mapOf("Accept" to "application/vnd.api+json, application/json"),
                    forceNetwork = true,
                    timeoutMs = 12_000,
                    clientOverride = clientOverride,
                )
            } catch (e: CancellationException) {
                throw e
            } catch (_: IOException) {
                null
            }
        } ?: return emptyMap<String, Int>() to true

        if (resp.code != 200) return emptyMap<String, Int>() to true
        val data = runCatching {
            JSONObject(resp.body).optJSONArray("data")
        }.getOrNull() ?: return emptyMap<String, Int>() to true

        val found = HashMap<String, Int>()
        for (i in 0 until data.length()) {
            val entry = data.optJSONObject(i) ?: continue
            val entryId = if (entry.isNull("id")) "" else entry.opt("id")?.toString().orEmpty()
            if (entryId.isEmpty()) continue
            val attrs = entry.optJSONObject("attributes")
            val rawRating = if (attrs == null || attrs.isNull("ageRating")) null else attrs.optString("ageRating", "")
            val age = ratingAge("kitsu", rawRating) ?: continue
            found[entryId] = age
        }
        return found to false
    }

    private suspend fun fetchAndStoreCinemetaGenres(type: String, id: String, baseId: String) {
        val url = cinemetaBase.trim().toHttpUrlOrNull()
            ?.newBuilder()
            ?.addPathSegment("meta")
            ?.addPathSegment(type)
            ?.addPathSegment("$baseId.json")
            ?.build()
            ?.toString()
            ?: return

        val resp = withContext(Dispatchers.IO) {
            try {
                VeraHttp.getCached(
                    url = url,
                    policy = VeraHttp.VeraCachePolicy(0, 0),
                    forceNetwork = true,
                    timeoutMs = 7_000,
                    clientOverride = clientOverride,
                )
            } catch (e: CancellationException) {
                throw e
            } catch (_: IOException) {
                null
            }
        } ?: return

        if (resp.code == 404 || resp.code == 410) {
            storeGenres(type, id, emptyList())
            return
        }
        if (resp.code != 200) return

        val root = runCatching { JSONObject(resp.body) }.getOrNull() ?: return
        val meta = root.optJSONObject("meta")
        val genres = if (meta != null) extractMetaGenres(meta) else emptyList()
        storeGenres(type, id, genres)
    }

    /** [keyed]: whether there was a TMDB key when the lookup began. One added since hasn't been asked: left unknown. */
    private fun storeUnrated(c: Candidate, keyed: Boolean) {
        if (keyed || !hasTmdbKey()) storeAge(c.type, c.id, AgeState.Unrated)
    }

    private fun storeAge(type: String, id: String, state: AgeState) {
        val key = "$type:$id"
        val keyless = state == AgeState.Unrated && !hasTmdbKey()
        if (keyless) unratedWithoutKey.add(key) else unratedWithoutKey.remove(key)
        ageCache.put(key, state)
        version.incrementAndGet()
        val value: Any = when (state) {
            is AgeState.Rated -> state.age
            AgeState.Unrated -> JSONObject.NULL
            AgeState.Unknown -> return
        }
        diskCache?.put("$AGE_CACHE_PREFIX$type:$id", JSONObject().put("a", value).apply { if (state == AgeState.Unrated) put(NO_KEY, keyless) }, AGE_TTL_MS)
    }

    private fun storeGenres(type: String, id: String, genres: List<String>) {
        val key = "$type:$id"
        genreCache.put(key, genres)
        version.incrementAndGet()
        diskCache?.put("$GENRE_CACHE_PREFIX$type:$id", JSONArray(genres), AGE_TTL_MS)
    }

    private fun bindingValue(row: JSONObject, key: String): String? {
        val cell = row.optJSONObject(key) ?: return null
        if (cell.isNull("value")) return null
        return cell.optString("value", "").takeIf { it.isNotEmpty() }
    }

    private fun extractMetaGenres(meta: JSONObject): List<String> {
        val links = meta.optJSONArray("links")
        if (links != null) {
            val fromLinks = ArrayList<String>()
            for (i in 0 until links.length()) {
                val l = links.optJSONObject(i) ?: continue
                val cat = if (l.isNull("category")) "" else l.optString("category", "")
                if (cat == "Genres") {
                    val raw = if (l.isNull("name")) "" else l.optString("name", "")
                    decodeHtmlEntities(raw)?.trim()?.takeIf { it.isNotEmpty() }?.let { fromLinks.add(it) }
                }
            }
            if (fromLinks.isNotEmpty()) return fromLinks
        }
        for (field in arrayOf("genres", "genre")) {
            val arr = meta.optJSONArray(field) ?: continue
            val out = ArrayList<String>(arr.length())
            for (i in 0 until arr.length()) {
                if (arr.isNull(i)) continue
                val s = arr.opt(i) as? String ?: continue
                decodeHtmlEntities(s)?.trim()?.takeIf { it.isNotEmpty() }?.let { out.add(it) }
            }
            if (out.isNotEmpty()) return out
        }
        return emptyList()
    }

    private fun normalizeGenreList(genres: List<String>): List<String> =
        genres.mapNotNull { g -> decodeHtmlEntities(g)?.trim()?.takeIf { it.isNotEmpty() } }

    companion object {
        /** Wikidata's User-Agent when no version is known (VeraNet adds the app's) */
        const val WIKIDATA_USER_AGENT = "Vera ($VERA_DEVICE; https://github.com/Oldales/vera)"
        fun wikidataUserAgent(version: String): String = "Vera/$version ($VERA_DEVICE; https://github.com/Oldales/vera)"
        private const val MAX_MEMORY_ENTRIES = 16_384
        private const val AGE_TTL_MS = 30L * 86400_000L
        private const val AGE_CACHE_PREFIX = "age:v1:"
        private const val GENRE_CACHE_PREFIX = "age-genres:v1:"
        private const val NO_KEY = "nk"
        private val IMDB_ID_RE = Regex("^tt\\d+$")
        private val KITSU_ID_RE = Regex("^kitsu:(\\d+)(?::.*)?$")
        private val TMDB_ID_RE = Regex("^tmdb:\\d+$")
    }
}
