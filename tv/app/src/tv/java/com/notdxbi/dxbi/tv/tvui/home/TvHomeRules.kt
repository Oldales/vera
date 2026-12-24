package com.notdxbi.dxbi.tv.tvui.home

import com.notdxbi.dxbi.tv.phone.Airing
import com.notdxbi.dxbi.tv.phone.Continue
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.home.VeraHomeEntry
import com.notdxbi.dxbi.tv.phone.ui.shared.veraEpisode
import kotlin.math.roundToInt

/*
 * Home's rules, with nothing drawn: which rows come first, what My List shows, where Back goes, when the billboard
 * turns. Proved in vera/proofs/TvHomeSpec.lean, tested in TvHomeRulesTest.
 */

/** Home's own rows, above the viewer's */
internal enum class TvHomeOwn { CONTINUE, AIRING, MOODS, LIST }

/** Home's own rows, top to bottom: each only with something in it, and no Airing this week or Moods for a child (`own`) */
internal fun tvHomeOwn(cont: Boolean, airing: Boolean, moods: Boolean, list: Boolean, kids: Boolean): List<TvHomeOwn> = buildList {
    if (cont) add(TvHomeOwn.CONTINUE)
    if (airing && !kids) add(TvHomeOwn.AIRING)
    if (moods && !kids) add(TvHomeOwn.MOODS)
    if (list) add(TvHomeOwn.LIST)
}

/** The most My List shows on Home; See all has the rest */
internal const val TV_MY_LIST_MOST = 20

/** My List on Home: the newest saved first, none of [gone] ("type:id"), 20 at most (`myList`). */
internal fun tvMyList(library: List<TvSaved>, gone: Collection<String>): List<Title> =
    library.sortedByDescending { it.added }.map { it.title }.filter { "${it.type}:${it.id}" !in gone }.take(TV_MY_LIST_MOST)

/** Where the ring is on Home, for Back */
internal sealed interface TvHomeSpot {
    data object Play : TvHomeSpot
    /** another button of the billboard */
    data object Billboard : TvHomeSpot
    /** the [index]th control of [row] */
    data class Card(val row: String, val index: Int) : TvHomeSpot
    data object Bar : TvHomeSpot
}

/**
 * Where Home's own Back goes from [at] (`back`); null: Home has nothing more, the app's Back follows (the toast, then
 * leaving). With a [billboard], to Play; without one, to the row's first control, then to the bar.
 */
internal fun tvHomeBack(billboard: Boolean, at: TvHomeSpot): TvHomeSpot? = when (at) {
    TvHomeSpot.Play -> null
    TvHomeSpot.Billboard -> if (billboard) TvHomeSpot.Play else null
    is TvHomeSpot.Card -> if (billboard) TvHomeSpot.Play else if (at.index == 0) TvHomeSpot.Bar else at.copy(index = 0)
    TvHomeSpot.Bar -> if (billboard) TvHomeSpot.Play else null
}

/**
 * Whether the billboard turns to its next title now (`due`): nothing is [covered] over it, it's [shown], a wait is set
 * ([waitMs] > 0) and that long has passed since the last key and the last turn.
 */
internal fun tvBillboardDue(now: Long, lastKey: Long, lastTurn: Long, waitMs: Long, covered: Boolean, shown: Boolean): Boolean =
    !covered && shown && waitMs > 0 && now >= maxOf(lastKey, lastTurn) + waitMs

/** The name of one of the viewer's rows: short, and the same whatever place it's moved to */
internal fun tvHomeRowId(entry: VeraHomeEntry): String = when (entry) {
    is VeraHomeEntry.ForYouMovie -> "ff"
    is VeraHomeEntry.ForYouSeries -> "sf"
    is VeraHomeEntry.NewForYou -> "nf"
    is VeraHomeEntry.Mood -> "m-${entry.row.id}"
    is VeraHomeEntry.Catalog -> "c-" + (entry.row.key.hashCode().toLong() and 0xffffffffL).toString(36)
}

/** A catalog's heading: Stremio has a "Popular" for films and one for series, so a name shown twice says which (as the phone's Home) */
internal fun tvCatalogName(name: String, type: String, names: Collection<String>): String =
    if (names.count { it == name } < 2) name else name + when (type) {
        "movie" -> " Films"
        "series" -> " Series"
        else -> ""
    }

/** Parses a title's runtime string ("2h 6m", "126 min", "48m", "2h") into total minutes, or null when unknown. */
internal fun tvRuntimeMinutes(runtime: String?): Int? {
    val raw = runtime?.trim()?.lowercase()?.ifEmpty { null } ?: return null
    val hm = Regex("""^(?:(\d+)\s*h)?\s*(?:(\d+)\s*(?:m|min|mins|minutes))?$""").matchEntire(raw)
    if (hm != null && (hm.groupValues[1].isNotEmpty() || hm.groupValues[2].isNotEmpty())) {
        val h = hm.groupValues[1].toIntOrNull() ?: 0
        val m = hm.groupValues[2].toIntOrNull() ?: 0
        return (h * 60 + m).takeIf { it > 0 }
    }
    return raw.toIntOrNull()?.takeIf { it > 0 }
}

/** Under a Continue watching card: the episode, and time left (or % watched when runtime is unknown). Only what's known. */
internal fun tvContinueLine(c: Continue): String {
    val pct = (c.progress * 100).roundToInt().takeIf { it in 1..99 }
    val remaining = if (pct != null) {
        val total = tvRuntimeMinutes(c.title.runtime)
        if (total != null) {
            val left = ((1f - c.progress) * total).roundToInt().coerceAtLeast(1)
            val h = left / 60
            val m = left % 60
            when {
                h > 0 && m > 0 -> "${h}h ${m}m left"
                h > 0 -> "${h}h left"
                else -> "$left min left"
            }
        } else {
            "$pct% watched"
        }
    } else null
    return listOfNotNull(
        c.veraEpisode()?.let { (season, episode) -> "S$season · E$episode" },
        remaining,
    ).joinToString(" · ")
}

/** Under an Airing this week card: the episode and when it comes */
internal fun tvAiringLine(a: Airing): String = listOfNotNull(
    "S${a.season} · E${a.episode}".takeIf { a.season > 0 || a.episode > 0 },
    a.whenText.ifBlank { null },
).joinToString(" · ")

/** The corner of an Airing this week card: "In 4 days", "Out now" */
internal fun tvAiringBadge(a: Airing): String? = a.countdown.trim().ifEmpty { null }?.replaceFirstChar { it.uppercaseChar() }

/** The billboard's facts: year, length, two genres, the IMDb rating. [strong]: the ones drawn brighter. */
internal fun tvFacts(title: Title): List<Pair<String, Boolean>> = listOfNotNull(
    title.year?.ifBlank { null }?.let { it to true },
    title.runtime?.ifBlank { null }?.let { it to false },
    title.genres.filter { it.isNotBlank() }.take(2).joinToString(" · ").ifEmpty { null }?.let { it to false },
    title.imdb?.ifBlank { null }?.let { "IMDb $it" to true },
)
