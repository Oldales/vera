package com.notdxbi.dxbi.tv.phone.ui.library

import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.shared.veraKeepInList
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray
import org.json.JSONObject

/** The name a category can have at most (vera/core: libraryCategories.clean keeps 40) */
internal const val LIBRARY_CATEGORY_NAME_MAX = 40

/**
 * This viewer's categories (synced as libraryCategories:<viewer> through the plugin, vera/phone/controls-bridge.js).
 * Read when Library or Edit categories shows; a save shows at once and takes the plugin's cleaned list back, or goes
 * back to what's saved if it fails. Another viewer's list is never shown (it's kept with whose it is).
 */
internal object VeraLibraryCategories {
    data class Kept(val viewer: String?, val list: List<LibraryCategory>)

    private val kept = MutableStateFlow(Kept(null, emptyList()))
    val state: StateFlow<Kept> = kept

    fun of(viewer: String?): List<LibraryCategory> = kept.value.takeIf { it.viewer == viewer }?.list.orEmpty()

    fun parse(a: JSONArray?): List<LibraryCategory> {
        if (a == null) return emptyList()
        return (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val id = o.optString("id").takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val ids = o.optJSONArray("ids")?.let { ids -> (0 until ids.length()).mapNotNull { ids.optString(it).takeIf { s -> s.isNotBlank() } } }.orEmpty()
            LibraryCategory(id, o.optString("name").ifBlank { "Untitled" }, ids)
        }
    }

    fun toJson(list: List<LibraryCategory>): JSONArray = JSONArray().apply {
        list.forEach { c -> put(JSONObject().put("id", c.id).put("name", c.name).put("ids", JSONArray(c.ids))) }
    }

    /** True once [viewer]'s saved list is the one kept; false when the plugin didn't answer for them (nothing changes) */
    suspend fun load(stremio: Stremio, viewer: String?): Boolean {
        if (viewer == null) return false
        val r = stremio.veraCallForViewer(viewer, "phone.veraLibraryCategories") as? JSONObject ?: return false
        if (r.optString("viewer").let { it.isNotEmpty() && it != viewer } || stremio.viewer.value?.id != viewer) return false
        kept.value = Kept(viewer, parse(r.optJSONArray("list")))
        return true
    }

    /** Shown at once; true once the plugin kept it. False: the list is read again, so what shows is what's saved */
    suspend fun save(stremio: Stremio, viewer: String?, list: List<LibraryCategory>): Boolean {
        // (somebody else is watching by now: their list is the one that's kept)
        if (viewer == null || stremio.viewer.value?.id != viewer) return false
        kept.value = Kept(viewer, list)
        val r = try {
            stremio.veraCallForViewer(viewer, "phone.veraSaveLibraryCategories", toJson(list)) as? JSONObject
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            null
        }
        if (r?.optBoolean("ok") == true && r.optString("viewer").let { it.isEmpty() || it == viewer }) {
            if (stremio.viewer.value?.id == viewer) kept.value = Kept(viewer, parse(r.optJSONArray("list")))
            return true
        }
        runCatching { load(stremio, viewer) }.onFailure { if (it is CancellationException) throw it }
        return false
    }

    /**
     * Puts [t] in [category], or takes it out. One not in My List yet ([inList]) joins it once the category is saved
     * (categories only show what's in the Library); when it can't, the categories go back as they were.
     */
    suspend fun put(stremio: Stremio, viewer: String?, t: Title, category: String, to: Boolean, inList: Boolean): Boolean {
        val before = of(viewer)
        if (!save(stremio, viewer, before.map { if (it.id != category) it else it.copy(ids = if (to) it.ids - t.id + t.id else it.ids - t.id) })) return false
        if (!to || inList) return true
        val joined = try {
            stremio.veraKeepInList(viewer, t, true)
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            false
        }
        if (!joined) save(stremio, viewer, before)
        return joined
    }

    fun clear() {
        kept.value = Kept(null, emptyList())
    }

    /** A new category's id: unique, and within what the plugin keeps (/^[\w-]{1,40}$/) */
    fun newId(): String = "c" + java.lang.Long.toString(System.currentTimeMillis(), 36) + (100..999).random()
}

/** Why a name can't be used, or null when it can */
internal fun libraryCategoryNameProblem(name: String, cats: List<LibraryCategory>, renaming: String? = null): String? {
    val n = name.trim()
    return when {
        n.isEmpty() -> "Give it a name."
        n.length > LIBRARY_CATEGORY_NAME_MAX -> "Use $LIBRARY_CATEGORY_NAME_MAX characters or fewer."
        n.equals("Default", ignoreCase = true) -> "Default is the tab for titles in no category."
        cats.any { it.id != renaming && it.name.equals(n, ignoreCase = true) } -> "You already have “${n}”."
        else -> null
    }
}

/** The snackbar after Done (R2e): "3 titles added to Comfort", "… to 2 categories", or taken out of every one */
internal fun libraryAddedWords(n: Int, names: List<String>): String {
    val what = if (n == 1) "1 title" else "$n titles"
    return when (names.size) {
        0 -> "$what taken out of every category"
        1 -> "$what added to ${names[0]}"
        else -> "$what added to ${names.size} categories"
    }
}

/** The words after Done for one title from outside Library: "Dune added to Comfort", "… to 2 categories" */
internal fun categoryPickWords(name: String, names: List<String>, joinedList: Boolean): String = when (names.size) {
    0 -> "$name taken out of every category"
    1 -> if (joinedList) "$name added to My List and ${names[0]}" else "$name added to ${names[0]}"
    else -> if (joinedList) "$name added to My List and ${names.size} categories" else "$name added to ${names.size} categories"
}

/** Only films and series: the Library (and the plugin's My List add) takes no other kind */
internal fun veraCanCategorise(t: Title, who: String?) = t.id.isNotBlank() && who != null && (t.type == "movie" || t.type == "series")
