package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.ui.graphics.graphicsLayer
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraReachFailure
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import com.notdxbi.dxbi.tv.phone.net.VeraNet
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.net.VeraTmdbClient
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.strings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.LocalBarSpace
import com.notdxbi.dxbi.tv.phone.ui.VeraPosterCaption
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPrefetchLevel
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPrefetchOnScreen
import com.notdxbi.dxbi.tv.phone.ui.detail.veraPrefetchPress
import com.notdxbi.dxbi.tv.phone.ui.home.VeraReadableTitle
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiCompanion
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldBox
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldScrolls
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSearchHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.veraTabStill
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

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

/**
 * Typed search's filters and what was learned about its results, per viewer, kept while the app runs: Search
 * leaves the screen when a title opens from it, and Back finds the same filters, marks and details, so the
 * Top result and the order don't change under the finger. TMDB's details are per title, so a new search
 * reuses those it has.
 */
internal class SearchTypedKept {
    val typed = mutableStateOf(TypedFilters())
    val marks = mutableStateOf<Map<String, JSONObject>>(emptyMap())
    val details = mutableStateOf<Map<String, JSONObject?>>(emptyMap())
    val detailsState = mutableStateOf("idle")
    val detailsFor = mutableStateOf("")
    // (the words [typed] was last reset for)
    var words: String? = null

    companion object {
        private val kept = HashMap<String?, SearchTypedKept>()
        fun of(viewer: String?): SearchTypedKept = synchronized(kept) { kept.getOrPut(viewer) { SearchTypedKept() } }
        fun clear() = synchronized(kept) { kept.clear() }
    }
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
private fun searchRating(t: Title, details: Map<String, JSONObject?>) =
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

/** The exact match, big, like Home's billboard: Play and More Info right there */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SearchHero(
    t: Title,
    kind: String,
    genres: List<String>,
    onOpen: (Title) -> Unit,
    onPlay: (Title) -> Unit,
    onHold: (Title) -> Unit,
) {
    // its backdrop; failing that, its poster with the same recovery as the grid's
    val art = rememberSearchArt(t)
    // (the top result is the likeliest to be opened: its page is fetched first)
    VeraPrefetchOnScreen(t, VeraPrefetchLevel.Likely)
    var backdrop by remember(t.id) {
        mutableStateOf(t.background ?: if (t.id.startsWith("tt")) "https://images.metahub.space/background/medium/${t.id}/img" else null)
    }
    val bg = backdrop ?: art.url
    val shape = RoundedCornerShape(VeraRadius.Sheet)
    VeraHoldBox(
        Modifier.padding(horizontal = VeraSpace.gutter).fillMaxWidth().aspectRatio(16f / 10f).veraPrefetchPress(t),
        shape,
        onOpen = { onOpen(art.preview(t)) },
        onHold = { onHold(t) },
        inner = Modifier.background(Dx.Raised).border(1.dp, VeraTokens.BorderSubtle, shape),
    ) {
        bg?.let {
            AsyncImage(
                model = it,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                onError = { if (backdrop != null) backdrop = null else art.onError() },
                modifier = Modifier.fillMaxSize(),
            )
        }
        Box(
            Modifier.fillMaxSize()
                .background(Brush.verticalGradient(0.25f to Color.Transparent, 1f to Color.Black.copy(alpha = .92f)))
        )
        Text(
            "TOP RESULT",
            color = Color.White,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Bold,
            modifier =
                Modifier.align(Alignment.TopStart)
                    .padding(VeraSpace.md)
                    .clip(RoundedCornerShape(VeraRadius.Micro))
                    .background(Color.Black.copy(alpha = .55f))
                    .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.xs),
        )
        Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(VeraSpace.lg)) {
            // (search results carry no logo: metahub's, else the name)
            val logo = remember(t.id, t.logo) {
                if (t.logo == null && t.id.startsWith("tt")) t.copy(logo = "https://images.metahub.space/logo/medium/${t.id}/img") else t
            }
            VeraReadableTitle(
                logo,
                bg,
                Color.Black,
                wide = true,
                modifier = Modifier.fillMaxWidth(.62f).heightIn(max = 52.dp),
                textSize = 24,
                start = true,
            )
            Text(
                listOfNotNull(
                        t.veraLabel,
                        t.year,
                        when (kind) {
                            "movie" -> "Film"
                            "anime" -> "Anime"
                            else -> "Series"
                        },
                        genres.take(2).joinToString(", ").ifBlank { null },
                    )
                    .joinToString(" · "),
                color = VeraTokens.TextSecondary,
                style = MaterialTheme.typography.bodySmall,
                maxLines = 1,
                modifier = Modifier.padding(top = VeraSpace.sm, bottom = VeraSpace.md),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                Button(
                    onClick = { onPlay(t) },
                    colors = ButtonDefaults.buttonColors(containerColor = VeraTokens.LightSurface, contentColor = VeraTokens.OnLight),
                    shape = RoundedCornerShape(VeraRadius.Small),
                    modifier = Modifier.veraPress(0.97f).weight(1f).height(40.dp).semantics { contentDescription = "Play ${t.name}" },
                ) {
                    Icon(VeraUiIcons.Play, contentDescription = null)
                    Spacer(Modifier.width(VeraSpace.sm))
                    Text("Play", fontWeight = FontWeight.Bold, modifier = Modifier.clearAndSetSemantics {})
                }
                Button(
                    onClick = { onOpen(art.preview(t)) },
                    colors =
                        ButtonDefaults.buttonColors(
                            containerColor = VeraTokens.FillStrong,
                            contentColor = Color.White,
                        ),
                    shape = RoundedCornerShape(VeraRadius.Small),
                    modifier = Modifier.veraPress(0.97f).weight(1f).height(40.dp).semantics { contentDescription = "More info: ${t.name}" },
                ) {
                    Icon(VeraUiIcons.Info, contentDescription = null)
                    Spacer(Modifier.width(VeraSpace.sm))
                    Text("More Info", fontWeight = FontWeight.Bold, modifier = Modifier.clearAndSetSemantics {})
                }
            }
        }
    }
}

