package com.notdxbi.dxbi.tv.tvui

import android.app.Activity
import android.view.accessibility.AccessibilityManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.notdxbi.dxbi.tv.Phone
import com.notdxbi.dxbi.tv.phone.Engine
import com.notdxbi.dxbi.tv.phone.PhoneUiSessionAdapter
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.DxTheme
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraFreshen
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLaunchIntro
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLaunchIntroOverlay
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvHere
import com.notdxbi.dxbi.tv.tvui.focus.TvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.focus.TvStep
import com.notdxbi.dxbi.tv.tvui.parts.TvBar
import com.notdxbi.dxbi.tv.tvui.parts.TvToast
import com.notdxbi.dxbi.tv.tvui.parts.TvToastPlace
import com.notdxbi.dxbi.tv.tvui.parts.tvBarId
import com.notdxbi.dxbi.tv.tvui.screens.TvEmptyPage
import com.notdxbi.dxbi.tv.tvui.screens.TvOpenLayer
import com.notdxbi.dxbi.tv.tvui.screens.TvSignInPage
import com.notdxbi.dxbi.tv.tvui.screens.TvStartPage
import com.notdxbi.dxbi.tv.tvui.screens.TvWhoPage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay

/** The TV's native screens over Stremio's page ([Engine]). */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
internal fun TvApp(engine: Engine, load: TvPageLoad) {
    val context = LocalContext.current
    // (Stremio's state is read and turned into screens' data off the main thread, as on the phone)
    val scope = rememberCoroutineScope { Dispatchers.Default }
    val stremio = remember {
        val app = context.applicationContext
        Stremio(app, engine, scope) { registry -> PhoneUiSessionAdapter.register(app, scope, registry) }
    }
    val mainScope = rememberCoroutineScope()
    val host = remember { TvHost(mainScope) }
    val toast = remember { TvToast() }
    // (never saved: Stremio's page asks for the PINs again once Android has closed Vera, so the TV does too)
    var picked by remember { mutableStateOf(false) }
    val people = remember { TvPeople(stremio, host, mainScope, toast::say) { picked = true } }
    // (the email and password form over the sign-in code)
    var typing by remember { mutableStateOf(false) }

    val ready by stremio.ready.collectAsState()
    load.Watch(ready)
    val first = first(stremio, picked, load.unreachable)
    val signedOut = first == TvFirst.SIGN_IN
    LaunchedEffect(signedOut) {
        if (signedOut) picked = false else typing = false
    }
    val gate = when (first) {
        TvFirst.LOADING, TvFirst.PROBLEM -> TvRoute(TvScreen.START)
        TvFirst.SIGN_IN -> TvRoute(TvScreen.SIGN_IN)
        TvFirst.WHO -> TvRoute(TvScreen.WHO)
        TvFirst.BROWSE -> null
    }
    LaunchedEffect(gate) { host.update(host.nav.gated(gate)) }
    if (first == TvFirst.BROWSE) {
        LaunchedEffect(stremio) { stremio.veraStartBrowsing() }
        VeraFreshen(stremio)
    }
    KeepPeople(stremio, people)
    LaunchFilm(picking = first == TvFirst.WHO)

    val view = LocalView.current
    DisposableEffect(host) {
        val reader = context.getSystemService(AccessibilityManager::class.java)
        host.held = { VeraLaunchIntro.holdsPicker }
        @Suppress("DEPRECATION")
        host.say = { if (reader.isTouchExplorationEnabled) view.announceForAccessibility(it) }
        Phone.remote = host
        onDispose { if (Phone.remote === host) Phone.remote = null }
    }
    LaunchedEffect(toast) { VeraNotice.flow.collect { toast.say(it.text) } }

    val activity = context as? Activity
    BackHandler {
        if (host.held()) return@BackHandler
        val nav = host.nav
        people.problem = null
        when (nav.step(TvHere(typing = typing && nav.gate?.screen == TvScreen.SIGN_IN, told = toast.said?.text == LEAVE_TEXT))) {
            TvStep.CLOSE_LAYER -> host.close()
            TvStep.TO_CODE -> typing = false
            TvStep.PREVIOUS -> host.update(nav.previous())
            TvStep.HOME -> host.update(nav.home())
            TvStep.TELL -> toast.say(LEAVE_TEXT, LEAVE_MS)
            // (with nobody chosen yet Vera is only put away: it's still starting, or waiting for a phone)
            TvStep.LEAVE -> if (nav.gate != null) activity?.moveTaskToBack(true) else activity?.finish()
            // (the steps of pages that aren't here yet)
            else -> Unit
        }
    }

    DxTheme {
        // (tags as resource ids: a test on a device finds a control, and the one the ring is on, by its name)
        Box(Modifier.fillMaxSize().background(TvColour.Ground).semantics { testTagsAsResourceId = true }) {
            TvCanvas {
                CompositionLocalProvider(LocalTvHost provides host) {
                    Box(Modifier.fillMaxSize()) {
                        val open = host.nav.layers
                        Box(Modifier.fillMaxSize().covered(open.isNotEmpty())) {
                            val page = host.nav.page
                            key(page) {
                                when (page.screen) {
                                    TvScreen.START -> UnderFilm {
                                        val problem = if (first != TvFirst.PROBLEM) null else if (ready) "Couldn't load profiles." else "Couldn't reach Stremio. Check the TV's internet connection."
                                        TvStartPage(page, problem) { if (ready) stremio.veraLoadStartup() else load.again() }
                                    }
                                    TvScreen.SIGN_IN -> UnderFilm { TvSignInPage(stremio, page, typing) { typing = it } }
                                    TvScreen.WHO -> TvWhoPage(people, page, shown = !VeraLaunchIntro.holdsPicker)
                                    // (not under the film: a page's first pictures would make it stutter)
                                    else -> if (!VeraLaunchIntro.holdsHome) TvEmptyPage(page)
                                }
                            }
                            if (tvBarId(page.screen) != null && !VeraLaunchIntro.holdsHome) {
                                val viewer by stremio.viewer.collectAsState()
                                TvBar(page.screen, viewer, solid = page.screen != TvScreen.HOME) { host.open(TvOpen.Me) }
                            }
                        }
                        for (layer in (open + host.closing).distinctBy { it.key }.sortedBy { it.key }) key(layer.key) {
                            Box(Modifier.fillMaxSize().covered(layer.key != open.lastOrNull()?.key)) {
                                TvOpenLayer(layer, leaving = open.none { it.key == layer.key }, stremio, people)
                            }
                        }
                        TvToastPlace(toast)
                    }
                }
            }
            VeraLaunchIntroOverlay()
        }
    }
}

