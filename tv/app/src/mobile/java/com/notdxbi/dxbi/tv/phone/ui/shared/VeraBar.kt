package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemGestures
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.GenericShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Viewer
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraMe
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraRoundPicture
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraWelcome
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.HazeStyle
import dev.chrisbanes.haze.HazeTint
import dev.chrisbanes.haze.hazeChild
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sign
import kotlin.math.sqrt

/**
 * A tab in Vera's bar: its label, its two icons, and whether it's Profile (the circle with who's watching's picture).
 * [hold] is what pressing and holding a pill tab does (Search: open it ready to type), and [actions] are TalkBack's
 * custom actions on the tab (main quest phase 4: "Search and type", "Filter and sort", "Open Settings").
 */
class VeraBarTab(
    val label: String,
    val on: ImageVector,
    val off: ImageVector,
    val profile: Boolean,
    val hold: (() -> Unit)? = null,
    val actions: List<Pair<String, () -> Unit>> = emptyList(),
    val badge: Boolean = false,
)

/** A spring by Compose's numbers (stiffness, damping ratio; mass 1), stepped by the bar's own frame loop */
private class BarSpring(var x: Float, val k: Float) {
    var v = 0f
    var t = x
    fun step(dt: Float) {
        // (critically damped, ratio 1: nothing on the bar overshoots or bounces, DESIGN.md §7)
        val c = 2f * sqrt(k)
        v += (-k * (x - t) - c * v) * dt
        x += v * dt
    }
    fun still(eps: Float) = abs(x - t) < eps && abs(v) < eps * 4
    fun snap() { x = t; v = 0f }
    fun jump(to: Float) { t = to; snap() }
}

/**
 * Vera's tab bar (main quest phase 1): a glass pill with Home, Search and Library, and 12 dp after it a glass
 * circle with who's watching's picture, which is the Profile tab. Both float over the screen (their opacity is
 * Settings → Look & sound) on the page's 20 dp margins.
 *
 * The pill: pressing lifts a lens of glass that follows the thumb along the pill, clinging to a tab and
 * flowing onto the next past the middle, ticks as it crosses tabs and settles on the nearest one when let go.
 * Past either end it presses into the edge. The lens never crosses the gap: with Profile lit it fades out of
 * the pill, and the circle gets the same glass with an ivory ring instead.
 *
 * The circle: a tap is Profile. Press and hold it, press it and slide up, or slide onto it from the pill and
 * rest there: it grows up into a capsule with the other profiles while the screen dims. Letting go on one
 * switches to it (one with a PIN opens Who's watching to type it); letting go off the capsule changes nothing.
 * With Android's "Remove animations" on, everything just moves there.
 */
