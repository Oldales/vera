package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.library.VeraLibraryCategories
import com.notdxbi.dxbi.tv.phone.ui.library.VeraLibraryMemory
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import kotlinx.coroutines.CancellationException

/** [who]'s categories, to put [title] in or take it out of. [joined]: it's in My List now, since categories only show what is. */
internal class TvCategories(val title: Title, val who: String?, val inList: () -> Boolean, val joined: () -> Unit) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = Categories(key, leaving, this)
}

@Composable
private fun Categories(key: Int, leaving: Boolean, what: TvCategories) {
    val shell = LocalTvShell.current
    val stremio = shell.stremio
    val read = TvReadCategories(what.who)
    val kept by VeraLibraryCategories.state.collectAsState()
    val all = kept.takeIf { it.viewer == what.who }?.list.orEmpty()
    // (a category can hold titles that have left the Library: they don't show there, so they aren't counted)
    val library = remember { VeraLibraryMemory.all(what.who)?.mapTo(HashSet()) { it.optString("id") } }
    var busy by remember { mutableStateOf(false) }
    fun put(category: String, to: Boolean) {
        if (busy) return
        busy = true
        shell.finish {
            try {
                val done = VeraLibraryCategories.put(stremio, what.who, what.title, category, to, what.inList())
                if (done && to) what.joined()
                if (!done && stremio.viewer.value?.id == what.who) shell.say("Couldn't save categories. Try again.")
            } finally {
                busy = false
            }
        }
    }
    val there = kept.viewer == what.who
    TvPlace(key, start = if (all.isNotEmpty()) "ct-0" else if (there) "ct-new" else "ct-wait") {
        TvDrawer(leaving, shell.host::close, "Add to", what.title.name) {
            TvCluster("ct", TvAxis.Y) {
                all.forEachIndexed { i, category ->
                    val inside = what.title.id in category.ids
                    val count = category.ids.count { library == null || it in library || it == what.title.id }
                    TvLine("ct-$i", category.name, { put(category.id, !inside) }, sub = if (count == 1) "1 title" else "$count titles", mark = TvIcons.Check.takeIf { inside })
                }
                // (never as if there were none: they're still coming, or didn't)
                if (!there) TvLine("ct-wait", if (read.failed) "Try again" else "Loading your categories…", read.again, sub = if (read.failed) "Couldn't load your categories." else null, icon = TvIcons.Undo.takeIf { read.failed })
                TvLine("ct-new", "New category", { shell.host.open(TvOnPhone("Make it on your phone", "In Vera on your phone, open Settings, then Library, then Edit categories. It shows up here.")) }, icon = TvIcons.Add)
            }
        }
    }
}

/** Reading the categories: whether it [failed], and doing it [again] then */
internal class TvReading(val failed: Boolean, val again: () -> Unit)

/** Reads [who]'s categories ([VeraLibraryCategories.state] has them), for what shows them. */
@Composable
internal fun TvReadCategories(who: String?): TvReading {
    val shell = LocalTvShell.current
    var asked by remember { mutableIntStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(who, asked) {
        failed = false
        failed = try {
            !VeraLibraryCategories.load(shell.stremio, who)
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            true
        }
    }
    return TvReading(failed) { if (failed) asked++ }
}
