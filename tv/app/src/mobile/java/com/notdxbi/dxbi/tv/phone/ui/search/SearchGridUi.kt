package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import android.content.Context
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DontMemoize
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.text
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.library.VeraCategoryPick
import com.notdxbi.dxbi.tv.phone.ui.LocalBarSpace
import com.notdxbi.dxbi.tv.phone.ui.SearchArt
import com.notdxbi.dxbi.tv.phone.ui.VeraPosterCaption
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPrefetchOnScreen
import com.notdxbi.dxbi.tv.phone.ui.detail.veraPrefetchPress
import com.notdxbi.dxbi.tv.phone.ui.shared.OpenWhileEmpty
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraGridHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHold
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldAction
import com.notdxbi.dxbi.tv.phone.ui.shared.veraHoldShowsWatched
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldBox
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldMenu
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldScrolls
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSearchHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabPagerState
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraTabWaitGrids
import com.notdxbi.dxbi.tv.phone.ui.shared.veraColumns
import com.notdxbi.dxbi.tv.phone.ui.shared.veraHoldLine
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.veraTabStill
import com.notdxbi.dxbi.tv.phone.ui.veraGridPoster
import com.notdxbi.dxbi.tv.phone.ui.veraPosterPlaceholder
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

internal fun buildActiveFilterChips(
    f: JSONObject?,
    config: JSONObject?,
): List<Triple<String, Boolean, (JSONObject) -> Unit>> {
    if (f == null) return emptyList()
    val active = mutableListOf<Triple<String, Boolean, (JSONObject) -> Unit>>()
    val genres = f.optJSONObject("genres") ?: JSONObject()
    genres.keys().forEach { id ->
        val excluded = genres.optInt(id) == -1
        val name = searchGenreName(f, config, id) ?: id
        active.add(
            Triple((if (excluded) "Not " else "") + name, excluded) {
                it.optJSONObject("genres")?.remove(id)
            }
        )
    }
    searchDecadeRange(f)?.let { (lo, hi) ->
        active.add(
            Triple(if (lo == hi) searchDecadeName(lo) else "${searchDecadeName(lo)}–${searchDecadeName(hi)}", false) {
                it.put("decades", JSONArray())
            }
        )
    }
    val languageLabels = mapOf("en" to "English", "ja" to "Japanese", "ko" to "Korean", "other" to "Other")
    f.optJSONArray("languages")?.let { a ->
        (0 until a.length()).forEach { i ->
            val v = a.get(i)
            active.add(
                Triple(languageLabels[v.toString()] ?: v.toString(), false) { o ->
                    o.put("languages", JSONArray((0 until a.length()).map { a.get(it) }.filter { it != v }))
                }
            )
        }
    }
    if (f.optInt("rating") > 0) {
        active.add(Triple("${f.optInt("rating")}+", false) { it.put("rating", 0) })
    }
    if (f.optString("length", "any") != "any") {
        active.add(
            Triple(searchLengths.toMap()[f.optString("length")] ?: "Length", false) {
                it.put("length", "any")
            }
        )
    }
    if (!f.optBoolean("hideWatched", true)) {
        active.add(Triple("Showing watched", false) { it.put("hideWatched", true) })
    }
    if (f.optBoolean("unreleased")) {
        active.add(Triple("Not out yet", false) { it.put("unreleased", false) })
    }
    f.optJSONObject("person")?.let { p ->
        active.add(Triple(p.optString("name"), false) { it.remove("person") })
    }
    if (!f.isNull("catalog") && f.isNull("preset")) {
        active.add(
            Triple(
                config?.optJSONArray("catalogs").objects()
                    .find { it.optString("key") == f.optString("catalog") }
                    ?.optString("name") ?: "Catalog",
                false,
            ) { it.remove("catalog") }
        )
    }
    return active
}

/**
 * Browse-mode multi-tab grid pager: renders scoped context card/tabs, count line, active filter chips,
 * watched-hidden banner, error/empty states, and cached peer-tab preview on swipe.
 */