@Composable
fun VeraBar(
    stremio: Stremio,
    tabs: List<VeraBarTab>,
    current: Int,
    haze: HazeState,
    bottom: androidx.compose.ui.unit.Dp,
    modifier: Modifier,
    onSelect: (Int) -> Unit,
) {
    val me by VeraMe.me.collectAsState()
    val all by VeraMe.all.collectAsState()
    val others = remember(me, all) { all.filter { it.id != me?.id } }
    // (the bar's touch handling lives as long as its layout: these keep it on what's on screen now)
    val othersNow by rememberUpdatedState(others)
    val currentNow by rememberUpdatedState(current)
    val opacity by VeraLook.barOpacity
    val readable = opacity < .65f
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val select by rememberUpdatedState(onSelect)
    val tabsNow by rememberUpdatedState(tabs)
    val calm = VeraCalm.current()
    val calmNow by rememberUpdatedState(calm)
    // (picking titles in the bar, Library's Tab bar style: the tabs and the picture make way for ✕, the count and Confirm)
    val pickLook = rememberSelectBarLook()
    val picking = VeraSelectBar.on
    var busy by remember { mutableStateOf<String?>(null) }
    // switching to another profile: from the capsule's pick, or from TalkBack's actions on the circle
    fun switchTo(pick: Viewer) {
        if (busy != null) return
        busy = pick.id
        scope.launch {
            val r = runCatching { stremio.veraChooseViewer(pick.id, null) }.getOrNull()
            busy = null
            // (a PIN to type, or anything else in the way: Who's watching, which says what's needed; not
            // when the bar was left while it switched: REV 48)
            if (r?.optBoolean("ok") == true) VeraWelcome.picked(pick.name) else if (isActive) VeraMe.openWho()
        }
    }

    // the pill's tabs (their places in [tabs]) and the circle's
    val pill = remember(tabs) { tabs.indices.filter { !tabs[it].profile } }
    val profileIndex = tabs.indexOfFirst { it.profile }
    val hasCircle = profileIndex >= 0
    val profileOn = hasCircle && current == profileIndex
    val pillOn = pill.indexOf(current)
    val pillNow by rememberUpdatedState(pillOn)

    val barDp = if (density.fontScale > 1.2f) (58f + (density.fontScale - 1.2f) * 14f).dp else 58.dp
    Box(modifier.fillMaxWidth()) {
    // (a touch beside or under the bar, where Android's home gesture starts, is taken here and goes nowhere: the
    // list behind doesn't move as the gesture begins, as if nothing were there; the bar itself is on top of it)
    Box(
        Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(barDp + bottom)
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false).consume()
                    do {
                        val event = awaitPointerEvent()
                        event.changes.forEach { it.consume() }
                    } while (event.changes.any { it.pressed })
                }
            }
    )
    BoxWithConstraints(Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(bottom = bottom)
        .onGloballyPositioned { c ->
            val r = c.boundsInWindow()
            // (the pill and circle are the dock's bottom barDp; the capsule, when it grows, is above them)
            VeraBarEdge.top.floatValue = r.bottom - with(density) { barDp.toPx() }
        }) {
        val px = with(density) { 1.dp.toPx() }
        val n = if (hasCircle) others.size else 0
        // geometry, in px, with the dock's top at 0: the capsule's room above, the pill and circle at the bottom
        val W = constraints.maxWidth.toFloat()
        val maxH = if (constraints.hasBoundedHeight) constraints.maxHeight.toFloat() - 64f * px else Float.POSITIVE_INFINITY
        val H = with(density) { barDp.toPx() }
        val G = with(density) { VeraSpace.gutter.toPx() }
        val GAP = with(density) { VeraSpace.md.toPx() }
        val PAD = 6 * px
        val CR = W - G
        val CL = if (hasCircle) CR - H else CR
        val PL = G
        val PR = if (hasCircle) CL - GAP else CR
        val count = pill.size.coerceAtLeast(1)
        val tabW = (PR - PL - PAD * 2) / count
        val pCx = (CL + CR) / 2
        val cap = remember(W, H, PR, pCx, n, px, density.fontScale, maxH) {
            veraCapsuleMetrics(W, H, PR, pCx, n, px, density.fontScale, maxH)
        }
        val capNow by rememberUpdatedState(cap)
        val SLOT = cap.slotStep
        val COLW = cap.width
        val COLMAX = cap.maxHeight
        val D = COLMAX + H
        val BT = D - H
        val BB = D
        val barCy = BT + H / 2
        val L = cap.left
        val X2 = cap.right
        // (where the pill ends and the circle starts, for a thumb: the middle of the gap)
        val split = PR + GAP / 2
        fun tabCx(k: Int) = PL + PAD + tabW * (k + 0.5f)
        fun slotCy(sl: Int) = cap.slotCenterY(BT, sl)
        fun nearest(x: Float) = ((x - PL - PAD - tabW / 2) / tabW).roundToInt().coerceIn(0, count - 1)
        fun rubber(over: Float) = 1f - 1f / (1f + max(0f, over) / (90 * px))
        // surface tension: like a drop of water the lens clings to the tab it's on, lagging the thumb (and
        // stretching toward it), then lets go past the middle and flows onto the next. Never a jump: the
        // curve is continuous, flat at each tab and steepest halfway.
        fun cling(x: Float): Float {
            val u = (x - tabCx(0)) / tabW
            val i = u.roundToInt()
            val d = u - i
            return tabCx(0) + (i + sign(d) * .5f * (abs(d) * 2f).pow(1.7f)) * tabW
        }
        // the lens: the tab less 8 dp, 46 dp tall (the bar less its 6 dp padding each side); the circle's the same height
        val lensW = tabW - 8 * px
        val lensH = H - PAD * 2

        class State {
            val bx = BarSpring(tabCx(pillOn.coerceAtLeast(0)), 430f)
            val bw = BarSpring(lensW, 430f)
            val lift = BarSpring(0f, 300f)
            val sx = BarSpring(0f, 300f)
            val col = BarSpring(0f, 520f)
            // (how far past an end, 0..1; which end is [side]: the spring settling back never flips it)
            val edge = BarSpring(0f, 420f)
            val topPush = BarSpring(0f, 420f)
            // the capsule's lens, behind the profile under the thumb
            val hx = BarSpring(pCx, 560f)
            val hy = BarSpring(barCy, 560f)
            val ha = BarSpring(0f, 520f)
            val all = listOf(bx, bw, lift, sx, col, edge, topPush, hx, hy, ha)
            var mode by mutableStateOf("idle") // idle, press (pill), drag (pill), long (pill tab held), circle, column
            var finger: Offset? = null
            var start = Offset.Zero
            var startTab = 0
            var hot by mutableStateOf<Int?>(null)
            var near by mutableIntStateOf(0)
            var overCircle by mutableStateOf(false)
            var colEntered = false
            var dwell = 0f
            var dwellX = 0f
            var atEdge = false
            var side = 1f
            var running = false
        }
        val s = remember(W, n, tabs.size, H) { State() }
        var blobTick by remember { mutableIntStateOf(0) }
        val colDraw = remember(s) { mutableFloatStateOf(0f) }
        var colOpen by remember(s) { mutableStateOf(false) }
        var wake by remember { mutableIntStateOf(0) }
        fun tick() { VeraHaptics.tick(view) }
        fun kick() { if (!s.running) wake++ }

        // the pill's lens shows on a pill tab, or while the thumb is on the pill; with Profile lit it fades out
        // (150 ms) and the circle's glass and ring fade in from 98% (200 ms): nothing crosses the gap
        val pillLensTarget = pillOn >= 0 || s.mode == "press" || s.mode == "drag"
        val pillLens = animateFloatAsState(
            if (pillLensTarget) 1f else 0f,
            when {
                calm -> tween(VeraMotion.Dur.Calm)
                pillLensTarget -> tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)
                else -> tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)
            },
            label = "barPillLens",
        )
        val circleLens = animateFloatAsState(
            if (profileOn) 1f else 0f,
            if (calm) tween(VeraMotion.Dur.Calm) else tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut),
            label = "barCircleLens",
        )
        val circlePressed = s.mode == "circle"
        val circlePress = animateFloatAsState(
            if (circlePressed && !calm) .96f else 1f,
            if (circlePressed) VeraMotion.buttonDown else VeraMotion.buttonReturn,
            label = "barCirclePress",
        )
        val circleFocusAlpha = animateFloatAsState(
            if (s.mode == "column" && s.hot != null) .72f else 1f,
            if (calm) snap() else tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut),
            label = "barCircleFocusAlpha",
        )

        // the lens rests on the tab on screen; coming back from Profile it starts there, unseen, and fades in
        LaunchedEffect(pillOn, s) {
            if (s.mode == "idle" && pillOn >= 0) {
                if (pillLens.value < .05f) s.bx.jump(tabCx(pillOn)) else s.bx.t = tabCx(pillOn)
                kick()
            }
        }

        fun capsuleRest() { s.ha.t = 0f }

        fun openColumn() {
            if (s.mode == "column" || n == 0) return
            s.mode = "column"; s.hot = null; s.dwell = 0f; s.edge.t = 0f; s.lift.t = 0f
            s.colEntered = false; s.overCircle = false
            s.col.t = capNow.maxHeight
            // (the capsule's lens fades in once the thumb enters a profile; the pill's returns to its tab)
            s.ha.jump(0f)
            if (pillNow >= 0) s.bx.t = tabCx(pillNow)
            VeraHaptics.hold(view)
            kick()
        }

        fun closeColumnToDrag(p: Offset) {
            s.mode = "drag"; s.hot = null; s.colEntered = false
            s.topPush.t = 0f
            s.col.t = 0f
            capsuleRest()
            s.lift.t = 1f
            s.dwell = 0f; s.dwellX = p.x
            s.near = nearest(p.x.coerceIn(tabCx(0), tabCx(count - 1)))
            if (pillLens.value < .05f) s.bx.jump(tabCx(s.near))
        }

        fun release(cancel: Boolean) {
            if (s.mode == "idle") return
            s.dwell = 0f; s.edge.t = 0f; s.topPush.t = 0f; s.atEdge = false
            s.colEntered = false
            s.lift.t = 0f
            val back = pillNow
            when (s.mode) {
                "column" -> {
                    val pick = if (cancel) null else s.hot?.let { othersNow.getOrNull(it) }
                    s.col.t = 0f
                    capsuleRest()
                    if (pick != null) switchTo(pick)
                }
                "drag" -> {
                    if (s.overCircle) {
                        if (back >= 0) s.bx.t = tabCx(back)
                        if (!cancel) select(profileIndex)
                    } else {
                        val i = if (cancel) back.coerceAtLeast(0) else nearest(s.bx.t)
                        s.bx.t = tabCx(i)
                        if (!cancel) select(pill[i])
                    }
                }
                "circle" -> if (!cancel) select(profileIndex)
                // (a held pill tab has done its thing already: letting go only settles the lens)
                "long" -> if (back >= 0) s.bx.t = tabCx(back)
                else -> if (!cancel) { s.bx.t = tabCx(s.startTab); select(pill[s.startTab]) } else if (back >= 0) s.bx.t = tabCx(back)
            }
            s.mode = "idle"; s.finger = null; s.hot = null; s.overCircle = false
            kick()
        }

        fun move(p: Offset) {
            s.finger = p
            val dx = p.x - s.start.x
            val dy = p.y - s.start.y
            if (s.mode == "press" && sqrt(dx * dx + dy * dy) > 8 * px) s.mode = "drag"
            if (s.mode == "circle") {
                if (n > 0 && dy < -22 * px && abs(dy) > abs(dx)) openColumn()
                // (sliding off the circle onto the pill scrubs the pill's tabs)
                else if (p.x < split - 8 * px) {
                    s.mode = "drag"; s.lift.t = 1f
                    s.near = nearest(p.x.coerceIn(tabCx(0), tabCx(count - 1)))
                    if (pillLens.value < .05f) s.bx.jump(tabCx(s.near))
                }
            }
            if (s.mode == "column") {
                val c = capNow
                val btNow = c.maxHeight
                val slot = c.slotAt(btNow, n, p.x, p.y, touchLeeway = 60 * px, triggerMargin = 2 * px)
                if (slot != null) s.colEntered = true
                // back down onto the pill resumes scrubbing its tabs
                if (p.y >= btNow - 8 * px && p.x < split) {
                    closeColumnToDrag(p)
                } else {
                    if (slot != s.hot) {
                        val wasNone = s.hot == null
                        s.hot = slot
                        if (slot != null) {
                            if (wasNone && s.ha.x < .05f) {
                                s.hx.jump(pCx)
                                s.hy.jump(c.slotCenterY(btNow, slot) + 10 * px)
                            }
                            tick()
                        }
                    }
                    val h = s.hot
                    if (h != null) {
                        // gentle pull toward the thumb, bounded inside the capsule's concentric walls
                        val cy = c.slotCenterY(btNow, h)
                        s.hx.t = pCx + ((p.x - pCx) * .08f).coerceIn(-2.5f * px, 2.5f * px)
                        s.hy.t = cy + ((p.y - cy) * .12f).coerceIn(-4f * px, 4f * px)
                        s.ha.t = 1f
                    } else capsuleRest()
                    // above the top profile it presses into the top of the capsule, which gives a little
                    s.topPush.t = if (h != null) rubber(c.slotCenterY(btNow, n - 1) - c.lensHeight / 2f - p.y) else 0f
                    s.col.t = c.maxHeight + 8 * px * s.topPush.t
                }
            }
            if (s.mode == "drag") {
                val over = hasCircle && p.x >= split
                if (over != s.overCircle) { s.overCircle = over; s.dwell = 0f; s.dwellX = p.x; tick() }
                if (over) {
                    // (the pill's lens stays on its last tab: it never crosses the gap)
                    s.edge.t = 0f
                    if (n > 0 && p.y < capNow.maxHeight - 14 * px && s.col.x < 2 * px) openColumn()
                    // (resting means still: a thumb moving on starts the wait again)
                    else if (abs(p.x - s.dwellX) > 10 * px) { s.dwell = 0f; s.dwellX = p.x }
                } else {
                    s.bx.t = cling(p.x.coerceIn(tabCx(0), tabCx(count - 1)))
                    val i = nearest(s.bx.t)
                    if (i != s.near) { s.near = i; tick() }
                    // past either end the lens presses into the edge
                    val outer = if (p.x < tabCx(0)) tabCx(0) - p.x else if (p.x > tabCx(count - 1)) p.x - tabCx(count - 1) else 0f
                    if (outer > 0f) s.side = if (p.x > (PL + PR) / 2) 1f else -1f
                    s.edge.t = rubber(outer)
                    val hit = abs(s.edge.t) > .2f
                    if (hit && !s.atEdge) tick()
                    s.atEdge = hit
                }
            }
            kick()
        }

        // the bar's own frame loop: runs while anything moves, then sleeps
        LaunchedEffect(wake, s) {
            s.running = true
            var last = 0L
            try {
                while (true) {
                    val now = withFrameNanos { it }
                    var dt = if (last == 0L) 1f / 60 else min(.032f, (now - last) / 1e9f)
                    last = now
                    if (s.mode == "drag" && s.overCircle && n > 0 && s.col.x < 2 * px) {
                        s.dwell += dt
                        if (s.dwell >= .45f) openColumn() // resting on the circle opens the profiles
                    }
                    val f = s.finger
                    s.sx.t = if (f != null && s.mode == "drag" && !s.overCircle) {
                        min(.35f, abs(f.x.coerceIn(tabCx(0), tabCx(count - 1)) - s.bx.x) / tabW) * s.lift.x
                    } else 0f
                    while (dt > 0f) { val h = min(dt, 1f / 240); s.all.forEach { it.step(h) }; dt -= h }
                    if (calmNow) s.all.forEach { it.snap() }
                    blobTick++
                    val nextCol = max(0f, s.col.x)
                    colDraw.floatValue = nextCol
                    val nextOpen = nextCol > .5f
                    if (nextOpen != colOpen) colOpen = nextOpen
                    if (s.mode == "idle" && s.all.all { it.still(.05f) }) {
                        s.all.forEach { it.snap() }
                        blobTick++
                        colDraw.floatValue = max(0f, s.col.x)
                        colOpen = colDraw.floatValue > .5f
                        break
                    }
                }
            } finally { s.running = false }
        }
        // (the screen dims under the open capsule: PhoneApp draws it from here)
        SideEffect { if (COLMAX <= 0f) VeraBarEdge.dim.floatValue = 0f }
        DisposableDim(colDraw, COLMAX)

        val shapeCache = remember(W, H, BT, PL, PR, CL, CR, COLW, SLOT, hasCircle) {
            object {
                var lastT = Float.NaN
                var lastShape: Shape? = null
                fun shapeFor(t: Float): Shape {
                    val key = if (t < .5f) 0f else t
                    val cached = lastShape
                    if (cached != null && abs(key - lastT) < .05f) return cached
                    val built = GenericShape { _, _ -> addPath(barPath(PL, PR, BT, H, hasCircle, CL, CR, key, COLW, SLOT)) }
                    lastT = key
                    lastShape = built
                    return built
                }
            }
        }
        val dock = with(density) { D.toDp() }
        val pillTint = VeraLook.theme.value.pill
        val opticalDarken = VeraTokens.OpticalDarken
        val bg = Dx.Background
        val opaqueBar = opacity >= 0.999f
        val hazeStyle = remember(pillTint, opacity, bg) {
            HazeStyle(
                backgroundColor = bg,
                tints = listOf(
                    HazeTint(opticalDarken, blendMode = BlendMode.Darken),
                    HazeTint(pillTint.copy(alpha = opacity)),
                ),
                blurRadius = 20.dp,
                noiseFactor = 0f,
                fallbackTint = HazeTint(pillTint.copy(alpha = maxOf(opacity, .88f))),
            )
        }
        val outlineCache = remember(W, H, BT, BB, PL, PR, CL, CR, COLW, SLOT, hasCircle, px) {
            val half = 0.5f * px
            val pillRim = Path().apply {
                addRoundRect(RoundRect(PL + half, BT + half, PR - half, BB - half, CornerRadius(H / 2 - half)))
            }
            val pillBrush = Brush.verticalGradient(
                0f to VeraTokens.BarRimTop,
                .35f to VeraTokens.BarRimMid,
                1f to VeraTokens.BarRimBottom,
                startY = BT,
                endY = BB,
            )
            object {
                val stroke = Stroke(width = 1 * px)
                val pillPath = pillRim
                val pillRimBrush = pillBrush
                var lastT = Float.NaN
                var capPath: Path? = null
                var capBrush: Brush? = null
                fun capsule(t: Float): Pair<Path, Brush>? {
                    if (!hasCircle) return null
                    val key = if (t < .5f) 0f else t
                    val p = capPath
                    val b = capBrush
                    if (p != null && b != null && abs(key - lastT) < .05f) return p to b
                    val np = Path().apply {
                        if (key < .5f) {
                            addOval(Rect(CL + half, BT + half, CR - half, BB - half))
                        } else {
                            val cx = (CL + CR) / 2
                            val grow = min(1f, key / (SLOT * .5f))
                            val cw = H + (COLW - H) * grow
                            addRoundRect(RoundRect(cx - cw / 2 + half, BT - key + half, cx + cw / 2 - half, BB - half, CornerRadius(H / 2 - half)))
                        }
                    }
                    val nb = Brush.verticalGradient(
                        0f to VeraTokens.BarRimTop,
                        .35f to VeraTokens.BarRimMid,
                        1f to VeraTokens.BarRimBottom,
                        startY = BT - key,
                        endY = BB,
                    )
                    lastT = key
                    capPath = np
                    capBrush = nb
                    return np to nb
                }
            }
        }

        Box(Modifier.fillMaxWidth().height(dock)) {
            // Pure Optical Glass: Blur + BlendMode.Darken clamp over bright posters + dark pill tint + top-lit outline
            // Skip backdrop haze sampling entirely when bar opacity is 100% (opaque fill paints identically).
            Box(
                Modifier.fillMaxSize()
                    .graphicsLayer {
                        shape = shapeCache.shapeFor(colDraw.floatValue)
                        clip = true
                    }
                    .then(if (opaqueBar) Modifier.background(pillTint) else Modifier.hazeChild(haze, style = hazeStyle)),
            )
            Box(
                Modifier.fillMaxSize().drawWithCache {
                    val stroke = outlineCache.stroke
                    onDrawBehind {
                        drawPath(outlineCache.pillPath, outlineCache.pillRimBrush, style = stroke)
                        outlineCache.capsule(colDraw.floatValue)?.let { (cp, cb) ->
                            drawPath(cp, cb, style = stroke)
                        }
                    }
                },
            )
            // the lenses: the pill's (lifted, stretched toward the thumb, squashed against an end) and the
            // capsule's, both drawn BEHIND their icons/avatars and clipped to the glass (zero recomposition)
            Canvas(Modifier.fillMaxSize().graphicsLayer {
                shape = shapeCache.shapeFor(colDraw.floatValue)
                clip = true
            }) {
                check(blobTick >= 0)
                val a = pillLens.value * pickLook.tabs
                if (a > .01f) {
                    val ea = s.edge.x.coerceIn(0f, 1f)
                    val l = max(0f, s.lift.x)
                    val scX = 1 + .12f * l + s.sx.x
                    val scY = 1 + .08f * l - .4f * s.sx.x * .3f
                    val x0 = PL + 4 * px
                    val x1 = PR - 4 * px
                    val y0 = BT + 5 * px
                    val y1 = BB - 5 * px
                    val full = min(s.bw.x * scX, x1 - x0)
                    val vw = min(full * (1 - .26f * ea), x1 - x0)
                    val vh = min(lensH * scY * (1 + .06f * ea), y1 - y0)
                    if (vw > .5f && vh > .5f) {
                        // squashed, it stays pressed to the end it's pushed into: the width it loses comes off the
                        // other side (smoothly, as the squash grows and eases off)
                        val shifted = s.bx.x + s.side * (full - vw) / 2f
                        val cx = shifted.coerceIn(x0 + vw / 2f, max(x0 + vw / 2f, x1 - vw / 2f))
                        lens(Offset(cx - vw / 2f, barCy - vh / 2f), Size(vw, vh), a, l)
                    }
                }
                val colNow = colDraw.floatValue
                if (n > 0 && colNow > .5f) {
                    // subtle hairline separating the switchable profiles above from the active anchor circle below
                    val divAlpha = ((colNow - 12 * px) / (28 * px)).coerceIn(0f, 1f)
                    if (divAlpha > .01f) {
                        val halfDiv = 14 * px
                        val divY = BT - 1 * px
                        drawLine(
                            color = VeraTokens.Hairline.copy(alpha = VeraTokens.Hairline.alpha * divAlpha),
                            start = Offset(pCx - halfDiv, divY),
                            end = Offset(pCx + halfDiv, divY),
                            strokeWidth = 1 * px,
                        )
                    }
                    val capAlpha = s.ha.x.coerceIn(0f, 1f) * ((colNow - 16 * px) / (32 * px)).coerceIn(0f, 1f)
                    if (capAlpha > .01f) {
                        val vw = cap.lensWidth
                        val vh = cap.lensHeight
                        val minCx = L + cap.inset + vw / 2f - 2.5f * px
                        val maxCx = X2 - cap.inset - vw / 2f + 2.5f * px
                        val cx = s.hx.x.coerceIn(min(minCx, pCx), max(maxCx, pCx))
                        val topBound = BT - colNow + cap.inset + vh / 2f
                        val botBound = BT - cap.dividerGap - vh / 2f + 4f * px
                        val cy = s.hy.x.coerceIn(min(topBound, botBound), max(topBound, botBound))
                        lens(Offset(cx - vw / 2f, cy - vh / 2f), Size(vw, vh), capAlpha, 0f, cap.lensRadius)
                    }
                }
            }
            // the other profiles, inside the capsule (on top of the glass lens, clipped to the capsule as it grows)
            if (n > 0 && colOpen) Box(Modifier.fillMaxSize().graphicsLayer {
                shape = shapeCache.shapeFor(colDraw.floatValue)
                clip = true
            }) {
                // Consume every touch over the currently visible open capsule footprint (including slot gaps,
                // divider gap, and top inset) so a tap while the capsule closes after a pick never falls
                // through to the page behind (which otherwise started a second switch and failed into Who's
                // watching), while never swallowing taps in empty space above a partially open capsule.
                Box(
                    Modifier.offset { IntOffset(L.roundToInt(), (BT - COLMAX).roundToInt()) }
                        .width(with(density) { COLW.toDp() }).height(with(density) { COLMAX.toDp() })
                        .pointerInput(Unit) {
                            awaitEachGesture {
                                val down = awaitFirstDown(requireUnconsumed = false)
                                val visibleTop = capNow.maxHeight - colDraw.floatValue
                                if (down.position.y < visibleTop) return@awaitEachGesture
                                down.consume()
                                do {
                                    val event = awaitPointerEvent()
                                    event.changes.forEach { it.consume() }
                                } while (event.changes.any { it.pressed })
                            }
                        },
                )
                others.forEachIndexed { i, v ->
                    val top = slotCy(i) - cap.lensHeight / 2f
                    Column(
                        Modifier.offset { IntOffset(L.roundToInt(), top.roundToInt()) }
                            .width(with(density) { COLW.toDp() }).height(with(density) { cap.lensHeight.toDp() })
                            .graphicsLayer {
                                val reveal = ((colDraw.floatValue - cap.dividerGap - SLOT * i - 16 * px) / (36 * px)).coerceIn(0f, 1f)
                                alpha = reveal
                                if (!calm) translationY = (1f - reveal) * 6 * px
                            },
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        val hot = s.hot == i
                        val avatarScale = animateFloatAsState(
                            if (hot && !calm) 1.06f else 1f,
                            if (calm) snap() else VeraMotion.dropletSpring,
                            label = "barAvatarScale",
                        )
                        val nameInk by animateColorAsState(
                            if (hot) Color.White else VeraTokens.TextSecondary,
                            if (calm) snap() else VeraMotion.liquidColorSpec,
                            label = "barAvatarInk",
                        )
                        Box(
                            Modifier.graphicsLayer { val sc = avatarScale.value; scaleX = sc; scaleY = sc },
                            contentAlignment = Alignment.Center,
                        ) {
                            VeraRoundPicture(v.name, v.colour, v.icon, v.image, VeraSize.barPicture)
                            if (busy == v.id) CircularProgressIndicator(color = Dx.Text, strokeWidth = 2.dp, modifier = Modifier.size(VeraSize.icon))
                        }
                        Spacer(Modifier.height(VeraSpace.xs))
                        Text(
                            v.name,
                            color = nameInk,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            style = if (readable) MaterialTheme.typography.bodySmall.copy(shadow = androidx.compose.ui.graphics.Shadow(Color.Black.copy(alpha = .45f), blurRadius = 4f))
                                else MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(horizontal = VeraSpace.sm),
                        )
                    }
                }
            }
            // the pill's tabs and the circle: one tab group of four for TalkBack and Switch Access; touches are
            // the bar's own, from wherever they start
            Box(
                Modifier.align(Alignment.BottomStart).fillMaxWidth().height(with(density) { H.toDp() })
                    .semantics { collectionInfo = CollectionInfo(rowCount = 1, columnCount = pill.size + if (hasCircle) 1 else 0) }
                    .selectableGroup()
                    .pointerInput(tabs.size, n, W, H) {
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            val p0 = Offset(down.position.x, down.position.y + capNow.maxHeight)
                            s.finger = p0; s.start = p0
                            val onCircle = hasCircle && p0.x >= split
                            if (onCircle) s.mode = "circle"
                            else {
                                s.startTab = nearest(p0.x); s.near = s.startTab
                                if (pillLens.value < .05f) s.bx.jump(tabCx(s.startTab))
                                s.mode = "press"; s.lift.t = 1f
                            }
                            tick(); kick()
                            val held = if (onCircle) null else tabsNow.getOrNull(pill[s.startTab])?.hold
                            val hold = if (onCircle && n > 0) scope.launch {
                                kotlinx.coroutines.delay(HOLD_MS)
                                if (s.mode == "circle") openColumn()
                            } else if (held != null) scope.launch {
                                // (a pill tab held still, as long as the circle takes to open: its hold, Search's
                                // field ready to type; moving first makes it a scrub instead)
                                kotlinx.coroutines.delay(HOLD_MS)
                                if (s.mode == "press") {
                                    s.mode = "long"; s.lift.t = 0f
                                    VeraHaptics.hold(view)
                                    held()
                                    kick()
                                }
                            } else null
                            var ended = false
                            try {
                                while (true) {
                                    val ev = awaitPointerEvent()
                                    val c = ev.changes.firstOrNull { it.id == down.id } ?: break
                                    // (a lift already taken is Android taking the touch over, as its home gesture
                                    // does when a swipe up starts on or under the bar: a cancel, never a tap on
                                    // the tab under the finger)
                                    if (!c.pressed) { hold?.cancel(); release(c.isConsumed); ended = true; break }
                                    move(Offset(c.position.x, c.position.y + capNow.maxHeight))
                                    c.consume()
                                }
                            } finally {
                                hold?.cancel()
                                if (!ended) release(true)
                            }
                        }
                    },
            ) {
                val lit = when {
                    s.mode == "drag" -> if (s.overCircle) -1 else s.near
                    else -> pillOn
                }
                val tabsLift = with(density) { pickLook.tabsDy.dp.toPx() }
                Row(
                    Modifier.offset { IntOffset(PL.roundToInt(), 0) }.width(with(density) { (PR - PL).toDp() }).fillMaxHeight()
                        .graphicsLayer { alpha = pickLook.tabs; translationY = tabsLift }
                        // (picking titles: the tabs are out of TalkBack's way, ✕ and Confirm are the bar's stops)
                        .then(if (picking) Modifier.clearAndSetSemantics { } else Modifier)
                        .padding(horizontal = with(density) { PAD.toDp() }),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    pill.forEachIndexed { k, ti ->
                        val tab = tabs[ti]
                        val on = k == lit
                        val ink by animateColorAsState(
                            if (on) Color.White else VeraTokens.TextSecondary,
                            if (calm) snap() else VeraMotion.liquidColorSpec,
                            label = "barTabInk",
                        )
                        Column(
                            Modifier.weight(1f).fillMaxHeight()
                                // (each tab read once, with its place in the group; the icons have no labels of their own)
                                .semantics(mergeDescendants = true) {
                                    role = Role.Tab
                                    selected = ti == current
                                    collectionItemInfo = CollectionItemInfo(0, 1, k, 1)
                                    onClick(label = tab.label) { select(ti); true }
                                    if (tab.actions.isNotEmpty()) customActions = tab.actions.map { (name, act) -> CustomAccessibilityAction(name) { act(); true } }
                                }
                                // (the tab in use stays a stop for a keyboard and for TalkBack, read as selected; Enter chooses
                                // a tab: UX audit #6)
                                .onKeyEvent { e ->
                                    if (e.type == KeyEventType.KeyUp && (e.key == Key.Enter || e.key == Key.NumPadEnter || e.key == Key.DirectionCenter)) { select(ti); true } else false
                                }
                                .focusable(),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center,
                        ) {
                            Box(Modifier.size(26.dp), contentAlignment = Alignment.Center) {
                                Icon(if (on) tab.on else tab.off, contentDescription = null, tint = ink, modifier = Modifier.size(VeraSize.icon))
                            }
                            Spacer(Modifier.height(VeraSpace.xs - VeraSpace.nudge))
                            // (over a bright poster a soft shadow keeps the words readable)
                            Text(
                                tab.label, color = ink, fontWeight = FontWeight.Bold, maxLines = 1,
                                style = if (readable) MaterialTheme.typography.bodySmall.copy(shadow = androidx.compose.ui.graphics.Shadow(Color.Black.copy(alpha = .45f), blurRadius = 4f))
                                    else MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                }
                if (hasCircle) {
                    val tab = tabs[profileIndex]
                    val m = me
                    val ring = with(density) { VeraSize.ring.toPx() }
                    Box(
                        Modifier.offset { IntOffset(CL.roundToInt(), 0) }.size(with(density) { H.toDp() })
                            .graphicsLayer {
                                val k = circlePress.value
                                scaleX = k
                                scaleY = k
                                alpha = circleFocusAlpha.value
                            }
                            .drawBehind {
                                val a = circleLens.value * pickLook.avatar
                                if (a > .01f) {
                                    // the lit circle: the lens's white 16% and a 2 dp ivory ring, 46 dp across
                                    val r = lensH / 2f * (.98f + .02f * a)
                                    drawCircle(VeraTokens.Glint.copy(alpha = VeraTokens.Glint.alpha * a), r, center)
                                    drawCircle(VeraTokens.Ivory.copy(alpha = a), r - ring / 2f, center, style = Stroke(ring))
                                }
                            }
                            // (one stop: "Profile, <name>", a tab, 4 of 4; held, it opens Who's watching; its actions
                            // switch straight to each other profile: UX audit #16)
                            .clearAndSetSemantics {
                                if (picking) return@clearAndSetSemantics
                                role = Role.Tab
                                selected = profileOn
                                val baseDesc = if (m != null && m.name.isNotEmpty()) "${tab.label}, ${m.name}" else tab.label
                                contentDescription = if (tab.badge) "$baseDesc, update available" else baseDesc
                                collectionItemInfo = CollectionItemInfo(0, 1, pill.size, 1)
                                onClick(label = tab.label) { select(profileIndex); true }
                                onLongClick(label = "Switch profile") { VeraMe.openWho(); true }
                                customActions = tab.actions.map { (name, act) -> CustomAccessibilityAction(name) { act(); true } } +
                                    barProfileActions(others, busy == null) { switchTo(it) }
                            }
                            .onKeyEvent { e ->
                                if (e.type == KeyEventType.KeyUp && (e.key == Key.Enter || e.key == Key.NumPadEnter || e.key == Key.DirectionCenter)) { select(profileIndex); true } else false
                            }
                            .focusable(),
                        contentAlignment = Alignment.Center,
                    ) {
                        // (the picture: 40 dp, 36 inside the ring while Profile is lit)
                        Box(Modifier.graphicsLayer { val k = (1f - .1f * circleLens.value) * pickLook.avatarScale; scaleX = k; scaleY = k; alpha = pickLook.avatar }, contentAlignment = Alignment.Center) {
                            if (m != null) VeraRoundPicture(m.name, m.colour, m.icon, m.image, VeraSize.barPicture)
                            else Icon(if (profileOn) tab.on else tab.off, contentDescription = null, tint = if (profileOn) Color.White else VeraTokens.TextSecondary, modifier = Modifier.size(VeraSize.icon))
                        }
                        if (tab.badge && !picking) {
                            VeraUpdateBadgeDot(
                                Modifier
                                    .align(Alignment.TopEnd)
                                    .padding(top = 7.dp, end = 7.dp)
                                    .graphicsLayer { alpha = pickLook.avatar },
                                size = 10.dp,
                            )
                        }
                        // (a switch under way: it waits for Stremio's answer, a moment or, on a slow network, longer)
                        if (busy != null) CircularProgressIndicator(color = Dx.Text, strokeWidth = VeraSize.ring, modifier = Modifier.requiredSize(with(density) { lensH.toDp() }))
                    }
                }
            }
            // picking titles (Tab bar style): ✕, the count and Confirm, over the tabs and the circle; while it's on, every
            // touch on the bar is theirs (the tabs underneath get none)
            if (picking || pickLook.showing)
                Box(
                    Modifier.align(Alignment.BottomStart).fillMaxWidth().height(with(density) { H.toDp() })
                        .then(if (picking) Modifier.pointerInput(Unit) {
                            awaitEachGesture {
                                awaitFirstDown(requireUnconsumed = false)
                                do {
                                    val event = awaitPointerEvent()
                                    event.changes.forEach { it.consume() }
                                } while (event.changes.any { it.pressed })
                            }
                        } else Modifier),
                ) { SelectBarLayer(pickLook, PL, CL, with(density) { H.toDp() }, hasCircle) }
        }
    }
    }
}

