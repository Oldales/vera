package com.notdxbi.dxbi.tv.phone

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.FlightValue
import com.notdxbi.dxbi.tv.phone.ui.shared.LocalVeraHoldBack
import com.notdxbi.dxbi.tv.phone.ui.shared.LocalVeraPageOnTop
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldBack
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraPosters
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTitleFrame
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTitleMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraCalmFade
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraTitleMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.veraHoldIn
import com.notdxbi.dxbi.tv.phone.ui.shared.veraHoldOut
import com.notdxbi.dxbi.tv.phone.ui.shared.veraTitleRoot
import android.net.Uri
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsIgnoringVisibility
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.AddonsScreen
import com.notdxbi.dxbi.tv.phone.ui.DetailScreen
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.DxTheme
import com.notdxbi.dxbi.tv.phone.ui.HomeScreen
import com.notdxbi.dxbi.tv.phone.ui.LibraryScreen
import com.notdxbi.dxbi.tv.phone.ui.LocalBarSpace
import com.notdxbi.dxbi.tv.phone.ui.cast.CastBarPlace
import com.notdxbi.dxbi.tv.phone.ui.cast.CastLayer
import com.notdxbi.dxbi.tv.phone.ui.cast.CastScreens
import com.notdxbi.dxbi.tv.phone.ui.cast.castBarRoom
import com.notdxbi.dxbi.tv.phone.ui.cast.rememberCastBarShown
import com.notdxbi.dxbi.tv.phone.ui.Logo
import com.notdxbi.dxbi.tv.phone.ui.ProfileScreen
import com.notdxbi.dxbi.tv.phone.ui.stats.statsScreens
import com.notdxbi.dxbi.tv.phone.ui.SearchScreen
import com.notdxbi.dxbi.tv.phone.ui.SignInScreen
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.haze

private enum class Tab(val route: String, val label: String, val on: ImageVector, val off: ImageVector) {
    Home("home", "Home", VeraUiIcons.HomeOn, VeraUiIcons.HomeOff),
    Search("search", "Search", VeraUiIcons.SearchActive, VeraUiIcons.SearchIdle),
    // (only with Vera settings → Library in the tab bar: Profile → Library otherwise)
    Library("library", "Library", VeraUiIcons.LibraryOn, VeraUiIcons.LibraryOff),
    Addons("addons", "Addons", VeraUiIcons.AddonsOn, VeraUiIcons.AddonsOff),
    Profile("profile", "Profile", VeraUiIcons.ProfileOn, VeraUiIcons.ProfileOff),
}

/** How much of the screen's bottom the tab bar covers, above [barBottom] (screens leave this much room) */
private val BarSpace = 96.dp

/**
 * The room under the tab bar's labels. dx.bi runs full screen, so with the system bars hidden their
 * inset is 0 and the bar sat on the very edge, where the gesture strip and the screen's rounded corners
 * cut into it (Home and Profile most). It keeps clear of where the navigation bar would be (up to a
 * gesture strip's height, not the 48 dp of three-button navigation) and of the rounded corners.
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun barBottom(): androidx.compose.ui.unit.Dp {
    val density = androidx.compose.ui.platform.LocalDensity.current
    val shown = WindowInsets.navigationBars.getBottom(density)
    val hidden = WindowInsets.navigationBarsIgnoringVisibility.getBottom(density)
    val corner = roundedCorner()
    return with(density) {
        maxOf(shown.toDp(), minOf(hidden.toDp(), 24.dp), corner * 0.3f, 10.dp)
    }
}

/** The radius of the screen's bottom corners (0 where Android doesn't say: before Android 12) */
@Composable
private fun roundedCorner(): androidx.compose.ui.unit.Dp {
    if (android.os.Build.VERSION.SDK_INT < 31) return 0.dp
    val view = androidx.compose.ui.platform.LocalView.current
    val density = androidx.compose.ui.platform.LocalDensity.current
    val insets = view.rootWindowInsets ?: return 0.dp
    val r = maxOf(
        insets.getRoundedCorner(android.view.RoundedCorner.POSITION_BOTTOM_LEFT)?.radius ?: 0,
        insets.getRoundedCorner(android.view.RoundedCorner.POSITION_BOTTOM_RIGHT)?.radius ?: 0,
    )
    return with(density) { r.toDp() }
}

/**
 * dx.bi on a phone: native screens over Stremio's page, which keeps doing Stremio's work underneath
 * ([Engine]). Every screen is native: the page itself is never shown.
 */
