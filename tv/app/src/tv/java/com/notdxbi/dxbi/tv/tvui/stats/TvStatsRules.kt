package com.notdxbi.dxbi.tv.tvui.stats

import com.notdxbi.dxbi.tv.phone.ui.StatsBars
import com.notdxbi.dxbi.tv.phone.ui.StatsChartDay
import com.notdxbi.dxbi.tv.phone.ui.StatsDate
import com.notdxbi.dxbi.tv.phone.ui.StatsHistoryDay
import com.notdxbi.dxbi.tv.phone.ui.StatsPage
import com.notdxbi.dxbi.tv.phone.ui.StatsPerson
import com.notdxbi.dxbi.tv.phone.ui.StatsRow
import com.notdxbi.dxbi.tv.phone.ui.StatsTop
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.statsPlural
import com.notdxbi.dxbi.tv.tvui.focus.TvHere

// What Your stats does and says on a TV, where that differs from the phone (vera/proofs/TvStatsSpec.lean). What it counts
// and most of its words are the phone's own: StatsAnswers, StatsWords, StatsBars.

internal enum class TvStatsTab(val id: String, val label: String) { STATS("st-Stats", "Stats"), HISTORY("st-History", "History") }

/** One row of History: [day] is the one it's the first row of, with that day's heading over it */
internal class TvHistoryRow(val row: StatsRow, val day: StatsHistoryDay?)

internal fun tvHistoryRows(days: List<StatsHistoryDay>): List<TvHistoryRow> =
    days.flatMap { day -> day.rows.mapIndexed { i, row -> TvHistoryRow(row, day.takeIf { i == 0 }) } }

/** A month at the left of History. [seconds] null: some of it hasn't come yet */
internal class TvHistoryMonth(val key: String, val name: String, val seconds: Long?)

internal fun monthOf(day: String): String = day.take(7)

/** History's months, each once, newest first (`months`). [more]: there's more of the last one, or after it */
internal fun tvHistoryMonths(days: List<StatsHistoryDay>, today: String, more: Boolean): List<TvHistoryMonth> {
    val keys = days.map { monthOf(it.day) }.distinct()
    return keys.map { key ->
        val date = StatsDate.of("$key-01")
        val name = if (date == null) key else date.monthName + (if (today.startsWith("${date.year}-")) "" else " ${date.year}")
        TvHistoryMonth(key, name, if (more && key == keys.last()) null else days.filter { monthOf(it.day) == key }.sumOf { it.seconds })
    }
}

/**
 * The row a day ("2026-12-18") or a month ("2026-12") opens on (`landing`): its first one, else the next older one, else
 * the last. "": the newest. Null only when there are none.
 */
internal fun tvHistoryAt(days: List<String>, wanted: String): Int? {
    val own = days.indexOfFirst { it.startsWith(wanted) }
    return own.takeIf { it >= 0 } ?: days.indexOfFirst { it < wanted }.takeIf { it >= 0 } ?: days.lastIndex.takeIf { it >= 0 }
}

/** What Back has to undo here (`step`), with the ring on [ring]. [rows], [months]: the names of History's, in order */
internal fun tvStatsHere(tab: TvStatsTab, ring: String?, rows: List<String>, months: List<String>, fromDay: Boolean): TvHere = when (tab) {
    TvStatsTab.STATS -> TvHere(below = ring != null && TOP.none(ring::startsWith))
    TvStatsTab.HISTORY -> TvHere(fromDay = fromDay, below = rows.indexOf(ring) > 0 || months.indexOf(ring) > 0)
}

/** The tabs and the year, a bar of the chart, the top bar */
private val TOP = listOf("st-", "b-", "tab-", "nav-")

/** The newest day with anything on it: where the chart begins. Null: none has */
internal fun tvChartStart(days: List<StatsChartDay>): Int? = days.indexOfLast { it.seconds > 0 }.takeIf { it >= 0 }

/** The line over the 30 days, its first part strong. [at]: the day the ring is on */
internal fun tvChartLine(days: List<StatsChartDay>, at: Int?, today: String): Pair<String, String> {
    val day = at?.let(days::getOrNull) ?: return StatsWords.chartLine(days, null)
    val then = if (days.none { it.before > 0 }) "" else " · last year ${if (day.before > 0) StatsWords.time(day.before) else "nothing"}"
    return StatsWords.heading(day.day, today) to " ${StatsWords.time(day.seconds)}$then"
}

/** The same over a finished year's months */
internal fun tvMonthsLine(months: List<Long>, at: Int?): Pair<String, String> {
    val names = StatsWords.monthNames()
    if (at != null) return names[at] to " ${StatsWords.time(months[at])} · OK shows what"
    val most = StatsBars.highest(months) ?: return "" to ""
    return names[most] to " had the most, ${StatsWords.time(months[most])}"
}

/** Under a top title: "18h 14m · 24 episodes" */
internal fun tvTop(title: StatsTop): String = "${StatsWords.time(title.seconds, title.estimated)} · ${StatsWords.topWhat(title).replaceFirstChar { it.lowercase() }}"

/** Under a face: "Actor · 3 titles", and its time */
internal fun tvPerson(person: StatsPerson, job: String): Pair<String, String> =
    "$job · ${statsPlural(person.titles.size, "title")}" to StatsWords.time(person.seconds, person.estimated)

/** "Severance, 7 in a row · Sat 17 Jan"; null: there is none, or its title isn't known here */
internal fun tvBinge(page: StatsPage, today: String): String? {
    val binge = page.binge ?: return null
    val title = page.title(binge.id) ?: return null
    return "${StatsWords.name(title)}, ${binge.episodes} in a row · ${StatsWords.shortDate(binge.day, page.year ?: StatsDate.of(today)?.year)}"
}

/** Under a title in History: "S4 E4–E6", "Film · not finished". Its time is at the end of the row */
internal fun tvHistoryLine(row: StatsRow): String = when {
    !row.title.film -> StatsWords.episodes(row.lines).ifEmpty { "Series" }
    row.lines.none { it.finished } -> "Film · not finished"
    else -> "Film"
}

/** The page without titles that are being hidden: gone at once, while the numbers wait for the answer */
internal fun StatsPage.without(ids: Set<String>): StatsPage = if (ids.isEmpty()) this else copy(
    top = top.filterNot { it.title.id in ids }, liked = liked.filterNot { it.id in ids }, dropped = dropped.filterNot { it.title.id in ids },
)