@Composable
private fun SearchTypedPoster(t: Title, tag: String?, watched: Boolean, onOpen: (Title) -> Unit, onHold: (Title) -> Unit, modifier: Modifier) {
    val art = rememberSearchArt(t)
    Column(modifier) {
        VeraHoldBox(Modifier.fillMaxWidth().aspectRatio(2f / 3f), RoundedCornerShape(VeraRadius.Poster), onOpen = { onOpen(art.preview(t)) }, onHold = { onHold(t) }) {
            SearchPoster(t, art)
            tag?.let {
                Text(
                    it,
                    color = Color.White,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Bold,
                    modifier =
                        Modifier.align(Alignment.TopStart)
                            .padding(VeraSpace.xs)
                            .clip(RoundedCornerShape(VeraRadius.Micro))
                            .background(Color.Black.copy(alpha = .72f))
                            .padding(horizontal = VeraSpace.xs, vertical = VeraSpace.hair),
                )
            }
            if (watched)
                Box(
                    Modifier.align(Alignment.TopEnd)
                        .padding(VeraSpace.xs)
                        .size(20.dp)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = .72f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(VeraUiIcons.Check, "Watched", tint = Color.White, modifier = Modifier.size(14.dp))
                }
        }
        // (always, whatever "Show titles" says: the year tells same-name titles apart, main quest phase 2)
        VeraPosterCaption(t.name, t.year, label = t.veraLabel)
    }
}

/**
 * Under typed results' tabs, as the grid has it: the count and the order on one line (a tap opens the sheet's
 * Sort), then the viewer's own choices as chips (✕ takes one off; Clear all with two); they scroll away with the
 * posters.
 */
@Composable
private fun SearchTypedCount(f: TypedFilters, shown: Int, searching: Boolean, onChange: (TypedFilters) -> Unit, showCount: Boolean = true, onSort: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = VeraSpace.gutter)) {
        // (a chooser's chevron, not the grid's direction arrow: only Highest rated turns around, and its name says which way)
        if (showCount)
            SearchCountLine(
                if (searching && shown == 0) "Searching…" else "${searchNumber(shown)} ${if (shown == 1) "title" else "titles"}", typedSortLabel(f), false,
                icon = VeraUiIcons.ChevronDown, onSort = onSort,
            )
        SearchTypedChips(f, onChange)
    }
}

/** The viewer's own choices as chips (✕ takes one off; Clear all with two): they stay over no results and the failure too */
@Composable
private fun SearchTypedChips(f: TypedFilters, onChange: (TypedFilters) -> Unit) {
    val active = mutableListOf<Pair<String, TypedFilters>>()
    typedDecadeLabel(f.decades)?.let { active.add(it to f.copy(decades = emptySet())) }
    f.genres.forEach { (g, v) -> active.add((if (v == -1) "Not $g" else g) to f.copy(genres = f.genres - g)) }
    if (f.rating > 0) active.add("${f.rating}+" to f.copy(rating = 0))
    if (f.hideWatched) active.add("Hiding watched" to f.copy(hideWatched = false))
    if (active.isNotEmpty())
        Box(Modifier.padding(bottom = VeraSpace.sm)) {
            SearchChips(active.map { (label, without) -> label to { onChange(without) } }) { onChange(f.cleared().copy(sort = f.sort, type = f.type, reverse = f.reverse)) }
        }
}

/** What typed Search shows under its bar: titles, Searching…, the failure, or no results */
private enum class TypedPhase { Body, Searching, Failed, Empty }

