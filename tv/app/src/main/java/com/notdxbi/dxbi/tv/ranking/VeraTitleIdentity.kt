package com.notdxbi.dxbi.tv.ranking

import org.json.JSONArray
import org.json.JSONObject

/**
 * Whether two addons' answers are about the same title. An addon may answer one database's id with another's, and get
 * the wrong title: `mal:57557` ("The One Piece") came back as `kitsu:13510` ("Beyblade Burst God"), and the page mixed
 * the two.
 *
 * An answer carrying the id that was asked for is *direct*. Any other was translated by its addon, and counts next to
 * a direct one only when both name the same title: a number in common, and no database where they differ (two seasons
 * can share an IMDb id). Specified and proved in `vera/proofs/TitleIdentitySpec.lean`; checked on the recorded answers
 * by `VeraAnimeRulesTest`.
 *
 * IMDb ids are left alone: every addon speaks those, so they aren't translated.
 *
 * ARM, a public list of anime ids, says which numbers belong to one ([list]). A translated answer that agrees with it
 * ([listed]) needn't wait for the other addons, one of which may hang.
 */
object VeraTitleIdentity {
    /** On a title's details: the ids it goes by ("mal:57557"), kept with the saved page, the one it answered under first ([note]) */
    const val KEY = "veraIds"

    private val IMDB = Regex("^tt\\d+$")
    private val ANIME = Regex("^(mal|kitsu|anilist|anidb):(\\d+)$")
    private val LISTS = mapOf("mal" to "myanimelist", "kitsu" to "kitsu", "anilist" to "anilist", "anidb" to "anidb")
    private val NUMBERED = Regex("^(kitsu|mal|anilist|anidb|tmdb|tvdb):(\\d+)$")
    private val NUMBERED_VIDEO = Regex("^(kitsu|mal|anilist|anidb):(\\d+)(?::\\d+){1,2}$")
    private val FIELDS = listOf(
        "imdb_id" to "imdb", "_imdbId" to "imdb", "kitsu_id" to "kitsu", "_kitsuId" to "kitsu", "mal_id" to "mal",
        "_malId" to "mal", "anilist_id" to "anilist", "_anilistId" to "anilist", "anidb_id" to "anidb", "_anidbId" to "anidb",
    )

