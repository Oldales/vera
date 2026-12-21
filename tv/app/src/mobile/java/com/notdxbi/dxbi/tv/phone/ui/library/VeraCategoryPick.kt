package com.notdxbi.dxbi.tv.phone.ui.library

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldAction
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.veraHoldItem
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

// Add to category from anywhere (main quest phase 4, owner 2026-12-18): a held poster on Home, Search, a title page's
// More Like This or Continue Watching, and a long press on a title page's My List open Library's "Add 1 title to" sheet
// for that title. A title not in the Library joins My List once its categories are saved (categories only show Library
// titles), and Undo takes it out again along with the categories. In that order, a save cut short (the profile switched,
// a failure) leaves at most a category id for a title outside the Library, which nothing shows, never a stray My List
// entry; and a title still ticked in a category it was in before it left My List joins it again even with no tick changed.

/** Asks the app's one Add-to sheet (VeraCategoryPickHost, in PhoneApp) for [t], for the profile [who] that asked */
object VeraCategoryPick {
    class Ask(val t: Title, val who: String?)

    internal val asked = MutableStateFlow<Ask?>(null)

    /** Only films and series: the Library (and the plugin's My List add) takes no other kind */
    internal fun canAsk(t: Title, who: String?) = t.id.isNotBlank() && who != null && (t.type == "movie" || t.type == "series")

    fun ask(t: Title, who: String?) {
        if (canAsk(t, who)) asked.value = Ask(t, who)
    }

    /**
     * The hold menu's "Add to category" for [t]: as a row, or (the default) the round button in the menu's header,
     * as Settings › Library › Add to category says. First: the row (null when it shows in the header); second: the header's.
     */
    fun holdAction(t: Title, who: String?, close: () -> Unit): Pair<VeraHoldAction?, VeraHoldAction?> {
        if (!canAsk(t, who)) return null to null
        val a = VeraHoldAction("Add to category", VeraUiIcons.Tag) { close(); ask(t, who) }
        return if (VeraLook.libraryAddTo.value == "row") a to null else null to a
    }
}

/** The words after Done for one title from outside Library: "Dune added to Comfort", "… to 2 categories" */
internal fun categoryPickWords(name: String, names: List<String>, joinedList: Boolean): String = when (names.size) {
    0 -> "$name taken out of every category"
    1 -> if (joinedList) "$name added to My List and ${names[0]}" else "$name added to ${names[0]}"
    else -> if (joinedList) "$name added to My List and ${names.size} categories" else "$name added to ${names.size} categories"
}

/** The app's one Add-to sheet for titles outside Library (asked for with VeraCategoryPick.ask) */
@Composable
fun VeraCategoryPickHost(stremio: Stremio) {
    val ask by VeraCategoryPick.asked.collectAsState()
    // (the note's Undo outlives the sheet)
    val scope = rememberCoroutineScope()
    val a = ask ?: return
    key(a) { CategoryPick(stremio, a, scope) { if (VeraCategoryPick.asked.value === a) VeraCategoryPick.asked.value = null } }
}

