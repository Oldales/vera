package com.notdxbi.dxbi.tv.phone.ui.library

import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.shared.veraKeepInList
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONObject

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

    /** True once [viewer]'s saved list is the one kept; false when the plugin didn't answer for them (nothing changes) */
    suspend fun load(stremio: Stremio, viewer: String?): Boolean {
        if (viewer == null) return false
        val r = stremio.veraCallForViewer(viewer, "phone.veraLibraryCategories") as? JSONObject ?: return false
        if (r.optString("viewer").let { it.isNotEmpty() && it != viewer } || stremio.viewer.value?.id != viewer) return false
        kept.value = Kept(viewer, libraryCategoriesFrom(r.optJSONArray("list")))
        return true
    }

    /** Shown at once; true once the plugin kept it. False: the list is read again, so what shows is what's saved */
    suspend fun save(stremio: Stremio, viewer: String?, list: List<LibraryCategory>): Boolean {
        // (somebody else is watching by now: their list is the one that's kept)
        if (viewer == null || stremio.viewer.value?.id != viewer) return false
        kept.value = Kept(viewer, list)
        val r = try {
            stremio.veraCallForViewer(viewer, "phone.veraSaveLibraryCategories", libraryCategoriesJson(list)) as? JSONObject
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            null
        }
        if (r?.optBoolean("ok") == true && r.optString("viewer").let { it.isEmpty() || it == viewer }) {
            if (stremio.viewer.value?.id == viewer) kept.value = Kept(viewer, libraryCategoriesFrom(r.optJSONArray("list")))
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
}
