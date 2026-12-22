package com.notdxbi.dxbi.tv.phone.ui.search

import org.json.JSONArray
import org.json.JSONObject

// Search's preset and filter rules, kept free of Compose and Android so JVM unit tests load them
// (VeraSearchHome.kt's top-level colours need android.graphics.Color, which plain unit tests don't have).

/** What each list does to the browsing filters */
fun veraSpotFilters(key: String): (JSONObject) -> JSONObject = when (key) {
    // (new, REV 175: films new to streaming or disc and series with new episodes in the last two months, most
    // popular first; "fresh" asks TMDB for those dates, not the cinema or premiere date, search.js params. TMDB
    // can't sort by those dates, only by the premiere's, which would put a returning show's new season last)
    "new" -> { f -> veraPreset(f, "New releases", JSONObject().put("recentDays", 60).put("fresh", true).put("sort", "popular")) }
    "rated" -> { f -> veraPreset(f, "Top rated", JSONObject().put("sort", "rated").put("rating", 8)) }
    // (gems: the catalog's Hidden Gems set, first titles over a year old; maxVotes/minAgeDays only for TMDB's fallback)
    else -> { f -> veraPreset(f, "Hidden gems", JSONObject().put("gems", true).put("rating", 7).put("maxVotes", 1500).put("minAgeDays", 365)) }
}

/**
 * A mood or list: its name, and its own filters kept apart ("base") from the ones the viewer chooses, so
 * Genres and Filters show only the viewer's own choices (none at first), which then narrow the list down.
 * Its sort is the one shown (Top rated is sorted by rating), and can be changed.
 */
fun veraPreset(home: JSONObject, name: String, base: JSONObject): JSONObject =
    home.put("preset", name).put("base", base).put("sort", base.optString("sort").ifEmpty { "popular" })

/**
 * A film genre's series genre on TMDB (vera/search.js, TV_GENRE: the same table, which All uses for its series side):
 * Action and Adventure are Action & Adventure, Sci-Fi and Fantasy are Sci-Fi & Fantasy, War is War & Politics
 */
internal val VERA_TV_GENRE = mapOf(28 to 10759, 12 to 10759, 878 to 10765, 14 to 10765, 10752 to 10768, 16 to 16, 35 to 35, 80 to 80, 99 to 99, 18 to 18, 10751 to 10751, 9648 to 9648, 37 to 37)

/** What is browsed or counted: the viewer's choices on top of a mood's or list's own filters */
fun veraSearchEffective(f: JSONObject): JSONObject {
    val base = f.optJSONObject("base") ?: return f
    val o = JSONObject(f.toString())
    o.remove("base")
    // Mood v2 canonical path: when opening a stored built-in or custom mood by ID, send ONLY the
    // canonical mood identity + actual viewer overrides so JS (moodById -> moodToLenses) resolves
    // the latest synced recipe without stale phone defaults masking edits!
    val baseMood = base.optJSONObject("mood")
    if (baseMood != null && baseMood.optString("id").isNotEmpty()) {
        o.put("mood", baseMood)
        f.optJSONObject("genres")?.takeIf { it.length() > 0 }?.let { o.put("viewerGenres", JSONObject(it.toString())) }
        return o
    }
    // Non-mood presets (Spotlight lists, brands, people, ad-hoc inline mood without ID): merge base + viewer choices.
    val series = f.optString("type") == "series"
    fun tv(id: String) = if (series) id.toIntOrNull()?.let { VERA_TV_GENRE[it] }?.toString() ?: id else id
    val genres = JSONObject()
    base.optJSONObject("genres")?.let { g ->
        g.keys().forEach { k -> val to = tv(k); val v = g.optInt(k); genres.put(to, if (genres.optInt(to) == 1) 1 else v) }
    }
    f.optJSONObject("genres")?.let { g -> g.keys().forEach { genres.put(it, g.get(it)) } }
    o.put("genres", genres)
    base.optJSONArray("anyGenres")?.let { a ->
        val mapped = if (!series) a else JSONArray((0 until a.length()).mapNotNull { VERA_TV_GENRE[a.optInt(it)] }.distinct())
        o.put("anyGenres", if (mapped.length() > 0 || a.length() == 0) mapped else a)
    }
    o.put("rating", maxOf(base.optDouble("rating", 0.0), f.optDouble("rating", 0.0)))
    for (k in listOf("recentDays", "fresh", "maxVotes", "minAgeDays", "gems", "company", "network", "person", "brandLookup")) if (base.has(k)) o.put(k, base.get(k))
    f.optJSONObject("genres")?.takeIf { it.length() > 0 }?.let { o.put("viewerGenres", JSONObject(it.toString())) }
    base.optJSONArray("decades")?.takeIf { it.length() > 0 && (f.optJSONArray("decades")?.length() ?: 0) == 0 }?.let { o.put("decades", it) }
    base.optJSONArray("languages")?.takeIf { it.length() > 0 && (f.optJSONArray("languages")?.length() ?: 0) == 0 }?.let { o.put("languages", it) }
    if (f.optString("length", "any") == "any" && base.optString("length", "any") != "any") o.put("length", base.optString("length"))
    if (base.optString("obscurity", "any") != "any") o.put("obscurity", base.optString("obscurity"))
    if (base.optString("avoid").isNotEmpty()) o.put("avoid", base.optString("avoid"))
    for (k in listOf("keywords", "tvGenres", "tvKeywords", "excludeGenres", "excludeKeywords", "subgenres", "seeds", "companies", "networks", "lenses")) {
        base.optJSONArray(k)?.takeIf { it.length() > 0 }?.let { o.put(k, it) }
    }
    base.optJSONObject("anilist")?.let { o.put("anilist", it) }
    baseMood?.let { o.put("mood", it) }
    return o
}

