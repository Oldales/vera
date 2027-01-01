package com.notdxbi.dxbi.tv.phone.ui

// What the Stats and History pages say, and how they count what they draw. Nothing of a screen here: the phone, the TV and
// the iPhone read the same words.

/** What the words need of the device: its day today, whether it writes 21:00 or 9:00 pm, and its clock at a moment */
internal class StatsClock(val today: String, val hours24: Boolean, val minuteOfDay: (Long) -> Int)

private val MONTHS = listOf("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")
private val WEEKDAYS = listOf("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")
private const val DOT = " · "

/** A day of the calendar; [number] counts them from 1 January 1970 */
internal data class StatsDate(val year: Int, val month: Int, val day: Int) {
    /** (days_from_civil: exact in any year) */
    val number: Int
        get() {
            val y = if (month <= 2) year - 1 else year
            val era = y.floorDiv(400)
            val yearOfEra = y - era * 400
            val dayOfYear = (153 * (month + (if (month > 2) -3 else 9)) + 2) / 5 + day - 1
            return era * 146097 + yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear - 719468
        }

    /** 0 Sunday … 6 (day 0 was a Thursday) */
    val weekday: Int get() = (number + 4).mod(7)
    val monthName: String get() = MONTHS[month - 1]

    companion object {
        fun of(day: String): StatsDate? {
            val parts = day.split('-').map { it.toIntOrNull() ?: return null }
            if (parts.size != 3 || parts[1] !in 1..12 || parts[2] !in 1..31) return null
            return StatsDate(parts[0], parts[1], parts[2])
        }
    }
}

internal object StatsWords {
    /** "2h 11m", "5h", "44 min": never split over two lines (a no-break space, as in every time here) */
    fun time(seconds: Long): String {
        // (something watched is never "0 min")
        val minutes = ((seconds + 30) / 60).coerceAtLeast(if (seconds > 0) 1 else 0)
        val h = minutes / 60
        val m = minutes % 60
        return if (h == 0L) "$m\u00A0min" else if (m == 0L) "${h}h" else "${h}h\u00A0${m}m"
    }

    /** A time where the minutes don't matter: "113h", but "1h 27m" and "44 min" */
    fun rounded(seconds: Long): String = if (seconds < 5400) time(seconds) else "${(seconds + 1800) / 3600}h"

    /** "about 2h 11m" when it's a guess */
    fun time(seconds: Long, estimated: Boolean): String = about(estimated) + time(seconds)

    private fun about(estimated: Boolean) = if (estimated) "about " else ""

    /** "18 October 2025" */
    fun longDate(day: String): String = StatsDate.of(day)?.run { "${this.day} $monthName $year" } ?: day

    /** "4 October", with its year when that isn't [shown] */
    fun date(day: String, shown: Int?): String = StatsDate.of(day)?.run { "${this.day} $monthName" + (if (year == shown) "" else " $year") } ?: day

    /** "Sat 17 Jan" */
    fun shortDate(day: String, shown: Int? = null): String = StatsDate.of(day)?.run {
        "${WEEKDAYS[weekday].take(3)} ${this.day} ${monthName.take(3)}" + (if (shown == null || year == shown) "" else " $year")
    } ?: day

    /** Under the 30-day chart: "2 Dec" */
    fun tickDate(day: String): String = StatsDate.of(day)?.run { "${this.day} ${monthName.take(3)}" } ?: ""

    /** Above a day of History: "Today", "Yesterday", "Saturday 19 December" */
    fun heading(day: String, today: String): String {
        val date = StatsDate.of(day) ?: return day
        val now = StatsDate.of(today) ?: return day
        return when (now.number - date.number) {
            0 -> "Today"
            1 -> "Yesterday"
            else -> fullDate(day, now.year)
        }
    }

    /** "Saturday 17 January", with its year when that isn't [shown] */
    fun fullDate(day: String, shown: Int?): String = StatsDate.of(day)?.run { "${WEEKDAYS[weekday]} ${date(day, shown)}" } ?: day

