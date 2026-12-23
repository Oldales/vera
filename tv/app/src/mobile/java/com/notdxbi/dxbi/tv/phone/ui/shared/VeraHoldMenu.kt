package com.notdxbi.dxbi.tv.phone.ui.shared

import android.view.HapticFeedbackConstants
import androidx.compose.runtime.collectAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.gestures.ScrollableState
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import com.notdxbi.dxbi.tv.phone.Continue
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.library.VeraCategoryPick
import com.notdxbi.dxbi.tv.phone.ui.LocalBarSpace

// The hold menu, wherever a poster can be held (REV 66): Library's (REV 49–54), shared. Hold a poster: it lifts
// above a dim and a short menu opens right below it, never over it; the list scrolls a little for it when there's no
// room (and back after); above only when the list can't scroll that far; else a card along the bottom with the title
// named. Library, Search (Browse, typed results, its first screen's rows, More like this), Home's rows and Continue
// Watching, and a title page's More Like This.

private val HoldEase = VeraMotion.Standard

/**
 * The list a held poster scrolls with, so its menu can make room and give it back after ([scope] outlives the menu).
 * [top]: where the screen's header over the list ends now, in the window's pixels; the menu stays below it.
 */
class VeraHoldScroll(val state: ScrollableState, val scope: CoroutineScope, val top: () -> Float)

val LocalVeraHoldScroll = compositionLocalOf<VeraHoldScroll?> { null }

/**
 * The posters inside [content] scroll with [state] (the innermost list that moves them up and down). The header over
 * it: [topPx], read when a poster is held (Search's measured one), else [top] under the status bar (a fixed bar).
 */
@Composable
fun VeraHoldScrolls(state: ScrollableState, top: Dp = 0.dp, topPx: (() -> Float)? = null, content: @Composable () -> Unit) {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val fixed = WindowInsets.statusBars.getTop(density) + with(density) { top.toPx() }
    val read by rememberUpdatedState(topPx ?: { fixed })
    val scroll = remember(state, scope) { VeraHoldScroll(state, scope) { read() } }
    CompositionLocalProvider(LocalVeraHoldScroll provides scroll, content = content)
}

/** Where Search's header (SearchTop, also Library's) ends in the window now; 0 while none is shown */
object VeraSearchHeader {
    var bottom = 0f
}

/** Where Home's top bar ends in the window now, its chips in or out (dx.bi's HomeScreen.kt, patched in vera/mobile.mjs) */
object VeraHomeHeader {
    var bottom = 0f
}

/** Where a poster is in the window, all of it (a part out of the list's sight too); null once it has gone */
private fun LayoutCoordinates.whole(): Rect? =
    if (!isAttached) null else Rect(positionInWindow(), Size(size.width.toFloat(), size.height.toFloat()))

/**
 * True inside the lifted copy over the menu. That copy is drawn in the menu's own window: anything in a poster's
 * content that measures itself against the screen (Continue Watching's play circle, VeraBillboard.Reach) must skip it
 * there. Comparing places across the two windows throws "layouts are not part of the same hierarchy" (REV 66, seen on
 * the emulator).
 */
val LocalVeraHoldLifted = staticCompositionLocalOf { false }

/** A held poster: where it sits, its shape, the list it scrolls with, and itself drawn again to lift */
class VeraHoldTarget(
    val at: LayoutCoordinates?,
    val shape: Shape,
    val scroll: VeraHoldScroll?,
    val lifted: @Composable () -> Unit,
)

/** The poster last held: [VeraHoldBox] puts it as the hold lands, the screen's menu takes it as it opens */
object VeraHold {
    private var last: VeraHoldTarget? = null
    fun put(target: VeraHoldTarget) { last = target }
    fun take(): VeraHoldTarget? = last.also { last = null }
}

/** Opens a [VeraHoldBox]'s menu from elsewhere (Continue Watching's ⋮): the box lifts as if held */
class VeraHoldHandle {
    internal var hold: (() -> Unit)? = null
    fun open() { hold?.invoke() }
}