    /** The databases [meta] names its title in, and the number in each: by its own id first, then its fields, then its episodes */
    fun ids(meta: JSONObject): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        fun add(whole: String) {
            if (IMDB.matches(whole)) out.putIfMissing("imdb", whole)
            else NUMBERED.find(whole)?.let { out.putIfMissing(it.groupValues[1], it.groupValues[2]) }
        }
        add(text(meta, "id"))
        meta.optJSONArray(KEY)?.let { list -> for (i in 0 until list.length()) add(list.optString(i)) }
        for ((field, base) in FIELDS) {
            val value = text(meta, field)
            if (base == "imdb") add(value) else add("$base:$value")
        }
        // (a show whose episodes come from several entries has no one number there)
        val videos = meta.optJSONArray("videos")
        if (videos != null) {
            val seen = LinkedHashSet<Pair<String, String>>()
            for (i in 0 until videos.length()) {
                val v = videos.optJSONObject(i) ?: continue
                NUMBERED_VIDEO.find(text(v, "id"))?.let { seen.add(it.groupValues[1] to it.groupValues[2]) }
            }
            for ((base, all) in seen.groupBy { it.first }) if (all.size == 1) out.putIfMissing(base, all[0].second)
        }
        return out
    }

    /** [meta] answers for [id] itself */
    fun direct(meta: JSONObject, id: String): Boolean {
        if (IMDB.matches(id)) return true
        val own = text(meta, "id")
        if (own.isEmpty() || own == id) return true
        // (one further on is only what the addon says elsewhere on it: a wrong translation can carry that too)
        return meta.optJSONArray(KEY)?.optString(0) == id
    }

    fun same(a: JSONObject, b: JSONObject): Boolean {
        val x = ids(a)
        val y = ids(b)
        val both = x.keys.filter { it in y }
        return both.isNotEmpty() && both.all { x[it] == y[it] }
    }

    /** Where ARM has [id]: its name there and the number. Null for one it doesn't list */
    fun listPlace(id: String): Pair<String, String>? =
        ANIME.find(id)?.let { LISTS.getValue(it.groupValues[1]) to it.groupValues[2] }

    /** ARM's answer for [id]: its numbers in the anime databases. Null when it isn't about [id], or names no other one */
    fun list(answer: JSONObject, id: String): Map<String, String>? = numbers(answer).takeIf { it.size > 1 && about(answer, id) }

    /** ARM's [answer] is about [id]: anything else is a fault, and asked again next time */
    fun about(answer: JSONObject, id: String): Boolean =
        numbers(answer)[id.substringBefore(':')] == id.substringAfter(':') && LISTS.values.all { answer.isNull(it) || whole(answer.opt(it)) != null }

    private fun numbers(answer: JSONObject): Map<String, String> =
        LISTS.entries.mapNotNull { (base, name) ->
            (if (answer.isNull(name)) null else whole(answer.opt(name)))?.let { base to it }
        }.toMap()

    private fun whole(value: Any?): String? =
        (value as? Number)?.takeIf { it.toDouble() == it.toLong().toDouble() }?.toLong()?.toString()

    /**
     * [meta] is the title ARM has under [id]: an anime number in common, and none that differs. Another number than
     * [id]'s own: a wrong translation can repeat that one.
     */
    fun listed(meta: JSONObject, list: Map<String, String>?, id: String): Boolean {
        val own = ids(meta)
        val both = list?.keys?.filter { it in own } ?: return false
        return both.any { it != id.substringBefore(':') } && !against(own, list)
    }

    private fun against(own: Map<String, String>, list: Map<String, String>) = list.any { (base, number) -> base in own && own[base] != number }

    /**
     * Every addon has answered [id] and there's nothing for ARM to choose: one answered for the id itself, or all name
     * the same number in an anime database. A shared IMDb id alone isn't enough, the wrong show can carry it. With no
     * anime number in any of them ARM has nothing to compare.
     */
    fun agreed(answers: List<JSONObject>, id: String): Boolean {
        if (answers.size < 2 || answers.any { direct(it, id) }) return true
        val asked = id.substringBefore(':') to id.substringAfter(':')
        if (answers.all { a -> ids(a).all { (base, number) -> base !in LISTS || base to number == asked } }) return true
        val first = ids(answers[0]).filterKeys { it in LISTS && it != id.substringBefore(':') }
        return answers.drop(1).all { a -> same(answers[0], a) && ids(a).any { (base, number) -> first[base] == number } }
    }

    /** The answers the page may use, as places in [answers] (the addons' order). [list]: what ARM said, if it did */
    fun usable(answers: List<JSONObject>, id: String, list: Map<String, String>? = null): List<Int> {
        if (list != null && answers.none { direct(it, id) }) {
            val listed = answers.firstOrNull { listed(it, list, id) }
            if (listed != null) return answers.indices.filter { listed(answers[it], list, id) || same(listed, answers[it]) && !against(ids(answers[it]), list) }
            // (ARM contradicts it: not while another may be right. When it's all there is, it stays: ARM can be wrong too)
            val rest = answers.indices.filter { !against(ids(answers[it]), list) }
            if (rest.isNotEmpty() && rest.size < answers.size) return usable(rest.map { answers[it] }, id).map { rest[it] }
        }
        val first = answers.indexOfFirst { direct(it, id) }
        val sure = answers.getOrNull(if (first >= 0) first else 0) ?: return emptyList()
        return answers.indices.filter { i -> answers[i] === sure || (first >= 0 && direct(answers[i], id)) || same(sure, answers[i]) }
    }

    /** A film asked for and a series answered under another id, or the other way round: that's another title */
    fun otherKind(meta: JSONObject, type: String, id: String): Boolean {
        val kind = text(meta, "type")
        return type in KINDS && kind in KINDS && kind != type && !direct(meta, id)
    }

    /** Writes on [meta] the ids it goes by: first the one it was asked for when it's the answer for that one, else its own */
    fun note(meta: JSONObject, id: String) {
        val all = LinkedHashSet<String>()
        all.add(if (direct(meta, id)) id else text(meta, "id"))
        for ((base, number) in ids(meta)) all.add(if (base == "imdb") number else "$base:$number")
        meta.put(KEY, JSONArray(all.toList()))
    }

    enum class Core { RIGHT, WAIT, OTHER }

    /**
     * Stremio's core shows the first addon that answers, also one with another title. [core]: what it shows for [id].
     * [own]: Vera's own answer. [ownSettled]: that lookup is over.
     */
    fun core(core: JSONObject, own: JSONObject?, ownSettled: Boolean, id: String): Core = when {
        direct(core, id) -> Core.RIGHT
        own != null -> if (same(core, own)) Core.RIGHT else Core.OTHER
        ownSettled -> Core.RIGHT
        else -> Core.WAIT
    }

    /** Whether [own] may fill in what the core's page lacks: not when the core answers for [id] itself and [own] is another title */
    fun fills(core: JSONObject, own: JSONObject, id: String): Boolean = !direct(core, id) || direct(own, id) || same(core, own)

    private val KINDS = setOf("movie", "series")

    private fun text(o: JSONObject, key: String): String = if (o.isNull(key)) "" else o.opt(key)?.toString()?.trim().orEmpty()

    // (Map.putIfAbsent needs Android 7)
    private fun MutableMap<String, String>.putIfMissing(key: String, value: String) {
        if (key !in this) put(key, value)
    }
}
