package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.Stremio
import kotlinx.coroutines.launch
import com.notdxbi.dxbi.tv.phone.ui.DownloadsScreen
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Logo
import com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard
import com.notdxbi.dxbi.tv.phone.ui.home.VeraHomeWarm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLaunchIntro
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress

/**
 * Stremio's library and account pulled again once a profile is chosen, and each time the app comes back to the
 * front (REV 44: nothing asked Stremio to sync a library that wasn't empty, so what other devices watched came
 * late). Stremio's own apps do it at start and on every focus; the plugin asks at most every 30 s
 * (vera/search.js, freshen).
 */
@Composable
private fun VeraFreshen(stremio: Stremio) {
    val owner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    DisposableEffect(owner) {
        val watch = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_START) scope.launch { runCatching { stremio.veraCall("phone.veraFreshen") } }
            else if (event == androidx.lifecycle.Lifecycle.Event.ON_STOP) stremio.veraFlushSignals()
        }
        owner.lifecycle.addObserver(watch)
        onDispose { owner.lifecycle.removeObserver(watch) }
    }
}

/**
 * Fail-closed check for opening cached Home before fresh engine profiles arrive:
 * requires an explicit [instantHomeSafe] snapshot proving a single unlocked non-kids profile
 * with no parental PIN or Stremio profile PIN (independent of Stremio's lock timeout).
 */
internal fun veraStartupCanOpenCached(profiles: org.json.JSONObject?): Boolean {
    if (profiles == null) return false
    if (profiles.optBoolean("show", true)) return false
    // (REV 195: the profile in use still locked never opens Home, whatever else the snapshot says)
    if (profiles.optBoolean("mustChoose", false)) return false
    if (!profiles.optBoolean("instantHomeSafe", false)) return false
    if (profiles.optBoolean("pinSet", true)) return false
    val list = profiles.optJSONArray("list") ?: return false
    if (list.length() != 1) return false
    val only = list.optJSONObject(0) ?: return false
    if (only.optBoolean("pinToOpen", false) || only.optBoolean("stremioPin", false)) return false
    if (only.optInt("kids", 0) > 0) return false
    return true
}

/** The engine's own answer opens Home without the picker only when it isn't asked for and the profile in use isn't locked. */
internal fun veraStartupFreshOpens(profiles: org.json.JSONObject): Boolean =
    !profiles.optBoolean("show") && !profiles.optBoolean("mustChoose", false)

/** The picker is asked for, or the profile in use is locked (a snapshot saying one without the other still shows it). */
internal fun veraStartupWantsPicker(profiles: org.json.JSONObject): Boolean =
    profiles.optBoolean("show") || profiles.optBoolean("mustChoose", false)

/**
 * The startup loader (Lumi, the wordmark) stays until the picker asked for has drawn its first frame. Hidden as
 * soon as the picker was wanted, a picker opened just after the launch intro left the bare ground showing, about
 * 1.2 s of black on a cold start while its window made its first frame (#26).
 */
internal fun veraStartupLoaderShown(showPicker: Boolean, pickerDrawn: Boolean): Boolean = !(showPicker && pickerDrawn)

