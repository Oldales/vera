package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.strings
import org.json.JSONObject

// Typed search's filters and orders, shared with the iPhone app

/** What's on in typed search's filters (in memory; a new search keeps only the sort and Hide watched) */
internal data class TypedFilters(
    val type: String = "all",
    val sort: String = "best",
    val decades: Set<Int> = emptySet(),
    val genres: Map<String, Int> = emptyMap(),
    val rating: Int = 0,
    val hideWatched: Boolean = false,
    // (Highest rated turned around: lowest first. The only typed order with another way round)
    val reverse: Boolean = false,
) {
    val count: Int
        get() =
            // (the order isn't a choice here: it shows on the count line, as on the grid)
            (if (decades.isNotEmpty()) 1 else 0) + genres.size + (if (rating > 0) 1 else 0) + (if (hideWatched) 1 else 0)

    fun cleared() = copy(sort = "best", decades = emptySet(), genres = emptyMap(), rating = 0, hideWatched = false, reverse = false)
}

internal val typedSorts =
    linkedMapOf("best" to "Best match", "rated" to "Highest rated", "newest" to "Newest", "oldest" to "Oldest", "az" to "A–Z")

/** The typed Sort tab's orders: Highest rated only with a TMDB key (the rating is TMDB's) */
internal fun typedSortsFor(tmdb: Boolean) = typedSorts.filterKeys { tmdb || it != "rated" }

/** What the count line calls typed results' order: Highest rated turned around is "Lowest rated" */
internal fun typedSortLabel(f: TypedFilters) =
    if (f.sort == "rated" && f.reverse) "Lowest rated" else typedSorts[f.sort] ?: "Best match"

/**
 * Highest rated's order: by [rating], highest first or ([lowFirst]) lowest first, and the titles with no rating last
 * either way, in the order they came (both sorts are stable).
 */
internal fun <T> typedRatedOrder(list: List<T>, lowFirst: Boolean, rating: (T) -> Double?): List<T> {
    val (rated, unrated) = list.partition { rating(it) != null }
    val ordered = if (lowFirst) rated.sortedBy { rating(it)!! } else rated.sortedByDescending { rating(it)!! }
    return ordered + unrated
}

/** A title's TMDB rating, or null when TMDB has none */
internal fun searchRating(t: Title, details: Map<String, JSONObject?>) =
    details[t.id]?.takeUnless { it.isNull("rating") }?.optDouble("rating")?.takeUnless { it.isNaN() }

internal fun searchKind(t: Title, details: Map<String, JSONObject?>) =
    when {
        t.id.startsWith("kitsu:") || t.genres.contains("Anime") ||
            details[t.id]?.optBoolean("anime") == true -> "anime"
        t.type == "movie" -> "movie"
        else -> "series"
    }

/** Typed results' tab for a title: Films or Series (an anime is in the one it is) */
internal fun searchTab(t: Title) = if (t.type == "movie") "movie" else "series"

internal fun searchGenresOf(t: Title, details: Map<String, JSONObject?>) =
    details[t.id]?.optJSONArray("genres").strings()

/**
 * The Top result of what the filters kept: when [best] (Best match, with TMDB's details in) by how well known it is too,
 * until then the first title named just what was typed ([exact]) that's still in
 */
internal fun typedHero(kept: List<Title>, exact: List<Title>, best: Boolean, query: String, details: Map<String, JSONObject?>): Title? {
    if (best) return searchTops(kept, query, details).firstOrNull()
    val keys = kept.mapTo(HashSet()) { it.type + ":" + it.id }
    return exact.firstOrNull { (it.type + ":" + it.id) in keys }
}

/** "1 addon couldn't search" (REV 44) */
internal fun veraNoticeLine(n: Int) = if (n == 1) "1 addon couldn't search" else "$n addons couldn't search"

/** [list] with the filters on, except [ignore] (to count what each option of that one would give) */
internal fun searchTyped(
    list: List<Title>,
    f: TypedFilters,
    details: Map<String, JSONObject?>,
    marks: Map<String, JSONObject>,
    ignore: String? = null,
): List<Title> {
    val kept =
        list.filter { t ->
            (ignore == "type" || f.type == "all" || searchTab(t) == f.type) &&
                (ignore == "decades" || f.decades.isEmpty() ||
                    searchYear(t)?.let { (it / 10 * 10).let { d -> if (d < 1930) 1900 else d } } in f.decades) &&
                (ignore == "genres" || f.genres.all { (g, v) ->
                    (g in searchGenresOf(t, details)) == (v == 1)
                }) &&
                (ignore == "rating" || f.rating == 0 || (searchRating(t, details) ?: 0.0) >= f.rating) &&
                (!f.hideWatched || marks[t.id]?.optBoolean("watched") != true)
        }
    return when (f.sort) {
        // (highest first, or lowest first turned around; unrated last either way, in the order they came)
        "rated" -> typedRatedOrder(kept, f.reverse) { searchRating(it, details) }
        "newest" -> kept.sortedByDescending { searchYear(it) ?: -1 }
        "oldest" -> kept.sortedBy { searchYear(it) ?: Int.MAX_VALUE }
        "az" -> kept.sortedBy { it.name.removePrefix("The ").lowercase(java.util.Locale.ROOT) }
        else -> kept
    }
}
