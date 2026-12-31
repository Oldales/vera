package com.notdxbi.dxbi.tv.tvui.stats

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.notdxbi.dxbi.tv.phone.ui.StatsClock
import com.notdxbi.dxbi.tv.phone.ui.StatsFlags
import com.notdxbi.dxbi.tv.phone.ui.StatsPage
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.stats.StatsModel
import com.notdxbi.dxbi.tv.phone.ui.stats.rememberStatsClock
import com.notdxbi.dxbi.tv.phone.ui.stats.rememberStatsOnline
import com.notdxbi.dxbi.tv.phone.ui.statsHistoryDays
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvBack
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvColumn
import com.notdxbi.dxbi.tv.tvui.focus.TvColumnScope
import com.notdxbi.dxbi.tv.tvui.focus.TvGroup
import com.notdxbi.dxbi.tv.tvui.focus.TvItem
import com.notdxbi.dxbi.tv.tvui.focus.TvLand
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvStep
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvComing
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvMessage
import com.notdxbi.dxbi.tv.tvui.px

/** Where History goes next: to a day or a month of it, "" for its top. [focus]: the ring goes there too */
internal class TvHistoryGoes(val to: String, val focus: Boolean)

/**
 * Your stats: how much this viewer watched, what, when and who with, and History, every watch by day. The numbers, the
 * words and what waits for its Undo are the phone's (StatsModel); where the ring goes is TvStatsRules.kt.
 */
@Composable
internal fun TvStatsPage(route: TvRoute) {
    val shell = LocalTvShell.current
    val host = shell.host
    val stremio = shell.stremio
    val context = LocalContext.current
    val viewer by stremio.viewer.collectAsState()
    // (it's kept while a title opened from here is up)
    val model = remember(context, viewer?.id) { StatsModel.of(context as ViewModelStoreOwner, context, stremio, viewer?.id) }
    val clock = rememberStatsClock()
    val online = rememberStatsOnline(model::retry)
    var tab by rememberSaveable { mutableStateOf(TvStatsTab.STATS) }
    /** The bar History was opened from: Back goes back to it */
    var fromDay by rememberSaveable { mutableStateOf<String?>(null) }
    var goes by remember { mutableStateOf<TvHistoryGoes?>(null) }
    /** The control the ring goes to once its tab has drawn */
    var after by remember { mutableStateOf<String?>(null) }
    var opened by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(model) {
        if (!opened) model.choose(StatsModel.NOW)
        opened = true
    }
    LifecycleResumeEffect(model) {
        model.visit()
        onPauseOrDispose { model.leave() }
    }

    val held = model.held
    val days = remember(model.history, held) { model.history?.let { statsHistoryDays(it, held.lines, held.titles) }.orEmpty() }
    val history = remember(days, clock.today, model.history?.next) { TvHistoryLists(days, clock.today, more = !model.history?.next.isNullOrEmpty()) }
    val lists by rememberUpdatedState(history)

    LaunchedEffect(after, tab) {
        val to = after ?: return@LaunchedEffect
        withFrameNanos { }
        host.focus(to)
        after = null
    }

    fun choose(to: TvStatsTab) {
        fromDay = null
        if (to == TvStatsTab.HISTORY && tab != to) goes = TvHistoryGoes("", focus = false)
        tab = to
    }

    val back = remember(host) {
        TvBack({ tvStatsHere(tab, host.nav.current.shown, lists.rowNames, lists.monthNames, fromDay != null) }) { step ->
            when (step) {
                TvStep.TO_BAR -> {
                    after = fromDay
                    fromDay = null
                    tab = TvStatsTab.STATS
                }
                TvStep.TO_TOP -> host.focus(tab.id)
                else -> Unit
            }
        }
    }
    val stats = rememberLazyListState()

    TvPlace(route, start = tab.id, back = back) {
        if (tab == TvStatsTab.HISTORY) TvHistory(route, model, history, clock, online, goes, { goes = null }) {
            Header(tab, ::choose, down = if (history.rows.items.isEmpty()) null else "hist") {
                val hidden = model.history?.hidden.orEmpty()
                if (hidden.isNotEmpty()) TvButton("st-hidden", "Hidden from stats", { host.open(TvStatsHidden(model)) }, icon = TvIcons.Hide, small = true)
            }
        }
        else {
            val page = model.page?.without(held.titles)
            TvColumn("stats", land = TvLand.At(142.px), state = stats, padding = PaddingValues(top = 134.px, bottom = 70.px)) {
                val years = listOf(TvItem("st-year")).takeIf { model.thisYear != null }.orEmpty()
                // (what turns them on again is far to the right of the tabs: Down would go past it, to the chart)
                val down = "note".takeIf { page?.empty == false && page.flags.off }
                val tabs = TvGroup("stabs", TvAxis.X, TvStatsTab.entries.map { TvItem(it.id, selected = it == tab) } + years, down = down)
                val header: @Composable () -> Unit = {
                    Header(tab, ::choose) {
                        if (years.isNotEmpty()) TvButton("st-year", yearName(model), { host.place("st-year")?.let { host.open(TvStatsYears(model, it)) } }, icon = TvIcons.Clock, small = true)
                    }
                }
                // (what this device has comes at once; only a new one waits for the server)
                if (page == null || (page.empty && (page.flags.loading || page.flags.off))) {
                    waiting(tabs, header, page?.flags, model)
                    return@TvColumn
                }
                if (page.empty) {
                    empty(tabs, header, model, online)
                    return@TvColumn
                }
                statsParts(shell, model, page, clock, tabs, header) { bar, day ->
                    fromDay = bar
                    goes = TvHistoryGoes(day, focus = true)
                    tab = TvStatsTab.HISTORY
                }
            }
        }
    }
}

