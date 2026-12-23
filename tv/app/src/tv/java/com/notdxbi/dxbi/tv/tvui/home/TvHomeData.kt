package com.notdxbi.dxbi.tv.tvui.home

import android.os.SystemClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.ui.library.VERA_LIBRARY_EVENTS
import com.notdxbi.dxbi.tv.phone.ui.search.VeraMoodSpec
import com.notdxbi.dxbi.tv.phone.ui.search.veraOrderedMoodSpecs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/** A title of the library, and when it was saved */
internal class TvSaved(val title: Title, val added: Long)

/**
 * [who]'s library, as the phone's Library reads it (`phone.veraLibrarySearch`), read again whenever Stremio says it
 * changed, and every 30 s. Null while it's still coming.
 */
@Composable
internal fun rememberTvLibrary(stremio: Stremio, who: String?): State<List<TvSaved>?> {
    val shown = remember(who) { mutableStateOf<List<TvSaved>?>(null) }
    val said = remember { Channel<Unit>(Channel.CONFLATED) }
    LaunchedEffect(stremio) {
        stremio.engine.events.collect { (event, _) -> if (event in VERA_LIBRARY_EVENTS) said.trySend(Unit) }
    }
    LaunchedEffect(who) {
        if (who == null) return@LaunchedEffect
        val since = SystemClock.elapsedRealtime()
        while (true) {
            var next = AGAIN_MS
            // (what Stremio said before this ask is in its answer)
            said.tryReceive()
            try {
                val answer = stremio.veraCallForViewer(who, "phone.veraLibrarySearch", "", true) as? JSONObject
                if (answer != null) {
                    val other = answer.optString("viewer").let { it.isNotEmpty() && it != who }
                    val loading = other || answer.optBoolean("loading") && SystemClock.elapsedRealtime() - since < LOADING_MS
                    if (!loading) shown.value = withContext(Dispatchers.Default) {
                        answer.optJSONArray("items").objects().map { TvSaved(Title.from(it), it.optLong("added")) }
                    }
                    if (loading) next = SOON_MS
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                // (said once: what was there stays, and it's asked again)
                if (shown.value == null) stremio.engine.veraProblem("home", "myList", e)
            }
            // (Stremio said the library changed: a moment for the rest of its news, then ask)
            if (withTimeoutOrNull(next) { said.receive() } != null) delay(300)
        }
    }
    return shown
}

/**
 * The moods of Home's Moods row: [who]'s own order, as the phone's Search has them (favourites first), six of them.
 * Null until the viewer's moods have answered, or not in time: then the built-in ones.
 */
@Composable
internal fun rememberTvMoods(stremio: Stremio, who: String?, kids: Boolean): State<List<VeraMoodSpec>?> {
    val shown = remember(who, kids) { mutableStateOf<List<VeraMoodSpec>?>(null) }
    LaunchedEffect(who, kids) {
        if (who == null) return@LaunchedEffect
        val state = try {
            withTimeoutOrNull(MOODS_MS) { stremio.veraCallForViewer(who, "phone.veraMoodsState") as? JSONObject }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            stremio.engine.veraProblem("home", "moods", e)
            null
        }
        shown.value = withContext(Dispatchers.Default) { veraOrderedMoodSpecs(kids, state).take(TV_MOODS) }
    }
    return shown
}

/** How many moods Home shows, as the mockup has them */
internal const val TV_MOODS = 6

private const val AGAIN_MS = 30_000L
private const val SOON_MS = 1_000L
private const val LOADING_MS = 60_000L
private const val MOODS_MS = 4_000L