@Composable
private fun SearchTypedBar(
    f: TypedFilters,
    counts: Map<String, Int>,
    lifted: Boolean,
    pagerProgress: Float? = null,
    onChange: (TypedFilters) -> Unit,
    onFilters: () -> Unit,
) {
    Column(Modifier.fillMaxWidth()) {
        // All · Films · Series as tabs (a type with nothing found isn't shown), the filter button at the end
        Row(Modifier.fillMaxWidth().padding(start = VeraSpace.tabsInset, end = VeraSpace.xs), verticalAlignment = Alignment.CenterVertically) {
            VeraTypeTabs(
                listOf("all" to "All") + SEARCH_TYPES.filter { (k, _) -> (counts[k] ?: 0) > 0 || f.type == k },
                f.type,
                { onChange(f.copy(type = it)) },
                pagerProgress = pagerProgress,
            )
            Spacer(Modifier.weight(1f))
            SearchFilterButton(f.count, onFilters)
        }
        Box(
            Modifier.fillMaxWidth()
                .height(1.dp)
                .background(if (lifted) VeraTokens.Surface2 else Color.Transparent)
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun SearchTypedResults(
    results: List<Row>,
    query: String,
    config: JSONObject?,
    people: List<JSONObject>,
    ranked: List<Title>,
    exact: List<Title>,
    f: TypedFilters,
    details: Map<String, JSONObject?>,
    marks: Map<String, JSONObject>,
    onFilters: (TypedFilters) -> Unit,
    // (the sheet, on its "filter" or "sort" tab)
    onOpenFilters: (String) -> Unit,
    onOpen: (Title) -> Unit,
    onPlay: (Title) -> Unit,
    onGenre: (JSONObject, String) -> Unit,
    onPerson: (JSONObject) -> Unit,
    settled: Boolean,
    onHold: (Title) -> Unit,
    // (the same search asked of the addons again)
    onRetry: () -> Unit,
    // (the results on hand are these words', not still the last search's, asked a moment after typing stops)
    current: Boolean,
    // (a sideways swipe goes to the next tab: not while the sheet or a hold menu is open)
    swipe: Boolean = true,
    // (SearchAnswer's view of the rows: Loading while a recovery's old failed rows are still the ones on hand)
    answer: SearchAnswer.View = SearchAnswer.View.Results,
    // (asked again by Try again or by getting back online: the error fades out and the results fade in)
    recovering: Boolean = false,
    // ("IMDb suggestions didn't load.", after a recovery)
    missedLine: String? = null,
    onDownloads: () -> Unit = {},
    // (the viewer is a kids profile: "Close to" asks the catalog for kids' titles only)
    kids: Boolean = false,
) {
    // (addons that answered with a notice, not titles: REV 44)
    val notices = results.count { r -> r.items.any { veraAddonNotice(it) } }
    val ai = remember(results) { searchAiKeys(results) }
    val counts = ranked.groupingBy { searchTab(it) }.eachCount()
    val searching = !current || searchWaiting(results) || answer == SearchAnswer.View.Loading
    val aiStill = current && !searching && searchAiPending(results)
    val lateStill = current && !searching && searchLatePending(results)
    val genreMatches =
        config?.optJSONArray("genres").objects().filter { it.optString("name").contains(query.trim(), true) }
    // (no result has the words typed: what the addons sent is something else, said so above it)
    val noneMatch = current && !searching && !lateStill && ranked.isNotEmpty() && ranked.none { searchMatch(it.searchName, query) < 4 }
    // What shows under the bar. The failure only when every source failed (SearchAnswer, audit #23): not when some
    // answered, as many addons answer a search they find nothing for with an error, so a few always fail.
    val phase = when {
        ranked.isNotEmpty() || people.isNotEmpty() || genreMatches.isNotEmpty() -> TypedPhase.Body
        searching -> TypedPhase.Searching
        answer == SearchAnswer.View.AllFailed -> TypedPhase.Failed
        else -> TypedPhase.Empty
    }
    // A recovery fades: the error out (150 ms), Searching… in its place, then the results in (200 ms). Nothing else
    // moves: the bar and the chips stay. Ordinary searches and reduced motion change at once.
    val lag = recovering && !VeraCalm.current()
    var shownPhase by remember { mutableStateOf(phase) }
    val fade = remember { Animatable(1f) }
    LaunchedEffect(phase, lag) {
        if (!lag) {
            shownPhase = phase
            fade.snapTo(1f)
            return@LaunchedEffect
        }
        if (shownPhase == phase) {
            fade.animateTo(1f, tween(VeraMotion.Dur.Ui, easing = VeraMotion.Decelerate))
            return@LaunchedEffect
        }
        if (shownPhase == TypedPhase.Failed) fade.animateTo(0f, tween(VeraMotion.Dur.Exit, easing = LinearEasing))
        shownPhase = phase
        if (phase == TypedPhase.Searching) fade.snapTo(1f)
        else {
            fade.snapTo(0f)
            fade.animateTo(1f, tween(VeraMotion.Dur.Ui, easing = VeraMotion.Decelerate))
        }
    }
    val drawn = if (lag) shownPhase else phase
    val faded = Modifier.graphicsLayer { alpha = if (lag) fade.value else 1f }
    if (drawn != TypedPhase.Body) {
        Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState())) {
            // the query's type row and filter chips stay over every state (audit #7)
            Column(Modifier.then(VeraLook.ground()).padding(top = VeraSpace.sm)) {
                SearchTypedBar(f, counts, false, null, onFilters) { onOpenFilters("filter") }
            }
            Box(Modifier.padding(horizontal = VeraSpace.gutter)) { SearchTypedChips(f, onFilters) }
            Column(faded.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                when (drawn) {
                    TypedPhase.Failed ->
                        VeraReachFailure(
                            "None of them answered. Check your connection. Search tries again by itself when you're back online.",
                            Modifier.padding(top = VeraSpace.section * 2),
                            onRetry = onRetry,
                            onDownloads = onDownloads,
                        )
                    TypedPhase.Empty ->
                        // (answered with no rows: none of this profile's addons has a search)
                        if (results.isEmpty() && current)
                            SearchNoneMessage(VeraUiIcons.Search, "No search addons here.", "None of this profile's addons can search.")
                        else {
                            SearchNoneMessage(VeraUiIcons.Search, "Nothing called “${query.trim()}”.", "Check the spelling, or try a person or a year.")
                            if (notices > 0)
                                Text(veraNoticeLine(notices), color = Dx.Faint, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center)
                            missedLine?.let { SearchMissedLine(it, onRetry) }
                            SearchCloseToSection(query.trim(), kids, onOpen)
                        }
                    else -> Text("Searching…", color = Dx.Muted, modifier = Modifier.padding(VeraSpace.lg))
                }
            }
        }
        return
    }
    // The results' tabs, the ones the bar shows: one page each (VeraTabPager, Library's swipe: REV 154; a swipe went
    // to the next tab since REV 52). Anywhere on them, the Top result too: it's the tab's own (each tab has its top
    // result). A page has its own scroll, saved with the screen: Back from a title opened lower down finds the
    // results where they were left.
    val swipeTabs = listOf("all") + SEARCH_TYPES.filter { (k, _) -> (counts[k] ?: 0) > 0 || f.type == k }.map { it.first }
    val pager = rememberVeraTabPager(swipeTabs, f.type, onTo = @androidx.compose.runtime.DontMemoize { onFilters(f.copy(type = it)) })
    val words = searchWords(query)
    val shortcuts = genreMatches.isNotEmpty() || people.isNotEmpty()
    val pages = swipeTabs.associateWith { t -> key(t) { rememberTypedPage(ranked, f.copy(type = t), exact, details, marks, settled, query, ai) } }
    val lists = swipeTabs.associateWith { t -> key(t) { rememberSaveable(words, saver = LazyListState.Saver) { LazyListState() } } }
    // (the bar is item 0 when there's nothing above it)
    fun barIndexOf(t: String) = (if (noneMatch) 1 else 0) + (if (pages[t]?.hero != null) 1 else 0) + (if (shortcuts) 1 else 0)
    fun liftedOf(t: String): Boolean {
        val l = lists[t] ?: return false
        val b = barIndexOf(t)
        return l.firstVisibleItemIndex > b || (l.firstVisibleItemIndex == b && l.firstVisibleItemScrollOffset > 0)
    }
    val hereBar = barIndexOf(f.type)
    val lifted by remember(lists[f.type], hereBar) { derivedStateOf { liftedOf(f.type) } }
    // The bar stays where it is while the pages move under it, as Library's tabs do. Each page has its own copy, held
    // still over the moving page (veraTabStill) and drawn only inside that page: mid-swipe the two halves make one
    // row, the tabs swiped to lined up under it first: stuck at the top as this one's is, or scrolled as far as this
    // one when the same lines are over it. A tab scrolled into its results keeps its place (where it was left, when
    // it's come back to). Where they still differ (no Top result on that tab, or one scrolled into), each half stays
    // at its own page's height: nothing crosses over the other page, and nothing moves when the swipe lands. (One bar
    // over both pages, moving between the two heights, went over the Top result it was leaving: REV 154 round 4.)
    val moving by remember(pager) { derivedStateOf { pager.pager.isScrollInProgress || pager.pager.currentPageOffsetFraction != 0f } }
    // (its bar at the top or past it: scrolled into its results)
    fun stuckOf(t: String) = (lists[t]?.firstVisibleItemIndex ?: 0) >= barIndexOf(t)
    fun lineUp() {
        val here = lists[f.type] ?: return
        val hereBar = barIndexOf(f.type)
        val hereStuck = stuckOf(f.type)
        swipeTabs.forEach { t ->
            // (left alone only when scrolled into its results: at its bar or above it, it's lined up, as one
            // with nothing above its bar is always at its bar)
            if (t == f.type || liftedOf(t)) return@forEach
            val l = lists[t] ?: return@forEach
            val b = barIndexOf(t)
            when {
                hereStuck -> l.requestScrollToItem(b)
                b == hereBar -> l.requestScrollToItem(here.firstVisibleItemIndex, here.firstVisibleItemScrollOffset)
                else -> l.requestScrollToItem(0)
            }
        }
    }
    val lineUpNow by rememberUpdatedState(@androidx.compose.runtime.DontMemoize { lineUp() })
    LaunchedEffect(pager) { snapshotFlow { moving }.collect { if (it) lineUpNow() } }
    val typedBar = remember { arrayOf<androidx.compose.ui.geometry.Rect?>(null) }
    // the bar: a page's own copy (in its list, so it sticks at the top with no delay)
    @Composable
    fun Bar(modifier: Modifier, raised: Boolean) {
        Column(modifier.then(VeraLook.ground()).padding(top = VeraSpace.sm)) {
            SearchTypedBar(f, counts, raised, if (moving) pager.progress else null, onFilters) { onOpenFilters("filter") }
        }
    }

    Box(Modifier.fillMaxSize()) {
        VeraTabPager(pager, Modifier.fillMaxSize(), enabled = swipe) { tab, index ->
            val chosen = tab == f.type
            val ft = if (chosen) f else f.copy(type = tab)
            val page = pages[tab] ?: return@VeraTabPager
            val list = lists[tab] ?: return@VeraTabPager
            val barIndex = barIndexOf(tab)
            val pageLifted by remember(list, barIndex) {
                derivedStateOf { list.firstVisibleItemIndex > barIndex || (list.firstVisibleItemIndex == barIndex && list.firstVisibleItemScrollOffset > 0) }
            }
            // The Top result, the people/genre shortcuts or the "No titles called" line can arrive after the grid:
            // the list keeps its first item in place, which would leave them above the screen. Back to the top,
            // unless the grid has been scrolled into.
            LaunchedEffect(list, barIndex) {
                if (barIndex > 0 && !list.isScrollInProgress && list.firstVisibleItemIndex <= barIndex) list.scrollToItem(0)
            }
            val hero = page.hero
            val kept = page.kept
            val shown = page.shown
            val hiddenWatched = page.hiddenWatched
            val posterRows = page.rows

            VeraHoldScrolls(list, topPx = { val h = VeraSearchHeader.bottom; val b = typedBar[0]; if (b != null && b.top <= h + 1f) maxOf(h, b.bottom) else h }) {
                LazyColumn(
                    state = list,
                    contentPadding = PaddingValues(bottom = VeraSpace.xxl + LocalBarSpace.current),
                    // (the whole area under the tabs, not only as tall as the results: with one title, a swipe on the empty
                    // space below it does nothing otherwise. REV 57, the owner: "u can't swipe and have to go near the poster")
                    modifier = Modifier.fillMaxSize(),
                ) {
                if (noneMatch)
                    item(key = "noneMatch", contentType = "noneMatch") {
                        Column(faded.fillMaxWidth().padding(VeraSpace.lg, VeraSpace.md, VeraSpace.lg, VeraSpace.xs)) {
                            Text("No titles called “${query.trim()}”", style = MaterialTheme.typography.headlineSmall.copy(color = VeraTokens.Ivory))
                            Text("Other results from your addons" + if (notices > 0) " · " + veraNoticeLine(notices) else "", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.hair))
                        }
                    }
                if (hero != null)
                    item(key = "hero", contentType = "hero") {
                        Box(faded.padding(top = VeraSpace.xs)) { SearchHero(hero, searchKind(hero, details), searchGenresOf(hero, details).ifEmpty { hero.genres }, onOpen, onPlay, onHold) }
                    }
                if (shortcuts)
                    item(key = "shortcuts", contentType = "shortcuts") {
                        Column(faded.padding(top = VeraSpace.sm)) {
                            genreMatches.forEach { g ->
                                listOf("movie" to "films", "series" to "series").forEach { (type, label) ->
                                    SearchShortcut(
                                        "${g.optString("name")} $label",
                                        "Browse all of them",
                                        if (type == "movie") VeraUiIcons.Movie else VeraUiIcons.Series,
                                    ) {
                                        onGenre(g, type)
                                    }
                                }
                            }
                            people.forEach { p ->
                                SearchShortcut(p.optString("name"), p.optString("role", "Person") + " · Browse titles", VeraUiIcons.ProfileOff, person = p) {
                                    onPerson(p)
                                }
                            }
                        }
                    }
                // (every page's bar sticks at the top of its list, held still while the pages move)
                stickyHeader(key = "bar", contentType = "bar") {
                    Bar(
                        Modifier.veraTabStill(pager, index)
                            .then(if (chosen) Modifier.onGloballyPositioned { typedBar[0] = it.boundsInWindow() } else Modifier),
                        if (chosen) lifted else pageLifted,
                    )
                }
                // (no count line over "Nothing called … with these filters", as there's nothing to count)
                val filteredOut = kept.isEmpty() && ranked.isNotEmpty() && !searching
                item(key = "count", contentType = "count") { SearchTypedCount(ft, kept.size, searching || !current, onFilters, showCount = !filteredOut) { onOpenFilters("sort") } }
                if (missedLine != null)
                    item(key = "missed", contentType = "missed") { Box(faded) { SearchMissedLine(missedLine, onRetry) } }
                if (hiddenWatched > 0)
                    item(key = "watchedNote", contentType = "watchedNote") {
                        Row(
                            Modifier.padding(VeraSpace.lg, VeraSpace.hair, VeraSpace.lg, VeraSpace.sm).veraPress(0.95f).clickable { onFilters(f.copy(hideWatched = false)) },
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                        ) {
                            Icon(VeraUiIcons.EyeOff, null, tint = Dx.Faint, modifier = Modifier.size(15.dp))
                            Text(
                                "${searchNumber(hiddenWatched)} you've watched ${if (hiddenWatched == 1) "is" else "are"} hidden · Show",
                                color = Dx.Faint,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                // Nothing left once filtered (audit #7, frame 4a): Clear filters keeps the type and the order, and the three
                // best titles without the filters are a tap away. With no filters on, it's this type that has none.
                if (filteredOut)
                    item(key = "none", contentType = "none") {
                        Column(faded.fillMaxWidth()) {
                            if (ft.count > 0) {
                                val loose = remember(ranked, ft, details, marks) { searchTyped(ranked, ft.cleared(), details, marks).take(3) }
                                SearchNoneMessage(VeraUiIcons.FilterOff, "Nothing called “${query.trim()}” with these filters.", action = "Clear filters") {
                                    onFilters(ft.cleared().copy(sort = ft.sort, reverse = ft.reverse))
                                }
                                if (loose.isNotEmpty()) {
                                    SearchSectionHead("Without these filters")
                                    loose.forEach { SearchTitleRow(it, searchKind(it, details), onOpen) }
                                }
                            } else {
                                val elsewhere = remember(ranked, ft, details, marks) { searchTyped(ranked, ft.copy(type = "all"), details, marks).take(3) }
                                val kindName = SEARCH_TYPES.toMap()[ft.type]?.lowercase() ?: ft.type
                                SearchNoneMessage(VeraUiIcons.Search, "Nothing called “${query.trim()}” in $kindName.", action = "Show all types") {
                                    onFilters(ft.copy(type = "all"))
                                }
                                if (elsewhere.isNotEmpty()) {
                                    SearchSectionHead("In other types")
                                    elsewhere.forEach { SearchTitleRow(it, searchKind(it, details), onOpen) }
                                }
                            }
                        }
                    }
                items(posterRows, key = { row -> row.joinToString("|") { it.type + ":" + it.id } }, contentType = { "posterRow" }) { row ->
                    Row(
                        faded.padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.gridRowGap / 2),
                        horizontalArrangement = Arrangement.spacedBy(VeraSpace.posterGap),
                    ) {
                        row.forEach { t ->
                            val kind = searchKind(t, details)
                            SearchTypedPoster(
                                t,
                                if (tab != "all" || kind == "movie") null else if (kind == "anime") "ANIME" else "SERIES",
                                marks[t.id]?.optBoolean("watched") == true,
                                onOpen,
                                onHold,
                                Modifier.weight(1f),
                            )
                        }
                        repeat(3 - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
                if ((searching || lateStill || aiStill) && shown.isNotEmpty())
                    item(key = "more", contentType = "more") {
                        Text(if (searching || lateStill) "Still searching…" else "AI Search is still looking…", color = Dx.Faint, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(VeraSpace.lg))
                    }
                }
            }
        }
    }
}

/** One tab's results: the filters apply to the Top result too */
private class TypedPage(val kept: List<Title>, val hero: Title?, val shown: List<Title>, val hiddenWatched: Int) {
    val rows = shown.chunked(3)
}

// The filters apply to the Top result too: it's the first exact match still in, the grid the rest.
// Best match goes by how known each title is once TMDB's details are all in (one reorder, not one per
// batch of answers); until then, by the name and the addons' order.
@Composable
private fun rememberTypedPage(
    ranked: List<Title>,
    f: TypedFilters,
    exact: List<Title>,
    details: Map<String, JSONObject?>,
    marks: Map<String, JSONObject>,
    settled: Boolean,
    query: String,
    ai: Set<String>,
): TypedPage {
    // (one page per tab, each composed again on every change of the results: filtered only when what it reads changes)
    val inOrder = remember(ranked, f, details, marks) { searchTyped(ranked, f, details, marks) }
    val best = f.sort == "best" && settled
    val kept = remember(inOrder, best, details, query, ai) { if (best) searchBest(inOrder, query, details, ai) else inOrder }
    val hiddenWatched = remember(ranked, f, details, marks, kept) {
        if (f.hideWatched) searchTyped(ranked, f.copy(hideWatched = false), details, marks).size - kept.size else 0
    }
    return remember(kept, best, exact, details, query, hiddenWatched) {
        val keptKeys = kept.mapTo(HashSet()) { it.type + ":" + it.id }
        val hero =
            if (best) searchTops(kept, query, details).firstOrNull()
            else exact.firstOrNull { (it.type + ":" + it.id) in keptKeys }
        val heroKey = hero?.let { it.type + ":" + it.id }
        TypedPage(kept, hero, kept.filter { (it.type + ":" + it.id) != heroKey }, hiddenWatched)
    }
}

/** "1 addon couldn't search" (REV 44) */
internal fun veraNoticeLine(n: Int) = if (n == 1) "1 addon couldn't search" else "$n addons couldn't search"

/**
 * Close to "x" (frame 4b), under "Nothing called “x”.": the catalog's titles a few letters off ([SearchCloseTo]);
 * nothing at all when none is. Also drawn by the dev builds' `:closeto x`, which skips the addons (theirs match most
 * slips themselves, so the section only shows when none of them found anything).
 */
@Composable
internal fun SearchCloseToSection(asked: String, kids: Boolean, onOpen: (Title) -> Unit) {
    val context = LocalContext.current
    val near by produceState(emptyList<Title>(), asked, kids) {
        value = SearchCloseTo.find(asked) { VeraNet.get(context).catalog.fetchNear(it, kidsSafe = kids) }
    }
    if (near.isNotEmpty()) {
        SearchSectionHead("Close to “$asked”")
        near.forEach { SearchTitleRow(it, it.type, onOpen) }
    }
}

internal class TypedSearchSnapshot(
    val results: List<Row>,
    val resultsCurrent: Boolean,
    val ranked: List<Title>,
    val exact: List<Title>,
    val rankedKey: String,
    val typed: TypedFilters,
    val marks: Map<String, JSONObject>,
    val details: Map<String, JSONObject?>,
    val detailsState: String,
    val detailsFor: String,
    val onTypedChange: (TypedFilters) -> Unit,
    // (SearchAnswer's view of these rows, before the titles: the results show whenever there are any)
    val answerView: SearchAnswer.View,
    // (asked again by Try again or by getting back online)
    val recovering: Boolean,
    // ("IMDb suggestions didn't load.": a source that still failed after a recovery)
    val missedLine: String?,
    val onRetry: () -> Unit,
) {
    val settled: Boolean get() = detailsFor == rankedKey && (detailsState == "done" || detailsState == "partial" || detailsState == "failed")
}

/**
 * Co-locates typed-search settling (100/300 ms buffer), viewer-scoped prefix narrowing,
 * offline connectivity retry, watched marks, and TMDB enrichment for [VeraSearch].
 */
@Composable
internal fun rememberTypedSearchState(
    stremio: Stremio,
    appContext: Context,
    viewerId: String?,
    query: String,
    reload: Int,
    touched: Int,
    prevRankedQuery: String?,
    prevRankedTitles: List<Title>,
    onRecordRanked: (String, List<Title>) -> Unit,
    callFor: suspend (String?, String, Array<out Any?>) -> JSONObject,
    // (the type picked on Search Home: a search typed from an empty box starts on it)
    homeType: String = "all",
): TypedSearchSnapshot {
    val searchAnswer by stremio.search.collectAsState()
    val searchedNow = searchAnswer?.first
    val resultsCurrent = searchedNow == VeraSearchFocus.keyOf(viewerId, query.trim())
    val results = if (resultsCurrent) searchAnswer?.second.orEmpty() else emptyList()

    val typedKept = remember(viewerId) { SearchTypedKept.of(viewerId) }
    var typed by typedKept.typed
    var marks by typedKept.marks
    var details by typedKept.details
    var detailsState by typedKept.detailsState
    var detailsFor by typedKept.detailsFor

    // Which answer shows (SearchAnswer, audit #7/#23). Try again and getting back online ask again as a recovery; the
    // failed rows they replace are [stale] until the new search's first rows come, so they can't show the error again.
    var answer by remember(viewerId) { mutableStateOf(SearchAnswer.start) }
    var stale by remember(viewerId) { mutableStateOf<List<Row>?>(null) }
    LaunchedEffect(viewerId, query.trim()) {
        answer = SearchAnswer.query(answer)
        stale = null
    }
    val rawRows = searchAnswer?.second
    val answerView =
        if (!resultsCurrent || (stale != null && rawRows === stale)) SearchAnswer.View.Loading
        else SearchAnswer.classify(SearchAnswer.sources(results), false, answer.recovering)
    fun recover() {
        val asked = query.trim()
        if (asked.length < 2 || !SearchAnswer.failed(answerView)) return
        answer = SearchAnswer.retry(answer.copy(view = answerView))
        stale = rawRows
        VeraSearchFocus.search(stremio, asked)
    }
    val recoverNow by rememberUpdatedState(@androidx.compose.runtime.DontMemoize { recover() })

    val searchFailed = query.trim().length >= 2 && results.isNotEmpty() && results.all { it.state == Load.Err }
    DisposableEffect(searchFailed, query, viewerId) {
        val cm = appContext.getSystemService(ConnectivityManager::class.java)
        val online = cm?.activeNetwork?.let { cm.getNetworkCapabilities(it) }
            ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        if (!searchFailed || cm == null || online) return@DisposableEffect onDispose {}
        val asked = query.trim()
        val main = Handler(Looper.getMainLooper())
        val disposed = AtomicBoolean(false)
        val fired = AtomicBoolean(false)
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) && fired.compareAndSet(false, true)) {
                    main.post {
                        if (!disposed.get() && stremio.viewer.value?.id == viewerId && query.trim() == asked) recoverNow()
                    }
                }
            }
        }
        val registered = runCatching { cm.registerDefaultNetworkCallback(callback) }.isSuccess
        onDispose {
            disposed.set(true)
            main.removeCallbacksAndMessages(null)
            if (registered) runCatching { cm.unregisterNetworkCallback(callback) }
        }
    }

    val liveRanked = remember(results, query) { searchRanked(results, query) }
    val liveExact = remember(liveRanked, query) { searchTops(liveRanked, query) }
    val liveSearching = !resultsCurrent || searchWaiting(results)
    val resultsFor = searchedNow.orEmpty().takeIf { resultsCurrent }.orEmpty()
    var settledResults by remember(resultsFor) { mutableStateOf(emptyList<Title>() to emptyList<Title>()) }
    var settledAt by remember(resultsFor) { mutableStateOf<Long?>(null) }
    val recordNow by rememberUpdatedState(onRecordRanked)
    LaunchedEffect(liveRanked, liveExact, liveSearching, resultsFor) {
        val next = liveRanked to liveExact
        if (settledResults == next) return@LaunchedEffect
        if (liveSearching) {
            val now = SystemClock.uptimeMillis()
            val since = settledAt ?: now.also { settledAt = it }
            val wait = (if (settledResults.first.isEmpty()) 100L else 300L) - (now - since)
            if (wait > 0) delay(wait)
        }
        settledResults = next
        settledAt = SystemClock.uptimeMillis()
        if (resultsCurrent) recordNow(query, next.first)
    }
    val prefixInstant = remember(query, prevRankedQuery, prevRankedTitles, liveSearching, settledResults) {
        if (!liveSearching || settledResults.first.isNotEmpty()) null
        else computeTypedPrefixNarrowing(query, prevRankedQuery, prevRankedTitles)
    }
    val (rankedRaw, exactRaw) = if (liveSearching) (prefixInstant ?: settledResults) else liveRanked to liveExact

    // Series merge (REV 205): split series known to be a season of a longer show give way to it, one entry per show
    // (searchMergeSeries). The list changes only when the results do or a lookup batch below finishes, not on every
    // verdict, so cards don't move one by one.
    val seriesMerge = stremio.seriesMerge
    var mergeApplied by remember(viewerId) { mutableStateOf(0) }
    val (ranked, exact) = remember(rankedRaw, exactRaw, mergeApplied) {
        searchMergeSeries(rankedRaw, exactRaw, { seriesMerge.verdict(it) }, { seriesMerge.parentName(it) })
    }
    val rankedRawNow by rememberUpdatedState(rankedRaw)
    // (the series results, best first; cached verdicts are free, VeraSeriesMergeClient.lookUpForSearch limits the rest)
    val mergeIds = if (liveSearching) "" else rankedRaw.asSequence()
        .filter { it.type == "series" && it.id.startsWith("tt") }
        .map { it.id }.distinct().take(com.notdxbi.dxbi.tv.phone.net.VeraSeriesMergeClient.Limits().candidates).joinToString(",")
    LaunchedEffect(mergeIds, viewerId) {
        if (mergeIds.isEmpty()) return@LaunchedEffect
        delay(350)
        val ids = mergeIds.split(",")
        val addons = kotlinx.coroutines.withTimeoutOrNull(5_000) { stremio.settledAddons() } ?: return@LaunchedEffect
        fun known() = ids.joinToString(",") { "${seriesMerge.verdict(it)?.parentId}|${seriesMerge.parentName(it)}" }
        var shown = known()
        val results = rankedRawNow.filter { it.type == "series" }.map {
            com.notdxbi.dxbi.tv.phone.net.VeraSeriesMergeClient.Nearby(it.id, it.name, searchYear(it))
        }
        seriesMerge.lookUpForSearch(
            addons, results,
            onPass = {
                val now = known()
                if (now != shown && stremio.viewer.value?.id == viewerId) { shown = now; mergeApplied++ }
            },
            onError = { id, e -> Log.w("VeraSearch", "series merge lookup failed for $id: ${e.message}") },
        )
    }

    // A search typed into an empty box starts on Search Home's type, its decades, genres and rating cleared; editing the
    // words keeps the type and every filter (audit #4: each tab's list is the new words', so it starts at the top)
    val homeTypeNow by rememberUpdatedState(homeType)
    LaunchedEffect(viewerId, searchWords(query)) {
        val words = searchWords(query)
        if (typedKept.words != words) {
            val fresh = (typedKept.words?.length ?: 0) < 2
            typedKept.words = words
            if (fresh && words.length >= 2) typed = typed.copy(type = homeTypeNow, decades = emptySet(), genres = emptyMap(), rating = 0)
        }
    }
    val rankedKey = ranked.joinToString(",") { it.type + ":" + it.id }
    val typedSearching = results.isEmpty() || searchWaiting(results)
    LaunchedEffect(resultsFor, rankedKey, typedSearching, viewerId, reload, touched) {
        if (resultsFor.isEmpty() || ranked.isEmpty()) return@LaunchedEffect
        delay(if (typedSearching) 700 else 250)
        try {
            val ids = JSONArray(ranked.map { it.id })
            repeat(75) { attempt ->
                if (attempt > 0) delay(1000)
                val answer = callFor(viewerId, "veraSearchMarks", arrayOf(ids))
                if (stremio.viewer.value?.id != viewerId) return@LaunchedEffect
                if (!answer.optBoolean("loading")) {
                    val m = answer.optJSONObject("marks")
                    marks = m?.keys()?.asSequence()?.associateWith { m.getJSONObject(it) }.orEmpty()
                    return@LaunchedEffect
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("VeraSearch", "watched marks failed: ${e.message}")
        }
    }
    LaunchedEffect(rankedKey, typedSearching, viewerId, reload) {
        if (ranked.isEmpty()) return@LaunchedEffect
        delay(if (typedSearching) 300 else 80)
        if (detailsFor == rankedKey && (detailsState == "done" || detailsState == "partial" || detailsState == "failed")) return@LaunchedEffect
        val missing = ranked.filter { it.id.startsWith("tt") && !details.containsKey(it.id) }
        if (missing.isEmpty()) {
            if (detailsState == "loading" || detailsState == "idle") detailsState = "done"
            detailsFor = rankedKey
            return@LaunchedEffect
        }
        detailsState = "loading"
        val collectedLock = Any()
        val collected = HashMap<String, JSONObject?>()
        val summary = try {
            stremio.veraSearchEnrich(missing.map { it.type to it.id }) { batch ->
                synchronized(collectedLock) { collected.putAll(batch) }
                launch { details = details + batch }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("VeraSearch", "search details failed for ${missing.size} titles: ${e.message}")
            VeraTmdbClient.EnrichSummary(tmdb = true, failed = missing.size, total = missing.size)
        }
        synchronized(collectedLock) { if (collected.isNotEmpty()) details = details + collected }
        if (!summary.tmdb) {
            detailsState = "off"
            return@LaunchedEffect
        }
        detailsState = when {
            summary.failed == 0 -> "done"
            summary.failed < summary.total -> "partial"
            else -> "failed"
        }
        detailsFor = rankedKey
    }

    return TypedSearchSnapshot(
        results = results,
        resultsCurrent = resultsCurrent,
        ranked = ranked,
        exact = exact,
        rankedKey = rankedKey,
        typed = typed,
        marks = marks,
        details = details,
        detailsState = detailsState,
        detailsFor = detailsFor,
        onTypedChange = { typed = it },
        answerView = answerView,
        recovering = answer.recovering,
        missedLine = if (answer.recovering && answerView == SearchAnswer.View.PartialFailed) SearchAnswer.missedLine(results) else null,
        onRetry = { recoverNow() },
    )
}
