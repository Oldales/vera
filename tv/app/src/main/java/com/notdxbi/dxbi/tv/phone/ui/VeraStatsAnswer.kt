package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.strings
import com.notdxbi.dxbi.tv.phone.text
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

// What the Stats and History pages show, read from vera/stats/api.js's answers (the shapes and what each field means are
// in vera/stats/contract.js, BRIDGE ANSWERS). Days are "YYYY-MM-DD", durations whole seconds.

/** [name] is "" for a hidden title nothing knows any more */
internal data class StatsTitle(val id: String, val type: String, val name: String, val poster: String? = null) {
    val film: Boolean get() = type == "movie"
    fun card() = Title(id = id, type = type, name = name, poster = poster ?: statsPoster(id))
}

private fun statsPoster(id: String) = if (id.startsWith("tt")) "https://images.metahub.space/poster/medium/$id/img" else null

/** Watch stats is off; nothing here yet and the first look at the server isn't done; the server has no room for more */
internal data class StatsFlags(val off: Boolean = false, val loading: Boolean = false, val full: Boolean = false)

internal data class StatsTop(val title: StatsTitle, val count: Int, val seconds: Long, val estimated: Boolean)
internal data class StatsPerson(val name: String, val seconds: Long, val titles: List<String>, val estimated: Boolean)
internal data class StatsGenre(val name: String, val seconds: Long, val browseType: String?, val browseGenre: String?)
internal data class StatsDecade(val decade: Int, val films: Int)
internal data class StatsChartDay(val day: String, val seconds: Long, val before: Long)
internal data class StatsBinge(val id: String, val day: String, val episodes: Int, val seconds: Long)
/** A film: how far it got ([seconds]). A show: [watched] of [aired] episodes */
internal data class StatsDropped(val title: StatsTitle, val last: String, val seconds: Long, val watched: Int, val aired: Int)

/** One year, or all time ([year] null) */
internal data class StatsPage(
    val flags: StatsFlags,
    val year: Int?,
    val years: List<Int>,
    val since: String,
    val seconds: Long,
    val estimatedSeconds: Long,
    val films: Int,
    val episodes: Int,
    /** null: a finished year has none */
    val streak: Int?,
    val longestStreak: Int,
    val days: List<StatsChartDay>,
    /** A finished year's twelve, instead of [days] */
    val months: List<Long>,
    val top: List<StatsTop>,
    val liked: List<StatsTitle>,
    val actors: List<StatsPerson>,
    val directors: List<StatsPerson>,
    val genres: List<StatsGenre>,
    val decades: List<StatsDecade>,
    val hours: List<Long>,
    val weekdays: List<Long>,
    val binge: StatsBinge?,
    val again: List<String>,
    val dropped: List<StatsDropped>,
    val weekStart: Int,
    /** The year whose December story is out (VeraStory.kt), on its own page and on this year's */
    val story: Int? = null,
) {
    private val byId = top.associateBy({ it.title.id }, { it.title })
    /** The answer names its other titles by id: one that isn't in [top] isn't shown */
    fun title(id: String): StatsTitle? = byId[id]
    /** Nothing to show for it. (Early in January the last 30 days can still have some.) */
    val empty: Boolean get() = seconds == 0L && top.isEmpty() && liked.isEmpty() && days.none { it.seconds > 0 }
}

internal data class StatsLine(val id: String, val season: Int?, val episode: Int?, val start: Long, val end: Long, val seconds: Long, val finished: Boolean)

/** What was watched of one title on one day */
internal data class StatsRow(
    val title: StatsTitle,
    val day: String,
    val seconds: Long,
    /** "like" or "dislike": what was said that day */
    val opinion: String?,
    /** "like", "dislike" or "": the title's own now. null: it can't have one here */
    val rating: String?,
    val lines: List<StatsLine>,
) {
    val key: String get() = "$day ${title.id}"
}

internal data class StatsImported(val title: StatsTitle, val count: Int, val seconds: Long)

internal data class StatsHistory(
    val flags: StatsFlags,
    val rows: List<StatsRow>,
    /** Each day's whole time, also of rows that come with the next answer */
    val days: Map<String, Long>,
    /** "" when there is no more */
    val next: String,
    val watches: Int,
    val since: String,
    val imported: List<StatsImported>,
    val hidden: List<StatsTitle>,
) {
    /** With [more], the answer to [next]: a row it has too is the newer one */
    fun plus(more: StatsHistory): StatsHistory {
        val newer = more.rows.map { it.key }.toSet()
        return copy(flags = more.flags, rows = rows.filterNot { it.key in newer } + more.rows, days = days + more.days, next = more.next)
    }
}

/** The best films of ten years: not seen yet, best rated first, and those that were seen */
internal data class StatsDecadeTitles(val items: List<StatsTitle>, val seen: List<StatsTitle>)

/** How an edit went: null when it worked */
internal enum class StatsRefusal { OFF, FULL, FAILED }

/** What Delete all history says when the page's [answer] isn't a yes; empty when it's done */
internal fun deleteHistoryError(answer: String?): String = when {
    answer == null -> "Vera isn't ready yet. Try again in a moment."
    StatsAnswers.refusal(answer) == null -> ""
    else -> "Vera couldn't delete it. Try again in a moment."
}

