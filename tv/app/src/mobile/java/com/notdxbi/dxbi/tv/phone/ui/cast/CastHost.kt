package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import androidx.compose.ui.util.lerp
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.playback.CastUiState
import dev.chrisbanes.haze.HazeState
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Whether the cast screen is open, and its way to and from the bar over the tabs. The screen is a layer of the app's own
 * window rather than an Activity: its picture can shrink into the bar's, and the app goes on behind it.
 */
@Stable
internal object CastScreens {
    /** Asked for. It only shows once there's something to show ([CastRules.shows]). */
    var open by mutableStateOf(false)
        private set
    var page by mutableStateOf<CastPage?>(null)
    /** How long an open screen waits for something to show */
    private var waitMs = GRACE_MS

    /** And one that [shown] something already: only as long as the moment of nothing between two loads of one video */
    fun graceMs(shown: Boolean) = if (shown) GRACE_MS else waitMs

    /** Where the two pictures are in the window; null: not on screen */
    var still: Rect? = null
    var bar by mutableStateOf<Rect?>(null)

    /** The screen's ground, its contents, and its picture between the bar (0) and the screen (1) */
    var ground by mutableFloatStateOf(0f)
        private set
    var contents by mutableFloatStateOf(0f)
        private set
    var flight by mutableFloatStateOf(0f)
        private set
    /** The picture is on its way: neither the screen nor the bar draws it */
    var flying by mutableStateOf(false)
        private set
    /** The screen covers everything: what is under it is nobody's to touch or to read */
    val covers get() = open && ground == 1f

    fun show(at: CastPage? = null, waitMs: Long = GRACE_MS) {
        this.waitMs = waitMs
        closed = false
        page = at
        open = true
    }

    fun hide() {
        open = false
        page = null
    }

    suspend fun go(up: Boolean, calm: Boolean) {
        val to = if (up) 1f else 0f
        if (ground == to && contents == to && !flying) {
            flight = to
            return
        }
        if (calm) {
            // (one cross-fade, nothing moves: DESIGN.md's reduced motion)
            flying = false
            if (up) flight = 1f
            val g = ground
            val c = contents
            calmly {
                ground = g + (to - g) * it
                contents = c + (to - c) * it
            }
            flight = to
            return
        }
        // (a screen that just came is laid out in this frame: its picture's place is known in the next)
        if (up) repeat(2) { withFrameNanos { } }
        val flies = bar != null && still != null && (flying || flight == 1f - to)
        if (flies) flying = true else flight = 1f
        // (the words come once the ground covers the page, and are gone before it shows again: two pages of words never cross)
        val (first, second) = if (up) 0 to VeraMotion.Dur.Press else VeraMotion.Dur.Catch to 0
        coroutineScope {
            launch { animate(ground, to, animationSpec = tween(VeraMotion.Dur.Ui, first, VeraMotion.Standard)) { v, _ -> ground = v } }
            launch { animate(contents, to, animationSpec = tween(if (up) VeraMotion.Dur.Exit else VeraMotion.Dur.Press, second, VeraMotion.Standard)) { v, _ -> contents = v } }
            if (flies) animate(flight, to, animationSpec = tween(VeraMotion.Dur.Move, easing = VeraMotion.Standard)) { v, _ -> flight = v }
        }
        flight = to
        flying = false
    }

    /** The viewer closed it, so this cast doesn't open it again by itself */
    private var closed = false

    /** The viewer's way out. The TV plays on. */
    fun close() {
        closed = true
        hide()
    }

    /** A cast begins, or its first picture is there: its screen comes up, unless the viewer closed it before */
    fun begins() { if (!closed && !open) show() }

    /** The cast button's tap: false when nothing is cast, so the button does what it does */
    fun openIfCast(): Boolean {
        if (!CastRules.shows(CastPlug.source.state.value)) return false
        show()
        return true
    }

    /** Nothing is cast any more */
    fun over() { closed = false }

    private const val GRACE_MS = 600L
}

/** The cast screen over the app, with its sheet, and what is asked before a cast: who picks the stream, and the subtitles */
@Composable
internal fun BoxScope.CastLayer() {
    val source = CastPlug.source
    val now by source.state.collectAsState()
    val pending by source.pending.collectAsState()
    val screens = CastScreens
    val shows = CastRules.shows(now)
    // (what it last showed stays on its way out, and while one load ends and the next begins)
    val last = remember { mutableStateOf<CastUiState?>(null) }
    SideEffect { if (shows && last.value != now) last.value = now }
    val s = if (shows) now else last.value
    LaunchedEffect(shows, screens.open) {
        if (shows) return@LaunchedEffect
        delay(screens.graceMs(shown = last.value != null))
        // (closed already, it leaves nothing for the next time it opens)
        if (!screens.open) last.value = null
        screens.hide()
        screens.over()
    }
    val starts = CastRules.stage(now) == CastStage.STARTING
    LaunchedEffect(starts) { if (starts) screens.begins() }
    val calm = VeraCalm.current()
    val up = screens.open && s != null
    LaunchedEffect(up) {
        screens.go(up, calm)
        if (!up && !shows) last.value = null
    }
    DisposableEffect(Unit) { onDispose { screens.still = null } }
    if (s != null && (up || screens.ground > 0f || screens.flying)) {
        BackHandler(up && screens.page == null) { screens.close() }
        CastOver(s, up, calm)
    }
    CastChooserSheet(CastChoosing.now)
    CastPendingSheet(pending, source.actions)
}

