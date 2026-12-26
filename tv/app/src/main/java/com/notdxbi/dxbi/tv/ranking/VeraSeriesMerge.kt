package com.notdxbi.dxbi.tv.ranking

import org.json.JSONArray
import org.json.JSONObject
import java.text.Normalizer
import java.util.Locale

/**
 * Series merge (REV 205): Cinemeta keeps some franchises under one IMDb id (the parent, e.g. tt0106064
 * "Mighty Morphin Power Rangers", 31 seasons) while also listing parts of it under their own ids (splits, e.g.
 * tt0175059 "Power Rangers Lost Galaxy" = the parent's season 7). This is the pure rule that decides whether a
 * show is a split of another, maps its episodes onto the parent's, picks which addon's episode list a Title page
 * uses and fills that list's gaps from the others.
 *
 * Specified and proved in `vera/proofs/SeriesMergeSpec.lean` (episode map injective, thresholds, placeholder
 * titles never confirm, most-episodes choice with stable ties, gap fill never overwrites, reads the first entry
 * for an episode and only touches equal-count seasons, a matched split episode opens its own parent episode).
 * Keep it free of Android imports, and of java.time (minSdk 24, no desugaring), so both flavors' JVM tests run
 * it (`VeraSeriesMergeTest`).
 */
object VeraSeriesMerge {

    /** At least this many split episodes must map onto the parent (`SeriesMerge.minMatched`). */
    const val MIN_MATCHED = 4

    /**
     * Titles must confirm at least this many matched pairs, and at least half of all of them (`minConfirmed`):
     * a daily show and its same-day companion ("Today" and "Today with Hoda & Jenna") share every release day
     * but not their titles.
     */
    const val MIN_CONFIRMED = 4

    data class Ep(val id: String, val season: Int, val episode: Int, val day: Long?, val title: List<String>?)

    data class Show(val id: String, val name: String, val startYear: Int?, val eps: List<Ep>)

    /** What the matcher counted for one split against one parent (`SeriesMerge.Counts`). */
    data class Counts(
        val splitEps: Int,
        val dated: Int,
        val matched: Int,
        val bothTitled: Int,
        val confirmed: Int,
        val parentEps: Int,
        val sameId: Boolean,
    )