internal fun yearName(model: StatsModel): String = when (model.year) {
    StatsModel.ALL -> "All time"
    StatsModel.NOW -> model.thisYear?.year?.toString().orEmpty()
    else -> model.year
}

/** "Your stats", its two tabs, and what the tab has at the right */
@Composable
private fun Header(on: TvStatsTab, choose: (TvStatsTab) -> Unit, down: String? = null, end: @Composable () -> Unit) {
    TvCluster("stabs", TvAxis.X, down = down) {
        Row(
            Modifier.fillMaxWidth().padding(start = 72.px, end = 72.px, bottom = 30.px).height(56.px),
            horizontalArrangement = Arrangement.spacedBy(14.px), verticalAlignment = Alignment.CenterVertically,
        ) {
            TvText("Your stats", TvType.heading(46), Modifier.padding(end = 20.px), maxLines = 1)
            for (tab in TvStatsTab.entries) TvButton(tab.id, tab.label, { choose(tab) }, small = true, selected = tab == on)
            Spacer(Modifier.weight(1f))
            end()
        }
    }
}

/** Nothing of this year here yet: it's on its way, it didn't come, or Watch stats is off */
private fun TvColumnScope.waiting(tabs: TvGroup, header: @Composable () -> Unit, flags: StatsFlags?, model: StatsModel) = when {
    flags?.off == true -> said(tabs, header, "Watch stats are off", "Turn them on and what you watch from now on is counted here.", "Turn on", LumiMood.Empty, model::turnOn)
    model.failed -> said(tabs, header, "Your stats didn't load", "Check your connection. Nothing you watched is lost.", "Try again", LumiMood.Error, model::retry)
    else -> {
        part("top", tabs) { header() }
        plain("coming") {
            Column(Modifier.padding(start = 72.px)) {
                TvComing(1, 520.px, 124.px)
                Spacer(Modifier.height(362.px))
                TvComing()
            }
        }
    }
}

private fun TvColumnScope.empty(tabs: TvGroup, header: @Composable () -> Unit, model: StatsModel, online: Boolean) =
    // (nothing saved here and no internet: other devices may well have something)
    if (!online) said(tabs, header, "Your stats didn't load", "Check your connection. Nothing you watched is lost.", "Try again", LumiMood.Error, model::retry)
    else said(tabs, header, "Nothing here yet", "Watch something for at least 5 minutes and it shows up here.", null, LumiMood.Empty) {}

private fun TvColumnScope.said(tabs: TvGroup, header: @Composable () -> Unit, title: String, text: String, button: String?, mood: LumiMood, press: () -> Unit) {
    val groups = listOfNotNull(tabs, button?.let { TvGroup("said", TvAxis.X, listOf(TvItem("st-do"))) })
    part("top", *groups.toTypedArray()) {
        Column {
            header()
            TvMessage("said", mood, title, text, Said) { if (button != null) TvButton("st-do", button, press, primary = true) }
        }
    }
}

/** Something to know about the numbers under it, and what to do about it */
@Composable
internal fun TvStatsNote(title: String, text: String, button: (@Composable () -> Unit)?) {
    Row(
        Modifier.padding(start = 72.px, end = 72.px, bottom = 30.px).fillMaxWidth().background(TvColour.Surface, RoundedCornerShape(18.px)).padding(horizontal = 28.px, vertical = 20.px),
        horizontalArrangement = Arrangement.spacedBy(28.px), verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            TvText(title, TvType.ui(24, FontWeight.SemiBold), maxLines = 1)
            TvText(text, TvType.ui(21), TvColour.Text2, Modifier.padding(top = 2.px), maxLines = 2)
        }
        if (button != null) TvCluster("note", TvAxis.X) { Box { button() } }
    }
}

/** A message in place of either tab's rows: at one height, so it stays put from tab to tab */
private val Said = Modifier.fillMaxWidth().height(720.px)

/** What's under the header while History has nothing to list */
@Composable
internal fun TvHistoryMessage(model: StatsModel, online: Boolean) {
    val history = model.history
    // (nothing saved here and no internet: other devices may well have something)
    val unasked = !online && history != null && history.imported.isEmpty() && !history.flags.off && !history.flags.loading
    Box(Modifier.fillMaxSize()) {
        when {
            unasked || history == null && model.historyFailed -> TvMessage("said", LumiMood.Error, "Your history didn't load", "Check your connection. Nothing you watched is lost.", Said) {
                TvButton("st-do", "Try again", model::retry, primary = true)
            }
            history == null || history.flags.loading -> Column(Modifier.padding(start = 480.px, top = 72.px), Arrangement.spacedBy(48.px)) { repeat(5) { TvComing(1, 1320.px, 100.px) } }
            history.flags.off -> TvMessage("said", LumiMood.Empty, "Watch stats are off", "Turn them on and what you watch from now on is counted here.", Said) {
                TvButton("st-do", "Turn on", model::turnOn, primary = true)
            }
            else -> TvMessage("said", LumiMood.Empty, "Nothing here yet", "Watch something for at least 5 minutes and it shows up here.", Said)
        }
    }
}