/** Home is not composed or fetched until the initial engine boot & profile choice have finished. */
@Composable
fun VeraStartup(
    stremio: Stremio,
    engineReady: Boolean = true,
    onOfflineDownloads: (() -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    val calm = VeraCalm.current()
    val profiles by stremio.veraStartupProfiles.collectAsState()
    // (the profiles saved last time open the picker at once; only the engine's own decide it isn't needed
    // unless the saved snapshot proves the account is single-profile and cannot require a PIN)
    val fresh by stremio.veraStartupFresh.collectAsState()
    val problem by stremio.veraStartupProblem.collectAsState()
    val viewers by stremio.viewers.collectAsState()
    var chosen by rememberSaveable { mutableStateOf(false) }
    var selected by rememberSaveable { mutableStateOf(false) }
    var offline by rememberSaveable { mutableStateOf(false) }
    fun finish() {
        selected = true
        chosen = true
    }
    // (shown again after the engine started, as after signing in again: it asks for the profiles itself)
    LaunchedEffect(engineReady) {
        if (engineReady && stremio.ready.value && (profiles == null || !fresh)) stremio.veraLoadStartup()
    }
    // Home's card, made ready while the profile is picked: its first posters and their colours (VeraBillboard)
    val context = androidx.compose.ui.platform.LocalContext.current
    val offlineBlocked = com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.offlineDownloadsBlocked(context) ||
        com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.isPinLockedProfile(profiles) ||
        com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.isKidsProfile(profiles)
    LaunchedEffect(engineReady) {
        if (engineReady) VeraBillboard.warm(context, stremio.billboard.value)
    }
    // ...and as saved last time, with Home's first posters, already while the launch intro plays (VeraHomeRows.kt)
    LaunchedEffect(stremio) {
        VeraHomeWarm.warm(context, stremio)
        if (!stremio.ready.value) VeraBillboard.warm(context, stremio.billboard.value)
    }
    LaunchedEffect(engineReady, profiles, fresh, offline) {
        if (engineReady && !selected && !offline && profiles != null) {
            if (fresh) chosen = veraStartupFreshOpens(profiles!!)
            else if (veraStartupCanOpenCached(profiles)) chosen = true
        }
    }
    // A new device can receive the other viewers from sync after its first local snapshot.
    LaunchedEffect(engineReady, viewers.size) {
        if (engineReady && chosen && !selected && viewers.size > 1) stremio.veraLoadStartup()
    }
    // (the picker stays over Home until Home has drawn: it's a window of its own, and closing it at once left the
    // screen black while Home's first, slow frame was made)
    var pickerHeld by remember { mutableStateOf(false) }
    // (the picker's first frame is on screen: the loader under it may go)
    var pickerDrawn by remember { mutableStateOf(false) }
    if (engineReady && chosen) {
        LaunchedEffect(stremio) { stremio.veraStartBrowsing() }
        VeraFreshen(stremio)
        // (after the picker, Home comes in whole: fading it in from nothing showed black until its slow first frames passed)
        var appShown by remember { mutableStateOf(calm || selected) }
        LaunchedEffect(Unit) { appShown = true }
        val appAlpha by animateFloatAsState(if (appShown) 1f else 0f, tween(if (calm) 0 else VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut), label = "startupApp")
        // (not under the launch intro's flight: Home's slow first frame would stutter it; it comes in under the amber)
        if (!VeraLaunchIntro.holdsHome) Box(Modifier.fillMaxSize().then(VeraLook.ground()).graphicsLayer { alpha = appAlpha }) {
            content()
        }
        if (pickerHeld) LaunchedEffect(Unit) {
            // (the next frame: the one that composed Home has drawn it by then)
            withFrameNanos { }
            pickerHeld = false
        }
    } else if (offline && !offlineBlocked) {
        DownloadsScreen(onBack = { offline = false }, offline = true)
    } else {
        val showPicker = engineReady && profiles?.let(::veraStartupWantsPicker) == true && !problem
        // Single continuous launch timer across engine cold boot AND profile fetch: Lumi never unmounts and the arc never flickers.
        var showLoader by remember { mutableStateOf(false) }
        var slowBoot by remember { mutableStateOf(false) }
        LaunchedEffect(Unit) {
            kotlinx.coroutines.delay(400)
            showLoader = true
            kotlinx.coroutines.delay(7600)
            slowBoot = true
        }
        val showError = engineReady && problem
        val waitingForProfiles = !engineReady || (!showError && profiles == null)
        val openDownloads = {
            if (!offlineBlocked) {
                if (onOfflineDownloads != null) onOfflineDownloads() else offline = true
            }
        }
        Box(Modifier.fillMaxSize().then(VeraLook.ground())) {
            AnimatedVisibility(
                visible = veraStartupLoaderShown(showPicker, pickerDrawn),
                exit = if (calm) ExitTransition.None else fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)),
            ) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    val loaderAlpha by animateFloatAsState(if (showLoader && waitingForProfiles) 1f else 0f, tween(if (calm) 0 else VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut), label = "startupArcAlpha")
                    val showLowerAction = showError || (engineReady && showLoader) || (!engineReady && slowBoot)
                    val actionAlpha by animateFloatAsState(if (showLowerAction) 1f else 0f, tween(if (calm) 0 else VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut), label = "startupActionAlpha")
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(VeraSpace.xl)) {
                        com.notdxbi.dxbi.tv.phone.ui.shared.LumiCompanion(
                            mood = if (showError) com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood.Error else com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood.Loading,
                            size = 128.dp,
                        )
                        Logo(42.sp)
                        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                            if (loaderAlpha > 0.01f) {
                                Box(Modifier.graphicsLayer { alpha = loaderAlpha }) {
                                    VeraCinemaArc(size = 24.dp, strokeWidth = 2.dp, color = Dx.Accent)
                                }
                            }
                        }
                        Box(Modifier.height(104.dp), contentAlignment = Alignment.TopCenter) {
                            if (showLowerAction) {
                                Column(
                                    Modifier.graphicsLayer { alpha = actionAlpha },
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(VeraSpace.xs),
                                ) {
                                    if (showError) {
                                        Text("Couldn't load profiles.", color = Dx.Muted)
                                        TextButton(modifier = Modifier.veraPress(0.95f), onClick = { stremio.veraLoadStartup() }) { Text("Try again", color = Dx.Text) }
                                        if (!offlineBlocked) {
                                            TextButton(modifier = Modifier.veraPress(0.95f), onClick = openDownloads) { Text("Watch your downloads", color = Dx.Muted) }
                                        }
                                    } else if (!engineReady && slowBoot) {
                                        if (!offlineBlocked) {
                                            Text("Can't connect? Your downloads play without internet.", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = VeraSpace.xxxl))
                                            Spacer(Modifier.height(VeraSpace.sm))
                                            androidx.compose.material3.Button(
                                                modifier = Modifier.veraPress(0.97f),
                                                onClick = openDownloads,
                                                colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens.LightSurface, contentColor = com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens.OnLight),
                                            ) { Text("Watch your downloads") }
                                        } else {
                                            Text("Connect to the internet to unlock your profile.", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = VeraSpace.xxxl))
                                        }
                                    } else if (!offlineBlocked) {
                                        TextButton(modifier = Modifier.veraPress(0.95f), onClick = openDownloads) { Text("Watch your downloads", color = Dx.Muted) }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    // (Back here leaves the app, as a profile screen should: it never opens Home without a choice. In the same
    // place whether chosen or not, so the picker held over Home is the same one, not a new one starting over.)
    val activity = androidx.compose.ui.platform.LocalContext.current as? android.app.Activity
    val pickerProfiles = if (engineReady) profiles?.takeIf(::veraStartupWantsPicker) else null
    // (on a cold start it opens under the launch intro as usual, hidden until the intro's light has gone out,
    // then rises in out of the black; opened after the intro, it comes up as it always does)
    val pickerWanted = pickerProfiles != null && (!chosen || pickerHeld) && !offline
    SideEffect {
        VeraLaunchIntro.pickerWaiting = pickerWanted
        VeraLaunchIntro.pickerShowing = pickerWanted
    }
    // (a picker closed, then wanted again, waits for its own first frame)
    LaunchedEffect(pickerWanted) { if (!pickerWanted) pickerDrawn = false }
    DisposableEffect(Unit) {
        onDispose {
            VeraLaunchIntro.pickerWaiting = false
            VeraLaunchIntro.pickerShowing = false
        }
    }
    if (pickerWanted) {
        WhoIsWatching(stremio, initial = pickerProfiles, introEntrance = VeraLaunchIntro.holdsPicker, onCancel = { activity?.moveTaskToBack(true) }, onDrawn = { pickerDrawn = true }, onDone = {
            pickerHeld = true
            finish()
        })
    }
}
