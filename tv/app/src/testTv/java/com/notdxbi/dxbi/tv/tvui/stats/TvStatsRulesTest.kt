package com.notdxbi.dxbi.tv.tvui.stats

import com.notdxbi.dxbi.tv.phone.ui.StatsAnswers
import com.notdxbi.dxbi.tv.phone.ui.StatsChartDay
import com.notdxbi.dxbi.tv.phone.ui.StatsHistoryDay
import com.notdxbi.dxbi.tv.phone.ui.StatsLine
import com.notdxbi.dxbi.tv.phone.ui.StatsRow
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.tvui.focus.TvHere
import com.notdxbi.dxbi.tv.tvui.focus.TvNav
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.focus.TvStep
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The rules of Your stats on a TV (vera/proofs/TvStatsSpec.lean) */
class TvStatsRulesTest {
    private val today = "2026-12-21"

    private fun row(day: String, id: String = "tt99999901", type: String = "series", seconds: Long = 600, finished: Boolean = true) =
        StatsRow(StatsTitle(id, type, "Night Ferry"), day, seconds, null, "", listOf(StatsLine("$day-$id", if (type == "series") 1 else null, if (type == "series") 2 else null, 0, 0, seconds, finished)))

    private fun days(vararg days: String) = days.map { StatsHistoryDay(it, 600, listOf(row(it), row(it, "tt99999902"))) }

    @Test
    fun `each month is listed once, newest first, with its whole time`() {
        val all = days("2026-12-21", "2026-12-20", "2026-11-03", "2025-12-30")
        val months = tvHistoryMonths(all, today, more = false)
        assertEquals(listOf("2026-12", "2026-11", "2025-12"), months.map { it.key })
        assertEquals(listOf("December", "November", "December 2025"), months.map { it.name })
        assertEquals(listOf(1200L, 600L, 600L), months.map { it.seconds })
    }

    @Test
    fun `the last month has no time while more of it can come`() =
        assertEquals(listOf(1200L, null), tvHistoryMonths(days("2026-12-21", "2026-12-20", "2026-11-03"), today, more = true).map { it.seconds })

    @Test
    fun `only the first row of a day has its heading`() =
        assertEquals(listOf("2026-12-21", null, "2026-12-20", null), tvHistoryRows(days("2026-12-21", "2026-12-20")).map { it.day?.day })

    @Test
    fun `a day or a month opens on its own first row`() {
        val rows = listOf("2026-12-21", "2026-12-18", "2026-12-18", "2026-11-03", "2026-11-01")
        assertEquals(1, tvHistoryAt(rows, "2026-12-18"))
        assertEquals(3, tvHistoryAt(rows, "2026-11"))
        assertEquals(0, tvHistoryAt(rows, ""))
    }

    @Test
    fun `what has gone meanwhile opens on the next older row, or the last`() {
        val rows = listOf("2026-12-21", "2026-12-18", "2026-11-03")
        assertEquals(1, tvHistoryAt(rows, "2026-12-19"))
        assertEquals(2, tvHistoryAt(rows, "2026-12-01"))
        assertEquals(2, tvHistoryAt(rows, "2025-02"))
        assertNull(tvHistoryAt(emptyList(), "2026-12"))
    }

    @Test
    fun `Back goes to the bar, to the top, and out`() {
        val rows = listOf("hist-a", "hist-b")
        val months = listOf("hm-2026-12", "hm-2026-11")
        fun step(tab: TvStatsTab, ring: String, fromDay: Boolean = false): TvStep =
            TvNav<Unit>(route = TvRoute(TvScreen.STATS), back = listOf(TvNav.HOME)).step(tvStatsHere(tab, ring, rows, months, fromDay))
        assertEquals(TvStep.TO_BAR, step(TvStatsTab.HISTORY, "hist-a", fromDay = true))
        assertEquals(TvStep.TO_BAR, step(TvStatsTab.HISTORY, "hm-2026-11", fromDay = true))
        assertEquals(TvStep.TO_TOP, step(TvStatsTab.HISTORY, "hist-b"))
        assertEquals(TvStep.TO_TOP, step(TvStatsTab.HISTORY, "hm-2026-11"))
        assertEquals(TvStep.TO_TOP, step(TvStatsTab.STATS, "tt-tt99999901"))
        for (at in listOf("st-Stats", "st-year", "b-2026-12-21", "nav-me", "tab-Home")) assertEquals(at, TvStep.PREVIOUS, step(TvStatsTab.STATS, at))
        for (at in listOf("st-History", "hist-a", "hm-2026-12", "nav-me")) assertEquals(at, TvStep.PREVIOUS, step(TvStatsTab.HISTORY, at))
        assertEquals(TvHere(), tvStatsHere(TvStatsTab.STATS, null, rows, months, false))
    }

    @Test
    fun `the chart begins on the newest day with anything on it`() {
        fun day(n: Int, seconds: Long) = StatsChartDay("2026-12-0$n", seconds, 0)
        assertEquals(1, tvChartStart(listOf(day(1, 60), day(2, 60), day(3, 0))))
        assertNull(tvChartStart(listOf(day(1, 0))))
    }

    @Test
    fun `the line over the chart says the day the ring is on`() {
        val days = listOf(StatsChartDay("2026-12-20", 5220, 0), StatsChartDay(today, 1980, 3600))
        assertEquals("Today" to " 33\u00A0min · last year 1h", tvChartLine(days, 1, today))
        assertEquals("Yesterday" to " 1h\u00A027m · last year nothing", tvChartLine(days, 0, today))
        assertEquals("2h", tvChartLine(days, null, today).first)
        assertEquals("Today" to " 33\u00A0min", tvChartLine(listOf(StatsChartDay(today, 1980, 0)), 0, today))
    }

    @Test
    fun `the line over a year's months`() {
        val months = List(12) { if (it == 9) 15300L else if (it == 10) 36000L else 0L }
        assertEquals("October" to " 4h\u00A015m · OK shows what", tvMonthsLine(months, 9))
        assertEquals("November" to " had the most, 10h", tvMonthsLine(months, null))
    }

    @Test
    fun `a row of History says what, its time is at its end`() {
        assertEquals("S1 E2", tvHistoryLine(row(today)))
        assertEquals("Film", tvHistoryLine(row(today, type = "movie")))
        assertEquals("Film · not finished", tvHistoryLine(row(today, type = "movie", finished = false)))
    }

    @Test
    fun `the mockup's answers, in the TV's words`() {
        val answers = JSONObject(File("../../vera/test/fixtures/stats-answers.json").readText())
        val page = StatsAnswers.page(answers.getJSONObject("statsV3").getJSONObject("2026").toString(), 1)!!
        assertTrue(tvTop(page.top.first()), Regex("""\d+h.* · \d+ episodes""").matches(tvTop(page.top.first())))
        assertTrue(tvBinge(page, today)!!, Regex(""".+, \d+ in a row · \w{3} \d+ \w{3}( \d{4})?""").matches(tvBinge(page, today)!!))
        assertEquals("Actor · ${page.actors[0].titles.size} titles", tvPerson(page.actors[0], "Actor").first)
        val gone = page.top.first().title.id
        val left = page.without(setOf(gone))
        assertFalse(left.top.any { it.title.id == gone } || left.liked.any { it.id == gone } || left.dropped.any { it.title.id == gone })
        assertNull("its other parts go with it", left.title(gone))
        assertEquals(page.seconds, left.seconds)
    }
}