@Composable
fun PhoneApp(engine: Engine) {
    val context = LocalContext.current
    // (Stremio's state is read and turned into screens' data off the main thread, so scrolling never waits for it)
    val scope = rememberCoroutineScope { kotlinx.coroutines.Dispatchers.Default }
    val stremio = remember {
        val appContext = context.applicationContext
        Stremio(appContext, engine, scope) { registry ->
            PhoneUiSessionAdapter.register(appContext, scope, registry)
        }
    }
    com.notdxbi.dxbi.tv.phone.ui.settings.VeraShareParts.OnResume { stremio.veraShareOpened() }
    // Vera: tell the current page what played on its own (stop when its screen is gone)
    LaunchedEffect(stremio) { com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.runReplays(context, stremio) }
    // Vera: and what a TV plays since before Vera was closed goes on
    LaunchedEffect(stremio) { com.notdxbi.dxbi.tv.Cast.pickUps(context, stremio) }
    DxTheme {
        val account by stremio.account.collectAsState()
        val ready by stremio.ready.collectAsState()
        val guest by stremio.guest.collectAsState()
        val a = account
        // no internet: the downloads still play (Stremio's page may never start without it)
        var offline by remember { mutableStateOf(false) }
        var snackbarBarInset by remember { mutableStateOf(0.dp) }
        val castCovers by remember { androidx.compose.runtime.derivedStateOf { CastScreens.covers } }
        Box(Modifier.fillMaxSize()) {
            // (TalkBack reads nothing of the app while the cast screen is over it)
            Box(Modifier.fillMaxSize().then(if (castCovers) Modifier.clearAndSetSemantics {} else Modifier)) { when {
                offline -> com.notdxbi.dxbi.tv.phone.ui.DownloadsScreen(onBack = { offline = false }, offline = true)
                a != null && !a.signedIn && !guest -> SignInScreen(stremio)
                else -> com.notdxbi.dxbi.tv.phone.ui.settings.VeraStartup(
                    stremio = stremio,
                    engineReady = a != null || ready,
                    onOfflineDownloads = {
                        if (!com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.offlineDownloadsBlocked(context)) {
                            offline = true
                        }
                    },
                ) {
                    com.notdxbi.dxbi.tv.phone.ui.settings.VeraSetupGate(stremio) {
                        Screens(stremio, onSnackbarBarInset = { snackbarBarInset = it })
                    }
                }
            } }
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraStartingScreen()
            // Vera: what the TV plays, over all of the app (phone/ui/cast)
            CastLayer()
            // Vera: the launch intro, over whatever opens first, once a process (a cold start)
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraLaunchIntroOverlay()
            // Vera: in-app update sheet hosted once at the top level so Sign-in, offline Downloads, and startup screens get it too
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdateHost()
            // Vera Beta: what closed the app the last time
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraCrashNote()
            // Vera: VeraNotice's snackbar hosted once at the top level so update/app notices show on Sign-in and offline Downloads too
            val notices = remember { androidx.compose.material3.SnackbarHostState() }
            LaunchedEffect(Unit) {
                com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.flow.collectLatest { n ->
                    // (what can't be taken back any more once it's gone stays longer)
                    val time = if (n.onGone != null) androidx.compose.material3.SnackbarDuration.Long else androidx.compose.material3.SnackbarDuration.Short
                    n.run({ notices.showSnackbar(n.text, actionLabel = n.action, duration = time) == androidx.compose.material3.SnackbarResult.ActionPerformed }) {
                        notices.currentSnackbarData?.dismiss()
                    }
                }
            }
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraSnackbarHost(
                notices,
                Modifier.align(Alignment.BottomCenter).padding(horizontal = VeraSpace.gutter).then(
                    if (snackbarBarInset > 0.dp && !castCovers) Modifier.padding(bottom = snackbarBarInset)
                    else Modifier.windowInsetsPadding(WindowInsets.navigationBars),
                ),
            )
        }
    }
}

/**
 * Opens a title's page. Vera: a double tap, or a tap while the page slides in, opens it once (the page
 * on top is already that title's); [replaceSame] replaces it instead, so a play=true page takes over.
 */
private fun NavHostController.openTitle(t: Title, motion: VeraTitleMotion, play: Boolean = false, stremio: Stremio? = null, replaceSame: Boolean = false, resumeToken: Int = 0, resumeVideoId: String? = null) {
    if (motion.opensAfter { openTitle(t, motion, play, stremio, replaceSame, resumeToken, resumeVideoId) }) return
    val here = currentBackStackEntry
    val same = here?.destination?.route?.startsWith("title/") == true &&
        here.arguments?.getString("type") == t.type && here.arguments?.getString("id") == t.id
    if (same && !replaceSame) return
    // (a merged show shown through a split carries the split's art and facts: the show's page previews its own art)
    previews["${t.type}:${t.id}"] = if (t.veraLabel == null) t
    else Title(id = t.id, type = t.type, name = t.name)
    if (play && resumeVideoId == null && stremio != null && stremio.viewer.value?.kids == false && stremio.isCanonicalMovieId(t.type, t.id)) {
        stremio.open(t.type, t.id)
    }
    // (series merge, REV 205: a merged show Search shows through a split series opens on that season, and its Play
    // starts that season; a Library item's saved episode goes along for a split's redirect)
    val openSeason = resumeVideoId == null && !play && t.veraOpenVideoId != null
    val resumeArg = veraOpenEpisode(resumeVideoId, t.veraOpenVideoId)?.let { "&resumeVideoId=${Uri.encode(it)}" }.orEmpty()
    val seasonArg = if (openSeason) "&openSeason=true" else ""
    val savedArg = t.veraSavedVideoId?.takeIf { !play && resumeVideoId == null }?.let { "&savedVideoId=${Uri.encode(it)}" }.orEmpty()
    navigate("title/${Uri.encode(t.type)}/${Uri.encode(t.id)}?play=$play&resumeToken=$resumeToken$resumeArg$seasonArg$savedArg") {
        if (same) popUpTo(here.destination.id) { inclusive = true }
    }
    // (from a poster: the page grows out of it; a page that plays at once has its own cover)
    if (!play) motion.opened(VeraPosters.tapped)
}

/** Vera: a screen pushed once, however fast it's tapped (a second tap, or one during the slide, isn't a second copy) */
private fun NavHostController.push(route: String) {
    if (currentBackStackEntry?.destination?.route?.substringBefore('?') != route.substringBefore('?')) navigate(route)
}

/** Vera: the entry sits straight above Home, where a tab goes: no back arrow (even while it slides away) */
private fun NavHostController.veraTabLevel(e: androidx.navigation.NavBackStackEntry): Boolean {
    val stack = currentBackStack.value
    val i = stack.indexOfLast { it.id == e.id }
    return i < 0 || stack.getOrNull(i - 1)?.destination?.route == Tab.Home.route
}

/** Vera: the routes of the screens on the back stack, from its bottom up to [e]; none once [e] is off it */
private fun NavHostController.routesTo(e: androidx.navigation.NavBackStackEntry): List<String?> {
    val stack = currentBackStack.value
    // (the graph itself is at the very bottom: no screen)
    return stack.take(stack.indexOfLast { it.id == e.id } + 1).filter { it.destination !is androidx.navigation.NavGraph }.map { it.destination.route }
}

private fun NavHostController.switchTo(tab: Tab, route: String = tab.route) {
    navigate(route) {
        popUpTo(graph.findStartDestination().id) { saveState = true }
        launchSingleTop = true
        // (Vera: never Home's: see veraRestoresTab)
        restoreState = veraRestoresTab(tab.route, route, Tab.Home.route)
    }
}

