package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.ranking.VeraTitleIdentity
import com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata
import org.json.JSONArray
import org.json.JSONObject

/**
 * Title details as each viewer last saw them, on disk, so a page opened before shows at once while the addons are asked
 * again. Only what the page draws is saved ([slim]): addon links (they can hold the owner's keys), embedded streams and
 * the viewer's own marks are left out. A saved answer goes through the same viewer rules as a new one when it's read.
 */
internal class VeraMetaKeep(private val disk: VeraDiskCache) {
    /** (under another database's id only its own answer: one an addon translated could be another title's page) */
    fun get(viewer: String, type: String, id: String): JSONObject? =
        disk.getJsonObject(key(viewer, type, id))?.takeIf { id.startsWith("tt") || sure(it, id) }

    private fun sure(meta: JSONObject, id: String) = meta.has(VeraTitleIdentity.KEY) && VeraTitleIdentity.direct(meta, id)

    fun put(viewer: String, type: String, id: String, slim: JSONObject) = disk.put(key(viewer, type, id), slim, KEEP_MS)

    fun clear() = disk.clear()

    private fun key(viewer: String, type: String, id: String) = "marked|$viewer|$type|$id"

    companion object {
        const val ENTRIES = 300
        private const val KEEP_MS = 30L * 24 * 3_600_000

        private val META = listOf(
            "id", "type", "name", "poster", "background", "logo", "posterShape", "releaseInfo", "runtime", "imdbRating",
            "description", "genres", "genre", "cast", "director", "directors", "status", "released",
            VeraAddonClient.MERGED_NAME_KEY, VeraTitleIdentity.KEY,
        )
        private val VIDEO = listOf(
            "id", "title", "name", "season", "episode", "number", "thumbnail", "released", "overview", "description",
        )

        /** What [metaJsonToDetailsJson] reads of [meta], and nothing else */
        fun slim(meta: JSONObject): JSONObject {
            val out = pick(meta, META)
            if (titleMarkedAdult(meta)) out.put("adult", true)
            objects(meta, "links") { pick(it, listOf("name", "category")) }?.let { out.put("links", it) }
            objects(meta, "trailers") { pick(it, listOf("source")) }?.let { out.put("trailers", it) }
            objects(meta, "trailerStreams") { pick(it, listOf("ytId")) }?.let { out.put("trailerStreams", it) }
            objects(meta, "videos") { v ->
                pick(v, VIDEO).also { o -> v.optJSONObject("seriesInfo")?.let { o.put("seriesInfo", pick(it, listOf("season", "episode"))) }
                    // (only without a date: with one, the day says it, also once it has passed)
                    if (v.optBoolean("upcoming") && VeraTitleMetadata.parseIsoDays(v.optString("released")) == null) o.put("upcoming", true)
                }
            }?.let { out.put("videos", it) }
            return out
        }

        private fun pick(from: JSONObject, names: List<String>): JSONObject {
            val out = JSONObject()
            for (n in names) if (!from.isNull(n)) out.put(n, from.get(n))
            return out
        }

        private fun objects(from: JSONObject, name: String, map: (JSONObject) -> JSONObject): JSONArray? {
            val list = from.optJSONArray(name) ?: return null
            val out = JSONArray()
            for (i in 0 until list.length()) list.optJSONObject(i)?.let { out.put(map(it)) }
            return out
        }

        /** The same answer: compared as it's written, so nothing is drawn again for one that didn't change */
        fun same(a: JSONObject, b: JSONObject): Boolean =
            JSONObject(a.toString()).toString() == JSONObject(b.toString()).toString()
    }
}
