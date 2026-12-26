package com.notdxbi.dxbi.tv.phone.ui.library

import com.notdxbi.dxbi.tv.phone.Title
import org.json.JSONArray
import org.json.JSONObject

// Library's categories without the app around them, shared with the iPhone app

/** The name a category can have at most (vera/core: libraryCategories.clean keeps 40) */
internal const val LIBRARY_CATEGORY_NAME_MAX = 40

/** A category of the viewer's (synced as libraryCategories:<viewer>): its id, its name, the titles' ids in it */
internal data class LibraryCategory(val id: String, val name: String, val ids: List<String>)

/** The categories as the plugin keeps them */
internal fun libraryCategoriesFrom(a: JSONArray?): List<LibraryCategory> {
    if (a == null) return emptyList()
    return (0 until a.length()).mapNotNull { i ->
        val o = a.optJSONObject(i) ?: return@mapNotNull null
        val id = o.optString("id").takeIf { it.isNotBlank() } ?: return@mapNotNull null
        val ids = o.optJSONArray("ids")?.let { ids -> (0 until ids.length()).mapNotNull { ids.optString(it).takeIf { s -> s.isNotBlank() } } }.orEmpty()
        LibraryCategory(id, o.optString("name").ifBlank { "Untitled" }, ids)
    }
}

internal fun libraryCategoriesJson(list: List<LibraryCategory>): JSONArray = JSONArray().apply {
    list.forEach { c -> put(JSONObject().put("id", c.id).put("name", c.name).put("ids", JSONArray(c.ids))) }
}

/** A new category's id: unique, and within what the plugin keeps (/^[\w-]{1,40}$/) */
internal fun libraryCategoryNewId(): String = "c" + System.currentTimeMillis().toString(36) + (100..999).random()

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
