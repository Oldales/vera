package com.notdxbi.dxbi.tv.tvui.search

import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.strings
import com.notdxbi.dxbi.tv.phone.ui.search.SearchAnswer
import com.notdxbi.dxbi.tv.phone.ui.search.searchAiKeys
import com.notdxbi.dxbi.tv.phone.ui.search.searchBest
import com.notdxbi.dxbi.tv.phone.ui.search.searchMergeSeries
import com.notdxbi.dxbi.tv.phone.ui.search.searchRanked
import com.notdxbi.dxbi.tv.phone.ui.search.searchTops
import com.notdxbi.dxbi.tv.phone.ui.search.veraGenreIcon
import com.notdxbi.dxbi.tv.phone.ui.search.veraGridOf
import com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge
import org.json.JSONObject
import java.util.Locale

/**
 * Pure JVM rules for native TV Search (mirrors `vera/proofs/TvSearchSpec.lean`, checked by `TvSearchRulesTest`).
 */

/** Sentinel target id used as keyboard left/right stop so edges never wrap to another row. */
internal const val TV_SEARCH_KBD_EDGE = "kbd-edge"

/** Idle moods cap matching the mockup's 2 rows of 3 moods so Genres and Studios stay above the fold. */
internal const val TV_SEARCH_MAX_IDLE_MOODS = 6

internal enum class TvSearchPhase { IDLE, LOADING, RESULTS, EMPTY, ALL_FAILED }

internal enum class TvSearchRightGroup(val groupId: String) {
    HIT("hit"),
    PP("pp"),
    GR("gr"),
    MISSED("missed"),
    ERR("err"),
    RECENT("recent"),
    SM("sm"),
    SG("sg"),
    SB("sb"),
}

internal enum class TvSearchAction { OPEN_MOOD, OPEN_GENRE, OPEN_STUDIO, OPEN_PERSON, OPEN_TITLE, SET_QUERY }

internal data class TvSearchGenre(val key: String, val name: String, val icon: String, val tmdbId: String?)

internal data class TvSearchTopFacts(
    val year: String?,
    val runtime: String?,
    val genres: String?,
    val imdb: String?,
    val description: String?,
)

internal data class TvSearchKeyCell(
    val id: String,
    val char: Char,
    val spoken: String = char.toString(),
)

/** Letters mode: 4 full rows of 6 letters, plus row 4 with y, z, 123 (w2), Space (w2). */
internal val TV_SEARCH_LETTER_ROWS: List<List<TvSearchKeyCell>> = listOf(
    listOf('a', 'b', 'c', 'd', 'e', 'f').map { TvSearchKeyCell("k-$it", it) },
    listOf('g', 'h', 'i', 'j', 'k', 'l').map { TvSearchKeyCell("k-$it", it) },
    listOf('m', 'n', 'o', 'p', 'q', 'r').map { TvSearchKeyCell("k-$it", it) },
    listOf('s', 't', 'u', 'v', 'w', 'x').map { TvSearchKeyCell("k-$it", it) },
)

internal val TV_SEARCH_LETTER_TAIL: List<TvSearchKeyCell> = listOf(
    TvSearchKeyCell("k-y", 'y'),
    TvSearchKeyCell("k-z", 'z'),
)

/**
 * Numbers & signs mode (LANES.md: clean 6-column layout without the blank spacer gap in the mockup).
 * Rows 0-2 fill all 6 columns; row 3 has two signs + `abc` (w2) + `Space` (w2) so `k-num` and `k-sp` stay aligned.
 */
