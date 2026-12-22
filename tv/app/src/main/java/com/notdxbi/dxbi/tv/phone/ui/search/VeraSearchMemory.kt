package com.notdxbi.dxbi.tv.phone.ui.search

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.objects
import kotlinx.coroutines.flow.MutableStateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

/** The grid's types: All (films and series together), Films, Series */
internal val SEARCH_GRID_TYPES = listOf("all" to "All", "movie" to "Films", "series" to "Series")

/** What Search's last config said, per viewer, so a cold launch paints the saved screen whole before the next one comes */
internal const val SEARCH_LAUNCH = "vera.search.launch"

/**
 * Shared Search box focus & Home-to-Search handoff seam (used by SearchScreen, PhoneApp, HomeScreen,
 * VeraLibrary, and Stremio viewer cleanup).
 */
object VeraSearchFocus {
    val focused = MutableStateFlow(false)
    val ask = MutableStateFlow(0)
    val open = MutableStateFlow<JSONObject?>(null)
    var pendingMood: JSONObject? = null
    var named = false

    /** Clears pending Home->Search handoffs and focus state on profile switch. */
    fun clear() {
        open.value = null
        pendingMood = null
        named = false
        focused.value = false
    }

    fun keyOf(viewer: String?, query: String) = "$viewer|$query"

    fun search(stremio: Stremio, query: String) {
        val viewer = stremio.viewer.value?.id ?: return
        stremio.search(query, viewer)
    }

    /** [query]'s results are still on hand for this profile (loaded or loading, some addon answered). */
    fun kept(stremio: Stremio, query: String): Boolean =
        stremio.search.value?.let { (key, rows) ->
            key == keyOf(stremio.viewer.value?.id, query) && rows.isNotEmpty() &&
                rows.any { it.state != Load.Err }
        } == true
}

/** Clears or patches in-memory Search grid and typed-filter caches on account switch or title mutations. */
object VeraSearchMemory {
    fun onTitleHidden(viewerId: String?, titleType: String, titleId: String, hidden: Boolean) {
        SearchGridKept.onTitleHidden(viewerId, titleType, titleId, hidden)
    }
    fun onTitleWatched(viewerId: String?, titleType: String, titleId: String, watched: Boolean) {
        SearchGridKept.onTitleWatched(viewerId, titleType, titleId, watched)
    }
    fun clear() {
        SearchGridKept.clear()
        SearchTypedKept.clear()
    }
}

/** What's on in typed search's filters (in memory; a new search keeps only the sort and Hide watched) */
internal data class TypedFilters(
    val type: String = "all",
    val sort: String = "best",
    val decades: Set<Int> = emptySet(),
    val genres: Map<String, Int> = emptyMap(),
    val rating: Int = 0,
    val hideWatched: Boolean = false,
    // (Highest rated turned around: lowest first. The only typed order with another way round)
    val reverse: Boolean = false,
) {
    val count: Int
        get() =
            // (the order isn't a choice here: it shows on the count line, as on the grid)
            (if (decades.isNotEmpty()) 1 else 0) + genres.size + (if (rating > 0) 1 else 0) + (if (hideWatched) 1 else 0)

    fun cleared() = copy(sort = "best", decades = emptySet(), genres = emptyMap(), rating = 0, hideWatched = false, reverse = false)
}

/**
 * Typed search's filters and what was learned about its results, per viewer, kept while the app runs: Search
 * leaves the screen when a title opens from it, and Back finds the same filters, marks and details, so the
 * Top result and the order don't change under the finger. TMDB's details are per title, so a new search
 * reuses those it has.
 */
internal class SearchTypedKept {
    val typed = mutableStateOf(TypedFilters())
    val marks = mutableStateOf<Map<String, JSONObject>>(emptyMap())
    val details = mutableStateOf<Map<String, JSONObject?>>(emptyMap())
    val detailsState = mutableStateOf("idle")
    val detailsFor = mutableStateOf("")
    // (the words [typed] was last reset for)
    var words: String? = null

    companion object {
        private val kept = HashMap<String?, SearchTypedKept>()
        fun of(viewer: String?): SearchTypedKept = synchronized(kept) { kept.getOrPut(viewer) { SearchTypedKept() } }
        fun clear() = synchronized(kept) { kept.clear() }
    }
}

/**
 * Per viewer, from the last config: whether the saved prefs open at Home ([searchOpensHome]), on which tab
 * ([searchLaunchType]), and whether TMDB is on. Each is null before the first config ever came back.
 */
internal object SearchLaunchHint {
    private const val KEY = "opensHome."
    private const val TYPE = "homeType."
    private const val TMDB = "tmdb."
    private fun prefs(context: android.content.Context) = context.getSharedPreferences(SEARCH_LAUNCH, android.content.Context.MODE_PRIVATE)
    fun opensHome(context: android.content.Context, viewerId: String?): Boolean? {
        val p = prefs(context)
        return if (viewerId != null && p.contains(KEY + viewerId)) p.getBoolean(KEY + viewerId, true) else null
    }
    fun type(context: android.content.Context, viewerId: String?): String? = viewerId?.let { prefs(context).getString(TYPE + it, null) }
    fun tmdb(context: android.content.Context, viewerId: String?): Boolean? {
        val p = prefs(context)
        return if (viewerId != null && p.contains(TMDB + viewerId)) p.getBoolean(TMDB + viewerId, false) else null
    }
    fun note(context: android.content.Context, viewerId: String?, prefs: org.json.JSONObject?) {
        if (viewerId == null) return
        val type = searchLaunchType(prefs)
        prefs(context).edit()
            .putBoolean(KEY + viewerId, searchOpensHome(prefs))
            .apply { if (type != null) putString(TYPE + viewerId, type) else remove(TYPE + viewerId) }
            .apply()
    }
    fun noteTmdb(context: android.content.Context, viewerId: String?, tmdb: Boolean) {
        if (viewerId != null) prefs(context).edit().putBoolean(TMDB + viewerId, tmdb).apply()
    }
    /** Sign-out or account switch: forgets every viewer's launch hints and [VeraFirstSeen]'s saved copy. */
    fun clearAll(context: android.content.Context) {
        prefs(context).edit().clear().apply()
        VeraFirstSeen.forget()
    }
}

