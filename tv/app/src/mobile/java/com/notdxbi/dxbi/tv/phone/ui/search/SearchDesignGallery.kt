package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.LocalBarSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraFilterRow
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldActionRow
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldMenuCard
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSnackbarHost
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSwitch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTriBox
import com.notdxbi.dxbi.tv.phone.ui.shared.veraColumns
import com.notdxbi.dxbi.tv.phone.ui.shared.veraNoticeRoom
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/**
 * Search grid design gallery & Theme Matrix Lab (dev builds only: typing `:design` in Search's box).
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun VeraSearchDesign() {
    val states = listOf("Open", "Settled", "Tabs back", "Folded", "Folded + tabs", "Filter", "Genres", "Sort", "Animate", "Components")
    var state by remember { mutableStateOf("Open") }
    var step by remember { mutableIntStateOf(0) }
    var type by remember { mutableStateOf("movie") }
    val originalTheme = remember { VeraLook.theme.value }
    DisposableEffect(Unit) { onDispose { VeraLook.theme.value = originalTheme } }
    val activeTheme by VeraLook.theme
    var f by remember {
        mutableStateOf(
            JSONObject().put("type", "movie").put("sort", "popular").put("reverse", false)
                .put("genres", JSONObject().put("18", 1).put("27", -1)).put("decades", JSONArray(listOf(1990, 2000, 2010)))
                .put("languages", JSONArray()).put("rating", 7).put("length", "any").put("hideWatched", true).put("unreleased", false)
                .put("preset", "Feel-good").put("base", JSONObject())
        )
    }
    val genres = listOf(
        28 to "Action", 12 to "Adventure", 16 to "Animation", 35 to "Comedy", 80 to "Crime", 99 to "Documentary", 18 to "Drama",
        10751 to "Family", 14 to "Fantasy", 36 to "History", 27 to "Horror", 10402 to "Music", 9648 to "Mystery", 10749 to "Romance",
        878 to "Science Fiction", 53 to "Thriller", 10752 to "War", 37 to "Western",
    )
    val config = remember {
        JSONObject()
            .put("genres", JSONArray(genres.map { (id, name) -> JSONObject().put("id", id.toString()).put("name", name) }))
            .put("catalogs", JSONArray())
    }
    LaunchedEffect(state) {
        if (state == "Animate") while (true) {
            delay(1600)
            step = (step + 1) % 5
        }
    }
    val shown = if (state == "Animate") listOf("Open", "Settled", "Folded", "Folded + tabs", "Tabs back")[step] else state
    val folded = shown == "Folded" || shown == "Folded + tabs"
    val settled = shown != "Open" && shown != "Filter" && shown != "Genres" && shown != "Sort" && shown != "Components"
    val tabsBack = shown == "Tabs back" || shown == "Folded + tabs"
    val ids = listOf(
        "tt15239678", "tt1160419", "tt6751668", "tt0816692", "tt1375666", "tt0468569", "tt0133093", "tt0110912", "tt0111161",
        "tt0068646", "tt0114369", "tt0102926", "tt0109830", "tt0120737", "tt0167260", "tt0317248", "tt0245429", "tt0118799",
    )
    val ctx = VeraGridContext("Feel-good", "Comedy and family films, nothing scary", Color(0xFFE7BF67))
    val box: @Composable (Modifier) -> Unit = { m ->
        Row(m.padding(horizontal = VeraSpace.md), verticalAlignment = Alignment.CenterVertically) {
            Icon(VeraUiIcons.Search, contentDescription = null, tint = Dx.Muted)
            Spacer(Modifier.width(VeraSpace.md))
            Text("Films, series, people", color = Dx.Faint, style = MaterialTheme.typography.bodyLarge, maxLines = 1, softWrap = false)
        }
    }
    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
            horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
        ) {
            states.forEach { s -> SearchChoice(s, s == state) { state = s; step = 0 } }
        }
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = VeraSpace.md, vertical = VeraSpace.xs),
            horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            VeraLook.THEMES.forEach { t ->
                val on = t.id == activeTheme.id
                Row(
                    Modifier
                        .heightIn(min = 30.dp)
                        .clip(VeraRadius.Pill)
                        .background(if (on) VeraTokens.LightSurface else VeraTokens.ChipBg)
                        .border(1.dp, if (on) VeraTokens.LightSurface else VeraTokens.BorderSubtle, VeraRadius.Pill)
                        .clickable { VeraLook.theme.value = t }
                        .padding(horizontal = VeraSpace.md, vertical = VeraSpace.xs),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                ) {
                    Box(
                        Modifier
                            .size(10.dp)
                            .clip(CircleShape)
                            .background(t.accent ?: t.backgroundTo ?: t.background)
                            .border(1.dp, if (on) VeraTokens.TextOnLightMuted else VeraTokens.BorderSubtle, CircleShape),
                    )
                    Text(
                        t.name,
                        color = if (on) VeraTokens.OnLight else Dx.Text,
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = if (on) FontWeight.Bold else FontWeight.Medium,
                        maxLines = 1,
                    )
                }
            }
        }
        if (shown == "Components") {
            DesignComponentsPreview()
        } else {
            Box(Modifier.fillMaxSize().clipToBounds()) {
                val open = if (folded) SEARCH_TOP_OPEN else searchTopHeight(false, settled, tabsBack)
                val top by animateDpAsState(open + 4.dp, tween(VeraMotion.Dur.Move, easing = searchMove), label = "design top")
                val gridState = rememberLazyGridState()
                val px = with(LocalDensity.current) { 420.dp.toPx() }
                LaunchedEffect(folded) {
                    if (folded) gridState.animateScrollBy(px, tween(VeraMotion.Dur.Move, easing = searchMove))
                    else gridState.animateScrollToItem(0)
                }
                LazyVerticalGrid(
                    columns = GridCells.Fixed(veraColumns()),
                    contentPadding = PaddingValues(VeraSpace.lg, top, VeraSpace.lg, VeraSpace.xxl + LocalBarSpace.current),
                    horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                    verticalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                    state = gridState,
                ) {
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        SearchCountLine("About 9,305 titles", searchSorts[f.optString("sort", "popular")] ?: "Popular", f.optBoolean("reverse")) {
                            state = "Sort"
                        }
                    }
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        SearchChips(listOf("Drama" to {}, "Not Horror" to {}, "1990s–2010s" to {}, "7+" to {})) {}
                    }
                    items(ids) { id ->
                        AsyncImage(
                            model = "https://images.metahub.space/poster/small/$id/img",
                            contentDescription = null,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxWidth().aspectRatio(2f / 3f).clip(RoundedCornerShape(VeraRadius.Poster)).background(Dx.Raised),
                        )
                    }
                }
                SearchTop(
                    box, true, ctx, canLeave = true, folded = folded, settled = settled, shown = tabsBack,
                    type = type, count = searchChoiceCount(f),
                    onType = { type = it }, onFilter = { state = "Filter" }, onLeave = {}, onBox = { state = "Open" },
                    onSwitchContext = {},
                )
            }
        }
    }
    if (shown == "Filter" || shown == "Genres" || shown == "Sort") {
        SearchReachSheet(
            sortHeight = searchSortHeight(f, true),
            onDismiss = { state = "Open" },
            onBack = { state = if (shown == "Genres") "Filter" else "Open" },
        ) { reach ->
            SearchSheet(
                f.put("type", type), config, true, if (shown == "Sort") "sort" else "filter", shown == "Genres",
                9305, false, 18, true, false,
                base = "movie" to "popular",
                onTab = { state = if (it == "sort") "Sort" else "Filter" },
                onGenres = { state = if (it) "Genres" else "Filter" },
                onChange = { f = it },
                onReset = { f = searchClearChoices(f) },
                reach = reach,
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DesignComponentsPreview() {
    val compSnack = remember { SnackbarHostState() }
    val compScope = rememberCoroutineScope()
    var compDialog by remember { mutableStateOf(false) }
    var swOn by remember { mutableStateOf(true) }
    var swOff by remember { mutableStateOf(false) }
    var triState by remember { mutableIntStateOf(1) }
    var rowState by remember { mutableIntStateOf(0) }
    Box(Modifier.fillMaxSize()) {
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm)
                .padding(bottom = VeraSpace.xxl + LocalBarSpace.current),
            verticalArrangement = Arrangement.spacedBy(VeraSpace.xl),
        ) {
            Text("Corner scale (VeraRadius)", color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm), verticalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                listOf(
                    "Micro 4" to VeraRadius.Micro,
                    "Small 6" to VeraRadius.Small,
                    "Poster 8" to VeraRadius.Poster,
                    "Control 10" to VeraRadius.Control,
                    "Sheet 16" to VeraRadius.Sheet,
                    "Hero 18" to VeraRadius.Hero,
                ).forEach { (label, radius) ->
                    val isPoster = radius == VeraRadius.Poster
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(VeraSpace.xs)) {
                        Box(
                            Modifier
                                .width(if (isPoster) 60.dp else 74.dp)
                                .then(if (isPoster) Modifier.aspectRatio(2f / 3f) else Modifier.height(54.dp))
                                .clip(RoundedCornerShape(radius))
                                .background(Dx.Raised)
                                .border(1.dp, VeraTokens.BorderSubtle, RoundedCornerShape(radius)),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text("${radius.value.toInt()} dp", color = Dx.Text, style = MaterialTheme.typography.labelSmall)
                        }
                        Text(label, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }

            Text("Tokens (Dx + VeraTokens)", color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm), verticalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                listOf(
                    "Bg" to Dx.Background,
                    "Surface" to Dx.Surface,
                    "Raised" to Dx.Raised,
                    "Accent" to Dx.Accent,
                    "OnAcc" to VeraTokens.OnAccent,
                    "Light" to VeraTokens.LightSurface,
                    "Txt2" to VeraTokens.TextSecondary,
                    "Txt3" to VeraTokens.TextTertiary,
                    "Destr" to VeraTokens.Destructive,
                    "Warn" to VeraTokens.WarningBadge,
                    "Glass" to VeraTokens.GlassButton,
                ).forEach { (name, col) ->
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(VeraSpace.xs)) {
                        Box(
                            Modifier
                                .size(36.dp)
                                .clip(RoundedCornerShape(VeraRadius.Small))
                                .background(col)
                                .border(1.dp, VeraTokens.BorderSubtle, RoundedCornerShape(VeraRadius.Small)),
                        )
                        Text(name, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }

            Text("Controls (VeraSwitch, VeraTriBox, VeraSheetHandle)", color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(VeraRadius.Sheet))
                    .background(Dx.Surface)
                    .border(1.dp, VeraTokens.Hairline, RoundedCornerShape(VeraRadius.Sheet))
                    .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
                verticalArrangement = Arrangement.spacedBy(VeraSpace.md),
            ) {
                VeraSheetHandle()
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(VeraSpace.xl),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                        VeraSwitch(checked = swOn, onCheckedChange = { swOn = it })
                        Text("On", color = Dx.Text, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                        VeraSwitch(checked = swOff, onCheckedChange = { swOff = it })
                        Text("Off", color = Dx.Text, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                        VeraSwitch(checked = true, onCheckedChange = {}, enabled = false)
                        Text("Disabled", color = Dx.Muted, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal)
                    }
                }
                Row(
                    Modifier
                        .clip(RoundedCornerShape(VeraRadius.Poster))
                        .clickable { triState = when (triState) { 0 -> 1; 1 -> -1; else -> 0 } }
                        .padding(vertical = VeraSpace.xs),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
                ) {
                    VeraTriBox(triState)
                    Text("TriBox state: $triState (tap to cycle)", color = VeraTokens.TextSecondary, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal)
                }
                VeraFilterRow(
                    label = "Interactive filter row",
                    state = rowState,
                    trailing = when (rowState) { 1 -> "Only · 12"; -1 -> "Hidden"; else -> "12" },
                ) {
                    rowState = when (rowState) { 0 -> 1; 1 -> -1; else -> 0 }
                }
            }

            Text("Hold Menu (VeraHoldMenuCard)", color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            VeraHoldMenuCard(Modifier.fillMaxWidth()) {
                VeraHoldHeader("Sample Title", "2024 · Drama, Sci-Fi") {
                    Box(
                        Modifier
                            .size(44.dp, 66.dp)
                            .clip(RoundedCornerShape(VeraRadius.Poster))
                            .background(Dx.Raised),
                    )
                }
                VeraHoldActionRow(VeraUiIcons.Check, "Mark as watched", {
                    compScope.launch { compSnack.showSnackbar("Marked as watched", "Undo", duration = SnackbarDuration.Short) }
                })
                VeraHoldActionRow(VeraUiIcons.EyeOff, "Not interested", {
                    compScope.launch { compSnack.showSnackbar("Hidden from recommendations", "Undo", duration = SnackbarDuration.Short) }
                })
            }

            Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
                Box(
                    Modifier
                        .weight(1f)
                        .heightIn(min = 42.dp)
                        .clip(RoundedCornerShape(VeraRadius.Control))
                        .background(VeraTokens.LightSurface)
                        .clickable { compScope.launch { compSnack.showSnackbar("VeraSnackbarHost preview", "Undo", duration = SnackbarDuration.Short) } }
                        .padding(vertical = VeraSpace.sm),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("Show Snackbar", color = VeraTokens.OnLight, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                }
                Box(
                    Modifier
                        .weight(1f)
                        .heightIn(min = 42.dp)
                        .clip(RoundedCornerShape(VeraRadius.Control))
                        .background(Dx.Raised)
                        .border(1.dp, VeraTokens.BorderSubtle, RoundedCornerShape(VeraRadius.Control))
                        .clickable { compDialog = true }
                        .padding(vertical = VeraSpace.sm),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("Show Dialog", color = Dx.Text, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                }
            }
        }
        VeraSnackbarHost(
            compSnack,
            Modifier.align(Alignment.BottomCenter).veraNoticeRoom(LocalBarSpace.current),
        )
    }
    if (compDialog) {
        VeraDialog(
            title = "VeraDialog preview",
            onDismiss = { compDialog = false },
            confirmLabel = "Confirm",
            onConfirm = { compDialog = false },
        ) {
            Text(
                "Styled with Dx.Surface, VeraRadius.Sheet, and VeraTokens.TextSecondary.",
                color = VeraTokens.TextSecondary,
            )
        }
    }
}