internal val TV_SEARCH_NUMBER_ROWS: List<List<TvSearchKeyCell>> = listOf(
    listOf('1', '2', '3', '4', '5', '6').map { TvSearchKeyCell("k-$it", it) },
    listOf(
        TvSearchKeyCell("k-7", '7'),
        TvSearchKeyCell("k-8", '8'),
        TvSearchKeyCell("k-9", '9'),
        TvSearchKeyCell("k-0", '0'),
        TvSearchKeyCell("k-dash", '-', "Dash"),
        TvSearchKeyCell("k-amp", '&', "Ampersand"),
    ),
    listOf(
        TvSearchKeyCell("k-colon", ':', "Colon"),
        TvSearchKeyCell("k-bang", '!', "Exclamation mark"),
        TvSearchKeyCell("k-qmark", '?', "Question mark"),
        TvSearchKeyCell("k-dot", '.', "Dot"),
        TvSearchKeyCell("k-apos", '\'', "Apostrophe"),
        TvSearchKeyCell("k-slash", '/', "Slash"),
    ),
)

internal val TV_SEARCH_NUMBER_TAIL: List<TvSearchKeyCell> = listOf(
    TvSearchKeyCell("k-lparen", '(', "Open parenthesis"),
    TvSearchKeyCell("k-rparen", ')', "Close parenthesis"),
)

/** Append one character to [query], dropping leading whitespace (`TvSearch.appendChar`). */
internal fun tvSearchAppend(query: String, char: Char): String =
    if (query.isEmpty() && char.isWhitespace()) "" else query + char

/** Delete the last character (`TvSearch.backspace`). */
internal fun tvSearchBackspace(query: String): String = query.dropLast(1)

/** Hardware Backspace on an empty query triggers Back (`TvSearch.hardwareDeleteGoesBack`, specs/search.md §3). */
internal fun tvSearchHardwareDeleteGoesBack(query: String): Boolean = query.isEmpty()

/** Tail-preserving text for the Search field so the caret stays visible on long queries. */
internal fun tvSearchFieldDisplay(query: String, maxChars: Int = 22): String =
    if (query.length > maxChars) "…" + query.takeLast(maxChars) else query

/** Loading timeout converts a hung `Loading` answer into `AllFailed` (`TvSearch.effectiveAnswer`). */
internal fun tvSearchEffectiveAnswer(answer: SearchAnswer.View, timedOut: Boolean): SearchAnswer.View =
    if (timedOut && answer == SearchAnswer.View.Loading) SearchAnswer.View.AllFailed else answer

/** View phase for the right pane (`TvSearch.viewPhase`). */
internal fun tvSearchPhase(
    trimmedLen: Int,
    hasHits: Boolean,
    hasPeople: Boolean,
    searching: Boolean,
    answer: SearchAnswer.View,
): TvSearchPhase = when {
    trimmedLen < 2 -> TvSearchPhase.IDLE
    hasHits || hasPeople -> TvSearchPhase.RESULTS
    searching || answer == SearchAnswer.View.Loading -> TvSearchPhase.LOADING
    answer == SearchAnswer.View.AllFailed -> TvSearchPhase.ALL_FAILED
    else -> TvSearchPhase.EMPTY
}

/** "Close to …" appears only when nothing was found (`TvSearch.showCloseTo`). */
internal fun tvSearchShowCloseTo(phase: TvSearchPhase): Boolean = phase == TvSearchPhase.EMPTY

/** Priority-ordered first present right-pane group (`TvSearch.rightTarget`). */
internal fun tvSearchRightTarget(present: Set<TvSearchRightGroup>): String? =
    TvSearchRightGroup.entries.firstOrNull { it in present }?.groupId

/**
 * True when [focusedId] belongs to the right pane (idle or typed), so Back returns to the keyboard first
 * (`TvSearch.backToKeyboard`, LANES.md: "Back in the right-hand part always goes to the keyboard first, also with nothing typed").
 */
internal fun tvSearchInRightPane(focusedId: String?): Boolean {
    if (focusedId.isNullOrEmpty()) return false
    return !focusedId.startsWith("k-") && !focusedId.startsWith("tab-") && !focusedId.startsWith("nav-")
}

/** Kids hides Moods (`TvSearch.showMoods`). */
internal fun tvSearchShowMoods(kids: Boolean): Boolean = !kids

/** Idle Moods shown on Search: hidden in Kids, capped at 6 in adult mode (`TvSearch.idleMoods`). */
internal fun <T> tvSearchIdleMoods(kids: Boolean, moods: List<T>): List<T> =
    if (tvSearchShowMoods(kids)) moods.take(TV_SEARCH_MAX_IDLE_MOODS) else emptyList()

