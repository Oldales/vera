package com.notdxbi.dxbi.tv.tvui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import com.notdxbi.dxbi.tv.phone.Continue
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.shared.veraRemoveContinue
import com.notdxbi.dxbi.tv.tvui.focus.TvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.parts.TvHeld
import com.notdxbi.dxbi.tv.tvui.parts.TvHoldMenu
import com.notdxbi.dxbi.tv.tvui.parts.TvToast
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Something to play: a film, or the episode [videoId]; without one, whatever comes next in the series. */
internal data class TvPlay(val title: Title, val videoId: String? = null)

/** What every page and layer works with ([LocalTvShell]). Main thread only. */
@Stable
internal class TvShell(val stremio: Stremio, val host: TvHost, val people: TvPeople, private val scope: CoroutineScope, private val toast: TvToast) {

    /** Titles whose page is open or under another, as the poster that opened them knew them */
    private val titles = HashMap<TvRoute, Title>()

    /** The page shows through the top bar (a billboard under it): asked as the bar draws. None: the bar is solid. */
    var clearBar by mutableStateOf<(() -> Boolean)?>(null)

    /** A few words at the bottom of the screen */
    fun say(text: String) = toast.say(text)

    /** A title's page. It has what [title] knows at once; the rest comes in on it. */
    fun openTitle(title: Title) {
        val route = TvRoute(TvScreen.TITLE, "${title.type}/${title.id}")
        titles[route] = title
        host.update(host.nav.go(route))
        titles.keys.retainAll((host.nav.back + host.nav.route).toSet())
    }

    fun titleOf(route: TvRoute): Title? = titles[route]

    private var plays: Pair<TvRoute, TvPlay>? = null

    /** Finds a stream for it and plays it, from where it was left. */
    fun play(what: TvPlay) {
        val route = TvRoute(TvScreen.FINDING, listOfNotNull(what.title.type, what.title.id, what.videoId).joinToString("/"))
        plays = route to what
        host.update(host.nav.go(route))
    }

    fun playOf(route: TvRoute): TvPlay? = plays?.takeIf { it.first == route }?.second

    /** Finishes [what] also when the page or menu that asked for it has gone: a change that was made is always told. */
    fun finish(what: suspend CoroutineScope.() -> Unit) = scope.launch(block = what)

    // ---- the hold menu ----

    /** OK was held on a card: what can be done with its title. [going]: from Continue watching. [here]: on its own page. */
    fun hold(held: TvHeld, going: Continue? = null, here: Boolean = false) =
        host.open(TvHoldMenu(held, host.place(held.id), stremio.viewer.value?.id, going, here))

    /** "type:id" of titles the viewer doesn't want suggested: out of every list at once, not only once it comes again */
    val gone = mutableStateListOf<String>()

    /** Ids just taken out of Continue watching: its row leaves them out at once */
    val removed = mutableStateListOf<String>()

    /** Whose title is being taken out right now: once is enough */
    private val settling = HashSet<Pair<String?, String>>()

    /** The menu closed: what it took out of Continue watching goes for real. */
    fun settleRemoved(who: String?, title: Title) {
        val one = who to title.id
        if (stremio.viewer.value?.id != who || title.id !in removed || !settling.add(one)) return
        scope.launch {
            val done = try {
                stremio.veraRemoveContinue(who, title.id)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                false
            }
            // (kept out until the list itself has gone without it, so it can come back when it's watched again)
            if (done) withTimeoutOrNull(LIST_MS) { stremio.continueWatching.first { list -> list.none { it.title.id == title.id } } }
            else if (stremio.viewer.value?.id == who) say("Couldn't remove it. Try again.")
            settling -= one
            // (somebody else's by now has nothing to do with this one)
            if (stremio.viewer.value?.id == who) removed -= title.id
        }
    }

    init {
        // (somebody else: nothing the one before had open or was about to play stays)
        people.forget = {
            titles.clear()
            plays = null
            gone.clear()
            removed.clear()
        }
    }
}

private const val LIST_MS = 10_000L

internal val LocalTvShell = staticCompositionLocalOf<TvShell> { error("No TvShell") }

/** While this page is up the top bar lies over it with no ground of its own, as long as [clear] says so. */
@Composable
internal fun TvClearBar(clear: () -> Boolean) {
    val shell = LocalTvShell.current
    val now by rememberUpdatedState(clear)
    DisposableEffect(shell) {
        val mine = { now() }
        shell.clearBar = mine
        onDispose { if (shell.clearBar === mine) shell.clearBar = null }
    }
}
