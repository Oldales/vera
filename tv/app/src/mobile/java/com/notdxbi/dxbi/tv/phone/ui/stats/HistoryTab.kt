package com.notdxbi.dxbi.tv.phone.ui.stats

import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.StatsClock
import com.notdxbi.dxbi.tv.phone.ui.StatsHistoryDay
import com.notdxbi.dxbi.tv.phone.ui.StatsRow
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/** What was watched, day by day. [days] is the model's history without what's on its way out (statsHistoryDays) */
@Composable
internal fun HistoryTab(
    model: StatsModel,
    days: List<StatsHistoryDay>,
    list: LazyListState,
    clock: StatsClock,
    kids: Boolean,
    goes: StatsGoes,
    onRow: (StatsRow) -> Unit,
    onRemoveImport: () -> Unit,
) {
    val history = model.history
    if (history == null || (history.rows.isEmpty() && history.flags.loading)) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            if (history == null && model.historyFailed) HistoryFailed(model::retry) else StatsStill(history = true)
        }
        return
    }
    // (a screen's worth before the end; also when what was deleted here left too little to scroll)
    LaunchedEffect(list, history) {
        // (nothing is drawn yet at first: no end either)
        snapshotFlow { list.layoutInfo.run { totalItemsCount > 0 && (visibleItemsInfo.lastOrNull()?.index ?: 0) >= totalItemsCount - NEAR_END } }
            .collect { near -> if (near) model.more() }
    }
    LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(bottom = VeraSpace.xxxl)) {
        item("notes") { StatsNotes(history.flags, kids, model::turnOn) }
        if (history.imported.isNotEmpty()) item("before") {
            StatsCard("Before Vera", StatsWords.beforeVera(history)) {
                StatsAction("See them") { goes.list(StatsList.BEFORE) }
                // (for good, on every device: not for a child, as Delete all history isn't)
                if (!kids) StatsAction("Remove", quiet = true, onClick = onRemoveImport)
            }
        }
        if (days.isEmpty() && history.next.isEmpty()) item("empty") {
            if (history.imported.isEmpty() && !statsOnline(LocalContext.current)) HistoryFailed(model::retry)
            else StatsEmpty("Nothing here yet", "Watch something for at least 5 minutes and it shows up here.")
        }
        for (day in days) {
            item(day.day, "day") { HistoryDay(day, clock, historyMove()) }
            items(day.rows, { it.key }, { "row" }) { row -> HistoryRow(row, historyMove()) { onRow(row) } }
        }
    }
}

private const val NEAR_END = 12

/** A deleted row fades and what's under it closes up; with Remove animations on it's just gone */
@Composable
private fun LazyItemScope.historyMove(): Modifier =
    if (VeraCalm.current()) Modifier
    else Modifier.animateItem(
        fadeInSpec = tween(VeraMotion.Dur.Ui), placementSpec = tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut), fadeOutSpec = tween(VeraMotion.Dur.Exit),
    )

@Composable
private fun HistoryFailed(onRetry: () -> Unit) =
    StatsEmpty("Your history didn't load", "Check your connection.\nNothing you watched is lost.", action = "Try again", onAction = onRetry)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun HistoryDay(day: StatsHistoryDay, clock: StatsClock, modifier: Modifier) = FlowRow(
    modifier.statsSides().padding(top = VeraSpace.xxl, bottom = VeraSpace.xs).fillMaxWidth().semantics(mergeDescendants = true) { heading() },
    horizontalArrangement = Arrangement.SpaceBetween,
) {
    Text(StatsWords.heading(day.day, clock.today), color = VeraTokens.TextSecondary, style = StatsType.small)
    Text(StatsWords.time(day.seconds), color = Dx.Faint, style = StatsType.sub)
}

@Composable
private fun HistoryRow(row: StatsRow, modifier: Modifier, onClick: () -> Unit) {
    val words = remember(row) { StatsWords.row(row) }
    StatsRowFrame(onClick, modifier.statsSides(), label = "Rate, hide or delete") {
        StatsThumb(row.title)
        StatsRowWords(row.title.name, words)
        if (row.opinion != null) StatsThumbIcon(up = row.opinion == "like", said = if (row.opinion == "like") "You liked it" else "You didn't like it")
    }
}

/** A thumb up, or the same one upside down */
@Composable
internal fun StatsThumbIcon(up: Boolean, said: String? = null, tint: androidx.compose.ui.graphics.Color = VeraTokens.TextSecondary) =
    Icon(VeraUiIcons.ThumbUp, contentDescription = said, tint = tint, modifier = Modifier.size(VeraSize.iconSmall).graphicsLayer { rotationZ = if (up) 0f else 180f })