/** Kids never navigates to Discover from any Search action (`TvSearch.opensDiscover`). */
internal fun tvSearchOpensDiscover(kids: Boolean, action: TvSearchAction): Boolean =
    if (kids) false
    else when (action) {
        TvSearchAction.OPEN_MOOD, TvSearchAction.OPEN_GENRE, TvSearchAction.OPEN_STUDIO, TvSearchAction.OPEN_PERSON -> true
        TvSearchAction.OPEN_TITLE, TvSearchAction.SET_QUERY -> false
    }

/**
 * Splits [ordered] into Top Hit (`q-top`) and More matches (`gr`) while preserving the phone's exact ranked order
 * (`TvSearch.tvSplit`, proved in `tv_matches_phone_order`).
 */
internal fun tvSearchSplitTopAndMore(
    ordered: List<Title>,
    hero: Title?,
    matching: Boolean,
): Pair<Title?, List<Title>> {
    val top = if (matching) (hero ?: ordered.firstOrNull()) else null
    val topKey = top?.let { "${it.type}:${it.id}" }
    val more = if (topKey == null) ordered else ordered.filter { "${it.type}:${it.id}" != topKey }
    return top to more
}

/** Ranks raw addon rows and extracts exact-match candidates (called by `TvSearchState.kt` and [tvSearchRankForDisplay]). */
internal fun tvSearchRankRows(results: List<Row>, query: String): Pair<List<Title>, List<Title>> {
    val ranked = searchRanked(results, query)
    val exact = searchTops(ranked, query)
    return ranked to exact
}

/**
 * Final display ordering and hero pick over merged search results, matching phone's `VeraSearchTyped.kt`.
 * Called directly by `TvSearchState.kt` and exercised by `TvSearchRulesTest`.
 */
internal fun tvSearchOrderForDisplay(
    ranked: List<Title>,
    exact: List<Title>,
    query: String,
    details: Map<String, JSONObject?> = emptyMap(),
    settled: Boolean = false,
    aiKeys: Set<String> = emptySet(),
    goneKeys: Set<String> = emptySet(),
): Pair<List<Title>, Title?> {
    val base = if (settled) searchBest(ranked, query, details, aiKeys) else ranked
    val ordered = if (goneKeys.isEmpty()) base else base.filter { "${it.type}:${it.id}" !in goneKeys }
    val hero = if (settled) searchTops(ordered, query, details).firstOrNull()
    else exact.firstOrNull { e -> ordered.any { it.type == e.type && it.id == e.id } }
    return ordered to hero
}

/**
 * Full phone-identical search display pipeline: [tvSearchRankRows] → [searchMergeSeries] → [tvSearchOrderForDisplay].
 * Uses the exact production ordering entrypoints called by `TvSearchState.kt`.
 */
internal fun tvSearchRankForDisplay(
    results: List<Row>,
    query: String,
    details: Map<String, JSONObject?> = emptyMap(),
    settled: Boolean = false,
    verdictOf: (String) -> VeraSeriesMerge.Verdict? = { null },
    parentName: (String) -> String? = { null },
    goneKeys: Set<String> = emptySet(),
): Pair<List<Title>, Title?> {
    val (rawRanked, rawExact) = tvSearchRankRows(results, query)
    val (merged, mergedExact) = searchMergeSeries(rawRanked, rawExact, verdictOf, parentName)
    return tvSearchOrderForDisplay(
        ranked = merged,
        exact = mergedExact,
        query = query,
        details = details,
        settled = settled,
        aiKeys = searchAiKeys(results),
        goneKeys = goneKeys,
    )
}

/** Stable lowercase alphanumeric slug for control ids (matches `walk.py`'s `[a-z]+(-[a-z0-9]+)+`). */
internal fun tvSearchSlug(raw: String, fallback: String): String {
    val clean = raw.lowercase(Locale.ROOT).replace(SLUG_RE, "-").trim('-')
    return clean.take(28).ifEmpty { fallback }
}