internal object StatsAnswers {
    /** [weekStart]: the one it was asked with, 0 Sunday … 6 */
    fun page(json: String?, weekStart: Int): StatsPage? {
        val o = read(json)?.takeIf { it.optInt("v") == 3 } ?: return null
        val totals = o.optJSONObject("totals") ?: return null
        val chart = o.optJSONObject("chart")
        val people = o.optJSONObject("people")
        val habits = o.optJSONObject("habits")
        return StatsPage(
            flags = flags(o),
            year = o.optInt("year").takeIf { it > 0 },
            years = numbers(o.optJSONArray("years")).map { it.toInt() },
            since = o.text("since").orEmpty(),
            seconds = totals.optLong("seconds"),
            estimatedSeconds = totals.optLong("estimatedSeconds"),
            films = totals.optInt("films"),
            episodes = totals.optInt("episodes"),
            streak = if (totals.has("streak")) totals.optInt("streak") else null,
            longestStreak = totals.optInt("longestStreak"),
            days = chart?.optJSONArray("days").objects().map { StatsChartDay(it.optString("day"), it.optLong("seconds"), it.optLong("before")) },
            months = numbers(chart?.optJSONArray("months")),
            top = titles(o, "topTitles") { t, x -> StatsTop(t, x.optInt("count"), x.optLong("seconds"), x.optBoolean("estimated")) },
            liked = titles(o, "liked") { t, _ -> t },
            actors = persons(people?.optJSONArray("actors")),
            directors = persons(people?.optJSONArray("directors")),
            genres = o.optJSONArray("genres").objects().map {
                val browse = it.optJSONObject("browse")
                StatsGenre(it.optString("name"), it.optLong("seconds"), browse?.text("type"), browse?.text("genre"))
            },
            decades = o.optJSONArray("decades").objects().map { StatsDecade(it.optInt("decade"), it.optInt("films")) },
            hours = numbers(habits?.optJSONArray("hours")),
            weekdays = numbers(habits?.optJSONArray("weekdays")),
            binge = habits?.optJSONObject("binge")?.let { StatsBinge(it.optString("id"), it.optString("day"), it.optInt("episodes"), it.optLong("seconds")) },
            again = habits?.optJSONArray("again").strings(),
            dropped = titles(o, "dropped") { t, x -> StatsDropped(t, x.optString("last"), x.optLong("seconds"), x.optInt("watched"), x.optInt("aired")) },
            weekStart = weekStart,
            story = o.optInt("story").takeIf { it > 0 },
        )
    }

    fun history(json: String?): StatsHistory? {
        val o = read(json) ?: return null
        val rows = o.optJSONArray("rows") ?: return null
        val days = o.optJSONObject("days")
        return StatsHistory(
            flags = flags(o),
            rows = rows.objects().mapNotNull { row ->
                title(row)?.let {
                    StatsRow(
                        it, row.optString("day"), row.optLong("seconds"),
                        opinion = row.text("opinion"),
                        rating = if (row.isNull("rating")) null else row.optString("rating"),
                        lines = row.optJSONArray("lines").objects().map(::line),
                    )
                }
            },
            days = days?.keys()?.asSequence()?.toList().orEmpty().associateWith { days?.optLong(it) ?: 0L },
            next = o.text("next").orEmpty(),
            watches = o.optInt("watches"),
            since = o.text("since").orEmpty(),
            imported = titles(o, "imported") { t, x -> StatsImported(t, x.optInt("count"), x.optLong("seconds")) },
            hidden = titles(o, "hidden") { t, _ -> t },
        )
    }

    fun decade(json: String?): StatsDecadeTitles? {
        val o = read(json)?.takeIf { it.optJSONArray("items") != null } ?: return null
        return StatsDecadeTitles(titles(o, "items") { t, _ -> t }, titles(o, "seen") { t, _ -> t })
    }

    /** What an edit's answer says went wrong; null: it's done */
    fun refusal(json: String?): StatsRefusal? {
        val o = read(json) ?: return StatsRefusal.FAILED
        if (o.optBoolean("ok")) return null
        return when (o.optString("reason")) {
            "off" -> StatsRefusal.OFF
            "full" -> StatsRefusal.FULL
            else -> StatsRefusal.FAILED
        }
    }

    fun read(json: String?): JSONObject? = try {
        json?.let(::JSONObject)
    } catch (_: JSONException) {
        null
    }

    private fun flags(o: JSONObject) = StatsFlags(o.optBoolean("off"), o.optBoolean("loading"), o.optBoolean("full"))

    private fun title(o: JSONObject): StatsTitle? {
        val id = o.text("id") ?: return null
        return StatsTitle(id, o.text("type") ?: "movie", o.text("name").orEmpty(), o.text("poster"))
    }

    fun <T> titles(o: JSONObject, key: String, made: (StatsTitle, JSONObject) -> T): List<T> =
        o.optJSONArray(key).objects().mapNotNull { x -> title(x)?.let { made(it, x) } }

    private fun persons(list: JSONArray?) = list.objects().map {
        StatsPerson(it.optString("name"), it.optLong("seconds"), it.optJSONArray("titles").strings(), it.optBoolean("estimated"))
    }

    private fun line(o: JSONObject) = StatsLine(
        id = o.optString("id"),
        season = if (o.isNull("season")) null else o.optInt("season"),
        episode = if (o.isNull("episode")) null else o.optInt("episode"),
        start = o.optLong("start"),
        end = o.optLong("end"),
        seconds = o.optLong("seconds"),
        finished = o.optBoolean("finished"),
    )

    private fun numbers(list: JSONArray?): List<Long> = if (list == null) emptyList() else (0 until list.length()).map { list.optLong(it) }
}