/**
 * A poster that opens with a tap and offers its menu when held: it sinks a little while pressed, as Library's do, and
 * TalkBack offers "More options". [inner] is drawn inside the [shape] (a background, a border), here and lifted.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun VeraHoldBox(
    modifier: Modifier,
    shape: Shape,
    onOpen: () -> Unit,
    onHold: () -> Unit,
    inner: Modifier = Modifier,
    openLabel: String = "Open",
    handle: VeraHoldHandle? = null,
    /** The title a tap opens the page of, when it does: the page grows out of this box (VeraTitlePage.kt) */
    page: com.notdxbi.dxbi.tv.phone.Title? = null,
    pageRadius: Dp = VeraRadius.Poster,
    content: @Composable BoxScope.() -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    // (the same press as veraPress: .96 on its spring, none under reduced motion)
    val calm = VeraCalm.current()
    val press by animateFloatAsState(if (pressed && !calm) .96f else 1f, VeraMotion.pressSpring, label = "press")
    // (where it sits, read as the hold lands; plain, not state: nothing redraws for it)
    val at = remember { arrayOfNulls<LayoutCoordinates>(1) }
    val scroll by rememberUpdatedState(LocalVeraHoldScroll.current)
    val open by rememberUpdatedState(onOpen)
    val hold by rememberUpdatedState(onHold)
    val drawn by rememberUpdatedState(content)
    val innerNow by rememberUpdatedState(inner)
    val view = LocalView.current
    val poster = rememberVeraPoster(page, pageRadius)
    val lift: () -> Unit = {
        // (Compose 1.7's long click has no haptic of its own: Library's)
        VeraHaptics.hold(view)
        VeraHold.put(VeraHoldTarget(at[0], shape, scroll) { Box(Modifier.fillMaxSize().clip(shape).then(innerNow)) { drawn() } })
        hold()
    }
    handle?.hold = lift
    Box(
        modifier.onGloballyPositioned { at[0] = it }.veraPoster(poster).graphicsLayer { scaleX = press; scaleY = press }.clip(shape).then(inner)
            .combinedClickable(
                interactionSource = interaction,
                indication = null,
                onClickLabel = openLabel,
                role = Role.Button,
                onLongClickLabel = "More options",
                onLongClick = lift,
                onClick = { if (poster != null) poster.open { open() } else open() },
            ),
    ) { CompositionLocalProvider(LocalVeraPosterHere provides poster) { content() } }
}

/** One line of a hold menu */
class VeraHoldAction(val label: String, val icon: ImageVector, val onClick: () -> Unit)

/**
 * The menu over a dim, the held poster lifted at full brightness where it sits. Below it, the list scrolling a little
 * for it when there's no room (and back after, whichever way the menu closes); above only when the list can't scroll
 * that far; else a card along the bottom. It stays in the usable area: under [area]'s top (the status bar without
 * one), above the tab bar and the keyboard. [target] null or gone: the card along the bottom.
 */
