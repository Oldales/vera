package com.notdxbi.dxbi.tv.tvui.stats

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.StatsClock
import com.notdxbi.dxbi.tv.phone.ui.StatsDate
import com.notdxbi.dxbi.tv.phone.ui.StatsHistoryDay
import com.notdxbi.dxbi.tv.phone.ui.StatsRow
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.stats.StatsModel
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvBox
import com.notdxbi.dxbi.tv.tvui.focus.TvColumn
import com.notdxbi.dxbi.tv.tvui.focus.TvLand
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvRowOf
import com.notdxbi.dxbi.tv.tvui.focus.TvTarget
import com.notdxbi.dxbi.tv.tvui.parts.Blank
import com.notdxbi.dxbi.tv.tvui.parts.TvHeading
import com.notdxbi.dxbi.tv.tvui.parts.TvHeld
import com.notdxbi.dxbi.tv.tvui.parts.TvIcon
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvPicture
import com.notdxbi.dxbi.tv.tvui.parts.TvRail
import com.notdxbi.dxbi.tv.tvui.parts.tvColour
import com.notdxbi.dxbi.tv.tvui.parts.tvFill
import com.notdxbi.dxbi.tv.tvui.parts.tvRing
import com.notdxbi.dxbi.tv.tvui.parts.tvWide
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged

/** History's two lists, and the names of what's on them */
internal class TvHistoryLists(days: List<StatsHistoryDay>, today: String, more: Boolean) {
    val rows = TvRowOf("hist", tvHistoryRows(days)) { it.row.key }
    val months = TvRowOf("hm", tvHistoryMonths(days, today, more)) { it.key }
    val rowNames = rows.names.map { it.id }
    val monthNames = months.names.map { it.id }
    val rowDays = rows.items.map { it.row.day }
}

/**
 * Every watch by day, and at its left the months. On a month the list shows it; in the list the month follows. [goes]: a
 * day that was opened from the chart, or its top; [gone] once it's there. [header]: over both.
 */
@Composable
internal fun TvHistory(route: TvRoute, model: StatsModel, lists: TvHistoryLists, clock: StatsClock, online: Boolean, goes: TvHistoryGoes?, gone: () -> Unit, header: @Composable () -> Unit) {
    val host = LocalTvShell.current.host
    val rail = rememberLazyListState()
    val list = rememberLazyListState()
    val calm by rememberUpdatedState(VeraCalm.current())
    val now by rememberUpdatedState(lists)
    var month by rememberSaveable { mutableStateOf("") }
    val shown = month.takeIf { key -> lists.months.items.any { it.key == key } } ?: lists.months.items.firstOrNull()?.key

    LaunchedEffect(goes, lists.rows.items.isEmpty()) {
        if (goes == null || lists.rows.items.isEmpty()) return@LaunchedEffect
        if (goes.to.isNotEmpty()) model.reach(goes.to)
        // (what came is drawn, and the ring knows its names)
        withFrameNanos { }
        withFrameNanos { }
        val at = tvHistoryAt(now.rowDays, goes.to)
        if (at != null) {
            list.scrollToItem(at)
            month = monthOf(now.rowDays[at])
            if (goes.focus) host.focus(now.rowNames[at]) else host.keep(now.rowNames[at])
        }
        gone()
    }
    LaunchedEffect(host, route) {
        snapshotFlow { host.ringOn(route) }.distinctUntilChanged().collectLatest { ring ->
            val from = now
            from.monthNames.indexOf(ring).takeIf { it >= 0 }?.let { i ->
                val key = from.months.items[i].key
                month = key
                val at = tvHistoryAt(from.rowDays, key) ?: return@let
                host.keep(from.rowNames[at])
                list.show(at, calm)
            }
            from.rowNames.indexOf(ring).takeIf { it >= 0 }?.let { month = monthOf(from.rowDays[it]) }
        }
    }
    // (the month the list is in is where Left goes, and it stays on the screen)
    LaunchedEffect(shown, lists.months) {
        val at = lists.months.items.indexOfFirst { it.key == shown }
        if (at < 0) return@LaunchedEffect
        withFrameNanos { }
        host.keep(lists.monthNames[at])
        val info = rail.layoutInfo
        val there = info.visibleItemsInfo.any { it.index == at && it.offset >= 0 && it.offset + it.size <= info.viewportEndOffset - info.afterContentPadding }
        if (!there && lists.monthNames.none { it == host.ringOn(route) }) rail.show((at - 4).coerceAtLeast(0), calm)
    }
    // (near its end, on either side, the rest comes)
    LaunchedEffect(host, route, model.history) {
        snapshotFlow { host.ringOn(route) }.collect { ring ->
            if (now.rowNames.indexOf(ring) >= now.rowNames.size - NEAR_ROWS || now.monthNames.indexOf(ring).let { it >= 0 && it >= now.monthNames.size - NEAR_MONTHS }) model.more()
        }
    }

    Column(Modifier.fillMaxSize().padding(top = 134.px)) {
        header()
        if (lists.rows.items.isEmpty()) return@Column TvHistoryMessage(model, online)
        Row(Modifier.fillMaxSize().padding(start = 72.px, top = 8.px), Arrangement.spacedBy(56.px)) {
            TvColumn("months", Modifier.width(352.px).fillMaxHeight(), TvLand.Within(20.px, 60.px), PaddingValues(start = 4.px, end = 4.px, top = 8.px, bottom = 120.px), rail) {
                lines(lists.months, pane = "hrail", right = "hist", up = "stabs") { item, name ->
                    TvRail(name, item.name, { host.enter("hist") }, value = item.seconds?.let(StatsWords::rounded), selected = item.key == shown)
                }
            }
            TvColumn("list", Modifier.width(1376.px).fillMaxHeight(), TvLand.Within(6.px, 60.px), PaddingValues(top = 4.px, bottom = 700.px), list) {
                lines(lists.rows, pane = "hist", left = "hm", up = "stabs") { item, name -> HistoryRow(item, name, model, clock) }
            }
        }
    }
}