@Composable
private fun Screens(stremio: Stremio, onSnackbarBarInset: (androidx.compose.ui.unit.Dp) -> Unit) {
    // Vera: "Who's watching?" once at start when there's more than one viewer, and from Profile
    // (outside the key below: the choice it's making is what resets the screens)
    val who = androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf(false) }
    // (Home's picture, and Profile's when a profile needs its PIN, open it too)
    // (each request is taken once: built again after a rotation or a font-size change, nothing is waiting, UX audit #3)
    val veraAsk by com.notdxbi.dxbi.tv.phone.ui.settings.VeraMe.ask.waiting.collectAsState()
    LaunchedEffect(veraAsk) { if (com.notdxbi.dxbi.tv.phone.ui.settings.VeraMe.ask.take()) who.value = true }
    if (who.value) com.notdxbi.dxbi.tv.phone.ui.settings.WhoIsWatching(stremio) { who.value = false }
    // Vera: another profile starts again on Home, with none of the last one's tab stacks or title pages
    val veraViewerId = stremio.viewer.collectAsState().value?.id
    val veraNavFor = androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf<String?>(null) }
    val veraNavGen = androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableIntStateOf(0) }
    LaunchedEffect(veraViewerId) {
        val (kept, generation) = veraNavGeneration(veraNavFor.value, veraViewerId, veraNavGen.intValue)
        veraNavFor.value = kept
        veraNavGen.intValue = generation
    }
    androidx.compose.runtime.key(veraNavGen.intValue) { ScreensNav(stremio, who, onSnackbarBarInset) }
}

