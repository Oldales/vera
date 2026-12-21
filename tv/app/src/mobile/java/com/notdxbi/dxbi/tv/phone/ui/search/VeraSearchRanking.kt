package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.ranking.RankRow
import com.notdxbi.dxbi.tv.ranking.RankTitle
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Title
import java.util.IdentityHashMap
import org.json.JSONObject

/**
 * Thin mobile adapter over [com.notdxbi.dxbi.tv.ranking.VeraSearchRankingCore] preserving the
 * `Title` / `Row` / `Load` signatures and exact object identity for `VeraSearchTyped.kt`,
 * `VeraSearch.kt`, `VeraAddonClient.kt`, `VeraAddonUrl.kt`, `Stremio.kt`, and unit tests.
 */

private fun Title.toRankTitle(): RankTitle = RankTitle(id = id, type = type, name = searchName, year = year, genres = genres)

private fun Row.toRankRow(back: IdentityHashMap<RankTitle, Title>? = null): RankRow = RankRow(
    key = key,
    name = name,
    state = state.name,
    items = items.map { t -> t.toRankTitle().also { if (back != null) back[it] = t } },
    late = late,
)

internal fun searchWords(value: String): String = com.notdxbi.dxbi.tv.ranking.searchWords(value)

internal fun searchMatch(name: String, query: String, joins: Boolean = false, slips: Boolean = true): Int =
    com.notdxbi.dxbi.tv.ranking.searchMatch(name, query, joins, slips)

internal fun searchTops(list: List<Title>, query: String, details: Map<String, JSONObject?> = emptyMap()): List<Title> {
    val back = IdentityHashMap<RankTitle, Title>(list.size)
    val mapped = list.map { t -> t.toRankTitle().also { back[it] = t } }
    return com.notdxbi.dxbi.tv.ranking.searchTops(mapped, query, details).map { back.getValue(it) }
}

internal fun veraAiRow(r: Row): Boolean = veraAiCatalog(r.key.substringAfterLast('/'), r.name)

internal fun veraAiCatalog(id: String, name: String): Boolean = com.notdxbi.dxbi.tv.ranking.veraAiCatalog(id, name)

internal fun searchWaiting(results: List<Row>): Boolean {
    var hasPending = false
    for (r in results) {
        if (r.state == com.notdxbi.dxbi.tv.phone.Load.Loading || r.state == com.notdxbi.dxbi.tv.phone.Load.None) {
            hasPending = true
            if (!veraAiRow(r) && !r.late) return true
        }
    }
    if (!hasPending) return false
    return results.none { r -> r.items.any { t -> !veraAddonNotice(t) } }
}

internal fun searchLatePending(results: List<Row>): Boolean =
    results.any { it.late && !veraAiRow(it) && (it.state == com.notdxbi.dxbi.tv.phone.Load.Loading || it.state == com.notdxbi.dxbi.tv.phone.Load.None) }

internal fun searchAiPending(results: List<Row>): Boolean =
    results.any { (it.state == com.notdxbi.dxbi.tv.phone.Load.Loading || it.state == com.notdxbi.dxbi.tv.phone.Load.None) && veraAiRow(it) }

internal fun searchAiKeys(results: List<Row>): Set<String> {
    val out = HashSet<String>()
    for (r in results) {
        if (!veraAiRow(r)) continue
        for (t in r.items) out.add(t.type + ":" + t.id)
    }
    return out
}

internal fun searchRanked(results: List<Row>, query: String): List<Title> {
    val back = IdentityHashMap<RankTitle, Title>()
    val mapped = results.map { it.toRankRow(back) }
    return com.notdxbi.dxbi.tv.ranking.searchRanked(mapped, query).map { back.getValue(it) }
}

internal fun veraAddonNotice(t: Title): Boolean = com.notdxbi.dxbi.tv.ranking.veraAddonNoticeName(t.name)

internal fun searchBest(
    list: List<Title>,
    query: String,
    details: Map<String, JSONObject?>,
    ai: Set<String> = emptySet(),
): List<Title> {
    val back = IdentityHashMap<RankTitle, Title>(list.size)
    val mapped = list.map { t -> t.toRankTitle().also { back[it] = t } }
    return com.notdxbi.dxbi.tv.ranking.searchBest(mapped, query, details, ai).map { back.getValue(it) }
}

