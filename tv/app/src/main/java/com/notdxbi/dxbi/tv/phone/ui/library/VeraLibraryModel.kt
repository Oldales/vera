package com.notdxbi.dxbi.tv.phone.ui.library

import android.view.HapticFeedbackConstants
import com.notdxbi.dxbi.tv.phone.*
import org.json.JSONObject

// The Library tab, as designed in the Library mockup.

/** Library's filters: each is off, only those (1) or hidden (-1). The watch statuses combine with OR, Downloaded with AND */
internal val LIBRARY_FILTERS = linkedMapOf(
    "downloaded" to "Downloaded",
    "unwatched" to "Not started",
    "started" to "In progress",
    "watched" to "Watched",
)
internal val WATCH_STATUSES = listOf("unwatched", "started", "watched")

/** Films and Series as filters: only while Library is grouped, when the groups take the tab row (OR, as the statuses) */
internal val LIBRARY_TYPE_FILTERS = linkedMapOf(
    "movie" to "Films",
    "series" to "Series",
)

/** Library's groups: none (All · Films · Series as the tabs), the viewer's categories, or watch status */
internal val LIBRARY_GROUPS = listOf("none", "categories", "status")

/** The filters that apply under [group], in the Filter tab's order: Films and Series join once grouped, and the
 *  watch statuses leave when the groups are the statuses */
internal fun libraryFilterKeys(group: String): List<String> =
    (if (group != "none") LIBRARY_TYPE_FILTERS.keys.toList() else emptyList()) +
        "downloaded" +
        (if (group != "status") WATCH_STATUSES else emptyList())

/** The status tabs, in the mockup's order */
internal val LIBRARY_STATUS_TABS = listOf(
    "status:started" to "In progress",
    "status:unwatched" to "Not started",
    "status:watched" to "Watched",
)

/** The catch-all categories tab: titles in no category. Always present and last; it can't be renamed, moved or deleted */
internal const val LIBRARY_DEFAULT_TAB = "default"

/** A category of the viewer's (synced as libraryCategories:<viewer>): its id, its name, the titles' ids in it */
internal data class LibraryCategory(val id: String, val name: String, val ids: List<String>)

/** Library's tab row under [group]: (key, label) */
internal fun libraryTabs(group: String, cats: List<LibraryCategory>): List<Pair<String, String>> = when (group) {
    "status" -> LIBRARY_STATUS_TABS
    "categories" -> cats.map { "c:" + it.id to it.name } + (LIBRARY_DEFAULT_TAB to "Default")
    else -> listOf("all" to "All", "movie" to "Films", "series" to "Series")
}

/** A title's one watch status (watched first, then started), so the status tabs never share a title */
internal fun libraryStatus(o: JSONObject): String = when {
    o.optBoolean("watched") -> "watched"
    o.optBoolean("started") -> "started"
    else -> "unwatched"
}

/** Whether a title belongs on the tab [key] (keys from [libraryTabs]) */
internal fun libraryInTab(key: String, o: JSONObject, cats: List<LibraryCategory>): Boolean = when {
    key == "all" -> true
    key == "movie" || key == "series" -> o.optString("type") == key
    key.startsWith("status:") -> libraryStatus(o) == key.removePrefix("status:")
    key.startsWith("c:") -> o.optString("id").let { id -> cats.firstOrNull { "c:" + it.id == key }?.ids?.contains(id) == true }
    key == LIBRARY_DEFAULT_TAB -> o.optString("id").let { id -> cats.none { id in it.ids } }
    else -> false
}

/**
 * The categories after the Add-to sheet's Done: each checked one gains every selected title, each one that was
 * checked when the sheet opened and isn't now loses them; the rest stay as they were (a title can be in several).
 */
internal fun libraryApplyPick(cats: List<LibraryCategory>, ids: Collection<String>, before: Set<String>, after: Set<String>): List<LibraryCategory> =
    cats.map { c ->
        when {
            c.id in after -> c.copy(ids = c.ids + ids.filter { it !in c.ids })
            c.id in before -> c.copy(ids = c.ids.filter { it !in ids })
            else -> c
        }
    }

