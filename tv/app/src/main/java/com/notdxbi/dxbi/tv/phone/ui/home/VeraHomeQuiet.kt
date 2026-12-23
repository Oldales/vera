package com.notdxbi.dxbi.tv.phone.ui.home

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.snapshots.Snapshot
import com.notdxbi.dxbi.tv.phone.Airing
import com.notdxbi.dxbi.tv.phone.HomeLayout
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot

/**
 * What Home's rows become when new ones arrive while someone is looking: the rows on screen ([visible]) stay as they
 * are and where they are, everything off screen takes the new answer. [pinned]: something above the rows is on screen
 * too, so nothing goes between it and them. The rule is proved in vera/proofs/HomeQuietSpec.lean.
 */
internal fun <T> veraSettleHome(
    shown: List<T>,
    wanted: List<T>,
    visible: Set<Any>,
    pinned: Boolean,
    keyOf: (T) -> Any,
    filled: (T) -> Boolean,
): List<T> {
    val held = shown.filter { keyOf(it) in visible }
    if (held.none(filled)) return wanted
    val new = wanted.associateBy(keyOf)
    val old = shown.associateBy(keyOf)
    val stay = held.mapNotNull { if (filled(it)) it else new[keyOf(it)] }
    val stayKeys = stay.mapTo(HashSet(), keyOf)
    // (an off-screen row with titles never goes back to a loading one)
    val rest = wanted.map { r -> old[keyOf(r)]?.takeIf { filled(it) && !filled(r) } ?: r }
    val before = if (pinned || rest.none { keyOf(it) in stayKeys }) emptyList() else rest.takeWhile { keyOf(it) !in stayKeys }
    return before + stay + rest.drop(before.size).filter { keyOf(it) !in stayKeys }
}

/**
 * Airing This Week's titles: it isn't put in above a row being looked at ([between]: something above its place and a row
 * with titles are both on screen), and stays as it is while it's [onScreen]. `place` in vera/proofs/HomeQuietSpec.lean.
 */
internal fun <T> veraAiringPlace(shown: List<T>, wanted: List<T>, onScreen: Boolean, between: Boolean): List<T> =
    if ((shown.isEmpty() && between) || (shown.isNotEmpty() && onScreen)) shown else wanted

/** The order the viewer just asked for (a row moved or hidden), with the rows on screen keeping their titles */
internal fun <T> veraReorderHome(shown: List<T>, wanted: List<T>, visible: Set<Any>, keyOf: (T) -> Any, filled: (T) -> Boolean): List<T> {
    val held = shown.filter { keyOf(it) in visible && filled(it) }.associateBy(keyOf)
    return wanted.map { held[keyOf(it)] ?: it }
}

/**
 * Home's rows as shown, for one visit to Home (leaving Home drops it, so the next visit opens with the new rows).
 * Held only for a grown-up's profile: a kids profile, or a profile whose limits just changed, takes the new rows whole.
 */
internal class VeraQuietHome {
    /** New rows are waiting for the ones on screen to leave it */
    val waiting = mutableStateOf(false)
    private var shown: List<VeraHomeEntry> = emptyList()
    private var asked: List<VeraHomeEntry> = emptyList()
    private var visit: Any? = null

    /** Airing This Week as shown, settled with the rows by [rows] */
    var airing: List<Airing> = emptyList()
        private set
    private var airingAsked: List<Airing> = emptyList()
    private var wasPulled = false
    private var limits: Pair<Int, Boolean>? = null
    private var mine: HomeLayout? = null

    /** The viewer moved or hid a row here: [layout] is taken at once */
    fun arranged(layout: HomeLayout) { mine = layout }