    /**
     * A split's verdict: [map] takes each matched split episode id to the parent's; [season] and [videoId] are the
     * parent season and episode the split starts at.
     */
    data class Verdict(
        val splitId: String,
        val parentId: String,
        val season: Int,
        val videoId: String,
        val map: Map<String, String>,
    ) {
        fun toJson(): JSONObject = JSONObject()
            .put("split", splitId)
            .put("parent", parentId)
            .put("season", season)
            .put("video", videoId)
            .put("map", JSONObject().also { o -> map.forEach { (k, v) -> o.put(k, v) } })

        companion object {
            fun fromJson(o: JSONObject?): Verdict? {
                if (o == null) return null
                val split = o.optString("split").ifEmpty { return null }
                val parent = o.optString("parent").ifEmpty { return null }
                val video = o.optString("video").ifEmpty { return null }
                val m = o.optJSONObject("map") ?: JSONObject()
                val map = HashMap<String, String>()
                for (k in m.keys()) m.optString(k).takeIf { it.isNotEmpty() }?.let { map[k] = it }
                return Verdict(split, parent, o.optInt("season", 1), video, map)
            }
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Reading an addon's meta
    // ---------------------------------------------------------------------------------------------

    private val MARKS_RE = Regex("\\p{M}+")
    private val NON_ALNUM_RE = Regex("[^a-z0-9]+")
    private val YEAR_RE = Regex("(\\d{4})")
    private val DAY_RE = Regex("^(\\d{4}-\\d{2}-\\d{2})")
    private val SEASON_EP_FROM_ID_RE = Regex(":(\\d+):(\\d+)$")
    private val ROMAN = mapOf("i" to "1", "ii" to "2", "iii" to "3", "iv" to "4", "v" to "5", "vi" to "6", "vii" to "7", "viii" to "8", "ix" to "9", "x" to "10")
    private val WORDS = mapOf("one" to "1", "two" to "2", "three" to "3", "four" to "4", "five" to "5", "six" to "6", "seven" to "7", "eight" to "8", "nine" to "9", "ten" to "10",
        "eleven" to "11", "twelve" to "12", "thirteen" to "13", "fourteen" to "14", "fifteen" to "15", "sixteen" to "16",
        "seventeen" to "17", "eighteen" to "18", "nineteen" to "19", "twenty" to "20")
    private val TITLE_STOP = setOf("part", "pt", "chapter", "the", "a", "an", "and", "of")
    private val NAME_STOP = setOf("the", "and", "of", "a", "an", "series", "show", "season", "part", "new", "tv")

    private fun JSONObject.text(key: String): String? =
        if (isNull(key)) null else optString(key, "").trim().ifEmpty { null }

    private fun JSONObject.int(key: String): Int? {
        if (isNull(key)) return null
        return when (val v = opt(key)) {
            is Number -> v.toInt()
            is String -> v.trim().toIntOrNull()
            else -> null
        }
    }

    /**
     * `2023-04-14T00:00:00.000Z` → its epoch day, or null (plain yyyy-MM-dd arithmetic, Howard Hinnant's days
     * from civil: java.time needs Android 8 and phones from Android 7 are supported).
     */
    fun dayOf(raw: String?): Long? {
        val m = DAY_RE.find(raw?.trim() ?: return null) ?: return null
        val (yr, mo, d) = m.groupValues[1].split('-')
        val month = mo.toLong()
        val day = d.toLong()
        if (month !in 1..12 || day < 1 || day > daysIn(yr.toLong(), month)) return null
        val y = yr.toLong() - if (month <= 2) 1 else 0
        val era = Math.floorDiv(y, 400L)
        val yoe = y - era * 400
        val doy = (153 * (if (month > 2) month - 3 else month + 9) + 2) / 5 + day - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097 + doe - 719468
    }

    private fun daysIn(year: Long, month: Long): Long = when (month) {
        2L -> if ((year % 4 == 0L && year % 100 != 0L) || year % 400 == 0L) 29 else 28
        4L, 6L, 9L, 11L -> 30
        else -> 31
    }

    /** The year of an epoch day (civil from days, the inverse of [dayOf]). */
    fun yearOfDay(epochDay: Long): Int {
        val z = epochDay + 719468
        val era = Math.floorDiv(z, 146097L)
        val doe = z - era * 146097
        val yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
        val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        val mp = (5 * doy + 2) / 153
        val month = if (mp < 10) mp + 3 else mp - 9
        return (yoe + era * 400 + if (month <= 2) 1 else 0).toInt()
    }

    /** An epoch day as yyyy-MM-dd (civil from days, the inverse of [dayOf]). */
    fun isoOfDay(epochDay: Long): String {
        val z = epochDay + 719468
        val era = Math.floorDiv(z, 146097L)
        val doe = z - era * 146097
        val yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
        val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        val mp = (5 * doy + 2) / 153
        val d = doy - (153 * mp + 2) / 5 + 1
        val m = if (mp < 10) mp + 3 else mp - 9
        val y = yoe + era * 400 + (if (m <= 2) 1 else 0)
        return "%04d-%02d-%02d".format(Locale.ROOT, y, m, d)
    }

    /** Today's epoch day in UTC. */
    fun todayEpochDay(nowMs: Long = System.currentTimeMillis()): Long = Math.floorDiv(nowMs, 86_400_000L)

    private fun fold(raw: String): String =
        MARKS_RE.replace(Normalizer.normalize(raw, Normalizer.Form.NFD), "").lowercase(Locale.ROOT)
            .replace("&", " and ").replace(APOSTROPHE_RE, "")

    private val APOSTROPHE_RE = Regex("['’‘`´]")

    private val PLACEHOLDER_WORDS = setOf(
        "episode", "episodes", "ep", "eps", "chapter", "part", "pt", "dated", "date", "day", "no", "nr", "number",
        "show", "folge", "episodio", "capitulo", "episodi", "aflevering",
        "jan", "january", "feb", "february", "mar", "march", "apr", "april", "may", "jun", "june", "jul", "july",
        "aug", "august", "sep", "sept", "september", "oct", "october", "nov", "november", "dec", "december",
        "mon", "monday", "tue", "tues", "tuesday", "wed", "wednesday", "thu", "thur", "thurs", "thursday",
        "fri", "friday", "sat", "saturday", "sun", "sunday",
    )
    private val ORDINAL_RE = Regex("^\\d+(st|nd|rd|th)$")

    /**
     * A word that carries nothing about which episode it is (`SeriesMerge.normWords`' `generic`): "episode",
     * "dated", a month or weekday, a number or an ordinal.
     */
    fun isPlaceholderWord(w: String): Boolean =
        w in PLACEHOLDER_WORDS || w.all(Char::isDigit) || ORDINAL_RE.matches(w)

    /**
     * An episode title as comparable words: accents, case and punctuation dropped, roman numerals and number words
     * as digits, filler words gone. Null when blank or made only of placeholder words ("Episode 5", "Episode dated
     * 4 March 2021", "Chapter 3", a bare date: `SeriesMerge.normWords`), which can't confirm anything.
     */
    fun normTitle(raw: String?): List<String>? {
        if (raw.isNullOrBlank()) return null
        val words = fold(raw).split(NON_ALNUM_RE).filter { it.isNotEmpty() }
            .map { w -> ROMAN[w] ?: WORDS[w] ?: if (w.all { it.isDigit() }) w.trimStart('0').ifEmpty { "0" } else w }
            .filter { it !in TITLE_STOP }
        return if (words.all(::isPlaceholderWord)) null else words
    }

    /** Same words, or at least 3/4 of the words in common (Jaccard). */
    fun titlesAgree(a: List<String>, b: List<String>): Boolean {
        if (a == b) return true
        val sa = a.toSet()
        val sb = b.toSet()
        val inter = sa.count { it in sb }
        val union = (sa + sb).size
        return union > 0 && inter * 4 >= union * 3
    }

    fun nameWords(name: String): List<String> =
        fold(name).split(NON_ALNUM_RE).filter { it.length >= 3 && it !in NAME_STOP }

    fun startYear(meta: JSONObject): Int? =
        (meta.text("year") ?: meta.text("releaseInfo"))?.let { YEAR_RE.find(it)?.groupValues?.get(1)?.toIntOrNull() }

    /**
     * A `/meta` answer's episodes (raw or Vera-normalized: season/episode, title|name, released|firstAired), as the
     * show asked for: [id] is the id that was requested, whatever id the answer carries (an addon may answer with
     * another id, and the verdicts and caches are keyed by the requested one).
     */
    fun showOf(meta: JSONObject, id: String): Show {
        val eps = ArrayList<Ep>()
        val videos = meta.optJSONArray("videos") ?: JSONArray()
        for (i in 0 until videos.length()) {
            val v = videos.optJSONObject(i) ?: continue
            val vid = v.text("id") ?: continue
            val fromId = SEASON_EP_FROM_ID_RE.find(vid)
            val season = v.int("season") ?: fromId?.groupValues?.get(1)?.toIntOrNull() ?: continue
            val episode = v.int("episode") ?: v.int("number") ?: fromId?.groupValues?.get(2)?.toIntOrNull() ?: continue
            val day = dayOf(v.text("released") ?: v.text("firstAired"))
            eps += Ep(vid, season, episode, day, normTitle(v.text("title") ?: v.text("name")))
        }
        val year = startYear(meta) ?: eps.mapNotNull { it.day }.minOrNull()?.let { yearOfDay(it) }
        return Show(id, meta.text("name") ?: id, year, eps)
    }

    // ---------------------------------------------------------------------------------------------
    // Episode map and verdict
    // ---------------------------------------------------------------------------------------------

    /**
     * Injective map of split episode index → parent episode index (`SeriesMerge.matchAll`: injective for any
     * candidate order). Candidates, best first: same day with agreeing titles; same day with a title missing; a
     * day apart with agreeing titles (an addon a time zone off); same day with titles that disagree. Within one of
     * those, identical titles first, then a special with a special and a regular episode with a regular one (a
     * premiere aired the day of a special), then list order. Each is taken unless either side is used.
     */
    fun matchEpisodes(split: List<Ep>, parent: List<Ep>): List<Pair<Int, Int>> {
        val byDay = HashMap<Long, MutableList<Int>>()
        parent.forEachIndexed { j, e -> e.day?.let { byDay.getOrPut(it) { ArrayList() }.add(j) } }
        data class Cand(val prio: Int, val exact: Boolean, val sameKind: Boolean, val i: Int, val j: Int)
        val cands = ArrayList<Cand>()
        split.forEachIndexed { i, s ->
            val d = s.day ?: return@forEachIndexed
            for (dd in longArrayOf(d - 1, d, d + 1)) {
                for (j in byDay[dd].orEmpty()) {
                    val p = parent[j]
                    val agree = s.title != null && p.title != null && titlesAgree(s.title, p.title)
                    val prio = when {
                        dd == d && agree -> 0
                        dd == d && (s.title == null || p.title == null) -> 1
                        dd != d && agree -> 2
                        dd == d -> 3
                        else -> continue
                    }
                    val exact = s.title != null && s.title == p.title
                    cands += Cand(prio, exact, (s.season == 0) == (p.season == 0), i, j)
                }
            }
        }
        cands.sortWith(compareBy<Cand>({ it.prio }, { !it.exact }, { !it.sameKind }, { it.i }, { it.j }))
        val usedI = HashSet<Int>()
        val usedJ = HashSet<Int>()
        val out = ArrayList<Pair<Int, Int>>()
        for (c in cands) {
            if (c.i in usedI || c.j in usedJ) continue
            usedI += c.i
            usedJ += c.j
            out += c.i to c.j
        }
        return out
    }

    /** `SeriesMerge.accepts`. */
    fun accepts(c: Counts): Boolean =
        !c.sameId &&
            MIN_MATCHED <= c.matched &&
            c.dated * 4 <= c.matched * 5 &&
            c.splitEps <= c.dated * 2 &&
            c.bothTitled <= c.confirmed * 2 &&
            MIN_CONFIRMED <= c.confirmed &&
            c.matched <= c.confirmed * 2 &&
            c.splitEps < c.parentEps

    fun counts(split: Show, parent: Show, pairs: List<Pair<Int, Int>>): Counts {
        var both = 0
        var confirmed = 0
        for ((i, j) in pairs) {
            val s = split.eps[i]
            val p = parent.eps[j]
            if (s.title != null && p.title != null) {
                both++
                if (titlesAgree(s.title, p.title)) confirmed++
            }
        }
        return Counts(
            splitEps = split.eps.size,
            dated = split.eps.count { it.day != null },
            matched = pairs.size,
            bothTitled = both,
            confirmed = confirmed,
            parentEps = parent.eps.size,
            sameId = split.id == parent.id,
        )
    }

    /** [split] as a part of [parent], or null when the thresholds don't hold. */
    fun judge(split: Show, parent: Show): Verdict? {
        if (split.id == parent.id || split.eps.isEmpty()) return null
        val pairs = matchEpisodes(split.eps, parent.eps)
        if (!accepts(counts(split, parent, pairs))) return null
        // where the split starts: its first regular episode's parent episode (specials only when nothing else)
        val start = pairs.minWithOrNull(
            compareBy<Pair<Int, Int>>(
                { split.eps[it.first].season == 0 },
                { parent.eps[it.second].season == 0 },
                { split.eps[it.first].season },
                { split.eps[it.first].episode },
            ),
        ) ?: return null
        val startEp = parent.eps[start.second]
        val map = LinkedHashMap<String, String>()
        for ((i, j) in pairs) map[split.eps[i].id] = parent.eps[j].id
        return Verdict(split.id, parent.id, startEp.season, startEp.id, map)
    }

    // ---------------------------------------------------------------------------------------------
    // Search: parent candidates, shortened queries, collapse
    // ---------------------------------------------------------------------------------------------

    /** [parentName] could hold [splitName]: it started earlier and they share a significant word. */
    fun isParentCandidate(splitName: String, splitYear: Int?, parentName: String, parentYear: Int?): Boolean {
        if (splitYear == null || parentYear == null || parentYear >= splitYear) return false
        return sharesNameWord(splitName, parentName)
    }

    /** The two names share a significant word ([nameWords]) */
    fun sharesNameWord(a: String, b: String): Boolean {
        val words = nameWords(a).toSet()
        return nameWords(b).any { it in words }
    }

    /**
     * Up to [max] shorter searches that may find the parent: the name with words dropped from its end, skipping
     * ones that end on a filler word ("Pokémon Horizons: The Series" → "Pokémon Horizons", "Pokémon").
     */
    fun shortQueries(name: String, max: Int = 2): List<String> {
        val words = Regex("[\\p{L}\\p{Nd}\\p{Nl}\\p{No}'’]+").findAll(name).map { it.value }.toList()
        val out = ArrayList<String>()
        for (n in words.size - 1 downTo 1) {
            val last = fold(words[n - 1])
            if (last in NAME_STOP || last.length < 3) continue
            out += words.take(n).joinToString(" ")
            if (out.size >= max) break
        }
        return out
    }

    /**
     * One Search entry after the collapse: the result at [index] stands for its show. [via] is the split's verdict
     * when the entry is a parent that wasn't itself among the results (it is labelled with the split's season and
     * opens on it); null when the result is shown as itself.
     */
    data class Entry(val index: Int, val via: Verdict?)

    /**
     * Search collapse (`SeriesMerge.collapse`): walks [ids] in rank order; a split known to [verdictOf] stands for
     * its parent, everything else for itself. Each show is kept once, at its best rank, so every split gives way to
     * its parent and all splits of one parent become one entry. A parent that is among the results is shown as
     * itself at that best rank; otherwise the best-ranked split carries it.
     */
    fun collapse(ids: List<String>, verdictOf: (String) -> Verdict?): List<Entry> {
        val firstIndex = HashMap<String, Int>()
        ids.forEachIndexed { i, id -> firstIndex.putIfAbsent(id, i) }
        val seen = HashSet<String>()
        val out = ArrayList<Entry>(ids.size)
        ids.forEachIndexed { i, id ->
            val v = verdictOf(id)?.takeIf { it.splitId == id && it.parentId != id }
            val key = v?.parentId ?: id
            if (!seen.add(key)) return@forEachIndexed
            val parentAt = if (v != null) firstIndex[v.parentId] else null
            out += when {
                v == null -> Entry(i, null)
                parentAt != null -> Entry(parentAt, null)
                else -> Entry(i, v)
            }
        }
        return out
    }

    /**
     * The Search label of a parent shown through its split: its season only ("Season 7"), never the split's name
     * (`SeriesMerge.searchLabel`).
     */
    fun searchLabel(v: Verdict): String = "Season ${v.season}"

    /** Where opening the split's [videoId] (null: the show itself) lands on the parent's page (`parentVideoFor`). */
    fun parentVideoFor(v: Verdict, videoId: String?): String = videoId?.let { v.map[it] } ?: v.videoId

    // ---------------------------------------------------------------------------------------------
    // Title page: most episodes, gaps filled
    // ---------------------------------------------------------------------------------------------

    /** Index of the largest count, the earliest on ties (`SeriesMerge.pick`); 0 for none. */
    fun pickMost(counts: List<Int>): Int {
        var best = 0
        for (i in 1 until counts.size) if (counts[i] > counts[best]) best = i
        return best
    }

    /** The episode fields another addon may fill: (field in the chosen list, fields read from the other). */
    val FILL_FIELDS: List<Pair<String, List<String>>> = listOf(
        "overview" to listOf("overview", "description"),
        "thumbnail" to listOf("thumbnail"),
        "released" to listOf("released", "firstAired"),
    )

    private fun seasonEp(v: JSONObject): Pair<Int, Int>? {
        val fromId = v.text("id")?.let { SEASON_EP_FROM_ID_RE.find(it) }
        val s = v.int("season") ?: fromId?.groupValues?.get(1)?.toIntOrNull() ?: return null
        val e = v.int("episode") ?: v.int("number") ?: fromId?.groupValues?.get(2)?.toIntOrNull() ?: return null
        return s to e
    }

    /**
     * Fills blank episode fields of [mine] (changed in place) from [theirs], matched by season and episode number,
     * only in seasons where both list as many episodes (`SeriesMerge.fillSeason`). Never overwrites a value.
     * Returns how many fields it filled.
     */
    fun fillGaps(mine: JSONArray, theirs: JSONArray): Int {
        fun bySeason(arr: JSONArray): Map<Int, List<Pair<Int, JSONObject>>> {
            val out = HashMap<Int, MutableList<Pair<Int, JSONObject>>>()
            for (i in 0 until arr.length()) {
                val v = arr.optJSONObject(i) ?: continue
                val (s, e) = seasonEp(v) ?: continue
                out.getOrPut(s) { ArrayList() }.add(e to v)
            }
            return out
        }
        val mineBy = bySeason(mine)
        val theirsBy = bySeason(theirs)
        var filled = 0
        for ((season, eps) in mineBy) {
            val other = theirsBy[season] ?: continue
            if (other.size != eps.size) continue
            // (the first entry for an episode number fills, as `SeriesMerge.lookup`'s find?)
            val otherByEp = HashMap<Int, JSONObject>()
            for ((e, o) in other) otherByEp.putIfAbsent(e, o)
            for ((e, v) in eps) {
                val o = otherByEp[e] ?: continue
                for ((field, from) in FILL_FIELDS) {
                    if (v.text(field) != null) continue
                    val value = from.firstNotNullOfOrNull { o.text(it) } ?: continue
                    v.put(field, value)
                    filled++
                }
            }
        }
        return filled
    }

    fun episodeCount(meta: JSONObject?): Int = meta?.optJSONArray("videos")?.length() ?: 0
}
