package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.phone.CatalogAgePipeline
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

/**
 * More Like This as a title page gets it, on Android and on the iPhone: the page's own answer only when AI
 * reranking is active; otherwise made natively from TMDB and the static catalog ([VeraMoreLikeEngine], with
 * Layer 3 semantic neighbors and 7-day disk cache) and overlaid with one bounded viewer-personalization call
 * (`phone.veraMoreOverlay`: dismissed titles, taste/language ordering, and watched marks). Only titles this
 * viewer may see, dismissed titles filtered out (JS `veraSignals.activeDismissedIds` is the sole source of
 * truth; per-viewer RAM + best-effort disk fallback refreshes on each successful overlay, so a dismissal made
 * right before app close can reappear on a cold start until the page is ready), watched ones last, at most
 * four of one genre before the others, and none that's in the title's own collection.
 *
 * [page] asks the page as [viewerId]'s viewer; nothing is given once that has changed.
 */
internal class VeraMoreAnswer(
    private val settings: () -> PluginSettings,
    private val moreLike: VeraMoreLikeEngine,
    private val pipeline: CatalogAgePipeline,
    private val rules: () -> RulesSnapshot?,
    private val viewerId: () -> String?,
    private val viewerKids: () -> Boolean,
    private val pageReady: () -> Boolean,
    private val page: suspend (viewerId: String, method: String, args: Array<out Any?>) -> Any?,
    private val diskCache: VeraDiskCache? = null,
) {
    private val overlayLock = Any()
    private var generation = 0L
    private val lastDismissedByViewer = HashMap<String, Set<String>>()
    private val lastWatchedByViewer = HashMap<String, MutableSet<String>>()

    fun clearMemory() {
        synchronized(overlayLock) {
            generation++
            lastDismissedByViewer.clear()
            lastWatchedByViewer.clear()
        }
    }

    suspend fun more(who: String?, type: String, id: String, refiltersAges: Boolean = false): JSONObject? {
        if (who.isNullOrEmpty() || viewerId() != who) return null
        val before = rules()
        val kids = viewerKids()
        val result = readMore(who, type, id)
        val after = rules()
        return if (viewerId() == who && viewerKids() == kids && before?.viewerId == after?.viewerId &&
            before?.adultContent == after?.adultContent && (before?.kidsAge == after?.kidsAge ||
                (refiltersAges && (before?.kidsAge ?: 0) > 0 && (after?.kidsAge ?: 0) > 0))) result else null
    }

    private suspend fun readMore(who: String, type: String, id: String): JSONObject? {
        val s = settings()
        if (s.veraOpenRouterKey.isNotEmpty() && s.veraAiRerank) {
            repeat(2) { attempt ->
                val ans = page(who, "phone.veraMore", arrayOf(type, id))
                if (viewerId() != who) return null
                if (ans is JSONObject) return ans
                if (attempt == 0) delay(1200)
            }
            return null
        }
        return ownMore(who, type.trim(), id.trim())
    }

    private suspend fun ownMore(who: String, type: String, id: String): JSONObject? {
        if ((type != "movie" && type != "series") || !IMDB_ID.matches(id)) {
            return JSONObject().put("tmdb", true).put("like", JSONArray()).put("videos", JSONArray())
        }
        val startRules = rules()
        val startKids = viewerKids() || (startRules?.kidsAge ?: 0) > 0
        val startMaxAge = startRules?.kidsAge?.takeIf { it > 0 }
        val startAllowAdult = startRules?.viewerId == who && !startKids && startMaxAge == null && startRules?.adultContent == true
        val raw = moreLike.moreRaw(
            type,
            id,
            kidsSafe = startKids,
            maxAge = startMaxAge,
            includeAdult = startAllowAdult,
        )
        val afterRules = rules()
        val afterKids = viewerKids() || (afterRules?.kidsAge ?: 0) > 0
        val afterAllowAdult = !afterKids && (afterRules?.kidsAge ?: 0) <= 0 && afterRules?.adultContent == true
        if (viewerId() != who || afterKids != startKids || afterAllowAdult != startAllowAdult) return null
        val videos = JSONArray().apply {
            raw.videos.forEach { v -> put(JSONObject().put("key", v.key).put("name", v.name).put("type", v.type)) }
        }
        val rawCol = raw.collection
        if (raw.candidates.isEmpty() && rawCol == null) {
            return JSONObject().put("tmdb", raw.tmdb).put("like", JSONArray()).put("videos", videos)
        }
        val now = rules()
        val kept = if (raw.candidates.isEmpty()) emptyList()
        else pipeline.filterCandidates(raw.candidates, now, who, { it.type }, { it.id })
        val collection = rawCol?.let { col ->
            val keptCol = pipeline.filterCandidates(col.items, now, who, { it.type }, { it.id })
            VeraCollectionRules.filterCollectionForViewer(col, keptCol.mapTo(HashSet()) { "${it.type}:${it.id}" })
        }
        if (viewerId() != who || viewerKids() != startKids) return null
        val like = VeraCollectionRules.excludeFromMoreLike(collection, id, kept) { it.id }

        val overlay = fetchOverlay(who, type, like, startKids)
        if (viewerId() != who || viewerKids() != startKids) return null

        val dismissed = if (startKids) emptySet() else overlay.dismissed
        val notDismissed = if (dismissed.isEmpty()) like else like.filter { it.id !in dismissed }
        val tasteOrdered = applyOrder(notDismissed, overlay.order)
        val out = JSONObject()
            .put("tmdb", raw.tmdb)
            .put("like", likeJson(inOrder(tasteOrdered) { it in overlay.watched }))
            .put("videos", videos)
        if (collection != null) out.put("collection", collectionJson(collection))
        return out
    }

    private data class Overlay(
        val dismissed: Set<String>,
        val order: List<String>?,
        val watched: Set<String>,
    )

    private suspend fun readDismissedDisk(who: String, gen: Long): Set<String> {
        val cache = diskCache ?: return emptySet()
        val arr = try {
            withContext(Dispatchers.IO) { cache.getJsonArray("$DISMISSED_DISK_PREFIX$who") }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            null
        } ?: return emptySet()
        val set = HashSet<String>(arr.length())
        for (i in 0 until arr.length()) {
            arr.optString(i).trim().takeIf { it.isNotEmpty() }?.let(set::add)
        }
        synchronized(overlayLock) {
            if (generation == gen && viewerId() == who) {
                if (lastDismissedByViewer.size >= 16 && !lastDismissedByViewer.containsKey(who)) {
                    lastDismissedByViewer.clear()
                }
                lastDismissedByViewer[who] = set
            }
        }
        return set
    }

    private suspend fun writeDismissedDisk(who: String, gen: Long, set: Set<String>) {
        val cache = diskCache ?: return
        val key = "$DISMISSED_DISK_PREFIX$who"
        withContext(Dispatchers.IO + NonCancellable) {
            try {
                cache.put(key, JSONArray(set.toList()), DISMISSED_DISK_TTL_MS)
                if (synchronized(overlayLock) { generation != gen }) {
                    cache.put(key, JSONArray(), 0L)
                }
            } catch (_: Throwable) {
                // Best-effort disk fallback: storage failure must never drop a ready More Like This row.
            }
        }
    }

    private suspend fun fetchOverlay(
        who: String,
        type: String,
        like: List<VeraMoreLikeEngine.MoreLikeCandidate>,
        kids: Boolean,
    ): Overlay {
        val gen = synchronized(overlayLock) { generation }
        val ramDismissed = synchronized(overlayLock) { lastDismissedByViewer[who] }
        val fallbackDismissed = if (kids) emptySet() else (ramDismissed ?: readDismissedDisk(who, gen))
        val fallbackWatched = synchronized(overlayLock) { lastWatchedByViewer[who]?.toSet().orEmpty() }
        if (like.isEmpty() || !pageReady()) {
            return Overlay(dismissed = fallbackDismissed, order = null, watched = fallbackWatched)
        }
        val itemsJson = JSONArray()
        for (c in like) {
            val o = JSONObject()
                .put("id", c.id)
                .put("name", c.name)
            c.year?.let { o.put("year", it) }
            c.meta?.let { m ->
                o.put("s", m.scoreRank)
                    .put("g", JSONArray(m.genreIds))
                    .put("l", m.lang)
                    .put("v", m.voteAverage)
                    .put("n", m.voteCount)
                    .put("p", m.popularity)
            }
            itemsJson.put(o)
        }
        var overlayReturned = false
        val ans = withTimeoutOrNull(OVERLAY_TIMEOUT_MS) {
            page(who, "phone.veraMoreOverlay", arrayOf(type, itemsJson)).also { overlayReturned = true }
        }
        val overlayObj = ans as? JSONObject
        if (overlayObj != null) {
            val respViewer = overlayObj.optString("viewer", "")
            if (respViewer.isNotEmpty() && respViewer != who) {
                return Overlay(dismissed = fallbackDismissed, order = null, watched = fallbackWatched)
            }
            val dismissed = if (kids) {
                emptySet()
            } else {
                val dArr = overlayObj.optJSONArray("dismissed")
                if (dArr != null) {
                    val set = HashSet<String>(dArr.length())
                    for (i in 0 until dArr.length()) {
                        dArr.optString(i).trim().takeIf { it.isNotEmpty() }?.let(set::add)
                    }
                    val savedRam = synchronized(overlayLock) {
                        if (generation != gen || viewerId() != who) return@synchronized false
                        if (lastDismissedByViewer.size >= 16 && !lastDismissedByViewer.containsKey(who)) {
                            lastDismissedByViewer.clear()
                        }
                        lastDismissedByViewer[who] = set
                        true
                    }
                    if (savedRam) {
                        writeDismissedDisk(who, gen, set)
                    }
                    set
                } else fallbackDismissed
            }
            val order = if (kids) null else overlayObj.optJSONArray("order")?.let { arr ->
                (0 until arr.length()).mapNotNull { arr.optString(it).trim().takeIf { s -> s.isNotEmpty() } }
                    .takeIf { it.isNotEmpty() }
            }
            val marksLoading = overlayObj.optBoolean("marksLoading", false)
            val marksObj = overlayObj.optJSONObject("marks")
            val watched = mergeWatched(who, gen, like, marksObj, marksLoading, fallbackWatched)
            return Overlay(dismissed = dismissed, order = order, watched = watched)
        }
        // If phone.veraMoreOverlay actually timed out, stop immediately to keep wait bounded.
        if (!overlayReturned) {
            return Overlay(dismissed = fallbackDismissed, order = null, watched = fallbackWatched)
        }
        // Fallback for older/fake pages that immediately return null for `phone.veraMoreOverlay`
        // and only implement `phone.veraSearchMarks`.
        val marksAns = withTimeoutOrNull(OVERLAY_TIMEOUT_MS) {
            page(who, "phone.veraSearchMarks", arrayOf(JSONArray(like.map { it.id })))
        } as? JSONObject
        val watched = if (marksAns != null) {
            mergeWatched(who, gen, like, marksAns.optJSONObject("marks"), marksAns.optBoolean("loading", false), fallbackWatched)
        } else {
            fallbackWatched
        }
        return Overlay(dismissed = fallbackDismissed, order = null, watched = watched)
    }

    private fun mergeWatched(
        who: String,
        gen: Long,
        like: List<VeraMoreLikeEngine.MoreLikeCandidate>,
        marksObj: JSONObject?,
        marksLoading: Boolean,
        fallbackWatched: Set<String>,
    ): Set<String> {
        if (marksLoading || marksObj == null) return fallbackWatched
        return synchronized(overlayLock) {
            if (generation != gen || viewerId() != who) return@synchronized fallbackWatched
            if (lastWatchedByViewer.size >= 16 && !lastWatchedByViewer.containsKey(who)) {
                lastWatchedByViewer.clear()
            }
            val stored = lastWatchedByViewer.getOrPut(who) { HashSet() }
            for (c in like) {
                val entry = marksObj.optJSONObject(c.id) ?: continue
                if (entry.optBoolean("watched", false)) stored.add(c.id) else stored.remove(c.id)
            }
            stored.toSet()
        }
    }

    private fun applyOrder(
        list: List<VeraMoreLikeEngine.MoreLikeCandidate>,
        order: List<String>?,
    ): List<VeraMoreLikeEngine.MoreLikeCandidate> {
        if (order.isNullOrEmpty() || list.size <= 1) return list
        val rank = HashMap<String, Int>(order.size)
        for (i in order.indices) {
            if (!rank.containsKey(order[i])) rank[order[i]] = i
        }
        return list.withIndex()
            .sortedWith(compareBy<IndexedValue<VeraMoreLikeEngine.MoreLikeCandidate>> { rank[it.value.id] ?: Int.MAX_VALUE }.thenBy { it.index })
            .map { it.value }
    }

    private fun likeJson(list: List<VeraMoreLikeEngine.MoreLikeCandidate>) = JSONArray().apply {
        list.forEach { c ->
            put(JSONObject().put("id", c.id).put("type", c.type).put("name", c.name).put("poster", c.poster).put("year", c.year ?: JSONObject.NULL))
        }
    }

    private fun collectionJson(col: VeraCollectionRules.CollectionRaw): JSONObject {
        val items = JSONArray()
        col.items.forEach { item ->
            items.put(
                JSONObject()
                    .put("id", item.id)
                    .put("type", item.type)
                    .put("name", item.name)
                    .put("poster", item.poster ?: JSONObject.NULL)
                    .put("year", item.year ?: JSONObject.NULL)
                    .put("releaseDate", item.releaseDate ?: JSONObject.NULL)
                    .put("current", item.current)
                    .put("upcoming", item.upcoming),
            )
        }
        return JSONObject().put("name", col.name).put("items", items)
    }

    companion object {
        private val IMDB_ID = Regex("^tt\\d+$")
        private const val MOST = 20
        private const val OF_ONE_GENRE = 4
        private const val OVERLAY_TIMEOUT_MS = 1_200L
        private const val DISMISSED_DISK_PREFIX = "more_dismissed:"
        private const val DISMISSED_DISK_TTL_MS = 30L * 86_400_000L

        /** The first [MOST]: at most [OF_ONE_GENRE] of a genre, then the rest, then what's been watched */
        internal fun inOrder(list: List<VeraMoreLikeEngine.MoreLikeCandidate>, watched: (id: String) -> Boolean): List<VeraMoreLikeEngine.MoreLikeCandidate> {
            val (seen, unseen) = list.partition { watched(it.id) }
            val counts = HashMap<String, Int>()
            val first = ArrayList<VeraMoreLikeEngine.MoreLikeCandidate>()
            val later = ArrayList<VeraMoreLikeEngine.MoreLikeCandidate>()
            for (c in unseen) {
                if (c.own.any { (counts[it] ?: 0) >= OF_ONE_GENRE }) {
                    later.add(c)
                } else {
                    c.own.forEach { g -> counts[g] = (counts[g] ?: 0) + 1 }
                    first.add(c)
                }
            }
            return (first + later + seen).take(MOST)
        }
    }
}