/** How long a press is held before the circle opens its capsule, or a pill tab does its hold (ms) */
private const val HOLD_MS = 380L

/** The screen's dim under the open capsule, kept in [VeraBarEdge.dim] and cleared when the bar goes */
@Composable
private fun DisposableDim(col: androidx.compose.runtime.FloatState, most: Float) {
    androidx.compose.runtime.DisposableEffect(Unit) { onDispose { VeraBarEdge.dim.floatValue = 0f } }
    LaunchedEffect(col, most) {
        androidx.compose.runtime.snapshotFlow { if (most > 0f) (col.floatValue / most).coerceIn(0f, 1f) else 0f }
            .collect { VeraBarEdge.dim.floatValue = it }
    }
}

/** One lens of glass: the white 16% fill with its top-lit edge, [a] its opacity, [l] how far it's lifted */
private fun androidx.compose.ui.graphics.drawscope.DrawScope.lens(
    topLeft: Offset,
    size: Size,
    a: Float,
    l: Float,
    radius: Float = min(size.width, size.height) / 2f,
) {
    val corner = CornerRadius(radius)
    drawRoundRect(
        color = VeraTokens.Glint.copy(alpha = (VeraTokens.Glint.alpha + .06f * l) * a),
        topLeft = topLeft,
        size = size,
        cornerRadius = corner,
    )
    drawRoundRect(
        brush = Brush.verticalGradient(
            0f to VeraTokens.BorderSubtle.copy(alpha = VeraTokens.BorderSubtle.alpha * a),
            .14f to Color.Transparent,
            startY = topLeft.y,
            endY = topLeft.y + size.height,
        ),
        topLeft = topLeft,
        size = size,
        cornerRadius = corner,
    )
}