/** Under something open, or closing: a screen reader finds nothing here */
private fun Modifier.covered(yes: Boolean) = if (yes) clearAndSetSemantics { } else this

/** A page that's getting ready while the launch film plays over it: drawn once the film covers it, so there's one Lumi */
@Composable
private fun UnderFilm(page: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().drawWithContent { if (!VeraLaunchIntro.holdsHome) drawContent() }) { page() }
}

/** The first screen, from what Stremio's page and the saved start say; it asks for the profiles once the page is there. */
@Composable
private fun first(stremio: Stremio, picked: Boolean, unreachable: Boolean): TvFirst {
    val ready by stremio.ready.collectAsState()
    val account by stremio.account.collectAsState()
    val guest by stremio.guest.collectAsState()
    val profiles by stremio.veraStartupProfiles.collectAsState()
    val fresh by stremio.veraStartupFresh.collectAsState()
    val problem by stremio.veraStartupProblem.collectAsState()
    val viewers by stremio.viewers.collectAsState()
    val inside = ready && (account?.signedIn == true || guest)
    val first = tvFirst(ready, account?.signedIn, guest, picked, profiles, fresh, problem, unreachable)
    LaunchedEffect(inside, profiles == null) {
        if (inside && (profiles == null || !fresh)) stremio.veraLoadStartup()
    }
    // (a new TV gets the other viewers from sync after its first answer)
    LaunchedEffect(first, viewers.size) {
        if (first == TvFirst.BROWSE && !picked && viewers.size > 1) stremio.veraLoadStartup()
    }
    return first
}

/** The viewers as they were saved, then as Stremio's page has them, and again each time Vera comes to the front. */
@Composable
private fun KeepPeople(stremio: Stremio, people: TvPeople) {
    val profiles by stremio.veraStartupProfiles.collectAsState()
    val fresh by stremio.veraStartupFresh.collectAsState()
    val viewers by stremio.viewers.collectAsState()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(profiles) { people.show(profiles) }
    LaunchedEffect(stremio) { stremio.guest.collect { people.guest = it } }
    LaunchedEffect(lifecycle, fresh, viewers) {
        if (!fresh) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            people.reload()
            // (a sync that came late brings the pictures: looked for once more)
            if (people.data?.list?.any { it.image == null } != false) {
                delay(2500)
                people.reload()
            }
        }
    }
}

/** The launch film leaves in one of two ways: into Who's watching once that has drawn, else into the page under it. */
@Composable
private fun LaunchFilm(picking: Boolean) {
    SideEffect {
        VeraLaunchIntro.pickerWaiting = picking
        VeraLaunchIntro.pickerShowing = picking
    }
    DisposableEffect(Unit) {
        onDispose {
            VeraLaunchIntro.pickerWaiting = false
            VeraLaunchIntro.pickerShowing = false
        }
    }
    val drawn = picking && !VeraLaunchIntro.holdsPicker
    LaunchedEffect(drawn) {
        if (!drawn) return@LaunchedEffect
        withFrameNanos { }
        VeraLaunchIntro.pickerDrawn()
    }
}

private const val LEAVE_TEXT = "Press Back again to leave Vera"
private const val LEAVE_MS = 2500L
