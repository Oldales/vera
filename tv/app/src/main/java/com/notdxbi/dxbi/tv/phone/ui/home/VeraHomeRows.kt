package com.notdxbi.dxbi.tv.phone.ui.home

import com.notdxbi.dxbi.tv.phone.HomeLayout
import com.notdxbi.dxbi.tv.phone.ListRow
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row as CatalogRow
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title

/** Stable virtual HomeLayout keys for Vera's personalized Home rows (REV 84). */
internal const val VERA_HOME_FOR_YOU_MOVIE = "vera:forYou:movie"
internal const val VERA_HOME_FOR_YOU_SERIES = "vera:forYou:series"
internal const val VERA_HOME_NEW_FOR_YOU = "vera:newForYou"
internal fun veraMoodRowKey(id: String): String = "vera:mood:$id"

/** Unified Home row entry rendered after Continue Watching and Airing in HomeScreen.kt. */
internal sealed class VeraHomeEntry(val layoutKey: String, val itemKey: String) {
    class ForYouMovie(val items: List<Title>) : VeraHomeEntry(VERA_HOME_FOR_YOU_MOVIE, "foryou:movie")
    class ForYouSeries(val items: List<Title>) : VeraHomeEntry(VERA_HOME_FOR_YOU_SERIES, "foryou:series")
    class NewForYou(val name: String, val items: List<Title>) : VeraHomeEntry(VERA_HOME_NEW_FOR_YOU, "verafresh")
    class Mood(val row: Stremio.VeraMoodRow, val items: List<Title>) : VeraHomeEntry(veraMoodRowKey(row.id), "veramood:${row.id}")
    class Catalog(val row: CatalogRow) : VeraHomeEntry(row.key, "row:${row.key}:${row.index}")
}

/**
 * Arranges unified Home rows (personalized + addon catalogs) using [layout].
 * - Keys explicitly present in `layout.order` keep their exact interleaved position.
 * - Unpositioned `vera:*` keys (existing users who customized addon rows before REV 84, or newly pinned moods)
 *   sort above addon rows in canonical order so they never drop below 20 addon rows until moved.
 * - Addon catalog rows keep `veraRank` order when `layout.order` is empty, else `order.size + row.index`.
 * - Hidden keys in `layout.hidden` are omitted when [filterHidden] is true.
 */
internal fun <T> veraArrangeHome(
    items: List<T>,
    layout: HomeLayout,
    keyOf: (T) -> String,
    catalogRankOf: (T, Int) -> Int,
    canonicalVeraOrder: List<String>,
    filterHidden: Boolean = true,
): List<T> {
    val visible = if (filterHidden) items.filter { keyOf(it) !in layout.hidden } else items
    val place = layout.order.withIndex().associate { (i, k) -> k to i }
    val veraPos = canonicalVeraOrder.withIndex().associate { (i, k) -> k to i }
    return visible.withIndex().sortedWith(
        compareBy<IndexedValue<T>> { (idx, item) ->
            val k = keyOf(item)
            val explicit = place[k]
            when {
                explicit != null -> explicit
                k.startsWith("vera:") -> -1000 + (veraPos[k] ?: idx)
                layout.order.isEmpty() -> catalogRankOf(item, idx)
                else -> layout.order.size + idx
            }
        }.thenBy { it.index },
    ).map { it.value }
}

/**
 * Merges a newly ordered list of visible row keys into [existingOrder] while keeping any unshown keys
 * (such as still-loading `vera:mood:*` rows or temporarily unloaded/other-device catalogs) anchored
 * beside their original visible neighbor instead of dropping them.
 */
internal fun veraMergeHomeOrder(existingOrder: List<String>, visibleKeys: List<String>): List<String> {
    val visible = visibleKeys.distinct()
    val visibleSet = visible.toHashSet()
    val existing = existingOrder.distinct()
    val out = visible.toMutableList()
    var i = 0
    while (i < existing.size) {
        if (existing[i] in visibleSet) { i++; continue }
        val start = i
        while (i < existing.size && existing[i] !in visibleSet) i++
        val block = existing.subList(start, i)
        val prevVis = (start - 1 downTo 0).firstOrNull { existing[it] in visibleSet }?.let { existing[it] }
        val insertAt = if (prevVis != null) {
            out.indexOf(prevVis).let { if (it >= 0) it + 1 else out.size }
        } else {
            val nextVis = (i until existing.size).firstOrNull { existing[it] in visibleSet }?.let { existing[it] }
            if (nextVis != null) out.indexOf(nextVis).coerceAtLeast(0) else 0
        }
        out.addAll(insertAt, block)
    }
    return out
}

/** A row's titles, whichever kind it is */
internal val VeraHomeEntry.titles: List<Title>
    get() = when (this) {
        is VeraHomeEntry.ForYouMovie -> items
        is VeraHomeEntry.ForYouSeries -> items
        is VeraHomeEntry.NewForYou -> items
        is VeraHomeEntry.Mood -> items
        is VeraHomeEntry.Catalog -> row.items
    }

/** Home's rows under Continue Watching, Vera's own and the addons', in the viewer's order. [fits]: Films or Series only. */
internal fun veraHomeRows(
    who: String?,
    forYou: Pair<String, ListRow?>?,
    fresh: Pair<String, ListRow?>?,
    moods: Pair<String, List<Stremio.VeraMoodRow>>?,
    catalogs: List<CatalogRow>,
    layout: HomeLayout,
    fits: (String) -> Boolean = { true },
): List<VeraHomeEntry> {
    val entries = buildList<VeraHomeEntry> {
        forYou.takeIf { it?.first == who }?.second?.let { row ->
            val films = row.items.filter { it.type == "movie" && fits(it.type) }
            val series = row.items.filter { it.type != "movie" && fits(it.type) }
            if (films.isNotEmpty()) add(VeraHomeEntry.ForYouMovie(films))
            if (series.isNotEmpty()) add(VeraHomeEntry.ForYouSeries(series))
        }
        fresh.takeIf { it?.first == who }?.second?.let { row ->
            val items = row.items.filter { fits(it.type) }
            if (items.isNotEmpty()) add(VeraHomeEntry.NewForYou(row.name, items))
        }
        moods.takeIf { it?.first == who }?.second.orEmpty().forEach { mood ->
            val items = mood.items.filter { fits(it.type) }
            if (items.isNotEmpty()) add(VeraHomeEntry.Mood(mood, items))
        }
        catalogs.forEach { row ->
            if (row.state != Load.Ready || row.items.isNotEmpty()) add(VeraHomeEntry.Catalog(row))
        }
    }
    return veraArrangeHome(
        items = entries,
        layout = layout,
        keyOf = { it.layoutKey },
        catalogRankOf = { _, i -> i },
        canonicalVeraOrder = entries.filter { it.layoutKey.startsWith("vera:") }.map { it.layoutKey },
        filterHidden = true,
    )
}
