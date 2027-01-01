package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.objects
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The words of the approved mockup (round 2), from the answers of its own sample diary */
class VeraStatsLinesTest {
    private val sample = JSONObject(
        java.io.File(System.getProperty("vera.fixturesDir") ?: java.io.File("../../vera/test/fixtures").canonicalPath, "stats-answers.json").readText(),
    )
    private val today = "2026-12-21"
    private val clock = StatsClock(today, hours24 = true) { ((it / 60_000) % 1440).toInt() }

    private fun page(year: String): StatsPage = StatsAnswers.page(sample.getJSONObject("statsV3").getJSONObject(year).toString(), 1)!!

    /** (the sample writes its moments as local text) */
    private fun ms(text: String): Long {
        val time = text.substringAfter('T').split(':').map { it.toLong() }
        return StatsDate.of(text.take(10))!!.number * 86_400_000L + (time[0] * 3600 + time[1] * 60 + time[2]) * 1000
    }

    private val history: StatsHistory = JSONObject(sample.getJSONObject("statsHistory").toString()).let { o ->
        for (row in o.optJSONArray("rows").objects()) for (line in row.optJSONArray("lines").objects()) {
            line.put("start", ms(line.optString("start"))).put("end", ms(line.optString("end")))
        }
        StatsAnswers.history(o.toString())!!
    }

    private fun row(name: String, day: String) = history.rows.first { it.title.name == name && it.day == day }

    @Test
    fun `this year reads as the mockup`() {
        val page = page("2026")
        assertEquals("129h", StatsWords.time(page.seconds))
        assertEquals(listOf("That's 5 days and 9 hours of watching"), StatsWords.totalLines(page))
        assertEquals(listOf("22" to "Films finished", "106" to "Episodes", "5 days" to "Streak right now", "8 days" to "Longest streak"), StatsWords.tiles(page))
        assertEquals("26h\u00A014m" to ", 9h\u00A012m more than the same days last year", StatsWords.chartLine(page.days, null))
        assertEquals("Sun 13 Dec: 2h\u00A011m" to ", same day last year: 2h\u00A08m", StatsWords.chartLine(page.days, 21))
        assertEquals(listOf("22 Nov", "2 Dec", "12 Dec"), listOf(0, 10, 20).map { StatsWords.tickDate(page.days[it].day) })
        assertEquals(listOf(0, 2, 4), StatsBars.hours(page.days))
        assertEquals("24 episodes · 18h\u00A014m", StatsWords.top(page.top[0]))
        assertEquals("3 titles · 10h\u00A015m", StatsWords.person(page.actors[0]))
        assertEquals("Mostly on Saturdays, around 21:00", StatsWords.habits(page, true))
        assertEquals("Mostly on Saturdays, around 9\u00A0pm", StatsWords.habits(page, false))
        assertEquals(listOf("Severance, 7 episodes in a row", "Sat 17 Jan, 5h\u00A026m"), StatsWords.binge(page, today))
        assertEquals("Dune, Blade Runner 2049, Dune: Part Two, Interstellar", StatsWords.again(page))
        assertEquals(
            listOf("10 of 26 episodes, last one on 4 October", "Stopped after 54\u00A0min on 30 May", "3 of 20 episodes, last one on 17 May"),
            page.dropped.map { StatsWords.dropped(page, it, today) },
        )
        assertEquals("From every device where you use Vera with this profile, since 18 October 2025. Downloads you watch offline aren't counted yet.", StatsWords.footnote(page.since))
        assertEquals(listOf("113h", "55h", "35h", "34h", "23h"), page.genres.map { StatsWords.rounded(it.seconds) })
        assertEquals(listOf("5h", "9h", "7h", "5h", "9h", "71h", "24h"), page.weekdays.map(StatsWords::rounded))
        assertEquals("Mon", StatsWords.weekdayNames(1)[0])
        assertEquals(2, StatsBars.highest(page.decades.map { it.films.toLong() }))
    }

    @Test
    fun `all time and a finished year`() {
        val all = page("all")
        assertNull(all.year)
        assertEquals("289h\u00A015m", StatsWords.time(all.seconds))
        assertEquals(listOf("That's 12 days and 1 hour of watching", "Includes about 130h from before Vera, estimated"), StatsWords.totalLines(all))
        assertEquals("73 episodes · about 69h\u00A021m", StatsWords.top(all.top[0]))
        assertEquals("5 titles · about 13h\u00A050m", StatsWords.person(all.directors[1]))
        val old = page("2025")
        assertEquals(listOf("That's 1 day and 6 hours of watching", "Counted from 18 October 2025, when Vera started"), StatsWords.totalLines(old))
        // (what came before Vera in that year is in it too: it isn't only counted from there)
        assertEquals(listOf("That's 1 day and 6 hours of watching", "Includes about 10h from before Vera, estimated"), StatsWords.totalLines(old.copy(estimatedSeconds = 36_000)))
        assertEquals(listOf("6", "23", "2 days"), StatsWords.tiles(old).map { it.first })
        assertEquals(10, StatsBars.highest(old.months))
        assertTrue(old.days.isEmpty())
        assertEquals("Sat 1 Nov, 2h\u00A040m", StatsWords.binge(old, today)[1])
        assertEquals("the day of another year than the page's says so", "17 May 2026", StatsWords.date("2026-05-17", old.year))
    }