/**
 * Pure geometry for the tab bar's profile quick-switch capsule (all values in px).
 * Kept free of Compose/Android so JVM unit tests verify concentricity, pill clearance,
 * font-scale growth, and midpoint hit-testing directly.
 */
internal data class VeraCapsuleMetrics(
    val width: Float,
    val left: Float,
    val right: Float,
    val outerRadius: Float,
    val inset: Float,
    val lensWidth: Float,
    val lensHeight: Float,
    val lensRadius: Float,
    val slotGap: Float,
    val slotStep: Float,
    val dividerGap: Float,
    val maxHeight: Float,
) {
    /** Vertical center of slot [index] (0 = bottom-most switchable profile, count-1 = top). */
    fun slotCenterY(barTop: Float, index: Int): Float =
        barTop - dividerGap - slotStep * index - lensHeight / 2f

    /** Slot index under pointer ([px], [py]) inside a capsule of [count] other profiles, or null. */
    fun slotAt(barTop: Float, count: Int, px: Float, py: Float, touchLeeway: Float, triggerMargin: Float): Int? {
        if (count <= 0 || py >= barTop - triggerMargin || px <= left - touchLeeway) return null
        val yFromFirst = barTop - dividerGap + slotGap / 2f - py
        return (yFromFirst / slotStep).toInt().coerceIn(0, count - 1)
    }
}