@Composable
private fun ScreensNav(
    stremio: Stremio,
    who: androidx.compose.runtime.MutableState<Boolean>,
    onSnackbarBarInset: (androidx.compose.ui.unit.Dp) -> Unit,
) {
    val nav = rememberNavController()
    // Vera: the poster a title page grows out of and goes back into (VeraTitlePage.kt)
    val motion = rememberVeraTitleMotion(nav)
    val entry by nav.currentBackStackEntryAsState()
    val route = entry?.destination?.route.orEmpty()
    // Vera: Library always in the tab bar, where Addons was; Addons is in Profile
    val tabs = Tab.entries.filter { it != Tab.Addons }
    val tab = tabs.firstOrNull { route.substringBefore('?') == it.route }
    // (the tab a title page lies over: that screen keeps its room for the bar, and the bar comes and goes with the page)
    val under = if (tab == null && route.startsWith("title/")) nav.previousBackStackEntry?.destination?.route?.substringBefore('?')?.let { r -> tabs.firstOrNull { it.route == r } } else null
    val haze = remember { HazeState() }
    // Vera (main quest phase 1): Search tapped again while it shows: its box takes the keyboard (SearchScreen's focusTap)
    var searchFocusTap by androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableIntStateOf(0) }
    // Vera (main quest phase 4): a tap on a tab, in the bar or the rail (veraBarTap). A tap never waits for a second
    // one: another tab switches (Search with its field unfocused, no keyboard). The one showing: Home glides to its
    // top, Search's field takes the keyboard, Library opens its Filter/Sort/Group sheet, Profile opens Settings. A
    // second tap on the same tab within VERA_BAR_DOUBLE_MS (a double tap from another tab) does the same in one go.
    val lastTap = remember { androidx.compose.runtime.mutableStateOf<Pair<String, Long>?>(null) }
    val veraGateScope = rememberCoroutineScope()
    val veraGateContext = LocalContext.current
    var veraGatePending by remember { mutableStateOf<Pair<() -> Unit, (() -> Unit)?>?>(null) }
    var veraGatePinWrong by remember { mutableStateOf<String?>(null) }
    fun veraGate(onCancel: (() -> Unit)? = null, go: () -> Unit) {
        veraGateScope.launch {
            when (stremio.veraLocked()) {
                null -> {
                    com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(veraGateContext, "Vera isn't ready yet. Try again in a moment.")
                    onCancel?.invoke()
                }
                false -> go()
                true -> if (stremio.veraUnlock(null)?.optBoolean("ok") == true) go() else veraGatePending = go to onCancel
            }
        }
    }
    veraGatePending?.let { (go, cancel) ->
        com.notdxbi.dxbi.tv.phone.ui.settings.PinDialog(
            "Settings and Addons need the parental PIN.",
            error = veraGatePinWrong,
            onCancel = {
                veraGatePending = null
                veraGatePinWrong = null
                cancel?.invoke()
            },
        ) { pin ->
            veraGatePinWrong = null
            veraGateScope.launch {
                val r = stremio.veraUnlock(pin)
                if (r?.optBoolean("ok") == true) {
                    veraGatePending = null
                    go()
                } else {
                    veraGatePinWrong = com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(r)
                        ?: "That isn't the parental PIN."
                }
            }
        }
    }
    // (the tab showing as the tap lands: read then, not from the last composition)
    fun showing(): String? = nav.currentBackStackEntry?.destination?.route.orEmpty().substringBefore('?').let { r -> tabs.firstOrNull { it.route == r }?.route }
    fun searchAndType() { if (showing() == Tab.Search.route) searchFocusTap++ else nav.switchTo(Tab.Search, veraSearchTabRoute(true)) }
    fun libraryFilter() { if (showing() != Tab.Library.route) nav.switchTo(Tab.Library); com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabTop.sheet(Tab.Library.route) }
    fun openSettings() { veraGate { if (showing() != Tab.Profile.route) nav.switchTo(Tab.Profile); nav.push("settings") } }
    val onTab: (Tab) -> Unit = { t ->
        val now = android.os.SystemClock.uptimeMillis()
        val double = veraBarDouble(lastTap.value, t.route, now)
        // (a double tap's second tap starts nothing: a third is a single tap again)
        lastTap.value = if (double) null else t.route to now
        when (veraBarTap(t.route, showing(), Tab.Search.route, double, Tab.Library.route, Tab.Profile.route)) {
            VeraBarTap.Switch -> if (t == Tab.Search) nav.switchTo(Tab.Search, veraSearchTabRoute(false)) else nav.switchTo(t)
            VeraBarTap.ScrollTop -> com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabTop.tap(t.route)
            VeraBarTap.FocusSearch -> searchFocusTap++
            VeraBarTap.LibrarySheet -> libraryFilter()
            VeraBarTap.OpenSettings -> openSettings()
            null -> {}
        }
    }
    // held (Search only), and TalkBack's custom actions on each tab
    val onHold: (Tab) -> Unit = { t -> if (t == Tab.Search) searchAndType() }
    val tabActions: (Tab) -> List<Pair<String, () -> Unit>> = { t ->
        when (t) {
            Tab.Search -> listOf("Search and type" to { searchAndType() })
            Tab.Library -> listOf("Filter and sort" to { libraryFilter() })
            Tab.Profile -> listOf("Open Settings" to { openSettings() })
            else -> emptyList()
        }
    }
    val config = LocalConfiguration.current
    // on its side, the tabs go down the left: the screen's height is too precious for a bar
    val sideways = config.screenWidthDp > config.screenHeightDp
    // Vera: with Remove animations on, the screen being left fades out over the next one (VeraCalmFade.kt)
    val calmFade = rememberVeraCalmFade(nav, motion) { r -> sideways && tabs.any { it.route == r?.substringBefore('?') } }
    val updateAvailable by com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt.availableVersion.collectAsState()
    val hasUpdateBadge = updateAvailable != null

    // Vera: Continue Watching's stream from last time wouldn't play: its title page finds another
    // (over that title's own page, when it's open: replaced, not a second copy)
    LaunchedEffect(nav) {
        stremio.veraResumeFailed.collect {
            stremio.veraResumeFallbackTaken(it)
            motion.settle()
            nav.openTitle(it.title, motion, play = true, stremio = stremio, replaceSame = true, resumeToken = it.startingToken, resumeVideoId = it.videoId)
        }
    }
    // Vera: a stremio:// addon link: the Addons screen, which offers to install it (VeraAddonLink);
    // gated behind the parental PIN on kids profiles so Addons is never pushed if cancelled.
    LaunchedEffect(nav) {
        com.notdxbi.dxbi.tv.phone.VeraAddonLink.pending.collect { link ->
            if (link != null) {
                veraGate(
                    onCancel = {
                        if (com.notdxbi.dxbi.tv.phone.VeraAddonLink.pending.value == link) {
                            com.notdxbi.dxbi.tv.phone.VeraAddonLink.pending.value = null
                        }
                    },
                ) {
                    val open = { nav.navigate(Tab.Addons.route) { launchSingleTop = true } }
                    if (!motion.opensAfter(open)) open()
                }
            }
        }
    }
    Box(Modifier.fillMaxSize().veraTitleRoot(motion, sideways)) {
    Row(Modifier.fillMaxSize().then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground())) {
    if (tab != null && sideways) TabRail(tabs, tab, onHold, tabActions, hasProfileUpdate = hasUpdateBadge) { onTab(it) }
    // (the rail has already kept clear of the camera on its side: a screen that did too started that much further in)
    Box(Modifier.weight(1f).fillMaxHeight().then(if (tab != null && sideways) Modifier.consumeWindowInsets(WindowInsets.safeDrawing.only(WindowInsetsSides.Start)) else Modifier)) {
        val bottom = barBottom()
        // Vera: the bar with what the TV plays, over the tab bar or in the corner beside the rail
        val castBar = castBarRoom(rememberCastBarShown(), sideways)
        fun barRoom(onTab: Boolean) = when {
            !onTab -> 0.dp
            sideways -> castBar
            else -> BarSpace + bottom + castBar
        }
        val barInset = barRoom(tab != null)
        androidx.compose.runtime.DisposableEffect(Unit) {
            onDispose { onSnackbarBarInset(0.dp) }
        }
        androidx.compose.runtime.SideEffect { onSnackbarBarInset(barInset) }
        val veraCalm = com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm.current()
        val veraTabRoutes = remember { setOf(Tab.Home.route, Tab.Library.route, Tab.Profile.route) }
        CompositionLocalProvider(
            // (by the screen that asks: one being left keeps its room, or its list would jump on its way out;
            // a window of its own, a dialog or a popup, isn't in a screen and goes by the one in front)
            LocalBarSpace providesComputed {
                val asks = androidx.lifecycle.compose.LocalLifecycleOwner.currentValue as? androidx.navigation.NavBackStackEntry
                val has = if (asks == null) (tab ?: under) != null else tabs.any { it.route == asks.destination.route?.substringBefore('?') }
                barRoom(has)
            },
            motion.rememberBacks(),
        ) {
            NavHost(
                nav,
                startDestination = Tab.Home.route,
                // (under reduced motion each screen fades with its ground, so nothing of the next shows through it)
                modifier = Modifier.fillMaxSize().haze(haze).then(with(calmFade) { Modifier.calmFade() })
                    .then(if (calmFade.on) com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground() else Modifier),
                // (nor may a clip of the NavHost's own outlive them there: VeraCalmFade.kt)
                sizeTransform = { if (calmFade.on) androidx.compose.animation.SizeTransform(clip = false) else null },
                // Vera: tabs cross-dissolve; pushed routes step along a shared X axis, the two screens overlapping
                // (veraStepIn/veraStepOut: VeraMotion.kt); under reduced motion (VeraCalm) they change at once,
                // beneath the fade of calmFade
                // (a title page grows out of its poster over a screen that stays where it is: VeraTitlePage.kt)
                enterTransition = {
                    when {
                        motion.flysIn(targetState.id) -> veraHoldIn()
                        veraCalm -> androidx.compose.animation.EnterTransition.None
                        targetState.destination.route.orEmpty().substringBefore('?') !in veraTabRoutes -> com.notdxbi.dxbi.tv.phone.ui.shared.veraStepIn(forward = true)
                        else -> veraFadeIn()
                    }
                },
                exitTransition = {
                    when {
                        motion.flysIn(targetState.id) -> veraHoldOut()
                        veraCalm -> androidx.compose.animation.ExitTransition.None
                        targetState.destination.route.orEmpty().substringBefore('?') !in veraTabRoutes -> com.notdxbi.dxbi.tv.phone.ui.shared.veraStepOut(forward = true)
                        else -> veraFadeOut()
                    }
                },
                popEnterTransition = {
                    when {
                        motion.flysOut(initialState.id) -> veraHoldIn()
                        veraCalm -> androidx.compose.animation.EnterTransition.None
                        initialState.destination.route.orEmpty().substringBefore('?') !in veraTabRoutes -> com.notdxbi.dxbi.tv.phone.ui.shared.veraStepIn(forward = false)
                        else -> veraFadeIn()
                    }
                },
                popExitTransition = {
                    when {
                        motion.flysOut(initialState.id) -> veraHoldOut()
                        veraCalm -> androidx.compose.animation.ExitTransition.None
                        initialState.destination.route.orEmpty().substringBefore('?') !in veraTabRoutes -> com.notdxbi.dxbi.tv.phone.ui.shared.veraStepOut(forward = false)
                        else -> veraFadeOut()
                    }
                },
            ) {
                composable(Tab.Home.route) {
                    HomeScreen(
                        stremio,
                        onOpen = { nav.openTitle(it, motion) },
                        onPlay = { nav.openTitle(it, motion, play = true, stremio = stremio) },
                        onResume = { if (!stremio.veraResume(it)) nav.openTitle(it.title, motion, play = true, stremio = stremio) }, // Vera: last time's stream at once
                        // Vera: a row's See all and Categories open on Search's own grid (VeraSearchFocus.open); Back: Home
                        onSeeAll = { link ->
                            com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus.open.value =
                                com.notdxbi.dxbi.tv.phone.ui.search.veraRowGrid(link, stremio.rows.value) ?: com.notdxbi.dxbi.tv.phone.ui.search.veraTypeGrid("movie")
                            nav.switchTo(Tab.Search, "search?focus=false")
                        },
                        onCategories = { type ->
                            com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus.open.value = com.notdxbi.dxbi.tv.phone.ui.search.veraTypeGrid(type)
                            nav.switchTo(Tab.Search, "search?focus=false")
                        },
                        onOpenSettings = { section ->
                            veraGate { nav.push(if (section.isEmpty()) "settings" else "settings?section=${Uri.encode(section)}") }
                        },
                        // Vera (main quest phase 1): Edit Home, at the end of Home and in each row's menu
                        onEditHome = { veraGate { nav.push("customise") } },
                        // (Home's "Couldn't reach your addons": what's saved still plays)
                        onDownloads = { veraGate { nav.push("downloads") } },
                    )
                }
                composable(
                    "search?q={q}&focus={focus}",
                    arguments = listOf(navArgument("q") { defaultValue = "" }, navArgument("focus") { type = NavType.BoolType; defaultValue = false }),
                ) { e ->
                    // (only taps made while this Search shows: one from an earlier Search doesn't open the keyboard)
                    val focusFrom = remember(e) { searchFocusTap }
                    SearchScreen(
                        stremio,
                        focusTap = searchFocusTap - focusFrom,
                        initial = e.arguments?.getString("q").orEmpty(),
                        focus = e.arguments?.getBoolean("focus") == true,
                        onOpen = { nav.openTitle(it, motion) },
                        onPlay = { nav.openTitle(it, motion, play = true, stremio = stremio) },
                        onDownloads = { veraGate { nav.push("downloads") } },
                    )
                }
                composable(Tab.Addons.route) { AddonsScreen(stremio, onBack = { nav.popBackStack() }) }
                composable(Tab.Profile.route) {
                    ProfileScreen(
                        stremio = stremio,
                        onAddons = { nav.push(Tab.Addons.route) },
                        onDownloads = { nav.push("downloads") },
                        onSettings = { nav.push("settings") },
                        onStats = { nav.push("stats") },
                        onShare = { nav.push("share") },
                        onSetup = { nav.push("setup") },
                    )
                }
                composable("setup") {
                    com.notdxbi.dxbi.tv.phone.ui.settings.VeraSetupWizardScreen(
                        stremio = stremio,
                        explicitReopen = true,
                        onDone = { nav.popBackStack() },
                    )
                }
                // Vera (REV 123 / Share v2): Share your setup
                composable("share") {
                    com.notdxbi.dxbi.tv.phone.ui.settings.VeraShareScreen(stremio, onBack = { nav.popBackStack() },
                        onCode = { nav.push("share/code") }, onEnter = { nav.push("share/enter") })
                }
                composable("share/code") {
                    com.notdxbi.dxbi.tv.phone.ui.settings.VeraShareCodeScreen(stremio, onBack = { nav.popBackStack() })
                }
                composable("share/enter") {
                    com.notdxbi.dxbi.tv.phone.ui.settings.VeraShareEnterScreen(stremio, onBack = { nav.popBackStack() }, onHome = { nav.switchTo(Tab.Home) })
                }
                composable(
                    "title/{type}/{id}?play={play}&resumeToken={resumeToken}&resumeVideoId={resumeVideoId}&openSeason={openSeason}&savedVideoId={savedVideoId}",
                    arguments = listOf(
                        navArgument("type") {}, navArgument("id") {},
                        navArgument("play") { type = NavType.BoolType; defaultValue = false },
                        navArgument("resumeToken") { type = NavType.IntType; defaultValue = 0 },
                        navArgument("resumeVideoId") { type = NavType.StringType; defaultValue = "" },
                        navArgument("openSeason") { type = NavType.BoolType; defaultValue = false },
                        navArgument("savedVideoId") { type = NavType.StringType; defaultValue = "" },
                    ),
                ) { e -> VeraTitleFrame(motion, e.id, transition) {
                    val type = e.arguments?.getString("type").orEmpty()
                    val id = e.arguments?.getString("id").orEmpty()
                    val play = e.arguments?.getBoolean("play") == true
                    val resumeToken = e.arguments?.getInt("resumeToken") ?: 0
                    val resumeVideoId = e.arguments?.getString("resumeVideoId")?.takeIf { it.isNotEmpty() }
                    val openSeason = e.arguments?.getBoolean("openSeason") == true
                    val savedVideoId = e.arguments?.getString("savedVideoId")?.takeIf { it.isNotEmpty() }
                    // Series merge (REV 205): a split series (Library, a Collection shelf, a link, More Info) opens its
                    // merged show on the mapped season and episode instead, in place of this entry. Known: at once.
                    // Unknown: the split's own page shows at once (never held back for the network), the verdict is
                    // looked up meanwhile (disk first) and a split found within 2.5 s, while this page is still on top,
                    // replaces it. Decided once per entry: coming back to the page doesn't move it.
                    val splitOpen = androidx.compose.runtime.saveable.rememberSaveable(e.id) {
                        veraSplitOpen(
                            type, id, play, resumeToken,
                            cached = when (stremio.seriesMerge.cached(id)) {
                                is com.notdxbi.dxbi.tv.phone.net.VeraSeriesMergeClient.Known.Split -> true
                                com.notdxbi.dxbi.tv.phone.net.VeraSeriesMergeClient.Known.NotSplit -> false
                                null -> null
                            },
                            knownParent = stremio.seriesMerge.isParentCached(id),
                        ).name
                    }
                    // (REV 206: Pending until the judgement decides; kept with the page, so a page recreated while the
                    // app was away, or after the process was ended, runs it again)
                    var splitJudge by androidx.compose.runtime.saveable.rememberSaveable(e.id) { mutableStateOf(VeraSplitJudge.Pending.name) }
                    // ("left" goes on the entry's own saved state: that is written when the activity saves, after a
                    // cancelled run's last step, survives the process ending and goes with the entry)
                    val splitSaved = e.savedStateHandle
                    val splitContext = androidx.compose.ui.platform.LocalContext.current
                    fun openMerged(v: com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge.Verdict) {
                        // (the merged show's own name, or none yet: never the split's name)
                        previews["series:${v.parentId}"] = Title(id = v.parentId, type = "series", name = stremio.seriesMerge.parentName(v.parentId).orEmpty())
                        val video = veraSplitTarget(v, resumeVideoId, savedVideoId)
                        nav.navigate("title/series/${Uri.encode(v.parentId)}?play=false&resumeToken=0&resumeVideoId=${Uri.encode(video)}&openSeason=true") {
                            popUpTo(e.destination.id) { inclusive = true }
                        }
                        motion.handOver(e.id)
                    }
                    if (splitOpen == VeraSplitOpen.Redirect.name) {
                        val v = remember(e.id) { stremio.seriesMerge.verdict(id) }
                        if (v != null) {
                            LaunchedEffect(e.id) { if (nav.currentBackStackEntry?.id == e.id) openMerged(v) }
                            Box(Modifier.fillMaxSize().background(Dx.Background))
                            return@VeraTitleFrame
                        }
                    }
                    if (splitOpen == VeraSplitOpen.OpenAndJudge.name) {
                        LaunchedEffect(e.id) {
                            // (REV 206, SeriesMergeSpec.lean "A late verdict": judged once per entry. A run cancelled
                            // while another page is on top marks the entry left, so coming back never replaces the page
                            // the viewer returned to; one cancelled while still on top is the page being recreated, and
                            // the recreated page runs it again)
                            if (splitJudge == VeraSplitJudge.Done.name) return@LaunchedEffect
                            if (splitSaved.get<Boolean>(VERA_SPLIT_LEFT_KEY) == true) {
                                splitJudge = VeraSplitJudge.Done.name
                                return@LaunchedEffect
                            }
                            val onTopAtStart = nav.currentBackStackEntry?.id == e.id
                            if (veraSplitLeftOnStart(onTopAtStart)) splitSaved[VERA_SPLIT_LEFT_KEY] = true
                            if (!veraSplitJudgeRuns(VeraSplitJudge.Pending, left = false, onTop = onTopAtStart)) return@LaunchedEffect
                            // (REV 207, `cover`: another page taking the top while this waits marks the entry left at
                            // once, so Back before this page left the screen (the run never cancelled) keeps it too.
                            // A listener, called as each navigation happens: a flow could drop a quick go-and-Back)
                            val coverWatch = androidx.navigation.NavController.OnDestinationChangedListener { c, _, _ ->
                                if (c.currentBackStackEntry?.id != e.id) splitSaved[VERA_SPLIT_LEFT_KEY] = true
                            }
                            nav.addOnDestinationChangedListener(coverWatch)
                            try {
                                val v = stremio.splitVerdictFor(id)
                                if (v == null) {
                                    splitJudge = VeraSplitJudge.Done.name
                                    return@LaunchedEffect
                                }
                                // (a page still sliding in is STARTED, not RESUMED, and a disk verdict comes within that
                                // slide: wait for the page to come to rest, longer with slowed animations; a player
                                // activity in front keeps it from resuming, so that wait runs out and the page stays)
                                val scale = android.provider.Settings.Global.getFloat(
                                    splitContext.contentResolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f,
                                )
                                kotlinx.coroutines.withTimeoutOrNull(veraSplitRestWaitMs(kotlin.math.round(scale * 10f).toInt())) {
                                    e.lifecycle.currentStateFlow.first { it.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED) }
                                }
                                // (the show a small window's title is a split of, from memory or disk: one started from
                                // Library or Continue Watching may not have been looked at this session)
                                val playing = com.notdxbi.dxbi.tv.PlaybackBus.playingTitle()
                                val playingParent = playing?.let {
                                    (stremio.seriesMerge.load(it) as? com.notdxbi.dxbi.tv.phone.net.VeraSeriesMergeClient.Known.Split)?.verdict?.parentId
                                }
                                nav.removeOnDestinationChangedListener(coverWatch)  // (what follows may navigate itself)
                                val player = com.notdxbi.dxbi.tv.PlaybackBus.player
                                val mayReplace = veraSplitMayReplace(
                                    onTop = nav.currentBackStackEntry?.id == e.id,
                                    left = splitSaved.get<Boolean>(VERA_SPLIT_LEFT_KEY) == true,
                                    resumed = e.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED),
                                    starting = com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.text.value != null,
                                    playerBlocks = veraSplitPlayerBlocks(
                                        open = player != null,
                                        pip = player?.isInPictureInPictureMode == true,
                                        playing = playing,
                                        playingParent = playingParent,
                                        splitId = id,
                                        parentId = v.parentId,
                                    ),
                                )
                                splitJudge = VeraSplitJudge.Done.name
                                if (mayReplace) openMerged(v)
                            } catch (c: kotlinx.coroutines.CancellationException) {
                                // (only this effect being cancelled: not a timeout thrown from inside)
                                if (kotlinx.coroutines.currentCoroutineContext()[kotlinx.coroutines.Job]?.isActive == false &&
                                    veraSplitLeftOnCancel(onTopAtCancel = nav.currentBackStackEntry?.id == e.id)
                                ) splitSaved[VERA_SPLIT_LEFT_KEY] = true
                                throw c
                            } finally {
                                nav.removeOnDestinationChangedListener(coverWatch)
                            }
                        }
                    }
                    // (Back, from the arrow or from Android, also calls off a Play still looking up its saved route)
                    val leave = { stremio.cancelDetailResume(); motion.leave(e.id) }
                    val onTop = entry?.id == e.id || nav.currentBackStackEntry?.id == e.id
                    if (onTop) androidx.compose.runtime.SideEffect { motion.pageBack = leave; motion.callOff = stremio::cancelDetailResume }
                    // Vera: Back held goes past every title opened from another one (what's under a page stays as it is)
                    val routes = remember(e.id) { nav.routesTo(e) }
                    val steps = veraHoldBackSteps(routes)
                    val holdBack = if (steps > 1) VeraHoldBack(routes, tip = !play) { stremio.cancelDetailResume(); motion.leaveAll(e.id, steps) } else null
                    CompositionLocalProvider(LocalBarSpace provides 0.dp, LocalVeraPageOnTop provides onTop, LocalVeraHoldBack provides holdBack) { DetailScreen(
                        stremio,
                        type = type,
                        id = id,
                        preview = previews["$type:$id"],
                        play = play,
                        resumeToken = resumeToken,
                        resumeVideoId = resumeVideoId,
                        openSeason = openSeason,
                        // (M5: Back calls off a Play still looking up its saved route, and the page answers to it only while
                        // it's the screen on top, not while it slides out)
                        onBack = leave,
                        isCurrent = { nav.currentBackStackEntry?.id == e.id && !motion.leaving(e.id) },
                        onSearch = { name -> com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus.named = true; nav.navigate("search?q=${Uri.encode(name)}") },
                        onOpenSearchGrid = { grid ->
                            com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus.open.value = grid
                            nav.navigate("search?focus=false")
                        },
                        onOpen = { nav.openTitle(it, motion) }, // Vera: More Like This
                        onDownloads = { veraGate { nav.push("downloads") } }, // (main quest #24: the failed page's second button)
                    ) }
                } }
                composable("downloads") {
                    com.notdxbi.dxbi.tv.phone.ui.DownloadsScreen(
                        onBack = { nav.popBackStack() },
                        // (main quest #9: the empty page's Browse films opens Search's Browse on Films, as Home's Categories do)
                        onBrowseFilms = {
                            com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus.open.value = com.notdxbi.dxbi.tv.phone.ui.search.veraTypeGrid("movie")
                            nav.switchTo(Tab.Search, "search?focus=false")
                        },
                        stremio = stremio,
                    )
                }
                // (a tab of its own, or opened from Profile)
                // (Vera: its back arrow from where it sits, not the tab on top, which changes as it slides away; a
                // person or genre picked in its search opens Search over it, so Back comes back to Library)
                composable("library") { e ->
                    val veraTab = remember(e) { nav.veraTabLevel(e) }
                    LibraryScreen(stremio, onBack = if (veraTab) null else ({ nav.popBackStack() }), onOpen = { nav.openTitle(it, motion) }, onPlay = { nav.openTitle(it, motion, play = true, stremio = stremio) }, onSearch = { nav.push("search?focus=false") }, onEditCategories = { nav.push("libraryCategories") })
                }
                composable("customise") { com.notdxbi.dxbi.tv.phone.ui.home.VeraCustomiseHomeScreen(stremio, onBack = { nav.popBackStack() }) }
                // Vera: Library's categories (Group › Edit categories, or Settings › Library)
                composable("libraryCategories") { com.notdxbi.dxbi.tv.phone.ui.library.VeraLibraryCategoriesScreen(stremio, onBack = { nav.popBackStack() }) }
                composable(
                    "settings?section={section}",
                    arguments = listOf(navArgument("section") { defaultValue = "" }),
                ) { e ->
                    com.notdxbi.dxbi.tv.phone.ui.settings.VeraSettingsScreen(
                        stremio,
                        onBack = { nav.popBackStack() },
                        onCustomiseHome = { nav.push("customise") },
                        initialSection = e.arguments?.getString("section")?.takeIf { it.isNotEmpty() },
                        onLibraryCategories = { nav.push("libraryCategories") },
                    )
                }
                statsScreens(stremio, nav) { nav.openTitle(it, motion) }
                // Vera: the December story. Nothing leads here yet
                composable("story") { com.notdxbi.dxbi.tv.phone.ui.story.StoryRoute(stremio, onBack = { nav.popBackStack() }) }
            }
        }

        // Vera: the bottom edge takes no touches on any screen (Android's home gesture starts there)
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraEdgeShield(Modifier.align(Alignment.BottomCenter))
        // Vera: the one Add-to sheet for a title held (or My List long-pressed) outside Library
        com.notdxbi.dxbi.tv.phone.ui.library.VeraCategoryPickHost(stremio)
        // (it slides away under a pushed screen and back up on return, showing the last tab it had while it goes;
        // turning the phone swaps it for the rail at once: a new AnimatedVisibility starts shown, with no slide)
        // (over a page that flies it stays where it is and fades as the page says)
        val flying = motion.flying
        val flew = tab == null && motion.known(entry?.id)?.flew == true
        val barShown = tab ?: under.takeIf { flying != null }
        val barTab = remember { arrayOf(tab ?: Tab.Home) }
        androidx.compose.runtime.SideEffect {
            if (barShown != null) barTab[0] = barShown
            calmFade.hasBar = barShown != null
        }
        // (under the profile capsule, which opens over it)
        CastBarPlace(tab != null, haze, sideways, over = if (sideways) 0.dp else com.notdxbi.dxbi.tv.phone.ui.shared.veraBarHeight(androidx.compose.ui.platform.LocalDensity.current.fontScale) + bottom)
        // (the screen dims under the bar's open profile capsule; drawn, not composed, as it grows)
        if (!sideways) Box(Modifier.fillMaxSize().drawBehind {
            val d = com.notdxbi.dxbi.tv.phone.ui.shared.VeraBarEdge.dim.floatValue
            if (d > 0f) drawRect(com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens.BarDim, alpha = d)
        })
        if (!sideways) androidx.compose.animation.AnimatedVisibility(
            barShown != null || calmFade.keepsBar,
            Modifier.align(Alignment.BottomCenter).graphicsLayer { alpha = flying?.get(FlightValue.Tab)?.coerceIn(0f, 1f) ?: if (flew && !calmFade.on) 0f else calmFade.bar(barShown != null) },
            enter = if (veraCalm || flying != null) androidx.compose.animation.EnterTransition.None
                else androidx.compose.animation.slideInVertically(tween(VeraMotion.Dur.Move, easing = com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Decelerate)) { it } + fadeIn(tween(VeraMotion.Dur.Ui)),
            exit = if (veraCalm || flew) androidx.compose.animation.ExitTransition.None
                else androidx.compose.animation.slideOutVertically(tween(VeraMotion.Dur.Ui, easing = com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Accelerate)) { it } + fadeOut(tween(VeraMotion.Dur.Exit)),
        ) {
            // Vera (main quest phase 1): the glass pill (Home, Search, Library) and Profile's circle (VeraBar.kt)
            val shown = barShown ?: barTab[0]
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraBar(stremio, tabs.map { com.notdxbi.dxbi.tv.phone.ui.shared.VeraBarTab(it.label, it.on, it.off, it == Tab.Profile, hold = if (it == Tab.Search) ({ onHold(it) }) else null, actions = tabActions(it), badge = it == Tab.Profile && hasUpdateBadge) }, tabs.indexOf(shown), haze, bottom, Modifier) { i -> onTab(tabs[i]) }
        }
    }
    }
    }
}