/**
 * Browse's own order (REV 175): Most watched, all time (TMDB's vote count), so it isn't Popular now's list again.
 * Only with TMDB: the installed catalogs have no such order.
 */
fun veraBrowseSort(tmdb: Boolean): String = if (tmdb) "votes" else "popular"

/**
 * The browsing filters with nothing chosen (the type and the rest as a new browse starts). Leaving a mood
 * (films) goes back to the type chosen before it.
 */
internal fun searchHomeOf(value: JSONObject): JSONObject =
    JSONObject()
        .put("type", value.optString("presetFrom").ifEmpty { value.optString("type", "movie") }.ifEmpty { "movie" }.let { if (it == "anime") "series" else it })
        .put("sort", "popular")
        .put("reverse", false)
        .put("genres", JSONObject())
        .put("decades", JSONArray())
        .put("languages", JSONArray())
        .put("rating", 0)
        .put("length", "any")
        .put("hideWatched", true)
        .put("unreleased", false)

/** The viewer's own choices cleared; a mood or list (its name, its own filters and sort) stays */
internal fun searchClearChoices(value: JSONObject): JSONObject {
    val home = searchHomeOf(value)
    if (value.isNull("preset")) return home
    for (k in listOf("preset", "presetFrom", "base")) if (value.has(k)) home.put(k, value.get(k))
    // (a Home row: its addon list stays too)
    value.optJSONObject("base")?.optString("catalog")?.ifEmpty { null }?.let { home.put("catalog", it) }
    return home.put("type", value.optString("type")).put("sort", value.optJSONObject("base")?.optString("sort")?.ifEmpty { null } ?: "popular")
}

/**
 * A TMDB key set at all (config's "keyed"; older pages without it: "tmdb"), not TMDB answering a moment ago.
 * A config not here yet counts as keyed (review 5): Clear all or Reset tapped while it loads never saves Popular over
 * Most watched, and veraKeylessSort turns Most watched into Popular once a config says there is no key.
 */
fun veraKeyed(config: JSONObject?): Boolean = config?.optBoolean("keyed", config.optBoolean("tmdb")) ?: true

/** The order Clear all and Reset give a grid with no mood or list: Popular now's on its own list, else Browse's */
fun veraGridSort(seeAll: Boolean, dropped: Boolean, keyed: Boolean): String =
    if (seeAll && !dropped) "popular" else veraBrowseSort(keyed)

