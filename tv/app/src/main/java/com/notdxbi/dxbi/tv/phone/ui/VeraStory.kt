package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.strings
import org.json.JSONObject

// The December story: its slides, what they say, which blocks draw them, and which one shows. Nothing of a screen here: the
// iPhone runs it too. The answer's shape is in vera/stats/contract.js (statsStory).

/** A title of that year; [year] is when it came out */
internal data class StoryTitle(val title: StatsTitle, val year: Int?, val genres: List<String>) {
    val id: String get() = title.id
}

internal data class StoryPlay(val id: String, val start: Long, val seconds: Long, val finished: Boolean, val season: Int?, val episode: Int?)
internal data class StoryEpisode(val season: Int?, val episode: Int?, val start: Long)
internal data class StoryGenre(val name: String, val seconds: Long, val titles: Int)

internal sealed interface StorySlide {
    data class Year(val watches: Int) : StorySlide
    data class Hours(val seconds: Long) : StorySlide
    /** [weekday]: 0 Monday … 6. [odd]: the only film of another day, and which day that was */
    data class Week(val weekday: Int, val films: Int, val of: Int, val odd: StatsTitle?, val oddWeekday: Int) : StorySlide
    /** [latest]: what ended at [end], the latest in a night. null: kept from this viewer */
    data class Clock(val hour: Int, val latest: StatsTitle?, val end: Long) : StorySlide
    data class Top(val title: StatsTitle, val count: Int, val seconds: Long) : StorySlide
    data class Binge(val title: StatsTitle, val episodes: List<StoryEpisode>) : StorySlide
    data class Genres(val genres: List<StoryGenre>) : StorySlide
    data class Oldest(val title: StatsTitle, val year: Int) : StorySlide
    data class Changed(val title: StatsTitle, val liked: Boolean) : StorySlide
    data class Left(val title: StatsTitle, val watched: Int, val aired: Int, val last: String) : StorySlide
    data class Actor(val name: String, val seconds: Long, val count: Int, val titles: List<StatsTitle>) : StorySlide
    data class Director(val name: String, val count: Int, val titles: List<StatsTitle>) : StorySlide
    data class End(val seconds: Long, val films: Int, val episodes: Int) : StorySlide
}

/** [titles]: most time first. [slides] and [plays] are never empty */
internal data class Story(val year: Int, val titles: List<StoryTitle>, val plays: List<StoryPlay>, val slides: List<StorySlide>) {
    private val byId = titles.associateBy { it.id }
    fun title(id: String): StoryTitle? = byId[id]
    /** The whole year's seconds, as on Your stats */
    val seconds: Long get() = slides.firstNotNullOfOrNull { (it as? StorySlide.Hours)?.seconds } ?: plays.sumOf { it.seconds }
}

internal object StoryAnswer {
    /** null: no answer, or there is no story (any more) */
    fun of(json: String?): Story? {
        val o = StatsAnswers.read(json)?.takeIf { it.optBoolean("ready") } ?: return null
        val titles = StatsAnswers.titles(o, "titles") { t, x -> StoryTitle(t, x.optInt("year").takeIf { it > 0 }, x.optJSONArray("genres").strings()) }
        val plays = o.optJSONArray("plays").objects().map {
            StoryPlay(it.optString("id"), it.optLong("start"), it.optLong("seconds"), it.optBoolean("finished"), number(it, "season"), number(it, "episode"))
        }
        val known = titles.associate { it.id to it.title }
        val slides = o.optJSONArray("slides").objects().mapNotNull { slide(it, known) }
        return if (slides.isEmpty() || plays.isEmpty()) null else Story(o.optInt("year"), titles, plays, slides)
    }

    private fun number(o: JSONObject, key: String): Int? = if (!o.has(key) || o.isNull(key)) null else o.optInt(key)