internal fun veraCapsuleMetrics(
    screenWidth: Float,
    barHeight: Float,
    pillRight: Float,
    circleCenterX: Float,
    count: Int,
    px: Float,
    fontScale: Float = 1f,
    maxAvailableHeight: Float = Float.POSITIVE_INFINITY,
): VeraCapsuleMetrics {
    val outerRadius = barHeight / 2f
    val inset = 5f * px
    val minPillGap = 5f * px
    val maxWidthFromGap = 2f * (circleCenterX - (pillRight + minPillGap))
    val maxWidthFromEdge = 2f * (screenWidth - circleCenterX - 8f * px)
    val desiredWidth = max(70f * px, barHeight + 12f * px)
    val width = desiredWidth.coerceAtMost(min(maxWidthFromGap, maxWidthFromEdge)).coerceAtLeast(barHeight)
    val left = circleCenterX - width / 2f
    val right = circleCenterX + width / 2f
    val lensWidth = width - inset * 2f
    val lensRadius = max(0f, outerRadius - inset)
    val dividerGap = 8f * px
    val slotGap = 4f * px
    val baseLensHeight = (58f + 16f * fontScale.coerceAtLeast(1f)) * px
    val minLensHeight = (44f + 16f * fontScale.coerceAtLeast(1f)) * px
    val lensHeight = if (count > 0 && maxAvailableHeight.isFinite()) {
        val roomForSlots = maxAvailableHeight - barHeight - dividerGap - inset + slotGap
        val perSlot = roomForSlots / count - slotGap
        min(baseLensHeight, max(minLensHeight, perSlot))
    } else {
        baseLensHeight
    }
    val slotStep = lensHeight + slotGap
    val maxHeight = if (count > 0) dividerGap + slotStep * count - slotGap + inset else 0f
    return VeraCapsuleMetrics(
        width = width,
        left = left,
        right = right,
        outerRadius = outerRadius,
        inset = inset,
        lensWidth = lensWidth,
        lensHeight = lensHeight,
        lensRadius = lensRadius,
        slotGap = slotGap,
        slotStep = slotStep,
        dividerGap = dividerGap,
        maxHeight = maxHeight,
    )
}