@Composable
fun VeraHoldMenu(
    target: VeraHoldTarget?,
    title: String,
    line: String,
    actions: List<VeraHoldAction>,
    onDismiss: () -> Unit,
    area: Rect? = null,
    // (a round button at the header's end, as Library's Add to category: closes the menu as a line does)
    headerAction: VeraHoldAction? = null,
) {
    val density = LocalDensity.current
    val ime = WindowInsets.ime.getBottom(density)
    val statusBar = WindowInsets.statusBars.getTop(density)
    val navBar = WindowInsets.navigationBars.getBottom(density)
    val barSpace = LocalBarSpace.current
    val view = LocalView.current
    val at = target?.at
    val scroll = target?.scroll
    var poster by remember { mutableStateOf(at?.whole()) }
    var menu by remember { mutableStateOf(IntSize.Zero) }
    var place by remember { mutableStateOf<IntOffset?>(null) }
    var asSheet by remember { mutableStateOf(false) }
    // (how far the list has moved for the menu so far, kept up to date while it moves: a menu closed mid-scroll
    // gives back what it took)
    var scrolled by remember { mutableFloatStateOf(0f) }
    val closed = remember { booleanArrayOf(false) }
    val gap = with(density) { 10.dp.toPx() }
    val edge = with(density) { 10.dp.toPx() }
    val rootH = view.rootView.height.toFloat()
    // (what the tab bar takes, or the navigation bar's room when there's no bar)
    val reserve = if (barSpace > 0.dp) with(density) { barSpace.toPx() } else if (area == null) navBar.toFloat() else 0f
    val bottom = (area?.bottom ?: rootH) - reserve
    // (the top: the area's, else under the list's header as its screen says now, never above the status bar)
    val currentArea by rememberUpdatedState(area)
    val calm = VeraCalm.current()
    fun headerTop() = currentArea?.top ?: maxOf(statusBar.toFloat(), scroll?.top?.invoke() ?: 0f)
    // (decided once, when the menu has its size: keyed on the size, it started twice on the emulator, and a second
    // start from the poster's old place would scroll again)
    LaunchedEffect(Unit) {
        val menu = androidx.compose.runtime.snapshotFlow { menu }.first { it != IntSize.Zero }
        val p = poster ?: run { asSheet = true; return@LaunchedEffect }
        // (a window narrower than the menu and its two margins: the card along the bottom)
        if (menu.width + 2 * edge > view.rootView.width) { asSheet = true; return@LaunchedEffect }
        var minY = headerTop()
        val maxY = minOf(bottom, rootH - ime) - with(density) { 8.dp.toPx() }
        val h = menu.height
        fun below(r: Rect) = r.top >= minY && r.bottom + gap + h <= maxY
        fun above(r: Rect) = r.top - gap - h >= minY && r.bottom <= maxY
        fun put(r: Rect) {
            val y = if (below(r)) r.bottom + gap else r.top - gap - h
            val x = r.left.coerceIn(edge, view.rootView.width - menu.width - edge)
            place = IntOffset(x.roundToInt(), y.roundToInt())
        }
        // (below, always: a poster lower down scrolls up for it rather than its menu opening above it. REV 54, the
        // owner: "it should appear below… change that to match how it works for the others". Above only when the
        // list can't scroll that far, at its end)
        if (below(p)) return@LaunchedEffect put(p)
        if (scroll == null || p.height + gap + h > maxY - minY) { if (above(p)) put(p) else asSheet = true; return@LaunchedEffect }
        // Leave a little room at the edges because the list's scroll lands on whole pixels.
        val margin = with(density) { 2.dp.toPx() }
        // (what it has moved is counted frame by frame, so a menu closed mid-way gives back just that; and the lifted copy
        // goes with the list: it stayed behind and then jumped, seen in the emulator clip's frames)
        suspend fun move(by: Float) {
            var last = 0f
            scroll.state.scroll {
                if (calm) {
                    if (!closed[0]) scrolled += scrollBy(by)
                    poster = p.translate(0f, -scrolled)
                } else {
                    androidx.compose.animation.core.animate(0f, by, animationSpec = tween(VeraMotion.Dur.Ui, easing = HoldEase)) { v, _ ->
                        if (!closed[0]) scrolled += scrollBy(v - last)
                        last = v
                        poster = p.translate(0f, -scrolled)
                    }
                }
            }
        }
        suspend fun readAfterMove(by: Float): Rect {
            // Scrolling back can bring Home's chips or Search's tabs back. Give their animation time to finish.
            if (by < 0f) delay(320)
            repeat(2) { androidx.compose.runtime.withFrameNanos { } }
            minY = headerTop()
            val now = at?.whole() ?: p.translate(0f, -scrolled)
            if (!closed[0]) poster = now
            return now
        }
        var now = p
        for (attempt in 0 until 4) {
            val room = maxY - minY - now.height - gap - h
            if (room < 0f) break
            val inset = minOf(margin, room / 2)
            val want = now.top.coerceIn(minY + inset, minY + (room - inset))
            val by = now.top - want
            val before = scrolled
            val beforeTop = minY
            move(by)
            if (closed[0]) return@LaunchedEffect
            now = readAfterMove(by)
            if (closed[0]) return@LaunchedEffect
            if (below(now)) return@LaunchedEffect put(now)
            if (scrolled == before && minY == beforeTop) break
        }
        when {
            above(now) -> put(now)
            // (the list couldn't go that far, and the poster has no room either side where it ended: back to where it
            // was, if the menu fitted above it there)
            above(p) -> {
                val back = -scrolled
                if (back != 0f) move(back)
                if (closed[0]) return@LaunchedEffect
                val again = readAfterMove(back)
                if (closed[0]) return@LaunchedEffect
                if (below(again) || above(again)) put(again) else asSheet = true
            }
            else -> asSheet = true
        }
    }
    val dismissNow by rememberUpdatedState(onDismiss)
    // (the list goes back to where the viewer was when the menu closes, whichever way it closes. Closed with Back or a
    // tap on the dim it moves back, started at once so it takes over from a scroll for the menu still under way; the
    // rest is put back at once if that's cut short (the screen leaving). After one of its lines it's put back at once:
    // a line often leaves the screen (Details), and the move would go with it, leaving its saved place moved)
    fun scrollBack(animate: Boolean, onMoved: ((Float) -> Unit)? = null) {
        val back = scrolled
        scrolled = 0f
        if (back != 0f && scroll != null) {
            if (!animate || calm) scroll.state.dispatchRawDelta(-back)
            else scroll.scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) {
                var left = -back
                try {
                    var last = 0f
                    var moved = 0f
                    scroll.state.scroll {
                        androidx.compose.animation.core.animate(0f, -back, animationSpec = tween(VeraMotion.Dur.Ui, easing = HoldEase)) { v, _ ->
                            val delta = scrollBy(v - last)
                            left -= delta
                            moved += delta
                            last = v
                            onMoved?.invoke(moved)
                        }
                    }
                } finally {
                    if (left != 0f) scroll.state.dispatchRawDelta(left)
                }
            }
        }
    }
    val andBack: (Boolean, () -> Unit) -> () -> Unit = { animate, action ->
        {
            if (!closed[0]) {
                closed[0] = true
                scrollBack(animate)
                action()
            }
        }
    }
    val menuScope = rememberCoroutineScope()
    val shown = remember { Animatable(0f) }
    val enter = remember { Animatable(0f) }
    var exiting by remember { mutableStateOf(false) }
    val dismissImmediate = andBack(true) { dismissNow() }
    val dismissSmooth: () -> Unit = {
        if (calm) {
            dismissImmediate()
        } else if (!exiting && !closed[0]) {
            exiting = true
            closed[0] = true
            val startPoster = poster
            // Scroll the list back in lockstep with the lifted poster while collapsing the glass menu
            scrollBack(animate = true) { moved -> startPoster?.let { poster = it.translate(0f, -moved) } }
            menuScope.launch {
                val j1 = launch { shown.animateTo(0f, tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)) }
                val j2 = launch { enter.animateTo(0f, tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)) }
                j1.join(); j2.join()
                dismissNow()
            }
        }
    }
    val dismissSmoothNow by rememberUpdatedState(dismissSmooth)
    val root = view.rootView
    androidx.compose.runtime.DisposableEffect(root) {
        val listener = android.view.View.OnLayoutChangeListener { _, l, t, r, b, oldL, oldT, oldR, oldB ->
            if (!closed[0] && (r - l != oldR - oldL || b - t != oldB - oldT)) dismissImmediate()
        }
        root.addOnLayoutChangeListener(listener)
        onDispose { root.removeOnLayoutChangeListener(listener) }
    }
    val initialTop = remember { statusBar }
    val initialBottom = remember { maxOf(ime.toFloat(), reserve) }
    LaunchedEffect(ime, statusBar, navBar, barSpace) {
        if (!closed[0] && (statusBar > initialTop || maxOf(ime.toFloat(), reserve) > initialBottom)) dismissImmediate()
    }
    // (gone without its own close: the screen took it away, a profile switch, the screen itself leaving. The list gets
    // back what it gave all the same, at once: an animation could be cancelled with the screen and leave its saved
    // place moved)
    androidx.compose.runtime.DisposableEffect(Unit) {
        onDispose {
            if (!closed[0]) {
                closed[0] = true
                val back = scrolled
                scrolled = 0f
                if (back != 0f && scroll != null) scroll.state.dispatchRawDelta(-back)
            }
        }
    }
    Popup(
        popupPositionProvider = object : PopupPositionProvider {
            override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize) = IntOffset.Zero
        },
        onDismissRequest = dismissSmooth,
        properties = PopupProperties(focusable = true, clippingEnabled = false),
    ) {
        LaunchedEffect(place, asSheet) {
            if (!exiting && (place != null || asSheet)) {
                if (calm) shown.snapTo(1f) else shown.animateTo(1f, VeraMotion.dropletSpring)
            }
        }
        // the page dims and the poster lifts as the hold lands
        LaunchedEffect(Unit) {
            if (calm) enter.snapTo(1f) else enter.animateTo(1f, VeraMotion.dropletSpring)
        }
        Box(Modifier.size(with(density) { view.rootView.width.toDp() }, with(density) { view.rootView.height.toDp() })) {
            Box(Modifier.fillMaxSize().drawBehind { drawRect(VeraTokens.ObsidianGround.copy(alpha = (.58f * enter.value).coerceIn(0f, 1f))) }.pointerInput(Unit) { detectTapGestures { if (!exiting) dismissSmoothNow() } })
            // the poster, lifted and at full brightness, where it sits; it offers nothing (a tap on it closes the menu,
            // as one on the dim does: the lifted copy's own buttons stay asleep)
            val r = poster
            if (r != null && target != null && !asSheet) {
                Box(
                    Modifier.offset { IntOffset(r.left.roundToInt(), r.top.roundToInt()) }
                        .size(with(density) { r.width.toDp() }, with(density) { r.height.toDp() })
                        .graphicsLayer {
                            val e = enter.value
                            val lift = 1f + .045f * e
                            scaleX = lift
                            scaleY = lift
                            alpha = e.coerceIn(0f, 1f)
                        }.shadow(20.dp, target.shape),
                ) {
                    Box(Modifier.fillMaxSize().clearAndSetSemantics {}) { CompositionLocalProvider(LocalVeraHoldLifted provides true) { target.lifted() } }
                    Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { if (!exiting) dismissSmoothNow() } })
                }
            }
            val menuShape = HoldMenuShape
            val card = Modifier.clip(menuShape).background(Dx.Surface).border(1.dp, veraCinemaRimBrush, menuShape)
            // (as a card along the bottom it sits above the tab bar and the keyboard, as the menu beside a poster does)
            val sheetBottom = with(density) { maxOf(rootH - bottom, ime.toFloat()).toDp() } + 10.dp
            // (as a card along the bottom, no taller than the room under the header: its lines scroll in a short window)
            val sheetRoom = with(density) { (rootH - headerTop()).toDp() } - sheetBottom - 10.dp
            // (on the 20 dp gutter every sheet sits on)
            val m = if (asSheet) Modifier.align(Alignment.BottomCenter).padding(start = VeraSpace.gutter, end = VeraSpace.gutter, bottom = sheetBottom).fillMaxWidth()
                .heightIn(max = sheetRoom.coerceAtLeast(0.dp))
            else Modifier.offset { place ?: IntOffset(0, -10_000) }.width(262.dp)
            Column(
                m.onSizeChanged { menu = it }
                    .graphicsLayer {
                        val s = shown.value
                        alpha = if (place != null || asSheet) s.coerceIn(0f, 1f) else 0f
                        val sc = .90f + .10f * s
                        scaleX = sc
                        scaleY = sc
                    }
                    .shadow(18.dp, menuShape).then(card)
                    .verticalScroll(androidx.compose.foundation.rememberScrollState()),
            ) {
                Row(Modifier.padding(start = VeraSpace.lg, end = VeraSpace.lg, top = VeraSpace.md, bottom = VeraSpace.md), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(title, color = Dx.Text, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (line.isNotEmpty()) Text(line, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (headerAction != null) {
                        Spacer(Modifier.width(VeraSpace.md))
                        VeraHoldHeaderButton(headerAction, andBack(false, headerAction.onClick), enabled = !exiting)
                    }
                }
                HorizontalDivider(color = VeraTokens.Hairline)
                actions.forEach { a -> VeraHoldLine(a.label, a.icon, andBack(false, a.onClick), enabled = !exiting) }
            }
        }
    }
}