@Composable
private fun CastOver(s: CastUiState, up: Boolean, calm: Boolean) {
    val screens = CastScreens
    val actions = CastPlug.source.actions
    Box(
        Modifier.fillMaxSize().semantics { paneTitle = "Casting" }
            // (nothing under it is touched, wherever on it a finger lands)
            .then(if (up) Modifier.pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent() } } else Modifier.clearAndSetSemantics {}),
    ) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = screens.ground }.then(VeraLook.ground()))
        CastScreen(
            s, actions, onBack = screens::close, onOpen = { screens.page = it },
            modifier = Modifier.graphicsLayer {
                alpha = screens.contents
                // (from a page without the bar it comes up a little instead)
                // (at 0 it stands still: where its picture lands is read from there)
                if (!calm && !screens.flying && screens.flight == 1f) translationY = (1f - screens.contents) * VeraSpace.xxl.toPx()
            },
            artHidden = { screens.flying },
            onStill = { if (!screens.flying) screens.still = Rect(it.positionInRoot(), it.size.toSize()) },
        )
        CastFlight(s)
        val page = screens.page?.takeIf { up && CastRules.allows(it, s) }
        // (for good: it doesn't come back by itself once the TV does)
        LaunchedEffect(page, screens.page) { if (up && page == null) screens.page = null }
        CastSheet(page, s, actions) { screens.page = it }
    }
}

/** The picture between the bar and the screen: from a circle of 40 dp to the whole of it, its fade coming with it */
@Composable
private fun CastFlight(s: CastUiState) {
    val screens = CastScreens
    if (!screens.flying) return
    val from = screens.bar ?: return
    val to = screens.still ?: return
    val dim = CastRules.words(s) != null
    Box(
        Modifier.layout { measurable, _ ->
            val f = screens.flight
            val w = lerp(from.width, to.width, f).toInt().coerceAtLeast(1)
            val h = lerp(from.height, to.height, f).toInt().coerceAtLeast(1)
            val p = measurable.measure(Constraints.fixed(w, h))
            layout(w, h) { p.place(lerp(from.left, to.left, f).toInt(), lerp(from.top, to.top, f).toInt()) }
        }.graphicsLayer {
            val f = screens.flight
            val round = size.width / 2
            val top = lerp(round, VeraRadius.Hero.toPx(), f)
            val bottom = lerp(round, 0f, f)
            shape = RoundedCornerShape(top, top, bottom, bottom)
            clip = true
        },
    ) {
        Box(Modifier.fillMaxSize().castStillFade { screens.flight }) {
            CastArt(s.title?.art, Modifier.fillMaxSize().graphicsLayer { alpha = if (dim) 1f - .66f * screens.flight else 1f }, if (dim) 1f else 0f)
        }
    }
}

/** The bar over the tabs is there: something is cast, and it can be seen */
@Composable
internal fun rememberCastBarShown(): Boolean {
    val s by CastPlug.source.state.collectAsState()
    return CastRules.shows(s)
}

/** The connected TV's name, for the streams picked for it */
@Composable
internal fun rememberCastDevice(): String {
    val s by CastPlug.source.state.collectAsState()
    return CastRules.tv(s.deviceName)
}

/** The room the bar takes over the tab bar, or in the corner beside the rail, for what scrolls under it and the notices */
internal fun castBarRoom(shown: Boolean, beside: Boolean): Dp = when {
    !shown -> 0.dp
    beside -> CastBarSize.heightBeside + CastBarSize.bottomBeside + VeraSpace.md
    else -> CastBarSize.height + CastBarSize.gap
}

/**
 * The bar in its place on a tab's page: over the tab bar ([over]: that one's top, from the bottom), or in the corner
 * beside the rail. It comes and goes with the cast.
 */
@Composable
internal fun BoxScope.CastBarPlace(there: Boolean, haze: HazeState?, beside: Boolean, over: Dp) {
    val source = CastPlug.source
    val now by source.state.collectAsState()
    val shows = there && CastRules.shows(now)
    val last = remember { arrayOfNulls<CastUiState>(1) }
    SideEffect { if (shows) last[0] = now }
    val fade = rememberCastFade(shows)
    val calm = VeraCalm.current()
    val s = if (shows) now else last[0] ?: return
    if (!shows && fade.value == 0f) return
    val screens = CastScreens
    DisposableEffect(Unit) { onDispose { screens.bar = null } }
    // (kept clear of a camera or a gesture strip at the side it's on)
    val free = WindowInsets.safeDrawing.asPaddingValues()
    val place = if (beside) Modifier.align(Alignment.BottomEnd).padding(end = free.calculateEndPadding(LocalLayoutDirection.current), bottom = free.calculateBottomPadding()).padding(start = VeraSpace.xxl, end = CastBarSize.endBeside, bottom = CastBarSize.bottomBeside + over).widthIn(max = CastBarSize.wide)
        else Modifier.align(Alignment.BottomCenter).padding(start = VeraSpace.gutter, end = VeraSpace.gutter, bottom = over + CastBarSize.gap).widthIn(max = 560.dp).fillMaxWidth()
    CastMiniBar(
        s, source.actions, haze, beside,
        place.graphicsLayer { alpha = fade.value; if (!calm) translationY = (1f - fade.value) * VeraSpace.md.toPx() }
            .then(if (shows) Modifier else Modifier.clearAndSetSemantics {}),
        artHidden = { screens.flying },
        onPicture = { screens.bar = it.boundsInRoot() },
        onOpen = { screens.show() }, onDevice = { screens.show(CastPage.DEVICE) },
    )
}