/** TalkBack's actions on the circle: switch straight to each other profile (holding it opens Who's watching) */
private fun barProfileActions(others: List<Viewer>, free: Boolean, switchTo: (Viewer) -> Unit): List<CustomAccessibilityAction> =
    if (free) others.map { v -> CustomAccessibilityAction("Switch to ${v.name}") { switchTo(v); true } } else emptyList()

/**
 * The pill and the circle, as one path of two shapes 12 dp apart. Open ([t] > 0), the circle grows up into
 * the capsule: wider as it rises (58 to 70 dp in its first half slot), keeping the pill's H/2 corner radius
 * so the active avatar stays centered at the foot and the top cap stays concentric with the selection lens.
 */
private fun barPath(PL: Float, PR: Float, BT: Float, H: Float, hasCircle: Boolean, CL: Float, CR: Float, t: Float, COLW: Float, SLOT: Float): Path {
    val p = Path()
    val BB = BT + H
    p.addRoundRect(RoundRect(PL, BT, PR, BB, CornerRadius(H / 2)))
    if (!hasCircle) return p
    if (t < .5f) {
        p.addOval(Rect(CL, BT, CR, BB))
        return p
    }
    val cx = (CL + CR) / 2
    val grow = min(1f, t / (SLOT * .5f))
    val cw = H + (COLW - H) * grow
    p.addRoundRect(RoundRect(cx - cw / 2, BT - t, cx + cw / 2, BB, CornerRadius(H / 2)))
    return p
}