private val SLUG_RE = Regex("[^a-z0-9]+")

private val ADULT_DEFAULT_GENRES = listOf(
    "Action" to "28",
    "Comedy" to "35",
    "Drama" to "18",
    "Sci-Fi" to "878",
    "Animation" to "16",
    "Crime" to "80",
    "Horror" to "27",
    "Romance" to "10749",
)

private val KIDS_DEFAULT_GENRES = listOf(
    "Animation" to "16",
    "Fantasy" to "14",
    "Adventure" to "12",
    "Family" to "10751",
    "Comedy" to "35",
)

/**
 * Curated genres for Search's idle screen. Uses TMDB ids from [configGenres] when available, keeping the mockup's
 * 8 adult genres and Kids-safe genres (never Horror, Crime, Thriller, War, Romance in Kids).
 */
internal fun tvSearchGenres(configGenres: List<JSONObject>, kids: Boolean): List<TvSearchGenre> {
    val defaults = if (kids) KIDS_DEFAULT_GENRES else ADULT_DEFAULT_GENRES
    val byIcon = configGenres.associateBy { veraGenreIcon(it.optString("name")) }
    return defaults.map { (name, fallbackId) ->
        val icon = veraGenreIcon(name)
        val matched = byIcon[icon]
        val id = matched?.optString("id")?.ifEmpty { null } ?: fallbackId
        TvSearchGenre(key = tvSearchSlug(icon, "g"), name = name, icon = icon, tmdbId = id)
    }
}

/** Discover filter JSON for tapping a Genre pill in Search (adult only). */
internal fun tvSearchGenreFilter(genre: TvSearchGenre): JSONObject {
    val grid = veraGridOf("all")
    val genres = JSONObject()
    if (!genre.tmdbId.isNullOrEmpty()) {
        genres.put(genre.tmdbId, 1)
        grid.put("genreNames", JSONObject().put(genre.tmdbId, genre.name))
    }
    return grid.put("genres", genres)
}

/** Facts shown on the Top Hit card (`q-top`), joining only facts that exist (LANES.md). */
internal fun tvSearchTitleFacts(
    title: Title,
    details: JSONObject? = null,
    intel: JSONObject? = null,
): TvSearchTopFacts {
    val year = title.veraLabel ?: title.year?.takeIf { it.isNotBlank() }
        ?: intel?.optInt("year", 0)?.takeIf { it > 0 }?.toString()
    val runtime = title.runtime?.takeIf { it.isNotBlank() }
        ?: intel?.optInt("runtime", 0)?.takeIf { it > 0 }?.let(::formatRuntimeMinutes)
    val detailGenres = details?.optJSONArray("genres").strings()
    val intelGenres = intel?.optJSONArray("genres").strings()
    val genreList = detailGenres.ifEmpty { title.genres }.ifEmpty { intelGenres }.take(2)
    val genres = genreList.takeIf { it.isNotEmpty() }?.joinToString(" · ")
    val imdb = title.imdb?.takeIf { it.isNotBlank() }
        ?: intel?.optDouble("imdb", Double.NaN)?.takeIf { !it.isNaN() && it > 0.0 }?.let { String.format(Locale.US, "%.1f", it) }
        ?: details?.takeUnless { it.isNull("rating") }?.optDouble("rating", Double.NaN)
            ?.takeIf { !it.isNaN() && it > 0.0 }?.let { String.format(Locale.US, "%.1f", it) }
    val description = title.description?.takeIf { it.isNotBlank() }
        ?: intel?.optString("overview")?.takeIf { it.isNotBlank() && it != "null" }
    return TvSearchTopFacts(year = year, runtime = runtime, genres = genres, imdb = imdb, description = description)
}

internal fun formatRuntimeMinutes(minutes: Int): String = when {
    minutes <= 0 -> ""
    minutes < 60 -> "$minutes min"
    minutes % 60 == 0 -> "${minutes / 60}h"
    else -> "${minutes / 60}h ${minutes % 60}m"
}