@Composable
private fun CategoryPick(stremio: Stremio, a: VeraCategoryPick.Ask, scope: CoroutineScope, close: () -> Unit) {
    val context = LocalContext.current
    val closeNow by rememberUpdatedState(close)
    // (whether the title is in My List, and the Library's titles for the counts: asked for before the sheet shows, so
    // its ticks start from what's saved)
    var ready by remember { mutableStateOf<Pair<Boolean, Set<String>>?>(null) }
    // (another profile on: the sheet goes, so nothing in it acts for the wrong one)
    LaunchedEffect(a.who) { stremio.viewer.collect { if (it?.id != a.who) closeNow() } }
    LaunchedEffect(Unit) {
        try {
            // (no list read: the sheet would start from none, and Done would save over the profile's categories)
            check(VeraLibraryCategories.load(stremio, a.who)) { "no categories" }
            val marks = stremio.veraCallForViewer(a.who, "phone.veraSearchMarks", JSONArray().put(a.t.id)) as? JSONObject
            if (stremio.viewer.value?.id != a.who) return@LaunchedEffect closeNow()
            if (marks?.optBoolean("loading") == true) {
                VeraNotice.say(context, "Your library is still loading. Try again in a moment.")
                return@LaunchedEffect closeNow()
            }
            val inList = marks?.optJSONObject("marks")?.optJSONObject(a.t.id)?.optBoolean("inList")
                ?: throw IllegalStateException("no marks")
            val library = VeraLibraryMemory.all(a.who)?.map { it.optString("id") }?.toSet()
                ?: (stremio.veraCallForViewer(a.who, "phone.veraLibrarySearch", "", true) as? JSONObject)
                    ?.takeIf { !it.optBoolean("loading") }?.optJSONArray("items")
                    ?.let { items -> (0 until items.length()).mapNotNull { items.optJSONObject(it)?.optString("id") }.toSet() }
                ?: emptySet()
            ready = inList to library
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            VeraNotice.say(context, "Couldn't load your categories. Try again.")
            closeNow()
        }
    }
    val (inList, library) = ready ?: return
    val o = remember { veraHoldItem(a.t) }
    // (set when Done put the title in My List, so Undo takes it out again; and when that add failed)
    val joined = remember { booleanArrayOf(false, false) }
    fun done(saved: Boolean, undo: List<LibraryCategory>?) {
        close()
        picked(stremio, a, scope, context, o, joined[0], joined[1], saved, undo)
    }
    LibraryAddToSheet(
        stremio, a.who, listOf(a.t.id), library,
        onDismiss = close,
        // (after the categories saved, even when no tick changed: a title ticked in a category it was in before it
        // left My List still joins it)
        afterSave = { ticked ->
            if (ticked.isEmpty() || inList) true
            else try {
                val r = stremio.veraCallForViewer(a.who, "phone.veraSearchList", o, true) as? JSONObject
                (r?.optBoolean("ok") == true).also { joined[0] = it; joined[1] = !it }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                joined[1] = true
                false
            }
        },
        // (the host's scope: swiped away mid-save, Done still finishes, says so and offers Undo)
        work = scope,
        onDone = { saved, undo, _ -> done(saved, undo) },
    )
}

/** After Done: the note with Undo, or why nothing changed */
private fun picked(
    stremio: Stremio, a: VeraCategoryPick.Ask, scope: CoroutineScope, context: android.content.Context,
    o: JSONObject, joined: Boolean, listFailed: Boolean, saved: Boolean, undo: List<LibraryCategory>?,
) {
    if (!saved) {
        if (!listFailed) {
            VeraNotice.say(context, "Couldn't save categories. Try again.")
            return
        }
        // (the categories saved but My List didn't take the title: they go back as they were, so nothing changed)
        if (undo != null) scope.launch {
            runCatching { VeraLibraryCategories.save(stremio, a.who, undo) }
                .onFailure { if (it is CancellationException) throw it }
        }
        VeraNotice.say(context, "Couldn't add ${a.t.name} to My List. Try again.")
        return
    }
    if (undo == null && !joined) return
    val names = VeraLibraryCategories.of(a.who).filter { a.t.id in it.ids }.map { it.name }
    VeraNotice.offer(context, categoryPickWords(a.t.name, names, joined), "Undo") {
        scope.launch {
            if (stremio.viewer.value?.id != a.who) return@launch
            // (My List first, as Done added it last: cut short, only an unseen category id is left)
            val back = try {
                (!joined || (stremio.veraCallForViewer(a.who, "phone.veraSearchList", o, false) as? JSONObject)?.optBoolean("ok") == true) &&
                    (undo == null || VeraLibraryCategories.save(stremio, a.who, undo))
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                false
            }
            if (!back) VeraNotice.say(context, "Couldn't undo. Try again in a moment.")
        }
    }
}