    @Test
    fun `history reads as the mockup`() {
        val days = statsHistoryDays(history, emptySet(), emptySet())
        assertEquals(listOf("Today", "Yesterday", "Saturday 19 December", "Friday 18 December"), days.take(4).map { StatsWords.heading(it.day, today) })
        assertEquals(listOf("33\u00A0min", "1h\u00A054m", "2h\u00A011m", "1h\u00A027m"), days.take(4).map { StatsWords.time(it.seconds) })
        assertEquals(listOf("S3 E3 · 33\u00A0min"), days[0].rows.map(StatsWords::row))
        assertEquals(listOf("48\u00A0min · not finished", "S3 E1–E2 · 1h\u00A07m"), days[1].rows.map(StatsWords::row))
        assertEquals("Saturday 13 December 2025", StatsWords.heading("2025-12-13", today))
        assertEquals("Sun 20 Dec, 21:12 to 21:59", StatsWords.sheet(row("Heat", "2026-12-20"), clock))
        val horses = row("Slow Horses", "2026-12-19")
        assertEquals("Sat 19 Dec, S4 E4–E6 · 2h\u00A011m", StatsWords.sheet(horses, clock))
        assertEquals("Episode 4" to "20:15 · 44\u00A0min", StatsWords.line(horses, horses.lines[0], clock))
        assertEquals("Episode 4" to "8:15\u00A0pm · 44\u00A0min", StatsWords.line(horses, horses.lines[0], StatsClock(today, false, clock.minuteOfDay)))
        assertEquals("Delete all 3 from history", StatsWords.deleteAll(horses))
        assertEquals("Slow Horses episode 4 deleted from history", StatsWords.deleted(horses, horses.lines[0]))
        assertEquals("Heat deleted from history", StatsWords.deleted(row("Heat", "2026-12-20"), null))
        assertEquals("Vera also added 5 titles from your Stremio library, about 130h. The times are estimates. What your library can't place in a year only counts in All time.", StatsWords.beforeVera(history))
        assertEquals(
            "Everything Vera has counted for this profile is deleted on all your devices: 159 watches since 18 October 2025, your likes and dislikes in History, and the titles from before Vera.",
            StatsWords.deleteEverything(history),
        )
    }

    @Test
    fun `what goes takes its time along and a row keeps the rest`() {
        val horses = row("Slow Horses", "2026-12-19")
        val one = statsHistoryDays(history, setOf(horses.lines[0].id), emptySet()).first { it.day == "2026-12-19" }
        assertEquals("S4 E5–E6 · 1h\u00A027m", StatsWords.row(one.rows[0]))
        assertEquals("1h\u00A027m", StatsWords.time(one.seconds))
        val heat = statsHistoryDays(history, row("Heat", "2026-12-20").lines.map { it.id }.toSet(), emptySet()).first { it.day == "2026-12-20" }
        assertEquals(listOf("The Bear"), heat.rows.map { it.title.name })
        assertEquals("1h\u00A07m", StatsWords.time(heat.seconds))
        val hidden = statsHistoryDays(history, emptySet(), setOf(horses.title.id))
        assertTrue(hidden.none { day -> day.rows.any { it.title.name == "Slow Horses" } || day.rows.isEmpty() })
        assertEquals("Saturday 12 December", StatsWords.heading(hidden[2].day, today))
    }

    @Test
    fun `the next answer goes on where the last one stopped`() {
        val first = history.copy(rows = history.rows.take(3), days = history.days.filterKeys { it >= "2026-12-20" }, next = "x")
        val more = history.copy(rows = history.rows.drop(2), next = "", imported = emptyList(), watches = 0)
        val both = first.plus(more)
        assertEquals("a row that is in both is there once", history.rows.map { it.key }, both.rows.map { it.key })
        assertEquals(history.days, both.days)
        assertEquals("what only the first answer says stays", 5 to 159, both.imported.size to both.watches)
        assertEquals("", both.next)
    }