    /** (an id that isn't in the answer's titles was kept from this viewer: the numbers stay, a slide about that title goes) */
    private fun slide(o: JSONObject, known: Map<String, StatsTitle>): StorySlide? {
        val title = known[o.optString("id")]
        fun titles() = o.optJSONArray("titles").strings().mapNotNull(known::get)
        return when (o.optString("kind")) {
            "year" -> StorySlide.Year(o.optInt("watches"))
            "hours" -> StorySlide.Hours(o.optLong("seconds"))
            "week" -> {
                val odd = o.optJSONObject("odd")
                StorySlide.Week(o.optInt("weekday"), o.optInt("films"), o.optInt("of"), odd?.let { known[it.optString("id")] }, odd?.optInt("weekday") ?: 0)
            }
            "clock" -> {
                val latest = o.optJSONObject("latest")
                StorySlide.Clock(o.optInt("hour"), latest?.let { known[it.optString("id")] }, latest?.optLong("end") ?: 0L)
            }
            "top" -> title?.let { StorySlide.Top(it, o.optInt("count"), o.optLong("seconds")) }
            "binge" -> {
                val episodes = o.optJSONArray("episodes").objects().map { StoryEpisode(number(it, "season"), number(it, "episode"), it.optLong("start")) }
                title?.takeIf { episodes.size > 1 }?.let { StorySlide.Binge(it, episodes) }
            }
            "genres" -> o.optJSONArray("genres").objects().map { StoryGenre(it.optString("name"), it.optLong("seconds"), it.optInt("titles")) }
                .takeIf { it.isNotEmpty() }?.let(StorySlide::Genres)
            "oldest" -> title?.let { StorySlide.Oldest(it, o.optInt("year")) }
            "changed" -> title?.let { StorySlide.Changed(it, o.optJSONArray("opinions").objects().lastOrNull()?.optString("opinion") == "like") }
            "left" -> title?.let { StorySlide.Left(it, o.optInt("watched"), o.optInt("aired"), o.optString("last")) }?.takeIf { it.watched in 1 until it.aired }
            "actor" -> StorySlide.Actor(o.optString("name"), o.optLong("seconds"), o.optInt("count"), titles()).takeIf { it.titles.isNotEmpty() }
            // (they go round in a ring: one alone doesn't)
            "director" -> StorySlide.Director(o.optString("name"), o.optInt("count"), titles()).takeIf { it.titles.size > 1 }
            "end" -> StorySlide.End(o.optLong("seconds"), o.optInt("films"), o.optInt("episodes"))
            else -> null
        }
    }
}

/**
 * The blocks that play the whole story (StorySpec.lean): 80 to 160 of them, each with a play of the year. With more plays
 * than blocks a block stands for a few in a row, with fewer some plays have more than one block.
 */
internal class StoryBlocks(private val plays: List<StoryPlay>) {
    val count: Int = plays.size.coerceIn(80, 160)

    /** Where block [i]'s first play is in the year */
    fun first(i: Int): Int = if (count <= plays.size) (i.toLong() * plays.size / count).toInt() else i % plays.size
    fun play(i: Int): StoryPlay = plays[first(i)]

    /** The time it stands for: together the blocks have all of it */
    fun seconds(i: Int): Double =
        if (count <= plays.size) (first(i) until first(i + 1)).sumOf { plays[it].seconds.toDouble() }
        else plays[first(i)].seconds.toDouble() / ((count - 1 - first(i)) / plays.size + 1)

    /**
     * A block for each of [wanted]: one of that play, else one of the same title, else any that is left. When they run out
     * the rest has none (-1).
     */
    fun give(wanted: List<StoryPlay>): IntArray {
        val given = IntArray(wanted.size) { -1 }
        val free = (0 until count).toMutableSet()
        fun pass(fits: (Int, StoryPlay) -> Boolean) = wanted.forEachIndexed { n, play ->
            if (given[n] < 0) free.firstOrNull { fits(it, play) }?.let { given[n] = it; free -= it }
        }
        pass { i, play -> play(i) == play }
        pass { i, play -> play(i).id == play.id }
        pass { _, _ -> true }
        return given
    }
}

/**
 * Which slide shows, and what is open over it (StorySpec.lean): while the menu is open, or a picture of the slide is being
 * made, no tap moves it. A tap past the last one closes the story.
 */