/** Clear all: the viewer's own choices go; a mood or list keeps its order, Browse takes [sort] (veraGridSort) */
fun veraClearChoices(value: JSONObject, sort: String): JSONObject =
    searchClearChoices(value).also { if (value.isNull("preset")) it.put("sort", sort) }

/** Reset with no mood or list: plain Browse, Films, in [sort] (veraGridSort) */
fun veraResetBrowse(from: JSONObject, sort: String): JSONObject =
    searchHomeOf(from).put("type", "movie").put("reverse", false).put("sort", sort)

/**
 * The order a grid shows and says (REV 175 review 2): Most watched answered by the installed catalogs (TMDB not
 * answering a moment ago; [installed] from the page's answer) is their Popular, said as such, without changing the
 * viewer's saved choice. A grid only TMDB answers (New releases, a person's, a mood's) keeps its order and words.
 */
fun veraShownSort(sort: String, reverse: Boolean, installed: Boolean): Pair<String, Boolean> =
    if (sort == "votes" && installed) "popular" to false else sort to reverse

/**
 * Most watched with no TMDB key at all ([keyed] false): the saved choice becomes Popular, in its own direction.
 * Null when nothing changes (a key set and TMDB failing a moment keeps Most watched for when it answers again).
 */
fun veraKeylessSort(f: JSONObject, keyed: Boolean): JSONObject? =
    if (!keyed && f.optString("sort") == "votes") JSONObject(f.toString()).put("sort", "popular").put("reverse", false) else null

/**
 * A mood or list left (its title swiped away, or "Keep your filters"): its order goes too when it was the list's
 * own (the viewer didn't choose one, nor turned it around), and Browse's own takes its place.
 */
fun veraLeftSort(left: JSONObject, from: JSONObject, tmdb: Boolean): JSONObject {
    val base = from.optJSONObject("base")
    val own = base?.optString("sort")?.ifEmpty { null } ?: "popular"
    val ownReverse = base?.optBoolean("reverse", false) ?: false
    if (from.optString("sort", "popular") == own && from.optBoolean("reverse", false) == ownReverse)
        left.put("sort", veraBrowseSort(tmdb)).put("reverse", false)
    return left
}

/** Search's browsing filters with nothing chosen, on [type] */
internal fun veraGridOf(type: String): JSONObject =
    JSONObject().put("type", type).put("sort", "popular").put("reverse", false).put("genres", JSONObject())
        .put("decades", JSONArray()).put("languages", JSONArray()).put("rating", 0).put("length", "any")
        .put("hideWatched", true).put("unreleased", false)

/** Home's Categories, on Search's grid: Browse on the type Home shows, most watched first (REV 175) */
fun veraTypeGrid(type: String, tmdb: Boolean = true): JSONObject =
    veraGridOf(if (type == "series") "series" else "movie").put("sort", veraBrowseSort(tmdb))

/**
 * Canonical cache key for [SearchGridKept]: recursively sorts JSON object keys and strips default/empty
 * transient fields (`genreNames: {}`, `length: "any"`) so switching tabs (e.g. All -> Films -> All) hits
 * the exact cached entry even if key insertion order or omitted defaults differed.
 */
fun veraSearchCacheKey(viewerId: String?, f: JSONObject): String =
    "$viewerId|${canonicalSearchJson(f, isRoot = true)}"

private fun canonicalSearchJson(value: Any?, isRoot: Boolean = false): String = when (value) {
    null, JSONObject.NULL -> "null"
    is JSONObject -> {
        val keys = value.keys().asSequence().toList().sorted()
        val parts = ArrayList<String>(keys.size)
        for (k in keys) {
            val v = value.opt(k)
            if (isRoot && k == "genreNames" && v is JSONObject && v.length() == 0) continue
            if (isRoot && k == "length" && v == "any") continue
            parts.add("${JSONObject.quote(k)}:${canonicalSearchJson(v)}")
        }
        "{${parts.joinToString(",")}}"
    }
    is JSONArray -> {
        val parts = ArrayList<String>(value.length())
        for (i in 0 until value.length()) parts.add(canonicalSearchJson(value.opt(i)))
        "[${parts.joinToString(",")}]"
    }
    is String -> JSONObject.quote(value)
    else -> value.toString()
}
