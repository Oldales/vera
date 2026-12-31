package com.notdxbi.dxbi.tv.phone.ui.stats

import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.search.VeraTypeTabs
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraScreenHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.statsHistoryDays

private const val STATS = "Stats"
private const val HISTORY = "History"
private val TABS = listOf(STATS, HISTORY)

/** What lies over the page: a row's sheet (its key), or a question */
private const val OVER_IMPORT = "?import"
private const val OVER_ALL = "?all"

/** Your stats: how much this profile watched, what, when and who with, and beside it History, every watch by day */
@Composable
internal fun StatsScreen(stremio: Stremio, model: StatsModel, goes: StatsGoes, onBack: () -> Unit) {
    var tab by rememberSaveable { mutableStateOf(STATS) }
    var over by rememberSaveable { mutableStateOf("") }
    val pages = rememberVeraTabPager(TABS, tab) { tab = it }
    val viewer by stremio.viewer.collectAsState()
    val kids = viewer?.kids == true
    val clock = rememberStatsClock()
    val stats = rememberLazyListState()
    val history = rememberLazyListState()
    // (also from a title opened here, or the app back to the front: another device may have added to it)
    LifecycleResumeEffect(model) {
        model.visit()
        onPauseOrDispose { model.leave() }
    }
    val held = model.held
    val days = remember(model.history, held) { model.history?.let { statsHistoryDays(it, held.lines, held.titles) }.orEmpty() }
    Column(Modifier.fillMaxSize().then(VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing)) {
        VeraScreenHeader("Your stats", leading = { StatsBack(onBack) }) {
            if (tab == HISTORY) HistoryMore(onHidden = goes.hidden, onDeleteAll = if (kids) null else ({ over = OVER_ALL }))
        }
        BoxWithConstraints(Modifier.weight(1f)) {
            CompositionLocalProvider(LocalStatsSide provides statsSide(maxWidth), LocalStatsPeople provides { stremio.veraPersonInfo(null, it) }) {
                Column(Modifier.fillMaxSize()) {
                    // (over what's under them on a wide screen too)
                    val inset = Modifier.padding(horizontal = LocalStatsSide.current - VeraSpace.gutter + VeraSpace.tabsInset)
                    VeraTypeTabs(TABS.map { it to it }, tab, { tab = it }, inset, pagerProgress = pages.progress)
                    VeraTabPager(pages, Modifier.weight(1f), enabled = over.isEmpty()) { page, _ ->
                        if (page == STATS) StatsTab(model, stats, clock, kids, goes)
                        else HistoryTab(model, days, history, clock, kids, goes, onRow = { over = it.key }, onRemoveImport = { over = OVER_IMPORT })
                    }
                }
            }
        }
    }
    when (over) {
        "" -> {}
        OVER_IMPORT -> RemoveImportDialog(model) { over = "" }
        OVER_ALL -> {
            // (what waits for its Undo goes first: nothing comes back after it)
            LaunchedEffect(model) { model.sendHeld() }
            DeleteAllHistory(model) { over = "" }
        }
        else -> {
            val row = days.firstNotNullOfOrNull { day -> day.rows.firstOrNull { it.key == over } }
            if (row != null) HistoryRowSheet(model, row, clock, goes) { over = "" }
            // (gone meanwhile, on another device: its sheet too. Before the first answer it only waits)
            else if (model.history != null) LaunchedEffect(over) { over = "" }
        }
    }
}