/**
 * The bottom edge of every screen, where Android's home gesture starts (the navigation bar's room, or the
 * gesture area's, whichever is taller): a touch there goes nowhere, so the page under it doesn't move as the
 * gesture begins. PhoneApp puts it over every screen, tabs or not; on the tabs the bar's own shield (VeraBar)
 * covers the bar too.
 */
@Composable
fun VeraEdgeShield(modifier: Modifier) {
    Box(
        modifier.fillMaxWidth()
            .windowInsetsBottomHeight(
                androidx.compose.foundation.layout.WindowInsets.navigationBars.union(
                    androidx.compose.foundation.layout.WindowInsets.systemGestures.only(androidx.compose.foundation.layout.WindowInsetsSides.Bottom)
                )
            )
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false).consume()
                    do {
                        val event = awaitPointerEvent()
                        event.changes.forEach { it.consume() }
                    } while (event.changes.any { it.pressed })
                }
            }
    )
}

/** Where the tab bar's pill starts, in the window (px; 0 while there's no bar): Home's card ends early enough for it (VeraBillboard.fit) */
object VeraBarEdge {
    val top = androidx.compose.runtime.mutableFloatStateOf(0f)
    /** How far the profile capsule is open, 0..1: PhoneApp dims the screen under it by this much */
    val dim = androidx.compose.runtime.mutableFloatStateOf(0f)
}