private val HoldMenuShape = RoundedCornerShape(VeraRadius.Sheet)

/** The header's round button: 36 dp on white at 12% with an 11% ring, its icon 20 dp, a 48 dp touch */
@Composable
private fun VeraHoldHeaderButton(a: VeraHoldAction, onClick: () -> Unit, enabled: Boolean) {
    val view = LocalView.current
    Box(
        Modifier.size(VeraSize.touch).veraPress(0.92f, enabled = enabled)
            .clickable(enabled = enabled, role = androidx.compose.ui.semantics.Role.Button, onClickLabel = null) { VeraHaptics.tick(view); onClick() }
            .semantics { contentDescription = a.label },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(VeraSize.chip).clip(CircleShape).background(Color.White.copy(alpha = .12f)).border(1.dp, Color.White.copy(alpha = .11f), CircleShape),
            contentAlignment = Alignment.Center,
        ) { Icon(a.icon, contentDescription = null, tint = Dx.Text, modifier = Modifier.size(VeraSize.iconSmall)) }
    }
}

@Composable
private fun VeraHoldLine(label: String, icon: ImageVector, onClick: () -> Unit, enabled: Boolean = true) {
    val view = LocalView.current
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).veraPress(0.982f, enabled = enabled).clickable(enabled = enabled) { VeraHaptics.tick(view); onClick() }.padding(horizontal = VeraSpace.lg), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(VeraSpace.lg))
        Text(label, color = Dx.Text, style = MaterialTheme.typography.bodyLarge)
    }
}