internal fun searchYear(t: Title): Int? = t.year?.take(4)?.toIntOrNull()

/**
 * Series merge (REV 205) over Search's ranked list and its top answers ([com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge.collapse]):
 * a split series known to [verdictOf] gives way to its parent, all splits of one parent become one entry at the best
 * rank among them. A parent that was itself in the results shows as itself there (no label); otherwise the best split's
 * card stands for it, named as the merged show, labelled with its season only ("Season 7") and opening on that season.
 * A known merged show shows under [parentName] (rule 5). Titles nothing applies to are returned as the same objects,
 * and with nothing known both lists come back unchanged.
 */
internal fun searchMergeSeries(
    ranked: List<Title>,
    exact: List<Title>,
    verdictOf: (String) -> com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge.Verdict?,
    parentName: (String) -> String?,
): Pair<List<Title>, List<Title>> {
    fun seriesVerdict(t: Title) = if (t.type == "series") verdictOf(t.id) else null
    val anyKnown = ranked.any { seriesVerdict(it) != null || (it.type == "series" && parentName(it.id) != null) }
    if (!anyKnown) return ranked to exact
    // (series are keyed by id, which a verdict's parent id names; anything else by type too, so it never collides)
    fun keyOf(t: Title) = if (t.type == "series") t.id else t.type + ":" + t.id
    val keys = ranked.map(::keyOf)
    val byKey = HashMap<String, Title>(ranked.size)
    ranked.forEach { byKey.putIfAbsent(keyOf(it), it) }
    val entries = com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge.collapse(keys) { k -> byKey[k]?.let(::seriesVerdict) }
    // (each show's entry sits at the rank of its best-ranked member, so Search goes on matching that member's name:
    // the parent among the results, shown where "Power Rangers Lost Galaxy" ranked, still matches "lost galaxy")
    val bestMemberName = HashMap<String, String>(ranked.size)
    for (t in ranked) bestMemberName.putIfAbsent(seriesVerdict(t)?.parentId ?: keyOf(t), t.searchName)
    // (what each original key shows as: a split's key shows as its parent's entry)
    val shownAs = HashMap<String, Title>(ranked.size)
    val out = ArrayList<Title>(entries.size)
    for (e in entries) {
        val t = ranked[e.index]
        val v = e.via
        val shown = if (v == null) {
            val name = (if (t.type == "series") parentName(t.id) else null) ?: t.name
            val match = bestMemberName[keyOf(t)] ?: t.searchName
            if (name != t.name || match != t.searchName) t.copy(name = name, veraMatchName = match.takeIf { it != name }) else t
        } else {
            val parentNameNow = parentName(v.parentId)
            Title(
                id = v.parentId,
                type = "series",
                name = parentNameNow ?: t.name,
                // (the split's own card art stays where it was: the card doesn't change under the finger)
                poster = t.art,
                background = t.backdrop,
                year = t.year,
                runtime = t.runtime,
                genres = t.genres,
                description = t.description,
                // (no parent name yet: the card keeps the split's own name, so no "Season N" under it)
                veraLabel = parentNameNow?.let { com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge.searchLabel(v) },
                veraOpenVideoId = v.videoId,
                veraMatchName = bestMemberName[v.parentId] ?: t.searchName,
            )
        }
        out += shown
        shownAs[keyOf(shown)] = shown
    }
    for (t in ranked) {
        val k = keyOf(t)
        if (k in shownAs) continue
        val parent = seriesVerdict(t)?.parentId ?: continue
        shownAs[parent]?.let { shownAs[k] = it }
    }
    val exactOut = LinkedHashMap<String, Title>()
    for (t in exact) {
        val shown = shownAs[keyOf(t)] ?: shownAs[seriesVerdict(t)?.parentId ?: keyOf(t)] ?: t
        exactOut.putIfAbsent(keyOf(shown), shown)
    }
    return out to exactOut.values.toList()
}