/** Vera: tab switches cross-dissolve smoothly with no dark gap */
private fun veraFadeIn(): androidx.compose.animation.EnterTransition =
    fadeIn(tween(VeraMotion.Dur.Ui, easing = com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Decelerate))

private fun veraFadeOut(): androidx.compose.animation.ExitTransition =
    fadeOut(tween(VeraMotion.Dur.Exit, easing = com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Accelerate))

/** The tabs down the left side, for a phone on its side */
@Composable
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
private fun TabRail(
    tabs: List<Tab>,
    current: Tab,
    onHold: (Tab) -> Unit,
    actions: (Tab) -> List<Pair<String, () -> Unit>>,
    hasProfileUpdate: Boolean = false,
    onSelect: (Tab) -> Unit,
) {
    val view = androidx.compose.ui.platform.LocalView.current
    val calm = com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm.current()
    Column(
        Modifier.fillMaxHeight().background(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.card()).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Start + WindowInsetsSides.Vertical)).width(84.dp),
        verticalArrangement = Arrangement.spacedBy(VeraSpace.sm, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        tabs.forEach { t ->
            val on = t == current
            val spec = if (calm) androidx.compose.animation.core.snap() else com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.liquidColorSpec
            val tint by androidx.compose.animation.animateColorAsState(if (on) Dx.Accent else Dx.Muted, spec, label = "rail icon")
            val ink by androidx.compose.animation.animateColorAsState(if (on) Dx.Text else Dx.Muted, spec, label = "rail label")
            Column(
                Modifier.fillMaxWidth().veraPress(0.92f)
                    .combinedClickable(
                        interactionSource = remember { MutableInteractionSource() }, indication = null,
                        onLongClick = if (t == Tab.Search) ({ com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics.hold(view); onHold(t) }) else null,
                    ) { com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics.tick(view); onSelect(t) }
                    .semantics {
                        val a = actions(t)
                        if (a.isNotEmpty()) customActions = a.map { (name, act) -> androidx.compose.ui.semantics.CustomAccessibilityAction(name) { act(); true } }
                        if (t == Tab.Profile && hasProfileUpdate) stateDescription = "Update available"
                    }
                    .padding(vertical = VeraSpace.sm),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(contentAlignment = Alignment.Center) {
                    com.notdxbi.dxbi.tv.phone.ui.settings.VeraTabIcon(t == Tab.Profile, on) { Icon(if (on) t.on else t.off, contentDescription = t.label, tint = tint, modifier = Modifier.size(26.dp)) }
                    if (t == Tab.Profile && hasProfileUpdate) {
                        com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdateBadgeDot(
                            Modifier.align(Alignment.TopEnd),
                            size = 9.dp,
                        )
                    }
                }
                Spacer(Modifier.height(VeraSpace.xs))
                Text(t.label, color = ink, style = MaterialTheme.typography.bodySmall, fontWeight = if (on) FontWeight.Bold else FontWeight.Medium, maxLines = 1)
            }
        }
    }
}