    /** "21:59" or "9:59 pm" */
    fun clock(minute: Int, hours24: Boolean): String {
        val h = minute / 60 % 24
        val m = "${minute % 60}".padStart(2, '0')
        return if (hours24) "${"$h".padStart(2, '0')}:$m" else "${(h + 11) % 12 + 1}:$m\u00A0${if (h < 12) "am" else "pm"}"
    }

    /** A whole hour under a chart or in a line: "21:00" or "9 pm" */
    fun hour(h: Int, hours24: Boolean): String = if (hours24) clock(h * 60, true) else "${(h + 11) % 12 + 1}\u00A0${if (h < 12) "am" else "pm"}"

    // ---------------------------------------------------------------- Stats

    /** Under the big total: the same in days, what of it is a guess, and in its first year since when Vera counts */
    fun totalLines(page: StatsPage): List<String> = buildList {
        val hours = (page.seconds + 1800) / 3600
        add(
            if (hours < 24) "of watching"
            else "That's ${statsPlural((hours / 24).toInt(), "day")}" + (if (hours % 24 == 0L) "" else " and ${statsPlural((hours % 24).toInt(), "hour")}") + " of watching",
        )
        if (page.estimatedSeconds > 0) add("Includes about ${rounded(page.estimatedSeconds)} from before Vera, estimated")
        else if (page.year != null && page.since.startsWith("${page.year}-")) add("Counted from ${longDate(page.since)}, when Vera started")
    }

    /** (number, what it is) */
    fun tiles(page: StatsPage): List<Pair<String, String>> = listOfNotNull(
        "${page.films}" to if (page.films == 1) "Film finished" else "Films finished",
        "${page.episodes}" to if (page.episodes == 1) "Episode" else "Episodes",
        page.streak?.let { statsPlural(it, "day") to "Streak right now" },
        statsPlural(page.longestStreak, "day") to "Longest streak",
    )

    /** The line over the 30-day chart, its first part strong. [picked]: the day under the finger, or the last one tapped */
    fun chartLine(days: List<StatsChartDay>, picked: Int?): Pair<String, String> {
        val day = picked?.let(days::getOrNull)
        val before = days.sumOf { it.before }
        if (day != null) {
            val then = if (before == 0L) "" else ", same day last year: ${if (day.before > 0) time(day.before) else "nothing"}"
            return "${shortDate(day.day)}: ${if (day.seconds > 0) time(day.seconds) else "nothing"}" to then
        }
        val now = days.sumOf { it.seconds }
        return time(now) to when {
            before == 0L -> ""
            now == before -> ", the same as those days last year"
            else -> ", ${time(kotlin.math.abs(now - before))} ${if (now < before) "less" else "more"} than the same days last year"
        }
    }

    /** "Watched twice · 5h", "24 episodes · about 18h 14m" */
    fun top(title: StatsTop): String = topWhat(title) + DOT + time(title.seconds, title.estimated)

    fun topWhat(title: StatsTop): String = when {
        title.title.type == "series" && title.count > 0 -> statsPlural(title.count, "episode")
        title.title.film && title.count == 2 -> "Watched twice"
        title.title.film && title.count > 2 -> "Watched ${title.count} times"
        else -> statsTypeName(title.title.type)
    }

    fun person(person: StatsPerson): String = statsPlural(person.titles.size, "title") + DOT + time(person.seconds, person.estimated)

    /** For a person without a photo: "TC" */
    fun initials(name: String): String =
        name.split(' ').filter { it.isNotEmpty() }.let { if (it.size > 2) listOf(it.first(), it.last()) else it }.joinToString("") { it.take(1) }.uppercase()

    /** "Mostly on Saturdays, around 21:00"; empty when there is nothing to go by */
    fun habits(page: StatsPage, hours24: Boolean): String {
        val hour = StatsBars.highest(page.hours) ?: return ""
        val weekday = StatsBars.highest(page.weekdays) ?: return ""
        return "Mostly on ${WEEKDAYS[(page.weekStart + weekday) % 7]}s, around ${hour(hour, hours24)}"
    }