/** The list goes to [at], its top at the top */
private suspend fun LazyListState.show(at: Int, calm: Boolean) = if (calm) scrollToItem(at) else animateScrollToItem(at)

@Composable
private fun HistoryRow(item: TvHistoryRow, name: String, model: StatsModel, clock: StatsClock) = Column {
    val shell = LocalTvShell.current
    val row = item.row
    val card = row.title.card()
    val picture = tvWide(card)
    item.day?.let { TvHeading(StatsWords.heading(it.day, clock.today), StatsWords.time(it.seconds), Modifier.padding(start = 12.px, top = 18.px, bottom = 12.px), size = 28) }
    val opinion = row.opinion
    val line = tvHistoryLine(row)
    val said = listOfNotNull(StatsWords.name(row.title), line, StatsWords.time(row.seconds), opinion?.let { if (it == "like") "You liked it" else "You didn't like it" })
    TvTarget(
        name, { shell.openTitle(card) },
        hold = { shell.host.open(TvStatsMenu(TvHeld(card, name, 178.px, 100.px, 10.px, picture, logo = false), shell.host.place(name)?.picture(), model, row.title, day(row, clock), row)) },
        label = said.joinToString(", "), align = Alignment.CenterStart,
    ) { touch ->
        val back = tvColour(if (touch.on.value) TvColour.Raised else TvColour.Raised.copy(alpha = 0f))
        Row(
            Modifier.width(1320.px).tvFill(back, 14.px).tvRing(touch.on, corner = 14.px, gap = (-2).dp).padding(start = 12.px, end = 28.px, top = 12.px, bottom = 12.px),
            Arrangement.spacedBy(26.px), Alignment.CenterVertically,
        ) {
            Box(Modifier.size(178.px, 100.px).clip(RoundedCornerShape(10.px)).background(Blank)) { TvPicture(picture) }
            Column(Modifier.weight(1f)) {
                TvText(StatsWords.name(row.title), TvType.ui(24, FontWeight.SemiBold), maxLines = 1)
                TvText(line, TvType.ui(21), TvColour.Text2, maxLines = 1)
            }
            if (opinion != null) TvIcon(TvIcons.Like, 30.px, { TvColour.Text2 }, Modifier.graphicsLayer { rotationZ = if (opinion == "like") 0f else 180f })
            TvText(StatsWords.time(row.seconds), TvType.ui(21), TvColour.Text2, Modifier.width(110.px), align = TextAlign.End, maxLines = 1)
        }
    }
}

private fun day(row: StatsRow, clock: StatsClock) = StatsWords.shortDate(row.day, StatsDate.of(clock.today)?.year)

/** Where a row's picture is, of where the row is */
private fun TvBox.picture() = TvBox(left + 12, top + 12, left + 190, top + 112)

private const val NEAR_ROWS = 40
private const val NEAR_MONTHS = 4