/** The Add-to sheet's ticks as it opens: a category is checked when every selected title is already in it */
internal fun libraryCheckedFor(cats: List<LibraryCategory>, ids: Collection<String>): Set<String> =
    if (ids.isEmpty()) emptySet() else cats.filter { c -> ids.all { it in c.ids } }.map { it.id }.toSet()

/** How many of a category's titles are in this library now (ids of titles since removed stay, uncounted) */
internal fun libraryCategoryCount(c: LibraryCategory, library: Collection<String>): Int = c.ids.count { it in library }

/** Library's orders, each with the way it goes first (true: newest, most, or Z first) */
internal val LIBRARY_SORTS = linkedMapOf(
    "last" to ("Last watched" to true),
    "name" to ("Name" to false),
    "added" to ("Date added" to true),
    "times" to ("Times watched" to true),
)

internal fun sortWords(key: String, down: Boolean) = when (key) {
    "name" -> if (down) "Z–A" else "A–Z"
    "times" -> if (down) "Most first" else "Least first"
    else -> if (down) "Newest first" else "Oldest first"
}

/** TalkBack's word for the chosen sort's way round ("A to Z"); the row's `selected` already says it is chosen */
internal fun sortSpoken(key: String, down: Boolean) = sortWords(key, down).replace("–", " to ")

/**
 * The count line over a library search. Filters hiding every match used to read "0 of 12", which reads as nothing
 * saved: now it says how many the filters hide (public-gate audit #8)
 */
internal fun librarySearchCount(shown: Int, raw: Int): String = "In your library · " + when {
    raw == 0 -> "No matches"
    shown == 0 -> "$raw hidden by filters"
    shown != raw -> "$shown of $raw"
    else -> "$shown"
}

/** An unused filter with nothing to match is drawn dimmed, still readable (public-gate audit #8) */
internal fun libraryFilterDim(state: Int, count: Int) = state == 0 && count == 0

/** TalkBack's words for a filter row's three states */
internal fun libraryFilterState(state: Int) = when (state) { 1 -> "Showing only these"; -1 -> "Hiding these"; else -> "Not filtered" }

/**
 * Stremio's core events that say the library changed, as seen on a profile switch (2026-11-19): "ProfileSwitched",
 * then "LibraryItemsPushedToStorage" with no ids (the new profile's library, empty), then
 * "LibraryItemsPulledFromAPI" and "LibraryItemsPushedToStorage" again with its titles
 */
internal val VERA_LIBRARY_EVENTS = setOf("ProfileSwitched", "LibraryItemsPushedToStorage", "LibraryItemsPulledFromAPI")

/** This profile's Library choices on this phone: the order, its way, the filters, and optional poster titles */
internal data class LibraryChoice(
    val sort: String,
    val down: Boolean,
    val filters: Map<String, Int>,
    val showTitles: Boolean = false,
    val group: String = "none",
) {
    /** The filters that apply now: Films and Series only while grouped, the statuses not while grouped by them */
    val active get() = libraryFilterKeys(group)
    val filtering get() = count > 0
    val count get() = active.count { (filters[it] ?: 0) != 0 }
    fun cleared() = copy(filters = filters.mapValues { 0 })

    companion object {
        private fun prefs(context: android.content.Context) = context.getSharedPreferences("vera-library", android.content.Context.MODE_PRIVATE)
        fun get(context: android.content.Context, viewer: String?): LibraryChoice {
            val o = runCatching { JSONObject(prefs(context).getString("choice." + viewer.orEmpty(), "{}") ?: "{}") }.getOrDefault(JSONObject())
            val sort = o.optString("sort").takeIf { it in LIBRARY_SORTS } ?: "last"
            val f = o.optJSONObject("filters") ?: JSONObject()
            return LibraryChoice(
                sort,
                o.optBoolean("down", LIBRARY_SORTS.getValue(sort).second),
                (LIBRARY_FILTERS.keys + LIBRARY_TYPE_FILTERS.keys).associateWith { f.optInt(it).coerceIn(-1, 1) },
                o.optBoolean("showTitles", false),
                o.optString("group").takeIf { it in LIBRARY_GROUPS } ?: "none",
            )
        }
        fun set(context: android.content.Context, viewer: String?, c: LibraryChoice) =
            prefs(context).edit().putString(
                "choice." + viewer.orEmpty(),
                JSONObject()
                    .put("sort", c.sort)
                    .put("down", c.down)
                    .put("filters", JSONObject(c.filters))
                    .put("showTitles", c.showTitles)
                    .put("group", c.group)
                    .toString(),
            ).apply()
        fun clearAll(context: android.content.Context) = prefs(context).edit().clear().apply()
    }
}

