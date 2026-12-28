package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.phone.CatalogAgePipeline
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

/**
 * More Like This as a title page gets it, on Android and on the iPhone: the page's own answer when AI or the catalog's
 * vectors order it, else made here from TMDB and the catalog ([VeraMoreLikeEngine]). Only titles this viewer may see, the
 * watched ones last, at most four of one genre before the others, and none that's in the title's own collection.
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
) {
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
        if (s.veraVectorMoreLike && pageReady() && s.tmdbKey.trim().isNotEmpty()) {
            // Bounded single attempt when AI reranking is off: never wait on a cold or stuck engine
            // before falling through to fast native TMDB + Layer 2 catalog neighbors.
            val ans = withTimeoutOrNull(6_500) { page(who, "phone.veraMore", arrayOf(type, id)) }
            if (viewerId() != who) return null
            if (ans is JSONObject) {
                val hasContent = (ans.optJSONArray("like")?.length() ?: 0) > 0 || (ans.optJSONArray("videos")?.length() ?: 0) > 0 || ans.optJSONObject("collection") != null
                if (hasContent || ans.optBoolean("adult", false) || !ans.optBoolean("tmdb", true)) return ans
            }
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
        val marks = if (like.isNotEmpty() && pageReady()) {
            (withTimeoutOrNull(3_000) { page(who, "phone.veraSearchMarks", arrayOf(JSONArray(like.map { it.id }))) } as? JSONObject)?.optJSONObject("marks")
        } else null
        if (viewerId() != who || viewerKids() != startKids) return null
        val out = JSONObject().put("tmdb", raw.tmdb).put("like", likeJson(inOrder(like) { marks?.optJSONObject(it)?.optBoolean("watched") == true })).put("videos", videos)
        if (collection != null) out.put("collection", collectionJson(collection))
        return out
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
