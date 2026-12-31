package com.notdxbi.dxbi.tv.tvui.stats

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.notdxbi.dxbi.tv.phone.ui.StatsEdit
import com.notdxbi.dxbi.tv.phone.ui.StatsRow
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.deleteHistoryError
import com.notdxbi.dxbi.tv.phone.ui.stats.StatsModel
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvBox
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.parts.HoldCard
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvDialog
import com.notdxbi.dxbi.tv.tvui.parts.TvDrawer
import com.notdxbi.dxbi.tv.tvui.parts.TvHeld
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvLine
import com.notdxbi.dxbi.tv.tvui.parts.TvLineIn
import com.notdxbi.dxbi.tv.tvui.parts.TvMenu
import com.notdxbi.dxbi.tv.tvui.px
import kotlin.math.roundToInt

/** Under the year: this one, the ones before, All time. [at]: where the button is */
internal class TvStatsYears(private val model: StatsModel, private val at: TvBox) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) {
        val host = LocalTvShell.current.host
        val years = remember { model.thisYear?.years.orEmpty().mapIndexed { i, year -> (if (i == 0) StatsModel.NOW else "$year") to "$year" } + (StatsModel.ALL to "All time") }
        TvPlace(key, start = years.indexOfFirst { it.first == model.year }.takeIf { it >= 0 }?.let { "yr-$it" }) {
            TvMenu(leaving, host::close, { Modifier.offset(minOf(at.left.roundToInt(), 1920 - 72 - WIDE).px, (at.bottom.roundToInt() + 16).px).width(WIDE.px) }) {
                TvCluster("yr", TvAxis.Y) {
                    years.forEachIndexed { i, (year, name) ->
                        val on = year == model.year
                        TvLine("yr-$i", name, {
                            // (another year's rows start at their first)
                            if (!on) host.forget(but = "stabs")
                            model.choose(year)
                            host.close()
                        }, mark = TvIcons.Check.takeIf { on }, place = TvLineIn.MENU, selected = on)
                    }
                }
            }
        }
    }

    private companion object {
        const val WIDE = 400
    }
}

/**
 * OK held on a title of Your stats. [row]: the one of History it was held on. What's taken off can be put back while the
 * menu is open; it's sent once that has closed, or the app is left: the menu goes too then, there is nothing left to undo
 * (TvStatsSpec.lean, `undo_works`).
 */
internal class TvStatsMenu(private val held: TvHeld, private val at: TvBox?, private val model: StatsModel, private val title: StatsTitle, private val line: String, private val row: StatsRow? = null) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) {
        val shell = LocalTvShell.current
        val host = shell.host
        var done by remember { mutableStateOf<Pair<Int, StatsEdit>?>(null) }
        DisposableEffect(Unit) {
            onDispose {
                val (n, edit) = done ?: return@onDispose
                model.go(n)
                shell.say(if (edit is StatsEdit.Hide) StatsWords.hidden(title) else "Removed from history")
            }
        }
        LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { if (done != null && host.nav.top?.key == key) host.close() }
        fun press(edit: StatsEdit) {
            // (closing: what was done is already on its way)
            if (leaving) return
            val was = done
            done = if (was != null) null.also { model.undo(was.first) } else model.hold(edit) to edit
        }
        TvPlace(key, start = "h-open") {
            HoldCard(leaving, host::close, held, at, line) {
                TvCluster("hm", TvAxis.Y) {
                    TvLine("h-open", "More info", { shell.openTitle(title.card()) }, icon = TvIcons.Info, place = TvLineIn.HOLD)
                    val hidden = done?.second is StatsEdit.Hide
                    // (one change at a time: what Undo takes back is never in doubt)
                    if (done == null || hidden) TvLine(
                        "h-hide", if (hidden) "Undo" else "Hide from stats", { press(StatsEdit.Hide(title)) },
                        icon = if (hidden) TvIcons.Undo else TvIcons.Hide, sub = if (hidden) null else "Still counts in your Library", place = TvLineIn.HOLD,
                    )
                    if (row != null && !hidden) TvLine(
                        "h-off", if (done != null) "Undo" else "Remove from history", { press(StatsEdit.Delete(row.lines.map { it.id }.toSet())) },
                        icon = if (done != null) TvIcons.Undo else TvIcons.Close, sub = if (done != null) null else "Only this day", place = TvLineIn.HOLD,
                    )
                }
            }
        }
    }
}

/** What was hidden from the stats, to bring it back */
internal class TvStatsHidden(private val model: StatsModel) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) {
        val shell = LocalTvShell.current
        val host = shell.host
        val titles = model.history?.hidden.orEmpty()
        var busy by remember { mutableStateOf<String?>(null) }
        LaunchedEffect(titles.isEmpty()) { if (titles.isEmpty() && !leaving) host.close() }
        TvPlace(key, start = null) {
            TvDrawer(leaving, host::close, "Hidden from stats", "OK brings a title back into your stats and History") {
                TvCluster("hid", TvAxis.Y) {
                    for (title in titles) TvLine("hid-${title.id}", StatsWords.name(title), {
                        if (busy == null) {
                            busy = title.id
                            // (also when the drawer is closed first: the page still has to hear of it)
                            shell.finish {
                                model.showAgain(title)
                                busy = null
                            }
                        }
                    }, value = if (busy == title.id) "One moment…" else "Show again", dim = busy == title.id)
                }
            }
        }
    }
}

/** Settings › Delete all history: this viewer's stats, on every device. It stays open until it's done. */
internal class TvDeleteHistory(private val who: String?) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) {
        val shell = LocalTvShell.current
        val host = shell.host
        var busy by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf("") }
        TvPlace(key, start = "del-no") {
            TvDialog(leaving, { if (!busy) host.close() }) {
                TvText("Delete all history?", TvType.heading(42), Modifier.padding(bottom = 10.px))
                TvText(StatsWords.deleteEverything(null), TvType.Body, TvColour.Text2, Modifier.padding(bottom = 14.px))
                TvText("Your Stremio library and Continue Watching stay as they are. This can't be undone.", TvType.Body, TvColour.Text2, Modifier.padding(bottom = 26.px))
                if (error.isNotEmpty()) TvText(error, TvType.Body, TvColour.Bad, Modifier.padding(bottom = 26.px))
                TvCluster("del", TvAxis.X) {
                    Row(horizontalArrangement = Arrangement.spacedBy(20.px)) {
                        TvButton("del-no", "Keep it", { if (!busy) host.close() }, primary = true)
                        TvButton("del-yes", if (busy) "Deleting…" else "Delete all history", {
                            if (!busy) {
                                busy = true
                                error = ""
                                shell.finish {
                                    error = deleteHistoryError(shell.stremio.veraStatsDeleteAll("{}", who))
                                    busy = false
                                    // (Back closes it while it runs: what came of it is said all the same)
                                    val here = host.nav.top?.key == key
                                    if (error.isEmpty()) {
                                        if (here) host.close()
                                        shell.say("History deleted")
                                    } else if (!here) shell.say(error)
                                }
                            }
                        })
                    }
                }
            }
        }
    }
}