/** "Film · 2019 · Watched": what a hold menu says under the title's name */
fun veraHoldLine(type: String, year: String?, vararg more: String?): String =
    listOfNotNull(if (type == "movie") "Film" else "Series", year?.takeIf { it.isNotBlank() }, *more).joinToString(" · ")

/** A title as the plugin's hold-menu calls take it (veraSearchWatched, veraSearchList) */
fun veraHoldItem(t: Title): JSONObject =
    JSONObject().put("id", t.id).put("type", t.type).put("name", t.name).put("poster", t.poster).put("background", t.background)
        .putOpt("veraOpenVideoId", t.veraOpenVideoId)

/**
 * Whether a held card offers Mark as watched. A season card (Search's merged split series, labelled "Season 7", which
 * opens on [openVideoId]) stands for the whole parent show: marking it would mark every season watched, so it offers
 * My List (the parent) and Not interested only.
 */
internal fun veraHoldShowsWatched(openVideoId: String?): Boolean = openVideoId.isNullOrEmpty()

/**
 * A held title outside Library and Search (Home's rows and Continue Watching, a title page's More Like This): Mark as
 * watched, Add to (or Remove from) My List and Not interested, each with Undo, as Search's do, for the profile that
 * held it. Its marks are asked for first; the menu opens once they're in. [first] and [last] are the place's own
 * lines (Continue Watching: Details, Remove from row); [gone] says a title was hidden (true) or shown again (false).
 */