@Composable
internal fun SearchBrowsePager(
    stremio: Stremio,
    state: SearchSessionState,
    active: List<Triple<String, Boolean, (JSONObject) -> Unit>>,
    sort: String,
    reverse: Boolean,
    grid: LazyGridState,
    header: VeraGridHeader,
    gridTopNow: Dp,
    gridScope: SearchScope?,
    scopeTabsPinned: Boolean,
    browsePager: VeraTabPagerState,
    tabProgress: Float?,
    swipeEnabled: Boolean,
    peerKeptFor: (String) -> SearchGridKept?,
    onSwitchType: (String) -> Unit,
    onOpenSheet: (String) -> Unit,
    onChangeFilters: (JSONObject) -> Unit,
    onClearChoices: (JSONObject) -> Unit,
    onRetry: () -> Unit,
    onLoadMore: () -> Unit,
    onOpen: (Title) -> Unit,
    onHold: (JSONObject) -> Unit,
) {
    val f = state.filters
    val currentType = state.currentType
    val density = LocalDensity.current
    val hasContextCard = f?.optJSONObject("person") != null ||
        f?.optJSONObject("base")?.let { it.has("person") || it.has("brand") } == true
    val swipeMinY = with(density) {
        searchTopSwipeMinY(header.folded, header.settled, header.shown, gridScope != null, fontScale = density.fontScale).toPx()
    }
    val waitGrids = rememberVeraTabWaitGrids(
        browsePager,
        grid,
        (if (hasContextCard) 1 else 0) + (if (gridScope != null) 1 else 0) + 1 + (if (active.isNotEmpty()) 1 else 0),
    )

    fun LazyGridScope.scopeHead(here: Boolean, index: Int, cached: SearchGridKept? = null) {
        if (hasContextCard) {
            item(key = "contextCard", span = { GridItemSpan(maxLineSpan) }) {
                Box(Modifier.veraTabStill(browsePager, index)) { VeraSearchContextHeaderCard(stremio, f) }
            }
        }
        if (gridScope != null) {
            item(key = "scopeTabs", span = { GridItemSpan(maxLineSpan) }, contentType = "scopeTabs") {
                SearchScopeTabs(
                    searchGridTabs(f, state.rowTabs),
                    currentType,
                    searchChoiceCount(f),
                    @DontMemoize { onSwitchType(it) },
                    { onOpenSheet("filter") },
                    Modifier.searchPastSides(16.dp).veraTabStill(browsePager, index),
                    tabProgress,
                    enabled = !scopeTabsPinned,
                )
            }
        }
        val countLabel = when {
            here -> searchCountText(state.total, state.loading, state.rows.size, state.more, state.error != null)
                ?: if (state.error != null) "" else "Loading…"
            cached != null -> searchCountText(cached.total, false, cached.rows.size, cached.more, false) ?: ""
            else -> "Loading…"
        }
        item(key = "count", span = { GridItemSpan(maxLineSpan) }) {
            SearchCountLine(countLabel, searchSorts[sort] ?: "Popular", reverse) { onOpenSheet("sort") }
        }
        if (active.isNotEmpty()) {
            item(key = "chips", span = { GridItemSpan(maxLineSpan) }) {
                SearchChips(
                    active.map { (label, _, remove) ->
                        label to { if (f != null) onChangeFilters(f.copySearch().also(remove)) }
                    }
                ) {
                    if (f != null) onClearChoices(f)
                }
            }
        }
    }

    VeraTabPager(
        browsePager,
        Modifier.fillMaxSize(),
        enabled = swipeEnabled,
        minY = swipeMinY,
    ) { pageType, index ->
        if (pageType != currentType) {
            val cached = peerKeptFor(pageType)
            SearchGrid(
                cached?.rows ?: emptyList(),
                waitGrids[pageType] ?: return@VeraTabPager,
                loading = cached == null,
                more = cached?.more == true,
                onOpen = onOpen,
                onHold = {},
                onMore = {},
                top = gridTopNow,
                modifier = Modifier.fillMaxSize(),
            ) { scopeHead(here = false, index = index, cached = cached) }
        } else {
            SearchGrid(
                rows = state.rows,
                grid = grid,
                loading = state.loading,
                more = state.more,
                onOpen = onOpen,
                onHold = @DontMemoize { onHold(it) },
                onMore = onLoadMore,
                top = gridTopNow,
                modifier = Modifier.fillMaxSize().nestedScroll(header.connection),
            ) {
                scopeHead(here = true, index = index)
                if (f?.optBoolean("hideWatched", true) == true && state.hidden > 0) {
                    item(key = "watched", span = { GridItemSpan(maxLineSpan) }) {
                        Row(
                            Modifier.veraPress(0.95f)
                                .clip(RoundedCornerShape(VeraRadius.Poster))
                                .clickable { onChangeFilters(f.copySearch().put("hideWatched", false)) }
                                .padding(vertical = VeraSpace.sm),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                        ) {
                            Icon(VeraUiIcons.EyeOff, null, tint = Dx.Faint, modifier = Modifier.size(15.dp))
                            Text(
                                "${searchNumber(state.hidden)} you've watched ${if (state.hidden == 1) "is" else "are"} hidden · Show",
                                color = Dx.Faint,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                }
                state.error?.let { e ->
                    item(key = "error", span = { GridItemSpan(maxLineSpan) }) {
                        if (state.rows.isEmpty()) header.OpenWhileEmpty()
                        Column {
                            Text(e, color = Dx.Muted, modifier = Modifier.padding(vertical = VeraSpace.lg))
                            TextButton(modifier = Modifier.veraPress(0.95f), onClick = onRetry) { Text("Retry") }
                        }
                    }
                }
                if (!state.loading && state.rows.isEmpty() && state.error == null) {
                    item(key = "empty", span = { GridItemSpan(maxLineSpan) }) {
                        header.OpenWhileEmpty()
                        val missing = f?.optJSONObject("genreNames")?.let { n ->
                            n.keys().asSequence().firstOrNull { f.optJSONObject("genres")?.optInt(it) == 1 }?.let { n.optString(it) }
                        }
                        Column(Modifier.fillMaxWidth().padding(VeraSpace.xxxl), horizontalAlignment = Alignment.CenterHorizontally) {
                            Icon(VeraUiIcons.FilterOff, null, tint = Dx.Faint, modifier = Modifier.size(44.dp))
                            Text(
                                when {
                                    missing == null -> "Nothing matches all of these"
                                    f.optString("type") == "series" -> "Series have no $missing genre"
                                    f.optString("type") == "all" -> "$missing is a series genre: it's on Series"
                                    else -> "Films have no $missing genre"
                                },
                                color = Dx.Text,
                            )
                            TextButton(modifier = Modifier.veraPress(0.95f), onClick = { if (f != null) onClearChoices(f) }) {
                                Text("Clear filters", color = Dx.Text)
                            }
                        }
                    }
                }
            }
        }
    }
}

private val searchIsoDateRegex = Regex("^\\d{4}-\\d{2}-\\d{2}")

@Composable
internal fun SearchGrid(
    rows: List<JSONObject>,
    grid: LazyGridState,
    loading: Boolean,
    more: Boolean,
    onOpen: (Title) -> Unit,
    onHold: (JSONObject) -> Unit,
    onMore: () -> Unit,
    top: Dp = 4.dp,
    modifier: Modifier = Modifier,
    header: LazyGridScope.() -> Unit = {},
) {
    val mappedRows = remember(rows) { rows.map { it to Title.from(it) } }
    val today = remember { SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date()) }
    VeraHoldScrolls(grid, topPx = { VeraSearchHeader.bottom }) {
        LazyVerticalGrid(
            columns = GridCells.Fixed(veraColumns()),
            state = grid,
            modifier = modifier,
            contentPadding = PaddingValues(com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, top, com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, VeraSpace.xxl + LocalBarSpace.current),
            horizontalArrangement = Arrangement.spacedBy(com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.posterGap),
            verticalArrangement = Arrangement.spacedBy(com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gridRowGap),
        ) {
            header()
            items(mappedRows, key = { (o, _) -> o.optString("type") + o.optString("id") }, contentType = { "poster" }) { (o, t) ->
                val art = rememberSearchArt(t)
                Column(Modifier.fillMaxWidth()) {
                    VeraHoldBox(
                        Modifier.fillMaxWidth().aspectRatio(2f / 3f),
                        RoundedCornerShape(VeraRadius.Poster),
                        onOpen = { onOpen(art.preview(t)) },
                        onHold = { onHold(o) },
                    ) {
                        SearchPoster(t, art)
                        if (t.watched) {
                            Icon(
                                VeraUiIcons.Check,
                                contentDescription = "Watched",
                                tint = Color.White,
                                modifier = Modifier.align(Alignment.TopEnd).padding(VeraSpace.sm)
                                    .background(Color.Black.copy(alpha = .7f), CircleShape).padding(VeraSpace.xs).size(14.dp),
                            )
                        }
                        val date = if (o.isNull("released")) "" else o.optString("released")
                        if (searchIsoDateRegex.containsMatchIn(date) && date > today) {
                            Text(
                                date,
                                color = VeraTokens.OnLight,
                                style = MaterialTheme.typography.labelSmall,
                                modifier = Modifier.align(Alignment.BottomStart).padding(VeraSpace.sm)
                                    .background(VeraTokens.LightSurface, RoundedCornerShape(VeraRadius.Micro)).padding(horizontal = VeraSpace.xs, vertical = VeraSpace.hair),
                            )
                        }
                    }
                    // (always, whatever "Show titles" says: the year tells same-name titles apart, main quest phase 2)
                    VeraPosterCaption(t.name, t.year)
                }
            }
            if (loading) {
                items(9, contentType = { "placeholder" }) {
                    Box(Modifier.fillMaxWidth().aspectRatio(2f / 3f).clip(RoundedCornerShape(VeraRadius.Poster)).background(VeraTokens.PlaceholderTile))
                }
            }
            if (!loading && more) {
                item(span = { GridItemSpan(3) }, contentType = "more") {
                    TextButton(modifier = Modifier.veraPress(0.95f), onClick = onMore) { Text("Load more") }
                }
            }
        }
    }
}

/** First screen, or the More like grid when [likeOf] is active. */
@Composable
internal fun SearchFirst(
    likeOf: Title?,
    likeRows: List<JSONObject>?,
    grid: LazyGridState,
    onLike: (Title?) -> Unit,
    onOpen: (Title) -> Unit,
    onHold: (JSONObject) -> Unit,
    home: @Composable () -> Unit,
) {
    if (likeOf != null) {
        Row(Modifier.padding(horizontal = VeraSpace.gutter)) {
            SearchPill("More like ${likeOf.name}", outlined = true) { onLike(null) }
        }
        if (likeRows != null && likeRows.isEmpty()) {
            Text("Nothing found like it. A TMDB key in Vera settings finds more.", color = Dx.Muted, modifier = Modifier.padding(VeraSpace.lg))
        }
        SearchGrid(likeRows.orEmpty(), grid, likeRows == null, false, onOpen, onHold, {})
        return
    }
    home()
}

@Composable
internal fun SearchPill(
    label: String,
    selected: Boolean = false,
    outlined: Boolean = false,
    red: Boolean = false,
    badge: Int = 0,
    dropdown: Boolean = false,
    checkSelected: Boolean = false,
    leading: ImageVector? = null,
    count: Int? = null,
    onClick: () -> Unit,
) {
    val shape = VeraRadius.Pill
    val color = if (red) VeraTokens.DestructiveSoft else if (selected) VeraTokens.OnLight else Dx.Text
    Row(
        Modifier.padding(vertical = VeraSpace.xs)
            .heightIn(min = if (outlined) 30.dp else 36.dp)
            .veraPress(0.94f)
            .clip(shape)
            .then(
                if (outlined) {
                    Modifier.border(
                        1.dp,
                        if (red) VeraTokens.DestructiveSoft.copy(alpha = .25f) else VeraTokens.Hairline,
                        shape,
                    )
                } else {
                    Modifier.background(if (selected) VeraTokens.LightSurface else Dx.Raised)
                }
            )
            .clickable(onClick = onClick)
            .padding(start = if (outlined) VeraSpace.md else VeraSpace.lg, end = if (outlined) VeraSpace.sm else VeraSpace.lg, top = VeraSpace.xs, bottom = VeraSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
    ) {
        if (checkSelected && selected) Icon(VeraUiIcons.Check, null, tint = color, modifier = Modifier.size(17.dp))
        if (leading != null) Icon(leading, null, tint = color, modifier = Modifier.size(18.dp))
        Text(label, color = color, style = if (outlined) MaterialTheme.typography.labelMedium else MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
        if (count != null) {
            Text(
                searchNumber(count),
                color = if (selected) VeraTokens.TextOnLightMuted else Dx.Faint,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(start = VeraSpace.hair),
            )
        }
        if (badge > 0) {
            Box(
                Modifier.padding(start = VeraSpace.xs).size(18.dp).background(Dx.Accent, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Text(badge.toString(), color = VeraTokens.OnAccent, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
            }
        }
        if (dropdown) Icon(VeraUiIcons.ChevronDown, null, tint = color, modifier = Modifier.size(20.dp))
        if (outlined) Icon(VeraUiIcons.Close, null, tint = Dx.Faint, modifier = Modifier.size(16.dp))
    }
}

@Composable
internal fun SearchShortcut(
    title: String,
    subtitle: String,
    icon: ImageVector,
    person: JSONObject? = null,
    onClick: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth()
            .veraPress(0.982f)
            .clickable(onClick = onClick)
            .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.lg),
    ) {
        Box(
            Modifier.size(44.dp)
                .clip(if (person != null) CircleShape else RoundedCornerShape(VeraRadius.Control))
                .background(Dx.Raised),
            contentAlignment = Alignment.Center,
        ) {
            if (person != null) {
                Text(
                    title.split(" ").filter { it.isNotBlank() }.take(2).map { it.first().uppercaseChar() }.joinToString(""),
                    color = Dx.Muted,
                    style = MaterialTheme.typography.titleSmall,
                )
                person.text("photo")?.let {
                    AsyncImage(model = it, contentDescription = title, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                }
            } else {
                Icon(icon, null, tint = Dx.Text, modifier = Modifier.size(20.dp))
            }
        }
        Column(Modifier.weight(1f)) {
            Text(title, color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Text(subtitle, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
        }
        Icon(VeraUiIcons.ChevronRight, null, tint = Dx.Faint)
    }
}

private val searchImdbPosters = ConcurrentHashMap<String, String>()
private val searchImdbNone = ConcurrentHashMap.newKeySet<String>()
private val searchImdbHttp by lazy {
    VeraHttp.newBuilder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(8, TimeUnit.SECONDS)
        .followSslRedirects(false)
        .build()
}
private val imdbSizeRegex = Regex("""\._V1_[^/]*\.jpg$""")

private suspend fun imdbPoster(id: String): String? =
    withContext(Dispatchers.IO) {
        searchImdbPosters[id]?.let { return@withContext it }
        if (id in searchImdbNone) return@withContext null
        val req = Request.Builder().url("https://v3.sg.media-imdb.com/suggestion/x/$id.json").build()
        val body = searchImdbHttp.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw IOException("IMDb answered ${r.code}")
            r.body?.string().orEmpty()
        }
        val hit = JSONObject(body).optJSONArray("d").objects().firstOrNull { it.optString("id") == id }
        val url = hit?.optJSONObject("i")?.optString("imageUrl")
            ?.takeIf { it.startsWith("https://") }
            ?.replace(imdbSizeRegex, "._V1_SX300.jpg")
        if (url != null) searchImdbPosters[id] = url else searchImdbNone += id
        url
    }

internal val LocalSearchPoster = staticCompositionLocalOf<suspend (Title, List<String>) -> String?> { { _, _ -> null } }

@Composable
internal fun rememberSearchPosterFinder(stremio: Stremio): suspend (Title, List<String>) -> String? = remember(stremio) {
    { t, failed ->
        val fromNative = try {
            stremio.veraSearchPoster(t.type, t.id, failed.toSet())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("VeraSearch", "poster lookup failed for ${t.id}: ${e.message}")
            null
        }
        fromNative ?: if (t.id.startsWith("tt")) imdbPoster(t.id)?.takeUnless { it in failed } else null
    }
}

@Composable
internal fun rememberSearchArt(t: Title): SearchArt {
    val find = LocalSearchPoster.current
    val own = veraGridPoster(t.art)?.takeUnless { veraPosterPlaceholder.containsMatchIn(it) }
    val tt = t.id.startsWith("tt")
    var url by remember(t.type, t.id, t.art) { mutableStateOf(own) }
    var failed by remember(t.type, t.id, t.art) { mutableStateOf(emptyList<String>()) }
    var wanted by remember(t.type, t.id, t.art) { mutableIntStateOf(if (own == null && tt) 1 else 0) }
    var asked by remember(t.type, t.id, t.art) { mutableIntStateOf(0) }
    LaunchedEffect(t.type, t.id, t.art, wanted) {
        if (wanted <= asked) return@LaunchedEffect
        asked = wanted
        url = null
        url = try {
            find(t, failed)?.takeUnless { it in failed }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("VeraSearch", "no fallback poster for ${t.id}: ${e.message}")
            null
        }
    }
    return SearchArt(
        url,
        looking = wanted > asked,
        onError = {
            val u = url
            if (tt && u != null && u !in failed && failed.size < 6) {
                failed = failed + u
                wanted = asked + 1
            } else {
                url = null
            }
        },
    )
}

@Composable
internal fun SearchPoster(t: Title, art: SearchArt) {
    val calm = VeraCalm.current()
    var loaded by remember(art.url) { mutableStateOf(false) }
    val opacity by animateFloatAsState(
        if (loaded) 1f else 0f,
        if (calm) snap() else tween(VeraMotion.Dur.Ui, easing = VeraMotion.Decelerate),
        label = "poster fade",
    )
    VeraPrefetchOnScreen(t)
    Box(Modifier.fillMaxSize().background(VeraLook.card()).veraPrefetchPress(t), contentAlignment = Alignment.Center) {
        if (art.looking || (!loaded && art.url != null)) Box(Modifier.fillMaxSize().background(VeraTokens.PlaceholderTile))
        if (!art.looking && art.url == null) {
            Text(t.name, color = Dx.Muted, textAlign = TextAlign.Center, modifier = Modifier.padding(VeraSpace.md))
        }
        if (art.url != null) {
            AsyncImage(
                model = art.url,
                contentDescription = t.name,
                contentScale = ContentScale.Crop,
                onSuccess = { loaded = true },
                onError = { art.onError() },
                modifier = Modifier.fillMaxSize().alpha(opacity),
            )
        }
    }
}

/** Modal sheets host for Context Switcher, Browse Filter/Sort, and Typed Filter/Sort. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SearchSheetsHost(
    stremio: Stremio,
    state: SearchSessionState,
    ctx: VeraGridContext,
    leftTitle: String?,
    contextSheet: Boolean,
    sheet: String,
    genresOpen: Boolean,
    typedSheet: String,
    typedGenres: Boolean,
    typed: TypedFilters,
    ranked: List<Title>,
    details: Map<String, JSONObject?>,
    marks: Map<String, JSONObject>,
    detailsState: String,
    onDismissContext: () -> Unit,
    onOpenPopular: () -> Unit,
    onOpenSpot: (String) -> Unit,
    onOpenMood: (VeraMood) -> Unit,
    onSheetChange: (String) -> Unit,
    onGenresOpenChange: (Boolean) -> Unit,
    onFiltersChange: (JSONObject) -> Unit,
    onResetGrid: () -> Unit,
    onTypedSheetChange: (String) -> Unit,
    onTypedGenresChange: (Boolean) -> Unit,
    onTypedChange: (TypedFilters) -> Unit,
) {
    val f = state.filters
    val viewerId = state.viewerId
    val kids = state.viewerKids
    if (contextSheet && f != null) {
        var sheetMoodsState by remember(viewerId) { mutableStateOf(VeraFirstSeen.moods(viewerId)) }
        LaunchedEffect(contextSheet, viewerId) {
            val who = viewerId ?: return@LaunchedEffect
            val latest = try {
                stremio.veraCallForViewer(who, "phone.veraMoodsState") as? JSONObject
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            if (stremio.viewer.value?.id == who && latest != null) {
                sheetMoodsState = latest
                VeraFirstSeen.moods(who, latest)
            }
        }
        val currentMoodId = f.optJSONObject("base")?.optJSONObject("mood")?.optString("id")?.ifEmpty { null }
        val sheetMoods = remember(kids, sheetMoodsState) { veraOrderedMoods(kids, sheetMoodsState) }
        ModalBottomSheet(
            onDismissRequest = onDismissContext,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = Dx.Surface,
            dragHandle = { SearchSheetHandle() },
        ) {
            BackHandler { onDismissContext() }
            SearchContextSheet(
                currentTitle = ctx.title,
                tmdb = state.tmdb,
                kids = kids,
                currentMoodId = currentMoodId,
                moods = sheetMoods,
                onPopular = @DontMemoize { onDismissContext(); onOpenPopular() },
                onSpot = @DontMemoize { key -> onDismissContext(); onOpenSpot(key) },
                onMood = @DontMemoize { m -> onDismissContext(); onOpenMood(m) },
            )
        }
    }
    if (sheet.isNotEmpty() && f != null) {
        SearchReachSheet(
            sortHeight = searchSortHeight(f, state.tmdb),
            onDismiss = { onSheetChange("") },
            onBack = { if (genresOpen) onGenresOpenChange(false) else onSheetChange("") },
        ) { reach ->
            SearchSheet(
                f = f,
                config = state.config,
                tmdb = state.tmdb,
                tab = sheet,
                genresOpen = genresOpen,
                total = state.total,
                loading = state.loading,
                shown = state.rows.size,
                more = state.more,
                failed = state.error != null,
                base = if (!f.isNull("preset")) {
                    state.openedType to (f.optJSONObject("base")?.optString("sort")?.ifEmpty { null } ?: "popular")
                } else {
                    "movie" to state.gridSort()
                },
                onTab = { onSheetChange(it); onGenresOpenChange(false) },
                onGenres = onGenresOpenChange,
                onChange = @DontMemoize { onFiltersChange(it) },
                onReset = @DontMemoize { onResetGrid() },
                reach = reach,
            )
        }
    }
    if (typedSheet.isNotEmpty()) {
        val typedTmdb = detailsState != "off" && state.tmdb
        SearchReachSheet(
            sortHeight = searchTypedSortHeight(typedTmdb),
            onDismiss = { onTypedSheetChange("") },
            onBack = { if (typedGenres) onTypedGenresChange(false) else onTypedSheetChange("") },
        ) { reach ->
            SearchTypedSheet(
                f = typed,
                base = ranked,
                details = details,
                marks = marks,
                tmdb = typedTmdb,
                detailsState = detailsState,
                tab = typedSheet,
                genresOpen = typedGenres,
                onTab = { onTypedSheetChange(it); onTypedGenresChange(false) },
                onGenres = onTypedGenresChange,
                onChange = onTypedChange,
                reach = reach,
            )
        }
    }
}

/** Title hold-menu actions host (Watched, My List, Not interested) with Undo snackbars. */
@Composable
internal fun SearchHoldMenuHost(
    stremio: Stremio,
    viewerId: String?,
    held: JSONObject?,
    filters: JSONObject?,
    shelf: Pair<String, List<JSONObject>>?,
    watchedContext: Any,
    activeWatchedContext: () -> Any,
    scope: CoroutineScope,
    snackbar: SnackbarHostState,
    activeSnackbar: () -> SnackbarHostState,
    call: suspend (String, Array<out Any?>) -> JSONObject,
    callFor: suspend (String?, String, Array<out Any?>) -> JSONObject,
    editRow: (String, Boolean, (JSONObject) -> JSONObject?) -> () -> Unit,
    onDismiss: () -> Unit,
    onShelfChange: (Pair<String, List<JSONObject>>?) -> Unit,
    onOpen: (Title) -> Unit,
) {
    val o = held ?: return
    val t = Title.from(o)
    val target = remember(o) { VeraHold.take() }
    val notInterested = VeraHoldAction("Not interested", VeraUiIcons.EyeOff) {
        onDismiss()
        val who = viewerId
        scope.launch {
            try {
                val hiddenRes = callFor(who, "veraHide", arrayOf<Any?>(t.type, t.id, t.name, t.poster, true))
                if (stremio.viewer.value?.id != who) return@launch
                check(hiddenRes.optBoolean("hidden")) { "Couldn't hide the title" }
                val putBack = editRow(t.id, false) { null }
                val shelfBefore = shelf
                onShelfChange(shelf?.let { (name, list) -> name to list.filter { it.optString("id") != t.id } })
                if (snackbar.showSnackbar("${t.name} won't show again", "Undo", duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed &&
                    stremio.viewer.value?.id == who
                ) {
                    val undone = callFor(who, "veraHide", arrayOf<Any?>(t.type, t.id, t.name, t.poster, false))
                    if (stremio.viewer.value?.id != who) return@launch
                    check(!undone.optBoolean("hidden", true)) { "Couldn't undo. Try again in a moment." }
                    putBack()
                    if (shelfBefore != null && shelf?.first == shelfBefore.first) onShelfChange(shelfBefore)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                snackbar.showSnackbar(e.message ?: "Couldn't hide title")
            }
        }
    }
    val watched = if (!veraHoldShowsWatched(o.optString("veraOpenVideoId").ifEmpty { null })) null else VeraHoldAction(if (t.watched) "Mark as not watched" else "Mark as watched", VeraUiIcons.Check) {
        onDismiss()
        scope.launch {
            try {
                val r = call("veraSearchWatched", arrayOf(o, !t.watched, viewerId))
                if (stremio.viewer.value?.id != viewerId) return@launch
                if (activeWatchedContext() !== watchedContext) return@launch
                if (!r.optBoolean("direct")) onOpen(t)
                else {
                    val putBack = editRow(t.id, true) {
                        if (!t.watched && filters?.optBoolean("hideWatched", true) == true) null
                        else it.put("watched", !t.watched)
                    }
                    if (snackbar.showSnackbar(
                            if (t.watched) "Marked as not watched" else "Marked as watched",
                            "Undo",
                            duration = SnackbarDuration.Short,
                        ) == SnackbarResult.ActionPerformed && stremio.viewer.value?.id == viewerId
                    ) {
                        val undone = try {
                            call("veraSearchWatched", arrayOf(o, t.watched, viewerId, true)).optBoolean("direct")
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            false
                        }
                        if (undone) putBack()
                        else activeSnackbar().showSnackbar("Couldn't undo. Try again in a moment.")
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                snackbar.showSnackbar(e.message ?: "Couldn't change watched status")
            }
        }
    }
    val myList = VeraHoldAction(
        if (t.inLibrary) "Remove from My List" else "Add to My List",
        if (t.inLibrary) VeraUiIcons.Remove else VeraUiIcons.Add,
    ) {
        onDismiss()
        val who = viewerId
        scope.launch {
            try {
                val changed = callFor(who, "veraSearchList", arrayOf(o, !t.inLibrary))
                if (stremio.viewer.value?.id != who) return@launch
                check(changed.optBoolean("ok")) { "Couldn't change My List" }
                val putBack = editRow(t.id, false) { it.put("inLibrary", !t.inLibrary) }
                val res = snackbar.showSnackbar(
                    if (t.inLibrary) "Removed from My List" else "Added to My List",
                    "Undo",
                    duration = SnackbarDuration.Short,
                )
                if (res == SnackbarResult.ActionPerformed && stremio.viewer.value?.id == who) {
                    val undone = callFor(who, "veraSearchList", arrayOf(o, t.inLibrary))
                    if (stremio.viewer.value?.id != who) return@launch
                    check(undone.optBoolean("ok")) { "Couldn't undo. Try again in a moment." }
                    putBack()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                snackbar.showSnackbar(e.message ?: "Couldn't change My List")
            }
        }
    }
    // Add to category, as Library's: a row after My List, or the header's round button (VeraLook.libraryAddTo)
    val (addRow, addHeader) = VeraCategoryPick.holdAction(t, viewerId, onDismiss)
    VeraHoldMenu(
        target,
        t.name,
        veraHoldLine(t.type, t.year, if (t.watched) "Watched" else null, if (t.inLibrary) "In My List" else null),
        listOfNotNull(watched, myList, addRow, notInterested),
        onDismiss = onDismiss,
        headerAction = addHeader,
    )
}

/** A profile's recent searches on this phone. */
object VeraRecent {
    class Entry(val query: String, val poster: String?)

    /** How many it keeps per profile, newest first: Search Home lists them all, as the beta's chips did */
    const val KEEP = 10

    private fun prefs(context: Context) = context.getSharedPreferences("vera-search-recent", Context.MODE_PRIVATE)
    private fun key(viewer: String?) = "r." + viewer.orEmpty()

    fun list(context: Context, viewer: String?): List<Entry> {
        val a = runCatching { JSONArray(prefs(context).getString(key(viewer), "[]")) }.getOrNull() ?: return emptyList()
        return (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val q = o.optString("q").trim().takeIf { it.length >= 2 } ?: return@mapNotNull null
            Entry(q, if (o.isNull("poster")) null else o.optString("poster").takeIf { it.startsWith("https://") })
        }
    }

    fun add(context: Context, viewer: String?, query: String, opened: Title): List<Entry> {
        if (query.length < 2) return list(context, viewer)
        val shown = if (opened.name.equals(query, true)) opened.name else query
        val next = (listOf(Entry(shown, opened.poster)) + list(context, viewer).filter { !it.query.equals(query, true) }).take(KEEP)
        save(context, viewer, next)
        return next
    }

    fun restore(context: Context, viewer: String?, entries: List<Entry>): List<Entry> {
        save(context, viewer, entries)
        return entries
    }

    fun clear(context: Context, viewer: String?): List<Entry> {
        save(context, viewer, emptyList())
        return emptyList()
    }

    /** Clears all profiles' recent searches on sign-out or account switch. */
    fun clearAll(context: Context) {
        prefs(context).edit().clear().apply()
    }

    private fun save(context: Context, viewer: String?, entries: List<Entry>) {
        val a = JSONArray()
        entries.forEach { a.put(JSONObject().put("q", it.query).put("poster", it.poster ?: JSONObject.NULL)) }
        prefs(context).edit().putString(key(viewer), a.toString()).apply()
    }
}