    fun weekdayNames(weekStart: Int): List<String> = List(7) { WEEKDAYS[(weekStart + it) % 7].take(3) }
    fun monthNames(): List<String> = MONTHS

    /** What was the longest run, and when; empty when there is none */
    fun binge(page: StatsPage, today: String): List<String> {
        val binge = page.binge ?: return emptyList()
        val name = page.title(binge.id)?.name ?: return emptyList()
        return listOf("$name, ${statsPlural(binge.episodes, "episode")} in a row", "${shortDate(binge.day, page.year ?: yearOf(today))}, ${time(binge.seconds)}")
    }

    fun again(page: StatsPage): String = page.again.mapNotNull { page.title(it)?.name }.joinToString(", ")

    fun dropped(page: StatsPage, title: StatsDropped, today: String): String {
        val day = date(title.last, page.year ?: yearOf(today))
        return if (title.title.type == "series") "${title.watched} of ${statsPlural(title.aired, "episode")}, last one on $day" else "Stopped after ${time(title.seconds)} on $day"
    }

    private fun yearOf(day: String): Int? = StatsDate.of(day)?.year

    /** The small print at the end */
    fun footnote(since: String): String =
        "From every device where you use Vera with this profile" + (if (since.isEmpty()) "" else ", since ${longDate(since)}") + ". Downloads you watch offline aren't counted yet."

    // ---------------------------------------------------------------- History

    /** "S4 E4–E6", "S3 E10, S4 E1–E2"; empty for a film, or episodes without a number */
    fun episodes(lines: List<StatsLine>): String {
        class Run(val season: Int, val first: Int, var last: Int)
        val runs = mutableListOf<Run>()
        for (line in lines) {
            val season = line.season ?: continue
            val episode = line.episode ?: continue
            val run = runs.lastOrNull()?.takeIf { it.season == season }
            // (one that was stopped and gone on with later is there twice)
            if (run != null && (episode == run.last + 1 || episode in run.first..run.last)) run.last = maxOf(run.last, episode)
            else runs += Run(season, episode, episode)
        }
        return runs.mapIndexed { i, r ->
            (if (runs.getOrNull(i - 1)?.season == r.season) "" else "S${r.season} ") + (if (r.first == r.last) "E${r.first}" else "E${r.first}–E${r.last}")
        }.joinToString(", ")
    }

    /** Under a title in History: "S4 E4–E6 · 2h 11m", "48 min · not finished" */
    fun row(row: StatsRow): String {
        val left = row.title.film && row.lines.none { it.finished }
        return listOf(episodes(row.lines), time(row.seconds), if (left) "not finished" else "").filter { it.isNotEmpty() }.joinToString(DOT)
    }

    /** Under the title of a row's sheet: when, and what of it */
    fun sheet(row: StatsRow, clock: StatsClock): String {
        val day = shortDate(row.day, StatsDate.of(clock.today)?.year)
        val eps = episodes(row.lines)
        if (row.lines.size != 1) return "$day, " + (if (eps.isEmpty()) "" else eps + DOT) + time(row.seconds)
        val line = row.lines[0]
        return "$day, " + (if (eps.isEmpty()) "" else "$eps, ") + "${at(line.start, clock)} to ${at(line.end, clock)}"
    }

    private fun at(ms: Long, clock: StatsClock) = clock(clock.minuteOfDay(ms), clock.hours24)

    /** One of a row's lines in its sheet: its name and its time */
    fun line(row: StatsRow, line: StatsLine, clock: StatsClock): Pair<String, String> {
        val start = at(line.start, clock)
        val episode = line.episode?.takeIf { line.season != null }
        return when {
            episode == null -> start to time(line.seconds)
            row.lines.mapNotNull { it.season }.distinct().size > 1 -> "S${line.season} E$episode" to start + DOT + time(line.seconds)
            else -> "Episode $episode" to start + DOT + time(line.seconds)
        }
    }