@Composable
fun VeraTitleHold(
    stremio: Stremio,
    t: Title,
    // (the profile on when the poster was held: every change and Undo is for it)
    who: String?,
    target: VeraHoldTarget?,
    snackbar: SnackbarHostState,
    // (the screen's: the note and its Undo outlive the menu)
    scope: CoroutineScope,
    onDismiss: () -> Unit,
    onOpen: (Title) -> Unit,
    gone: (Title, Boolean) -> Unit = { _, _ -> },
    line: String? = null,
    myList: Boolean = true,
    // (Add to category: with My List, and on Continue Watching's cards, which have no My List line)
    addTo: Boolean = myList,
    notInterested: Boolean = true,
    first: List<VeraHoldAction> = emptyList(),
    last: List<VeraHoldAction> = emptyList(),
) {
    val view = LocalView.current
    var marks by remember(t.id) { mutableStateOf<JSONObject?>(null) }
    val dismissNow by rememberUpdatedState(onDismiss)
    // (another profile on: the menu closes, so nothing in it acts for the wrong one)
    LaunchedEffect(who) { stremio.viewer.collect { if (it?.id != who) dismissNow() } }
    LaunchedEffect(t.id) {
        try {
            val answer = stremio.veraCallForViewer(who, "phone.veraSearchMarks", JSONArray().put(t.id)) as? JSONObject
            if (stremio.viewer.value?.id != who) { dismissNow(); return@LaunchedEffect }
            // (the profile's library still coming: no guess at what's saved)
            if (answer?.optBoolean("loading") == true) {
                dismissNow()
                scope.launch { snackbar.showSnackbar("Your library is still loading. Try again in a moment.") }
                return@LaunchedEffect
            }
            marks = answer?.optJSONObject("marks")?.optJSONObject(t.id) ?: throw IllegalStateException("no marks")
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            dismissNow()
            scope.launch { snackbar.showSnackbar("Couldn't load the title's actions. Try again.") }
        }
    }
    val m = marks ?: return
    val watched = m.optBoolean("watched")
    val inList = m.optBoolean("inList")
    val o = remember(t.id) { veraHoldItem(t) }
    val confirm = if (android.os.Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
    fun note(text: String, undo: suspend () -> Boolean) {
        scope.launch {
            snackbar.currentSnackbarData?.dismiss()
            if (snackbar.showSnackbar(text, "Undo", duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed && stremio.viewer.value?.id == who) {
                val undone = try { undo() } catch (e: Exception) { if (e is CancellationException) throw e; false }
                if (!undone) snackbar.showSnackbar("Couldn't undo. Try again in a moment.")
            }
        }
    }
    val actions = first + listOfNotNull(
        if (!veraHoldShowsWatched(t.veraOpenVideoId)) null else VeraHoldAction(if (watched) "Mark as not watched" else "Mark as watched", VeraUiIcons.Check) {
            onDismiss()
            val to = !watched
            scope.launch {
                try {
                    val r = stremio.veraCall("phone.veraSearchWatched", o, to, who) as? JSONObject
                    if (stremio.viewer.value?.id != who) return@launch
                    // (marked where it is, as Library's and Search's are; the title's page only when it can't be)
                    if (r?.optBoolean("direct") != true) { onOpen(t); return@launch }
                    view.performHapticFeedback(confirm)
                    note(if (to) "${t.name} marked as watched" else "${t.name} marked as not watched") {
                        (stremio.veraCall("phone.veraSearchWatched", o, !to, who, true) as? JSONObject)?.optBoolean("direct") == true
                    }
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    if (stremio.viewer.value?.id == who) snackbar.showSnackbar(e.message ?: "Couldn't change watched status")
                }
            }
        },
        if (!myList) null else VeraHoldAction(if (inList) "Remove from My List" else "Add to My List", if (inList) VeraUiIcons.Remove else VeraUiIcons.Add) {
            onDismiss()
            scope.launch {
                try {
                    val changed = stremio.veraCallForViewer(who, "phone.veraSearchList", o, !inList) as? JSONObject
                    if (stremio.viewer.value?.id != who) return@launch
                    check(changed?.optBoolean("ok") == true) { "Couldn't change My List" }
                    view.performHapticFeedback(confirm)
                    note(if (inList) "${t.name} removed from My List" else "${t.name} added to My List") {
                        (stremio.veraCallForViewer(who, "phone.veraSearchList", o, inList) as? JSONObject)?.optBoolean("ok") == true
                    }
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    if (stremio.viewer.value?.id == who) snackbar.showSnackbar(e.message ?: "Couldn't change My List")
                }
            }
        },
        if (!notInterested || stremio.viewer.value?.kids == true || !t.id.startsWith("tt")) null else VeraHoldAction("More like this vibe", VeraUiIcons.ThumbUp) {
            onDismiss()
            stremio.veraNoteSignal(who, "like", t.type, t.id, t.name)
            view.performHapticFeedback(confirm)
            scope.launch { snackbar.showSnackbar("We'll recommend more like ${t.name}") }
        },
        if (!notInterested) null else VeraHoldAction("Not interested", VeraUiIcons.EyeOff) {
            onDismiss()
            scope.launch {
                try {
                    val hidden = stremio.veraCallForViewer(who, "phone.veraHide", t.type, t.id, t.name, t.poster, true) as? JSONObject
                    if (stremio.viewer.value?.id != who) return@launch
                    check(hidden?.optBoolean("hidden") == true) { "Couldn't hide the title" }
                    view.performHapticFeedback(confirm)
                    gone(t, true)
                    stremio.refreshExtras()
                    note("${t.name} won't show again") {
                        val undone = stremio.veraCallForViewer(who, "phone.veraHide", t.type, t.id, t.name, t.poster, false) as? JSONObject
                        val back = undone?.optBoolean("hidden", true) == false
                        if (back && stremio.viewer.value?.id == who) { gone(t, false); stremio.refreshExtras() }
                        back
                    }
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    if (stremio.viewer.value?.id == who) snackbar.showSnackbar(e.message ?: "Couldn't hide the title")
                }
            }
        },
    ) + last
    // Add to category, as Library's: a row after My List (or before the place's own [last] lines, so a
    // "Remove from row" stays at the bottom), or the header's round button (VeraLook.libraryAddTo)
    val (addRow, addHeader) = if (addTo) VeraCategoryPick.holdAction(t, who, onDismiss) else null to null
    val lines = if (addRow == null) actions else actions.toMutableList().apply {
        add(indexOfFirst { it.label.endsWith("My List") }.let { if (it < 0) size - last.size else it + 1 }, addRow)
    }
    VeraHoldMenu(
        target, t.name, line ?: veraHoldLine(t.type, t.year, t.reason, if (watched) "Watched" else null, if (inList) "In My List" else null),
        lines, onDismiss, headerAction = addHeader,
    )
}

/**
 * What was held: a poster's title, or a Continue Watching card ([c]), and the profile on as the hold landed ([who]: read
 * in the gesture, not a frame later, when a switch could have landed)
 */
class VeraHomeHeld(val t: Title, val c: Continue? = null, val who: String? = null)

/** A row's titles without the ones just marked Not interested ("type:id"), until the row comes again without them */
fun List<Title>.veraShown(gone: Collection<String>): List<Title> = if (gone.isEmpty()) this else filter { (it.type + ":" + it.id) !in gone }

private val HoldEpisode = Regex("([0-9]+):([0-9]+)")

private fun veraContinueLine(c: Continue): String {
    val prefix = "${c.title.id}:"
    val ep = c.videoId?.takeIf { c.title.type == "series" && it.startsWith(prefix) }
        ?.let { HoldEpisode.matchEntire(it.removePrefix(prefix)) }
    // (Vera, REV 140: nothing begun, as the next episode Continue Watching moved on to: "Up next", not "0% in")
    return if (ep != null) "S${ep.groupValues[1]} E${ep.groupValues[2]}" else (c.progress * 100).roundToInt().takeIf { it > 0 }?.let { "$it% in" } ?: "Up next"
}

/**
 * Home's hold menu and its notes (dx.bi's HomeScreen.kt, patched in vera/mobile.mjs). A row's poster: Mark as watched,
 * My List, Not interested. A Continue Watching card: Details, Mark as watched, Remove from row (its ⋮ opens the same).
 */
@Composable
fun BoxScope.VeraHomeHold(
    stremio: Stremio,
    held: VeraHomeHeld?,
    onDismiss: () -> Unit,
    onOpen: (Title) -> Unit,
    gone: (Title, Boolean) -> Unit,
) {
    val viewerId = stremio.viewer.collectAsState().value?.id
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(viewerId) { snackbar.currentSnackbarData?.dismiss() }
    val scope = rememberCoroutineScope()
    val barSpace = LocalBarSpace.current
    // (sideways there's no bar's room: clear of the bottom edge all the same)
    VeraSnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).then(if (barSpace > 0.dp) Modifier.padding(bottom = barSpace) else Modifier.windowInsetsPadding(WindowInsets.navigationBars)))
    val h = held ?: return
    key(h) {
        val target = remember { VeraHold.take() }
        val who = h.who
        val c = h.c
        if (c == null) VeraTitleHold(stremio, h.t, who, target, snackbar, scope, onDismiss, onOpen, gone)
        else {
            VeraTitleHold(
                stremio, c.title, who, target, snackbar, scope, onDismiss, onOpen,
                line = veraHoldLine(c.title.type, null, veraContinueLine(c)),
                myList = false,
                addTo = true,
                notInterested = false,
                first = listOf(VeraHoldAction("Details", VeraUiIcons.Info) { onDismiss(); onOpen(c.title) }),
                // (dx.bi's own dismiss acts on whichever profile is on when it runs: the plugin's checks the profile
                // that held the card before each change, Vera's and Stremio's, search.js dismiss)
                last = listOf(VeraHoldAction("Remove from row", VeraUiIcons.Close) {
                    onDismiss()
                    scope.launch {
                        val done = try {
                            (stremio.veraCallForViewer(who, "phone.veraContinueDismiss", c.title.id, who) as? JSONObject)?.optBoolean("ok") == true
                        } catch (e: Exception) {
                            if (e is CancellationException) throw e
                            false
                        }
                        if (!done && stremio.viewer.value?.id == who) snackbar.showSnackbar("Couldn't remove it. Try again.")
                    }
                }),
            )
        }
    }
}