internal data class StoryPlace(val at: Int = 0, val menu: Boolean = false, val making: Int? = null, val closed: Boolean = false) {
    private val busy get() = menu || making != null || closed

    fun next(slides: Int): StoryPlace = if (busy) this else if (at + 1 < slides) copy(at = at + 1) else copy(closed = true)
    fun back(): StoryPlace = if (busy) this else copy(at = (at - 1).coerceAtLeast(0))
    fun hold(): StoryPlace = if (busy) this else copy(menu = true)
    fun shut(): StoryPlace = copy(menu = false)
    /** Share or Download: [making] is the slide its picture is of */
    fun pick(): StoryPlace = if (menu) copy(menu = false, making = at) else this
    fun made(): StoryPlace = copy(making = null)
    fun slides(n: Int): StoryPlace = copy(at = at.coerceIn(0, (n - 1).coerceAtLeast(0)))
}

internal enum class StoryStyle {
    PLAIN,
    /** In the slide's own colour; in the small text strong */
    KEY,
    /** A title's logo, else its name */
    LOGO,
    /** A number that counts up, in the slide's own colour */
    COUNT,
}

internal data class StoryBit(val text: String, val style: StoryStyle = StoryStyle.PLAIN)

/** [lines]: the headline, line by line. [sub]: the small text */
internal class StorySay(val lines: List<List<StoryBit>>, val sub: List<StoryBit> = emptyList()) {
    /** What TalkBack reads */
    val spoken: String
        get() = (lines.joinToString(" ") { line -> line.joinToString("") { it.text } } + " " + sub.joinToString("") { it.text }).replace('\n', ' ').trim()
}

internal object StoryWords {
    private val DAYS = listOf("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")

    private fun plain(text: String) = StoryBit(text)
    private fun key(text: String) = StoryBit(text, StoryStyle.KEY)
    private fun logo(title: StatsTitle) = StoryBit(StatsWords.name(title), StoryStyle.LOGO)
    private fun line(vararg bits: StoryBit) = bits.toList()

    /** On Your stats: "Your 2026" */
    fun card(year: Int): Pair<String, String> = "Your $year" to "Slides about your year, here until 15 January."

    /** "Sat" under the week's towers */
    fun day(weekday: Int): String = DAYS[weekday].take(3)

    /** Under two hours a year is told in minutes */
    private fun hours(seconds: Long): Pair<Long, String> =
        if (seconds < 7200) ((seconds + 30) / 60).let { it to if (it == 1L) "minute" else "minutes" } else (seconds + 1800) / 3600 to "hours"