/** Clears per-viewer Library sort/filter preferences on sign-out or account switch (REV 88). */
object VeraLibraryPrefs {
    fun clearAll(context: android.content.Context) {
        LibraryChoice.clearAll(context)
        VeraLibraryMemory.clear()
    }
}

/**
 * Library's last whole list and last search matches, for the last viewer, kept while the app runs (REV 105 review,
 * B17): Back from a title shows the wall at once, where it was left, not the loading placeholders (which open the
 * header and scroll to the top) while the plugin is asked again. Another viewer's are never shown; sign-out clears them.
 */
internal object VeraLibraryMemory {
    private class Kept(val viewer: String?, val all: List<JSONObject>?, val found: Pair<String, List<JSONObject>>?)
    @Volatile private var kept: Kept? = null
    fun all(viewer: String?): List<JSONObject>? = kept?.takeIf { it.viewer == viewer }?.all
    fun found(viewer: String?): Pair<String, List<JSONObject>>? = kept?.takeIf { it.viewer == viewer }?.found
    @Synchronized fun keepAll(viewer: String?, list: List<JSONObject>) {
        kept = Kept(viewer, list, kept?.takeIf { it.viewer == viewer }?.found)
    }
    @Synchronized fun keepFound(viewer: String?, found: Pair<String, List<JSONObject>>) {
        kept = Kept(viewer, kept?.takeIf { it.viewer == viewer }?.all, found)
    }
    fun clear() { kept = null }
}

internal fun libraryHas(key: String, o: JSONObject, downloaded: Set<String>) = when (key) {
    "downloaded" -> o.optString("id") in downloaded
    "movie", "series" -> o.optString("type") == key
    "watched" -> o.optBoolean("watched")
    "started" -> o.optBoolean("started")
    else -> !o.optBoolean("watched") && !o.optBoolean("started")
}

/** The titles the filters let through, in the chosen order ([best] keeps the given order for Last watched, newest first) */
internal fun libraryShown(list: List<JSONObject>, c: LibraryChoice, downloaded: Set<String>, best: Boolean = false): List<JSONObject> {
    val active = c.active
    // (each kind of filter: only those (any of them), and none of the hidden ones)
    fun passes(keys: List<String>, o: JSONObject): Boolean {
        val on = keys.filter { it in active }
        val only = on.filter { c.filters[it] == 1 }
        return (only.isEmpty() || only.any { libraryHas(it, o, downloaded) }) &&
            on.none { c.filters[it] == -1 && libraryHas(it, o, downloaded) }
    }
    val kept = list.filter { o ->
        val dl = c.filters["downloaded"] ?: 0
        (dl == 0 || libraryHas("downloaded", o, downloaded) == (dl == 1)) &&
            passes(WATCH_STATUSES, o) &&
            passes(LIBRARY_TYPE_FILTERS.keys.toList(), o)
    }
    if (best && c.sort == "last" && c.down) return kept
    if (c.sort == "name") {
        val keyed = kept.map { o -> o to o.optString("name").lowercase().removePrefix("the ") }
        val sorted = if (c.down) keyed.sortedByDescending { it.second } else keyed.sortedBy { it.second }
        return sorted.map { it.first }
    }
    val order: Comparator<JSONObject> = when (c.sort) {
        "added" -> compareBy { it.optLong("added") }
        "times" -> compareBy { it.optInt("times") }
        else -> compareBy { it.optLong("last") }
    }
    return kept.sortedWith(if (c.down) order.reversed() else order)
}


/** A short, crisp haptic (Android's clear haptics: one per change of state) */
internal fun android.view.View.tick(kind: Int = HapticFeedbackConstants.CLOCK_TICK) {
    performHapticFeedback(kind)
}
internal val CONFIRM = if (android.os.Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY

/** A held poster: its title, its JSON (for My List and Not interested), and where it sits on screen */
internal class Held(val o: JSONObject, val t: Title, val viewerId: String?)
