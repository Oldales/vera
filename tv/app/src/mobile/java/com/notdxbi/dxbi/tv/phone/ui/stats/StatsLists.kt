package com.notdxbi.dxbi.tv.phone.ui.stats

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraScreenHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterColumns
import com.notdxbi.dxbi.tv.phone.ui.statsTypeName
import kotlinx.coroutines.launch

/** The lists behind "See all" and "See them" */
internal enum class StatsList { TOP, LIKED, BEFORE }

/** One of the pages opened from Your stats: Back, its name, and the rest */
@Composable
private fun StatsListPage(name: String, onBack: () -> Unit, content: @Composable () -> Unit) =
    Column(Modifier.fillMaxSize().then(VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing)) {
        VeraScreenHeader(name, leading = { StatsBack(onBack) })
        content()
    }

@Composable
private fun StatsGrid(content: LazyGridScope.() -> Unit) = LazyVerticalGrid(
    GridCells.Fixed(veraPosterColumns(LocalConfiguration.current.screenWidthDp)), Modifier.fillMaxSize(),
    contentPadding = PaddingValues(start = VeraSpace.gutter, end = VeraSpace.gutter, top = VeraSpace.md, bottom = VeraSpace.xxxl),
    horizontalArrangement = Arrangement.spacedBy(VeraSpace.md), verticalArrangement = Arrangement.spacedBy(VeraSpace.lg), content = content,
)

private fun LazyGridScope.posters(titles: List<Pair<StatsTitle, String?>>, onOpen: (Title) -> Unit) = items(titles, { it.first.id }) { (title, line) ->
    Column {
        StatsPoster(title, Modifier.fillMaxWidth(), 10.dp, onOpen)
        if (line != null) Text(line, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 6.dp))
    }
}

/** Every top title, everything you liked, or what Vera took over from the Stremio library */
@Composable
internal fun StatsListScreen(model: StatsModel, list: StatsList, onBack: () -> Unit, onOpen: (Title) -> Unit) {
    LaunchedEffect(model) { model.wanted() }
    val page = model.page
    val of = page?.year?.let { " in $it" }.orEmpty()
    val name = when (list) {
        StatsList.TOP -> "Top titles$of"
        StatsList.LIKED -> "You liked$of"
        StatsList.BEFORE -> "Before Vera"
    }
    val titles = when (list) {
        StatsList.TOP -> page?.top?.map { it.title to StatsWords.time(it.seconds, it.estimated) }
        StatsList.LIKED -> page?.liked?.map { it to null }
        StatsList.BEFORE -> model.history?.imported?.map { it.title to StatsWords.time(it.seconds, true) }
    }
    StatsListPage(name, onBack) { StatsGrid { posters(titles.orEmpty(), onOpen) } }
}

/** A bar of Films by decade: its best films you haven't seen, and the ones you have */
@Composable
internal fun StatsDecadeScreen(model: StatsModel, decade: Int, onBack: () -> Unit, onOpen: (Title) -> Unit) {
    var tries by remember { mutableIntStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(model, tries) {
        failed = false
        failed = !model.askDecade(decade)
    }
    val films = model.decade(decade)
    StatsListPage("Best films of the ${decade}s", onBack) {
        when {
            films == null && failed -> StatsEmpty("These films didn't load", "Check your connection and try again.", action = "Try again") { tries++ }
            films == null -> StatsStillGrid()
            films.items.isEmpty() && films.seen.isEmpty() -> StatsEmpty("Nothing here yet", "Vera has no films of the ${decade}s to show.")
            else -> StatsGrid {
                if (films.items.isNotEmpty()) {
                    whole("new") {
                        Column(Modifier.padding(top = 2.dp)) {
                            StatsListHeading("Not seen yet")
                            StatsSub("Best rated first")
                        }
                    }
                    posters(films.items.map { it to null }, onOpen)
                }
                if (films.seen.isNotEmpty()) whole("seen") {
                    Column(Modifier.padding(top = if (films.items.isEmpty()) 2.dp else VeraSpace.lg)) {
                        StatsListHeading("You've seen ${films.seen.size}")
                        Box(Modifier.statsEdges(VeraSpace.gutter)) { StatsPosters(films.seen, onOpen) }
                    }
                }
            }
        }
    }
}

private fun LazyGridScope.whole(key: String, content: @Composable () -> Unit) = item(key, { GridItemSpan(maxLineSpan) }) { content() }

@Composable
private fun StatsListHeading(name: String) = Text(name, color = Dx.Text, style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })

@Composable
private fun StatsStillGrid() = LazyVerticalGrid(
    GridCells.Fixed(veraPosterColumns(LocalConfiguration.current.screenWidthDp)), Modifier.fillMaxSize(), userScrollEnabled = false,
    contentPadding = PaddingValues(start = VeraSpace.gutter, end = VeraSpace.gutter, top = 72.dp),
    horizontalArrangement = Arrangement.spacedBy(VeraSpace.md), verticalArrangement = Arrangement.spacedBy(VeraSpace.lg),
) { items(9) { StatsStillPoster() } }

/** ⋮ › Hidden from stats: the way back for a title */
@Composable
internal fun StatsHiddenScreen(model: StatsModel, onBack: () -> Unit) {
    LaunchedEffect(model) { model.wanted() }
    val history = model.history
    StatsListPage("Hidden from stats", onBack) {
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = VeraSpace.xxxl)) {
            if (history == null) return@LazyColumn
            if (history.hidden.isEmpty()) {
                item { StatsEmpty("Nothing hidden", "Tap a title in History and choose Hide from stats to leave it out.") }
                return@LazyColumn
            }
            item { StatsSub("These don't count in your stats or show in History, even when you watch them again.", Modifier.statsSides().padding(top = 1.dp, bottom = VeraSpace.lg)) }
            items(history.hidden, { it.id }) { title -> StatsHiddenRow(model, title, Modifier.animateItem()) }
        }
    }
}

@Composable
private fun StatsHiddenRow(model: StatsModel, title: StatsTitle, modifier: Modifier) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    Box(modifier.statsSides()) {
        StatsRowFrame(null) {
            StatsThumb(title)
            StatsRowWords(StatsWords.name(title), statsTypeName(title.type))
            StatsAction("Show again", enabled = !busy) {
                busy = true
                scope.launch {
                    model.showAgain(title)
                    busy = false
                }
            }
        }
    }
}
