package com.notdxbi.dxbi.tv.ranking

/**
 * Skip intro: an episode's own number in its MyAnimeList entry, for a season that has no entry. Cinemeta cuts a long
 * anime into seasons its entry doesn't have: Naruto is one entry of 220 episodes, and its S2 E1 is episode 36.
 * Specified and proved in `vera/proofs/SkipNumberSpec.lean`; `veraRunOn` in `dxbi.plugin.js` is the same rule.
 */
object VeraSkipNumbers {
    /** How far the two counts may be apart while the show is airing */
    private const val SLACK = 2

    /** A MyAnimeList entry of the show. [season]: the TVDB season it's filed under, if any. [tv]: a series, not a special or a film */
    data class Entry(val mal: Int, val season: Int?, val tv: Boolean)

    data class Episode(val season: Int, val number: Int, val aired: Boolean)

    /** [total]: how many episodes it has in all. [aired]: how many came out, while it's airing */
    data class Count(val total: Int?, val aired: Int?)

    data class Target(val mal: Int, val number: Int)

    /** [entries], in order, may hold every episode of the seasons from [from] up to (not with) [until] */
    data class Run(val entries: List<Int>, val from: Int, val until: Int)

    /** The runs [season] may be counted in, the likeliest first. Empty: it has its own entry, or nothing to go by */
    fun runs(entries: List<Entry>, season: Int): List<Run> {
        val filed = entries.mapNotNull { it.season }.filter { it >= 1 }.distinct().sorted()
        if (season < 1 || season in filed) return emptyList()
        val before = filed.lastOrNull { it < season }
        val until = filed.firstOrNull { it > season } ?: Int.MAX_VALUE
        fun of(from: Int, list: List<Entry>) = Run(list.map { it.mal }.distinct().sorted(), from, until).takeIf { list.isNotEmpty() }
        return listOfNotNull(
            before?.let { b -> of(b, entries.filter { it.season == b }) },
            of((before ?: 0) + 1, entries.filter { it.season == null && it.tv }),
        )
    }

    /** Season [season] episode [number] in [run], when both sides count the same episodes. Null otherwise */
    fun place(run: Run, episodes: List<Episode>, counts: Map<Int, Count>, season: Int, number: Int): Target? {
        val all = episodes.filter { it.season >= run.from && it.season < run.until && it.number >= 1 }
            .distinctBy { it.season to it.number }.sortedWith(compareBy({ it.season }, { it.number }))
        var position = all.indexOfFirst { it.season == season && it.number == number } + 1
        if (position == 0 || run.entries.isEmpty()) return null
        val earlier = run.entries.dropLast(1).map { counts[it]?.total ?: return null }
        val last = counts[run.entries.last()] ?: return null
        val before = earlier.sum()
        // (while it's airing only what came out counts: the planned total can match by chance)
        val room = when {
            last.aired != null -> if (kotlin.math.abs(before + last.aired - all.count { it.aired }) <= SLACK) last.aired + SLACK else return null
            last.total != null && before + last.total == all.size -> last.total
            else -> return null
        }
        for ((i, n) in (earlier + room).withIndex()) {
            if (position <= n) return Target(run.entries[i], position)
            position -= n
        }
        return null
    }
}