    fun deleteAll(row: StatsRow): String = if (row.lines.size > 1) "Delete all ${row.lines.size} from history" else "Delete from history"

    /** The message with Undo. [line]: only that one went, others of its row are still there */
    fun deleted(row: StatsRow, line: StatsLine?): String = row.title.name + (line?.episode?.let { " episode $it" } ?: "") + " deleted from history"
    fun hidden(title: StatsTitle): String = "${title.name} hidden from stats"

    /** The Before Vera card */
    fun beforeVera(history: StatsHistory): String {
        val n = history.imported.size
        val time = rounded(history.imported.sumOf { it.seconds })
        return "Vera also added ${statsPlural(n, "title")} from your Stremio library, about $time. The times are estimates. What your library can't place in a year only counts in All time."
    }

    /** The first words of Delete all history. [history] null: not known here (Settings) */
    fun deleteEverything(history: StatsHistory?): String {
        val watches = history?.let { statsPlural(it.watches, "watch", "watches") + (if (it.since.isEmpty()) "" else " since ${longDate(it.since)}") }
        val what = when {
            watches == null -> "what you watched and for how long, and the likes and dislikes kept with it"
            history.imported.isEmpty() -> "$watches, and your likes and dislikes in History"
            else -> "$watches, your likes and dislikes in History, and the titles from before Vera"
        }
        return "Everything Vera has counted for this profile is deleted on all your devices: $what."
    }

    /** A hidden title that nothing knows any more only has its id */
    fun name(title: StatsTitle): String = title.name.ifEmpty { "Unknown title" }
}

/** What the charts draw */
internal object StatsBars {
    /** The first of the highest; null when there is nothing */
    fun highest(values: List<Long>): Int? = values.indices.maxByOrNull { values[it] }?.takeIf { values[it] > 0 }

    /** The lines of the 30-day chart in hours, from 0 up: at least up to four, and no more than five of them */
    fun hours(days: List<StatsChartDay>): List<Int> {
        val most = (days.maxOfOrNull { maxOf(it.seconds, it.before) } ?: 0L).coerceAtLeast(4 * 3600L)
        val step = listOf(2, 4, 6, 8).firstOrNull { most <= it * 4L * 3600 } ?: 8
        val top = ((most + step * 3600L - 1) / (step * 3600L)).toInt()
        return List(top + 1) { it * step }
    }

    /** Which of [count] days is at [x], in a chart [width] wide whose days start at [start] */
    fun dayAt(x: Float, start: Float, width: Float, count: Int): Int? {
        if (count == 0 || width <= start) return null
        return ((x - start) / (width - start) * count).toInt().coerceIn(0, count - 1)
    }
}

/** One day of History as the page shows it */
internal data class StatsHistoryDay(val day: String, val seconds: Long, val rows: List<StatsRow>)

/**
 * History without what's on its way out: [lines] that are being deleted, [titles] that are being hidden. A row keeps what is
 * left of it, and the day's time follows.
 */
internal fun statsHistoryDays(history: StatsHistory, lines: Set<String>, titles: Set<String>): List<StatsHistoryDay> {
    val days = LinkedHashMap<String, MutableList<StatsRow>>()
    val gone = HashMap<String, Long>()
    for (row in history.rows) {
        val left = if (row.title.id in titles) emptyList() else row.lines.filterNot { it.id in lines }
        val shown = if (left.size == row.lines.size) row else row.copy(lines = left, seconds = left.sumOf { it.seconds })
        gone[row.day] = (gone[row.day] ?: 0L) + row.seconds - (if (left.isEmpty()) 0L else shown.seconds)
        if (left.isNotEmpty()) days.getOrPut(row.day) { mutableListOf() } += shown
    }
    return days.toList().map { (day, rows) ->
        StatsHistoryDay(day, ((history.days[day] ?: rows.sumOf { it.seconds }) - (gone[day] ?: 0L)).coerceAtLeast(0L), rows)
    }
}
