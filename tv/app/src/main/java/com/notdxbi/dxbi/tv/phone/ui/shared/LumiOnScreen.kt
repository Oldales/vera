package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.navigation.NavBackStackEntry
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first

/** Which [page] of which [host] (a tab pager, the app's navigation, the phone's activities) a Lumi is on */
internal data class LumiPage(val host: Any, val page: Any)

/** How far in front a Lumi stands, from the back. One further back never hides one further in front. */
enum class LumiDepth {
    /** Home's header: part of the page's frame */
    Frame,
    Page,
    /** The video's loading curtain, over the app's screens */
    Curtain,
    /** In a window over the app, a sheet or a dialog: found by itself */
    Over,
}

/** One Lumi's place in the [LumiLineup] */
internal class LumiSpot(
    val depth: LumiDepth = LumiDepth.Page,
    val pages: List<LumiPage> = emptyList(),
) {
    /** On two pages of one host: only seen together while one page takes the other's place */
    fun swaps(other: LumiSpot): Boolean =
        pages.any { a -> other.pages.any { b -> a.host == b.host && a.page != b.page } }
}

/**
 * One Lumi on the screen: the one that came last stays, the others leave, and when it goes away the one before it
 * comes back. One that loads behind an open sheet waits for it. Two pages mid-swipe keep theirs. Mirrors `vera/proofs/OneLumiSpec.lean`; compares spots by identity.
 */
@Stable
internal class LumiLineup {
    /** The Lumis that can be seen now, from back to front, and those of one depth in the order they came */
    private var line by mutableStateOf<List<LumiSpot>>(emptyList())

    fun has(spot: LumiSpot): Boolean = spot in line

    fun arrive(spot: LumiSpot) {
        if (spot in line) return
        line = line.takeWhile { it.depth <= spot.depth } + spot + line.dropWhile { it.depth <= spot.depth }
    }

    fun leave(spot: LumiSpot) {
        if (spot in line) line = line - spot
    }

    /** On the screen, and every Lumi after [spot] in the line is on a page it swaps with (mirrors `OneLumiSpec.shows`). */
    fun shows(spot: LumiSpot): Boolean {
        val i = line.indexOf(spot)
        return i >= 0 && (i + 1..line.lastIndex).all { spot.swaps(line[it]) }
    }

    companion object {
        /** The app's: sheets and dialogs are windows of their own, over the same screen */
        val app = LumiLineup()
    }
}

/** The swiped pages the content is on, outermost first */
private val LocalLumiPages = compositionLocalOf<List<LumiPage>> { emptyList() }

/** [content] is [page] of [host]: its Lumis and those of the host's other pages leave each other alone */
@Composable
internal fun LumiPageOf(host: Any, page: Any, content: @Composable () -> Unit) =
    CompositionLocalProvider(LocalLumiPages provides LocalLumiPages.current + LumiPage(host, page), content = content)

/** A Lumi's spot, on the pages it's composed in; off the line once it leaves the composition */
@Composable
internal fun rememberLumiSpot(on: LumiDepth): LumiSpot {
    val view = LocalView.current
    val activity = LocalContext.current.findHostActivity()
    // (each screen of the app's navigation is its own lifecycle owner; a sheet's is the activity)
    val screen = (LocalLifecycleOwner.current as? NavBackStackEntry)?.id
    val swiped = LocalLumiPages.current
    val spot = remember(on, view, activity, screen, swiped) {
        // (a sheet or a dialog is a window of its own)
        val depth = if (activity != null && view.rootView !== activity.window.decorView) LumiDepth.Over else on
        // The player is an activity over Home: they leave each other's Lumi alone.
        val pages = listOfNotNull(activity?.let { LumiPage("activity", it) }, screen?.let { LumiPage("screen", it) })
        LumiSpot(depth, pages + swiped)
    }
    DisposableEffect(spot) { onDispose { LumiLineup.app.leave(spot) } }
    return spot
}

/** On the line while any of it is inside the window: not while scrolled off, or on a tab's page beside the screen */
internal fun Modifier.lumiSpot(spot: LumiSpot): Modifier = onGloballyPositioned {
    if (it.boundsInWindow().isEmpty) LumiLineup.app.leave(spot) else LumiLineup.app.arrive(spot)
}

/** A Lumi that covers the screen and draws itself (the loading stages): the others leave for it, it always stays */
@Composable
internal fun LumiCoversScreen() = Spacer(Modifier.fillMaxSize().lumiSpot(rememberLumiSpot(LumiDepth.Curtain)))

/** How [rememberLumiPresence] updates a Lumi's fade when on-screen or lineup visibility changes. */
internal enum class LumiFadeAction { SnapOff, Snap, Animate }

/** Off-screen snaps dark at once; coming back on-screen snaps to its current visibility; on-screen changes fade. */
internal fun lumiFadeAction(wasOnScreen: Boolean, onScreen: Boolean): LumiFadeAction = when {
    !onScreen -> LumiFadeAction.SnapOff
    !wasOnScreen -> LumiFadeAction.Snap
    else -> LumiFadeAction.Animate
}

/** How much of a Lumi is there, 0 to 1. Read while drawing. */
@Stable
internal class LumiPresence(private val spot: LumiSpot) {
    internal var fade by mutableStateOf<Animatable<Float, AnimationVector1D>?>(null)

    /** On the screen (currently in the lineup) */
    val onScreen: Boolean get() = LumiLineup.app.has(spot)

    /** It's on the screen and the one that shows (or on its way in) */
    val here: Boolean get() = LumiLineup.app.shows(spot)

    /** (before the fade is set up, on its first frames: all there or not at all, so it never flashes) */
    val value: Float get() = fade?.value ?: if (here) 1f else 0f
}

/** Fades out as a newer Lumi comes and back in once that one is gone; at once under reduced motion or when moving off-screen */
@Composable
internal fun rememberLumiPresence(spot: LumiSpot): LumiPresence {
    val presence = remember(spot) { LumiPresence(spot) }
    val calm by rememberUpdatedState(VeraCalm.current())
    LaunchedEffect(presence) {
        snapshotFlow { LumiLineup.app.has(spot) }.first { it }
        val fade = Animatable(if (presence.here) 1f else 0f)
        presence.fade = fade
        var wasOnScreen = true
        snapshotFlow { presence.onScreen to presence.here }.collectLatest { (onScreen, here) ->
            val action = lumiFadeAction(wasOnScreen, onScreen)
            wasOnScreen = onScreen
            when (action) {
                LumiFadeAction.SnapOff -> fade.snapTo(0f)
                LumiFadeAction.Snap -> fade.snapTo(if (here) 1f else 0f)
                LumiFadeAction.Animate -> {
                    val to = if (here) 1f else 0f
                    if (calm) fade.snapTo(to)
                    else fade.animateTo(to, tween(if (here) VeraMotion.Dur.Ui else VeraMotion.Dur.Exit, easing = VeraMotion.EaseOut))
                }
            }
        }
    }
    return presence
}