    @Test
    fun `episodes in one line`() {
        fun lines(vararg of: Pair<Int?, Int?>) = of.mapIndexed { i, (s, e) -> StatsLine("$i", s, e, 0, 0, 60, true) }
        assertEquals("S1 E9–E10, S2 E1", StatsWords.episodes(lines(1 to 9, 1 to 10, 2 to 1)))
        assertEquals("S1 E8, E5–E7", StatsWords.episodes(lines(1 to 8, 1 to 5, 1 to 6, 1 to 7)))
        assertEquals("stopped and gone on with", "S1 E2–E3", StatsWords.episodes(lines(1 to 2, 1 to 2, 1 to 3, 1 to 3)))
        assertEquals("", StatsWords.episodes(lines(null to null)))
    }

    @Test
    fun `days clocks and times`() {
        assertEquals(0, StatsDate(1970, 1, 1).number)
        assertEquals(20808, StatsDate(2026, 12, 21).number)
        assertEquals(1, StatsDate(2026, 12, 21).weekday)
        assertEquals(1, StatsDate(2028, 3, 1).number - StatsDate(2028, 2, 29).number)
        assertEquals("Yesterday", StatsWords.heading("2026-12-31", "2027-01-01"))
        assertEquals(listOf("12:05\u00A0am", "12:00\u00A0pm", "11:59\u00A0pm"), listOf(5, 720, 1439).map { StatsWords.clock(it, false) })
        assertEquals(listOf("0\u00A0min", "1\u00A0min", "59\u00A0min", "1h", "1h\u00A01m"), listOf(0L, 5L, 3560L, 3590L, 3660L).map(StatsWords::time))
        assertEquals("a day nobody can read stays as it is", "someday", StatsWords.heading("someday", today))
        assertEquals("TC", StatsWords.initials("Timothée Chalamet"))
        assertEquals("BT", StatsWords.initials("Benicio Del Toro"))
        assertEquals("Z", StatsWords.initials("Zendaya"))
    }

    @Test
    fun `the 30-day chart`() {
        fun day(hours: Int, before: Int = 0) = StatsChartDay("2026-12-01", hours * 3600L, before * 3600L)
        assertEquals(listOf(0, 2, 4), StatsBars.hours(listOf(day(0))))
        assertEquals(listOf(0, 2, 4, 6), StatsBars.hours(listOf(day(1, 5))))
        assertEquals(listOf(0, 4, 8, 12), StatsBars.hours(listOf(day(11))))
        assertEquals(listOf(0, 6, 12, 18, 24), StatsBars.hours(listOf(day(24))))
        assertEquals(listOf(0, 0, 29, 29), listOf(-5f, 24f, 371f, 900f).map { StatsBars.dayAt(it, 24f, 372f, 30) })
        assertNull(StatsBars.dayAt(3f, 24f, 24f, 30))
        assertEquals("a first year has nothing to compare with", "1h" to "", StatsWords.chartLine(listOf(day(1)), null))
        assertEquals("Tue 1 Dec: nothing" to "", StatsWords.chartLine(listOf(day(0)), 0))
    }

    @Test
    fun `answers that aren't there`() {
        assertNull(StatsAnswers.page(null, 1))
        assertNull("the old stats' answer", StatsAnswers.page("""{"v":2,"total":5}""", 1))
        assertNull(StatsAnswers.page("?", 1))
        assertNull(StatsAnswers.history("{}"))
        assertNull(StatsAnswers.decade("{}"))
        assertNull(StatsAnswers.refusal("""{"ok":true}"""))
        assertEquals(StatsRefusal.FAILED, StatsAnswers.refusal(null))
        assertEquals(StatsRefusal.FULL, StatsAnswers.refusal("""{"ok":false,"reason":"full"}"""))
        val fresh = StatsAnswers.page("""{"v":3,"loading":true,"year":2026,"years":[2026],"since":"","totals":{"seconds":0,"films":0,"episodes":0,"streak":0,"longestStreak":0}}""", 0)!!
        assertTrue(fresh.empty && fresh.flags.loading)
        assertEquals("", StatsWords.habits(fresh, true))
        assertNull(page("2026").title("tt0000000"))
    }

    @Test
    fun `a title's picture comes from its id or from the answer`() {
        assertEquals("https://images.metahub.space/poster/medium/tt1/img", StatsTitle("tt1", "movie", "A").card().poster)
        assertEquals("https://p/x.jpg", StatsTitle("kitsu:1", "series", "B", "https://p/x.jpg").card().poster)
        assertNull(StatsTitle("kitsu:1", "series", "B").card().poster)
        assertEquals(1, StatsAnswers.decade(JSONObject().put("items", JSONArray().put(JSONObject().put("id", "tt1"))).toString())!!.items.size)
    }
}