internal object VeraFirstSeen {
    var spot by mutableStateOf<String?>(null)
    private val moods = ConcurrentHashMap<String, JSONObject>()
    private val genres = ConcurrentHashMap<String, List<JSONObject>>()
    private val chosen = ConcurrentHashMap<String, List<JSONObject>>()
    private val restored = ConcurrentHashMap.newKeySet<String>()
    @Volatile private var store: android.content.SharedPreferences? = null

    /** A cold launch: reads the viewer's saved copy into memory once, so Search Home paints whole before its config. */
    fun restore(context: android.content.Context, viewerId: String?) {
        val p = context.getSharedPreferences(SEARCH_LAUNCH, android.content.Context.MODE_PRIVATE).also { store = it }
        val v = viewerId ?: return
        if (!restored.add(v)) return
        if (moods[v] == null) p.getString("moods.$v", null)?.let { runCatching { JSONObject(it) }.getOrNull() }?.let { moods[v] = it }
        for ((k, value) in p.all) {
            val list = (value as? String)?.let { runCatching { JSONArray(it).objects() }.getOrNull() } ?: continue
            if (k.startsWith("genres.$v|")) genres.putIfAbsent(k.removePrefix("genres."), list)
        }
        for (kids in listOf(false, true)) {
            val o = p.getString("chosen.$v|$kids", null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: continue
            chosen.putIfAbsent("$v|$kids|${o.optString("key")}", o.optJSONArray("list").objects())
        }
    }
    /** Sign-out or account switch (with [SearchLaunchHint.clearAll]). */
    fun forget() {
        moods.clear(); genres.clear(); chosen.clear(); restored.clear()
    }
    private fun save(key: String, value: String) { store?.edit()?.putString(key, value)?.apply() }

    fun moods(viewerId: String?): JSONObject? = viewerId?.let { moods[it] }
    fun moods(viewerId: String?, state: JSONObject?) {
        if (viewerId != null && state != null && moods.put(viewerId, state) !== state) save("moods.$viewerId", state.toString())
    }
    fun genres(viewerId: String?, type: String): List<JSONObject> = viewerId?.let { genres["$it|$type"] }.orEmpty()
    fun config(viewerId: String?, type: Any?, config: JSONObject) {
        if (viewerId == null || type !is String) return
        val list = config.optJSONArray("genres").objects()
        genres["$viewerId|$type"] = list
        save("genres.$viewerId|$type", JSONArray(list).toString())
    }
    fun chosen(viewerId: String?, kids: Boolean, genresKey: String): List<JSONObject>? = viewerId?.let { chosen["$it|$kids|$genresKey"] }
    fun chosen(viewerId: String?, kids: Boolean, genresKey: String, list: List<JSONObject>?) {
        if (viewerId == null || list == null) return
        if (chosen.put("$viewerId|$kids|$genresKey", list) !== list) {
            save("chosen.$viewerId|$kids", JSONObject().put("key", genresKey).put("list", JSONArray(list)).toString())
        }
    }
}

/** A profile's recent searches on this phone. */
object VeraRecent {
    class Entry(val query: String, val poster: String?)

    /** How many it keeps per profile, newest first: Search Home lists them all, as the beta's chips did */
    const val KEEP = 10

    private fun prefs(context: Context) = context.getSharedPreferences("vera-search-recent", Context.MODE_PRIVATE)
    private fun key(viewer: String?) = "r." + viewer.orEmpty()

    fun list(context: Context, viewer: String?): List<Entry> {
        val a = runCatching { JSONArray(prefs(context).getString(key(viewer), "[]")) }.getOrNull() ?: return emptyList()
        return (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val q = o.optString("q").trim().takeIf { it.length >= 2 } ?: return@mapNotNull null
            Entry(q, if (o.isNull("poster")) null else o.optString("poster").takeIf { it.startsWith("https://") })
        }
    }

    fun add(context: Context, viewer: String?, query: String, opened: Title): List<Entry> {
        if (query.length < 2) return list(context, viewer)
        val shown = if (opened.name.equals(query, true)) opened.name else query
        val next = (listOf(Entry(shown, opened.poster)) + list(context, viewer).filter { !it.query.equals(query, true) }).take(KEEP)
        save(context, viewer, next)
        return next
    }

    fun restore(context: Context, viewer: String?, entries: List<Entry>): List<Entry> {
        save(context, viewer, entries)
        return entries
    }

    fun clear(context: Context, viewer: String?): List<Entry> {
        save(context, viewer, emptyList())
        return emptyList()
    }

    /** Clears all profiles' recent searches on sign-out or account switch. */
    fun clearAll(context: Context) {
        prefs(context).edit().clear().apply()
    }

    private fun save(context: Context, viewer: String?, entries: List<Entry>) {
        val a = JSONArray()
        entries.forEach { a.put(JSONObject().put("q", it.query).put("poster", it.poster ?: JSONObject.NULL)) }
        prefs(context).edit().putString(key(viewer), a.toString()).apply()
    }
}