    fun of(slide: StorySlide, story: Story, clock: StatsClock): StorySay = when (slide) {
        is StorySlide.Year -> StorySay(
            listOf(line(plain("Your year,")), line(plain("block by block."))),
            // (outside of these the blocks aren't one for each)
            if (slide.watches in 80..160) line(key("${slide.watches} things watched"), plain(",\none block each.")) else line(key("${statsPlural(slide.watches, "thing")} watched.")),
        )
        is StorySlide.Hours -> {
            val (number, unit) = hours(slide.seconds)
            StorySay(
                listOf(line(StoryBit("$number", StoryStyle.COUNT), key(" $unit")), line(plain("without a break."))),
                line(plain("Press play on 1 January and you'd be done on "), key(done(slide.seconds, story.year, clock)), plain(".")),
            )
        }
        is StorySlide.Week -> StorySay(listOf(line(key(DAYS[slide.weekday]), plain(" is")), line(plain("film night."))), week(slide))
        is StorySlide.Clock -> StorySay(
            listOf(line(plain("You press play")), line(plain("at "), key(StatsWords.hour(slide.hour, clock.hours24)), plain("."))),
            if (slide.latest == null) emptyList() else line(
                plain("The latest you finished was "), key(StatsWords.clock(clock.minuteOfDay(slide.end), clock.hours24)), plain(", with "),
                key(StatsWords.name(slide.latest)), plain("."),
            ),
        )
        is StorySlide.Top -> StorySay(
            when {
                !slide.title.film && slide.count > 0 -> listOf(line(key(statsPlural(slide.count, "episode"))), line(plain("of "), logo(slide.title)))
                slide.title.film && slide.count > 1 -> listOf(line(key(if (slide.count == 2) "Twice:" else "${slide.count} times:")), line(logo(slide.title)))
                else -> listOf(line(plain("Number one was")), line(logo(slide.title)))
            },
            line(key(StatsWords.time(slide.seconds)), plain(" of your year.")),
        )
        is StorySlide.Binge -> {
            val more = slide.episodes.size - 1
            StorySay(listOf(line(plain("“One more")), line(plain("episode.”")), line(key(if (more == 1) "Once." else "$more times."))))
        }
        is StorySlide.Genres -> {
            val first = slide.genres[0]
            val part = if (first.seconds < 7200) "${StatsWords.time(first.seconds)} of your ${StatsWords.rounded(story.seconds)}"
                else "${hours(first.seconds).first} of your ${hours(story.seconds).first} hours"
            StorySay(listOf(line(key(first.name), plain(" is")), line(plain("your thing."))), line(key(part), plain(", in ${statsPlural(first.titles, "title")}.")))
        }
        is StorySlide.Oldest -> StorySay(
            listOf(line(plain("Your oldest film")), line(plain("was "), key(StatsWords.name(slide.title)), plain("."))),
            line(plain("From ${slide.year}, "), key(statsPlural(story.year - slide.year, "year")), plain(" before you pressed play.")),
        )
        is StorySlide.Changed -> StorySay(listOf(line(plain("You changed")), line(plain("your mind about")), line(logo(slide.title))))
        is StorySlide.Left -> StorySay(
            listOf(line(logo(slide.title), plain(" is")), line(plain("still waiting."))),
            line(
                plain("You stopped at "), key("${slide.watched} of ${statsPlural(slide.aired, "episode")}"), plain(", on "),
                key(StatsWords.date(slide.last, story.year)), plain("."),
            ),
        )
        is StorySlide.Actor -> StorySay(
            listOf(line(plain("You kept seeing")), line(key("${slide.name}."))),
            line(key(statsPlural(slide.count, "title")), plain(", ${StatsWords.time(slide.seconds)} together.")),
        )
        is StorySlide.Director -> StorySay(
            listOf(line(key(statsPlural(slide.count, "film")), plain(" by")), line(plain("${slide.name}."))),
            line(plain("Nobody else got you back that often.")),
        )
        is StorySlide.End -> {
            val (number, unit) = hours(slide.seconds)
            val parts = listOfNotNull(
                number to unit, slide.films.takeIf { it > 0 }?.let { it.toLong() to if (it == 1) "film" else "films" },
                slide.episodes.takeIf { it > 0 }?.let { it.toLong() to if (it == 1) "episode" else "episodes" },
            )
            StorySay(
                listOf(line(plain("That was")), line(key("your ${story.year}."))),
                parts.flatMapIndexed { i, (n, what) -> line(key("$n"), plain(" $what" + if (i < parts.size - 1) ", " else "")) },
            )
        }
    }

    /** When a year watched back to back would be over: "6 January at 09:00" */
    private fun done(seconds: Long, year: Int, clock: StatsClock): String {
        var left = (seconds / 86_400).toInt()
        var month = 1
        while (month < 12 && left >= monthDays(year, month)) left -= monthDays(year, month++)
        return "${left + 1} ${StatsWords.monthNames()[month - 1]} at ${StatsWords.clock((seconds % 86_400 / 60).toInt(), clock.hours24)}"
    }

    private fun week(slide: StorySlide.Week): List<StoryBit> = when {
        slide.films == slide.of -> line(key("All ${slide.of} of your films."))
        slide.odd == null -> line(key("${slide.films} of your ${slide.of} films."))
        else -> line(key("${slide.films} of your ${slide.of} films."), plain(" ${StatsWords.name(slide.odd)} couldn't wait and got a ${DAYS[slide.oddWeekday]}."))
    }

    private fun monthDays(year: Int, month: Int): Int = if (month == 12) 31 else StatsDate(year, month + 1, 1).number - StatsDate(year, month, 1).number
}