/**
 * A tab tapped again while it's showing: its page goes back to the top (Home, Library, Profile). PhoneApp calls
 * [tap] with the tab's route; each page [Follow]s its own route (taps made before the page showed don't count).
 * Library's double tap asks for its Filter/Sort/Group sheet with [sheet]: kept until Library [takeSheet]s it,
 * so one asked from another tab (switching there first) still opens once Library shows.
 */
object VeraTabTop {
    private val tapped = kotlinx.coroutines.flow.MutableStateFlow("" to 0)
    private val sheetFor = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)

    fun tap(route: String) {
        tapped.value = route to tapped.value.second + 1
    }

    fun sheet(route: String) {
        sheetFor.value = route
    }

    @Composable
    fun Follow(route: String, toTop: suspend () -> Unit) {
        val now by tapped.collectAsState()
        val seen = remember { tapped.value.second }
        LaunchedEffect(now) { if (now.first == route && now.second > seen) toTop() }
    }

    /** Calls [open] when [route]'s sheet was asked for (once per ask) */
    @Composable
    fun takeSheet(route: String, open: () -> Unit) {
        val asked by sheetFor.collectAsState()
        LaunchedEffect(asked) { if (asked == route) { sheetFor.value = null; open() } }
    }
}

/**
 * Back to the top of a tab's page, tapped again (main quest phase 4): one frame's jump to two rows from the top,
 * then a glide up over [VeraMotion.Dur.Move] that eases out. The glide keeps measuring what's left to the top
 * (exact once the first row is laid out) and shrinks it by the easing each frame, so a guess about rows not yet
 * measured never makes it stop short or bump the top. Reduced motion: straight to the top under a
 * [VeraMotion.Dur.Calm] crossfade of [fade] (the caller draws the page at its alpha).
 */
object VeraGlide {
    suspend fun list(s: androidx.compose.foundation.lazy.LazyListState, calm: Boolean, fade: androidx.compose.animation.core.Animatable<Float, *>? = null) =
        run(s, calm, fade, jump = { s.scrollToItem(min(s.firstVisibleItemIndex, 2)) }, top = { s.scrollToItem(0) }) {
            val info = s.layoutInfo
            val seen = info.visibleItemsInfo
            if (s.firstVisibleItemIndex == 0 || seen.isEmpty()) s.firstVisibleItemScrollOffset.toFloat()
            else s.firstVisibleItemIndex * (seen.sumOf { it.size }.toFloat() / seen.size + info.mainAxisItemSpacing) + s.firstVisibleItemScrollOffset
        }

    suspend fun grid(s: androidx.compose.foundation.lazy.grid.LazyGridState, calm: Boolean, fade: androidx.compose.animation.core.Animatable<Float, *>? = null) =
        run(s, calm, fade, jump = {
            // (two rows: as many items as the grid's first visible row holds, twice)
            val seen = s.layoutInfo.visibleItemsInfo
            val row = seen.firstOrNull()?.row
            val across = seen.count { it.row == row }.coerceAtLeast(1)
            s.scrollToItem(min(s.firstVisibleItemIndex, 2 * across))
        }, top = { s.scrollToItem(0) }) {
            val info = s.layoutInfo
            val seen = info.visibleItemsInfo
            val first = seen.firstOrNull()
            if (s.firstVisibleItemIndex == 0 || first == null) s.firstVisibleItemScrollOffset.toFloat()
            else {
                val rowH = seen.sumOf { it.size.height }.toFloat() / seen.size
                first.row.coerceAtLeast(0) * (rowH + info.mainAxisItemSpacing) + s.firstVisibleItemScrollOffset
            }
        }

    private suspend fun run(
        s: androidx.compose.foundation.gestures.ScrollableState,
        calm: Boolean,
        fade: androidx.compose.animation.core.Animatable<Float, *>?,
        jump: suspend () -> Unit,
        top: suspend () -> Unit,
        left: () -> Float,
    ) {
        if (calm) {
            fade?.animateTo(0f, tween(VeraMotion.Dur.Calm / 2))
            top()
            fade?.animateTo(1f, tween(VeraMotion.Dur.Calm / 2))
            return
        }
        jump()
        var last = 1f
        s.scroll {
            androidx.compose.animation.core.animate(0f, 1f, animationSpec = tween(VeraMotion.Dur.Move, easing = VeraMotion.EaseOut)) { p, _ ->
                val r = 1f - p
                val d = left()
                scrollBy(-(if (last <= 0f || r <= 0f) d else d * (1f - r / last)))
                last = r
            }
        }
        top()
    }
}

/** Draws the page at [fade]'s alpha: [VeraGlide]'s reduced-motion crossfade */
fun Modifier.veraFade(fade: androidx.compose.animation.core.Animatable<Float, *>): Modifier = graphicsLayer { alpha = fade.value }