    /**
     * [visit]: whose Home, its filter and its limits (Stremio.veraHomeTurn): any change takes the new rows whole. [pulled]: the viewer pulled to refresh
     * and answers are still coming: every one is taken whole, and so is the last.
     */
    fun rows(wanted: List<VeraHomeEntry>, airing: List<Airing>, visit: Any?, pulled: Boolean, kids: Boolean, rules: RulesSnapshot?, layout: HomeLayout, list: LazyListState): List<VeraHomeEntry> {
        val now = rules?.let { it.kidsAge to it.adultContent }
        val limitsChanged = limits != null && now != null && now != limits
        if (now != null) limits = now
        val whole = kids || (now?.first ?: 0) > 0 || limitsChanged || visit != this.visit || pulled || wasPulled
        this.visit = visit
        wasPulled = pulled
        val moved = mine != null && mine == layout
        if (moved) mine = null
        val keys: Set<Any> = if (whole) emptySet() else Snapshot.withoutReadObservation { list.layoutInfo.visibleItemsInfo.mapTo(HashSet()) { it.key } }
        val held = shown.filter { filled(it) }.mapTo(HashSet<Any>()) { it.itemKey }
        this.airing = veraAiringPlace(
            this.airing, airing, onScreen = AIRING in keys,
            between = keys.any { it in held } && keys.any { k -> k != AIRING && k != EDIT && shown.none { it.itemKey == k } },
        )
        airingAsked = airing
        val next = when {
            whole -> wanted
            moved -> veraReorderHome(shown, wanted, keys, { it.itemKey }, ::filled)
            else -> {
                val rowKeys = shown.mapTo(HashSet<Any>()) { it.itemKey }
                veraSettleHome(shown, wanted, keys, keys.any { it !in rowKeys && it != EDIT }, { it.itemKey }, ::filled)
            }
        }
        // (a row held on screen keeps its titles, with what the viewer did to them since: watched, in the Library)
        val new = wanted.associateBy { it.itemKey }
        // (a row that didn't change stays the same object, and the same list when none did: nothing is drawn again)
        val old = shown.associateBy { it.itemKey }
        val kept = next.map { n ->
            val r = new[n.itemKey]?.takeIf { it !== n && filled(it) }?.let { marked(n, it) } ?: n
            old[r.itemKey]?.takeIf { same(it, r) } ?: r
        }
        if (kept.size != shown.size || kept.indices.any { kept[it] !== shown[it] }) shown = kept
        asked = wanted
        return shown
    }

    /** After a composition: whether anything newer is still waiting */
    fun note() {
        waiting.value = airing != airingAsked || shown.size != asked.size || shown.indices.any { shown[it] !== asked[it] && !same(shown[it], asked[it]) }
    }

    private fun marked(held: VeraHomeEntry, new: VeraHomeEntry): VeraHomeEntry {
        fun marks(a: List<Title>, b: List<Title>): List<Title> {
            val by = b.associateBy { it.type + ":" + it.id }
            return a.map { t -> by[t.type + ":" + t.id]?.takeIf { it.watched != t.watched || it.inLibrary != t.inLibrary }?.let { t.copy(watched = it.watched, inLibrary = it.inLibrary) } ?: t }
        }
        return when {
            held is VeraHomeEntry.ForYouMovie && new is VeraHomeEntry.ForYouMovie -> VeraHomeEntry.ForYouMovie(marks(held.items, new.items))
            held is VeraHomeEntry.ForYouSeries && new is VeraHomeEntry.ForYouSeries -> VeraHomeEntry.ForYouSeries(marks(held.items, new.items))
            held is VeraHomeEntry.NewForYou && new is VeraHomeEntry.NewForYou -> VeraHomeEntry.NewForYou(held.name, marks(held.items, new.items))
            held is VeraHomeEntry.Mood && new is VeraHomeEntry.Mood -> VeraHomeEntry.Mood(held.row, marks(held.items, new.items))
            // (a saved row has no See all link: it's never written to the disk, so it comes with the new answer)
            held is VeraHomeEntry.Catalog && new is VeraHomeEntry.Catalog -> VeraHomeEntry.Catalog(held.row.copy(discover = new.row.discover ?: held.row.discover, items = marks(held.row.items, new.row.items)))
            else -> held
        }
    }

    companion object {
        /** Airing This Week's place in Home's list, and the Customise Home line at its end */
        const val AIRING = "airing"
        const val EDIT = "editHome"
    }

    private fun filled(e: VeraHomeEntry) = e !is VeraHomeEntry.Catalog || e.row.state == Load.Ready

    private fun same(a: VeraHomeEntry, b: VeraHomeEntry): Boolean = a === b || when (a) {
        is VeraHomeEntry.ForYouMovie -> b is VeraHomeEntry.ForYouMovie && a.items == b.items
        is VeraHomeEntry.ForYouSeries -> b is VeraHomeEntry.ForYouSeries && a.items == b.items
        is VeraHomeEntry.NewForYou -> b is VeraHomeEntry.NewForYou && a.name == b.name && a.items == b.items
        is VeraHomeEntry.Mood -> b is VeraHomeEntry.Mood && a.row.id == b.row.id && a.row.name == b.row.name && a.row.line == b.row.line &&
            a.row.light == b.row.light && a.items == b.items && a.row.filter.toString() == b.row.filter.toString()
        is VeraHomeEntry.Catalog -> b is VeraHomeEntry.Catalog && a.row == b.row
    }
}
