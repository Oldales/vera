package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.activity.BackEventCompat
import androidx.activity.OnBackPressedCallback
import androidx.activity.OnBackPressedDispatcher
import androidx.activity.OnBackPressedDispatcherOwner
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.Transition
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalDensity
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.ProvidableCompositionLocal
import androidx.compose.runtime.ProvidedValue
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.GraphicsContext
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.platform.LocalGraphicsContext
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavHostController
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.Details
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Title
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/*
 * A tapped poster grows into its title page; Back, a swipe down or Android's back swipe takes the page back into the
 * poster's place (DESIGN.md §7). The numbers are TitleFlight.kt's; here is where they meet the screen:
 *
 * - every poster that opens a page is a VeraPoster (rememberVeraPoster + Modifier.veraPoster), found again when the
 *   screen under the page comes back;
 * - a title page is drawn inside VeraTitleFrame, which moves, scales and clips it as one layer;
 * - VeraTitleMotion keeps the NavHost in step. The page is popped only once it has landed, so it can be caught on its
 *   way; until then the NavHost is held in its own "back swipe" state, which keeps the screen under the page composed.
 */

// ------------------------------------------------------------------------------------------------ the posters

/** The poster around a button of its own that opens the page too (the top result's More Info) */
internal val LocalVeraPosterHere = compositionLocalOf<VeraPoster?> { null }

/** A poster on the screen that opens a title's page */
internal class VeraPoster(val key: String, private val graphics: GraphicsContext) {
    var at: LayoutCoordinates? = null
    var radius: Dp = VeraRadius.Poster
    /** What the poster draws while its page flies: the page draws it too, from its very first frame, just as it is here */
    var layer by mutableStateOf<GraphicsLayer?>(null)
        private set
    /** A wide card's words and buttons, apart from its picture: they stay behind as it grows */
    val words = arrayOfNulls<GraphicsLayer>(2)

    fun lift() {
        if (layer != null) return
        for (i in words.indices) words[i] = graphics.createGraphicsLayer()
        layer = graphics.createGraphicsLayer()
    }

    fun drop() {
        layer?.let(graphics::releaseGraphicsLayer)
        layer = null
        for (i in words.indices) {
            words[i]?.let(graphics::releaseGraphicsLayer)
            words[i] = null
        }
    }

    /** Runs [go]; the title page it opens grows out of this poster */
    fun open(go: () -> Unit) {
        VeraPosters.tapped = this
        try {
            go()
        } finally {
            VeraPosters.tapped = null
        }
    }
}

internal object VeraPosters {
    /** The poster a tap is being answered for, only while its click runs */
    var tapped: VeraPoster? = null

    /** The poster whose page is open: its place stays empty until the page is back in it */
    var away by mutableStateOf<VeraPoster?>(null)

    /** The box the page flies in: every place is read in it */
    var root: LayoutCoordinates? = null

    /** Counts posters laid out that weren't there at the last [look]: tells whether the screen under a page is there yet */
    var laidOut = 0
        private set

    private val shown = LinkedHashSet<VeraPoster>()
    private var before: Set<VeraPoster> = emptySet()
    private var wanted: Pair<String, FlightSlot?>? = null

    fun add(p: VeraPoster) { shown += p }

    fun remove(p: VeraPoster) {
        shown -= p
        // (a page can keep its poster for long: not the whole screen that one was on)
        p.at = null
    }

    fun placed(p: VeraPoster) {
        if (p !in before) laidOut++
        if (wanted?.first == p.key) away = find(p.key, wanted?.second)
    }

    /** From now on the poster of [key] nearest to [was] is the one that's away */
    fun look(key: String, was: FlightSlot?) {
        wanted = key to was
        // (the leaving page's own posters move with it)
        before = shown.toSet()
        away = find(key, was)
    }

    fun forget() {
        wanted = null
        before = emptySet()
        away = null
    }

    /** The same title can be in several rows: the one it was opened from is where it was */
    private fun find(key: String, was: FlightSlot?): VeraPoster? = shown.filter { it.key == key }
        .mapNotNull { p -> slot(p)?.let { p to it } }
        .minByOrNull { (_, s) -> if (was == null) 0f else hypot(s.x - was.x, s.y - was.y) }?.first

    /** Where [p] is, in dp; null when it's gone or mostly out of sight */
    fun slot(p: VeraPoster): FlightSlot? {
        val box = root?.takeIf { it.isAttached } ?: return null
        val at = p.at?.takeIf { it.isAttached } ?: return null
        val w = at.size.width.toFloat()
        val h = at.size.height.toFloat()
        if (w <= 0f || h <= 0f) return null
        val seen = box.localBoundingBoxOf(at, clipBounds = true)
        if (max(0f, seen.width) * max(0f, seen.height) < w * h * SEEN) return null
        val corner = box.localPositionOf(at, Offset.Zero)
        val d = density
        return FlightSlot(corner.x / d, corner.y / d, w / d, h / d, p.radius.value)
    }

    var density = 1f
    private const val SEEN = .35f
}

internal fun veraPosterKey(t: Title) = "${t.type}:${t.id}"

/** [title]'s poster here, to put on its picture with [veraPoster] */
@Composable
internal fun rememberVeraPoster(title: Title?, radius: Dp = VeraRadius.Poster): VeraPoster? {
    // (the copy lifted over a hold menu is in another window)
    if (title == null || LocalVeraHoldLifted.current) return null
    val key = veraPosterKey(title)
    val graphics = LocalGraphicsContext.current
    val poster = remember(key, graphics) { VeraPoster(key, graphics) }
    SideEffect { poster.radius = radius }
    DisposableEffect(poster) {
        VeraPosters.add(poster)
        onDispose { VeraPosters.remove(poster) }
    }
    return poster
}

internal fun Modifier.veraPoster(p: VeraPoster?): Modifier = if (p == null) this else this
    .onGloballyPositioned { p.at = it; VeraPosters.placed(p) }
    .drawWithContent {
        val layer = p.layer
        layer?.record { this@drawWithContent.drawContent() }
        if (VeraPosters.away === p) return@drawWithContent
        if (layer == null) { drawContent(); return@drawWithContent }
        drawLayer(layer)
        p.words.forEach { if (it != null) { it.alpha = 1f; drawLayer(it) } }
    }

/** Words over a card's picture, in a box as big as the card (two of them at most, [part] 0 and 1) */
internal fun Modifier.veraPosterWords(p: VeraPoster?, part: Int = 0): Modifier = if (p == null) this else this.drawWithContent {
    // (while its page flies, the card draws them itself, over its picture)
    if (p.layer == null) drawContent() else p.words[part]?.record { this@drawWithContent.drawContent() }
}

// ------------------------------------------------------------------------------------------------ one title page

/** The title page being drawn, for what is inside it; null where it doesn't fly (a phone on its side) */
internal val LocalVeraTitlePage = staticCompositionLocalOf<VeraTitlePage?> { null }

/** The title page on top of the back stack; false for one that only shows under a page being pulled down */
internal val LocalVeraPageOnTop = staticCompositionLocalOf { true }

/** One open title page: its flight, and what its drawing reads */
internal class VeraTitlePage(val flight: TitleFlight) {
    /** It grows out of [p] or goes back into it; [shape]: that one's height against its width */
    fun takes(p: VeraPoster, shape: Float) {
        // (the same poster as before: the picture kept of it is there at once, its own may still be loading)
        if (poster?.key != p.key || abs(posterShape - shape) > .02f) kept = null
        if (poster !== p) poster?.drop()
        poster = p
        posterShape = shape
        p.lift()
    }

    /** Changes with every frame of the flight: read where a value is drawn */
    private var tick by mutableIntStateOf(0)
    /** Something moves, or is about to (one waiting is enough) */
    private val woken = Channel<Unit>(Channel.CONFLATED)
    var phase by mutableStateOf(flight.phase)
        private set
    var poster by mutableStateOf<VeraPoster?>(null)
        private set
    /** The poster's picture, for a page whose own is late and for the way back: the screen it came from is gone by then */
    var kept by mutableStateOf<ImageBitmap?>(null)
    /** The poster's height against its width, where it was tapped or is going to */
    var posterShape by mutableStateOf(1.5f)
    /** The back stack entry it's drawn for (a split series' page hands it to its merged show's) */
    var host by mutableStateOf("")
    /** The page's top picture, dp high */
    var hero = 430f
    /** Scrolled to its top (a swipe down there leaves) */
    var atTop: () -> Boolean = ALWAYS
    /** The page draws its hero, so the poster stands in there, under the facts, and scrolls with it */
    var hasHero: () -> Boolean = NEVER
    /** The title's details as last shown, for the moment the model holds another title's (the page under a pulled one) */
    var seen: Details? = null
    /** The flight has moved this page, so it also takes care of the tab bar */
    var flew by mutableStateOf(false)
    /** The NavHost is kept half way back: the screen under the page is composed */
    var under = false
    var popped = false
    /** [VeraPosters.laidOut] as the screen under it was asked for */
    var laidOutBefore = 0
    private var inHero = true

    operator fun get(v: FlightValue): Float { tick; return flight.at[v] }

    val posterInHero get() = inHero && hasHero()

    /** The poster is over the page's picture, or may be soon */
    val standsIn get() = phase != FlightPhase.Rest || this[FlightValue.Poster] > 0f

    fun wake() {
        // (at rest since the last frame, turned as it opened: [fly] is the one to say so)
        if (flight.phase != FlightPhase.Rest) phase = flight.phase
        tick++
        woken.trySend(Unit)
    }

    /** At rest from now on, without waiting for the flight's next frame to say so */
    fun rests() {
        flight.stay()
        phase = flight.phase
        wake()
    }

    fun closes() { inHero = atTop() }

    /** Drives the flight, a frame at a time, for as long as the page is there */
    suspend fun run(changed: (FlightPhase) -> Unit) {
        // (taken over in mid-flight, by a split series' merged show or as the page is composed again: it goes on)
        if (flight.at.busy || flight.phase != FlightPhase.Rest || phase != FlightPhase.Rest) woken.trySend(Unit)
        for (go in woken) fly(changed)
    }

    private suspend fun fly(changed: (FlightPhase) -> Unit) {
        // (its first frame is drawn, right over the poster: that one's place is empty from now on)
        if (phase == FlightPhase.Opening && flight.grew && VeraPosters.away == null) withFrameNanos { VeraPosters.away = poster }
        val scale = currentCoroutineContext()[MotionDurationScale]?.scaleFactor ?: 1f
        var last = Long.MIN_VALUE
        while (true) {
            val more = withFrameNanos { now ->
                // (a frame that took long doesn't make the page jump)
                val ms = if (last == Long.MIN_VALUE) 0f else min(LONGEST_FRAME, (now - last) / 1_000_000f)
                last = now
                val busy = flight.step(if (scale > 0f) ms / scale else ms)
                tick++
                if (flight.phase != phase) {
                    phase = flight.phase
                    changed(phase)
                }
                busy
            }
            if (!more && !flight.at.busy && flight.phase != FlightPhase.Held) break
        }
    }

    /** Off the screen and the back stack, but its tab may bring it back: what is big goes, which poster it had stays */
    fun pack() {
        kept = null
        seen = null
        poster?.drop()
    }

    companion object {
        private const val LONGEST_FRAME = 50f
        val ALWAYS = { true }
        val NEVER = { false }
    }
}

// ------------------------------------------------------------------------------------------------ with the back stack

internal class VeraTitleMotion(private val nav: NavHostController, private val scope: CoroutineScope) {
    private val pages = HashMap<String, VeraTitlePage>()
    /** The entries whose page is composed */
    private val framed = HashSet<String>()

    /** Upright: on its side the title page steps in as every screen does */
    var on by mutableStateOf(true)
    var calm = false
    var width = 0f
    var height = 0f

    /** The page moving now, or null */
    var flying by mutableStateOf<VeraTitlePage?>(null)
        private set

    fun page(id: String): VeraTitlePage = pages.getOrPut(id) {
        VeraTitlePage(TitleFlight(width.coerceAtLeast(1f), height.coerceAtLeast(1f))).also { it.host = id }
    }

    fun known(id: String?): VeraTitlePage? = pages[id]

    private fun top(): NavBackStackEntry? = nav.currentBackStackEntry?.takeIf { it.destination.route?.startsWith("title/") == true }

    /** The page on top of the stack, when it flies */
    private fun topPage(): VeraTitlePage? = if (!on) null else top()?.let { page(it.id) }

    private fun from(poster: VeraPoster?): FlightSlot? = poster?.takeIf { on && width > 0f }?.let(VeraPosters::slot)

    /** Whether a page opened from [poster] grows out of it */
    fun grows(poster: VeraPoster?) = from(poster) != null

    /** Just navigated to a title's page from [poster] (null: it steps in) */
    fun opened(poster: VeraPoster?) {
        if (poster == null) return
        val entry = top() ?: return
        val slot = from(poster) ?: return
        val p = page(entry.id)
        if (p.phase != FlightPhase.Rest || p.flew) return
        flying?.let(::finish)
        p.takes(poster, slot.k)
        p.flight.resize(width, height)
        p.flight.open(slot, calm)
        p.flew = true
        flying = p
        VeraPosters.forget()
        p.wake()
        scope.launch { keep(p, poster) }
    }

    /** Takes a picture of the poster as its page sets off, while the screen it's on is surely still there */
    private suspend fun keep(p: VeraTitlePage, poster: VeraPoster) {
        if (p.kept == null) {
            var frames = 0
            while (poster.layer?.size?.width == 0 && frames++ < LOOK_FRAMES) withFrameNanos { }
            val picture = poster.layer?.takeIf { it.size.width > 0 }?.let { runCatching { it.toImageBitmap() }.getOrNull() }
            if (p.poster === poster) p.kept = picture
        }
        if (p.phase == FlightPhase.Rest && p.kept != null) poster.drop()
    }

    /** [from]'s page is being replaced by the one navigated to now (a split series by its merged show): the same flight goes on */
    fun handOver(from: String) {
        val to = top()?.id ?: return
        val p = pages[from] ?: return
        pages[to] = p
        p.host = to
    }

    /** Whether the screens stay where they are while [id]'s page flies in over them */
    fun flysIn(id: String) = pages[id]?.let { it.flight.grew && it.phase != FlightPhase.Rest } == true

    fun flysOut(id: String) = pages[id]?.let { it.phase == FlightPhase.Held || it.phase == FlightPhase.Closing || it.phase == FlightPhase.Landed } == true

    /** [id]'s page is on its way out: it no longer answers for the screen */
    fun leaving(id: String) = pages[id]?.let { it.phase == FlightPhase.Closing || it.phase == FlightPhase.Landed } == true

    fun framed(id: String) { framed += id }

    fun forget(id: String) {
        framed -= id
        if (nav.currentBackStack.value.any { it.id == id }) return
        val p = pages.remove(id) ?: return
        if (p.host != id) return
        // (taken off the screen before it was home: the poster's place must not stay empty)
        if (p.phase == FlightPhase.Closing) {
            p.popped = true
            finish(p)
        }
        p.poster?.drop()
        if (flying === p) flying = null
    }

    /** The back stack is another one now */
    fun stackChanged() {
        val stack = nav.currentBackStack.value.mapTo(HashSet()) { it.id }
        flying?.let { if (it.phase == FlightPhase.Landed && it.host !in stack) flying = null }
        // (taken off from under another screen, as a tab switch does: its frame was gone already and can't say so)
        for ((id, p) in pages) if (id !in stack && id !in framed && p.host == id) p.pack()
    }

    /** These screens are gone (another viewer's come) */
    fun close() {
        pages.values.forEach { it.poster?.drop() }
        pages.clear()
    }

    // -------------------------------------------------------------------------------------------- leaving

    /** Back, from the page's arrow or from Android */
    fun leave(id: String) {
        val entry = nav.currentBackStackEntry?.takeIf { it.id == id } ?: return
        val p = page(id)
        // (turned on its side while it moved: the flight still takes it off)
        if (!on && !p.under) { nav.popBackStack(); return }
        when (p.phase) {
            // (Back again while it goes: gone at once)
            FlightPhase.Closing -> finish(p)
            FlightPhase.Landed -> {}
            else -> close(p, entry, null)
        }
    }

    /**
     * Back held: the page [id] and those under it, [steps] screens, go in one step. The poster it grew out of is on a
     * page that goes too, so the screens step back as they do for a page without one.
     */
    fun leaveAll(id: String, steps: Int) {
        if (steps <= 1) { leave(id); return }
        val entry = nav.currentBackStackEntry?.takeIf { it.id == id } ?: return
        val p = pages[id]
        // (in the hand, or already on its way out)
        if (p != null && p.phase != FlightPhase.Rest && p.phase != FlightPhase.Opening) return
        // (held while it still opened, or came back up from a pull: no flight, and no poster to keep a place for. At rest
        // now, not a frame from now: a page that flies in would stay over the screen it's taken off for)
        if (p?.phase == FlightPhase.Opening) {
            val pulled = p.under
            p.rests()
            changed(p, FlightPhase.Rest)
            // (the NavHost held this page still for the pull, and takes a few frames to let go of it: taken off before
            // that, it would lie still over the other screen instead of stepping out)
            if (pulled) {
                scope.launch {
                    var frames = 0
                    while (!entry.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && frames++ < LOOK_FRAMES) withFrameNanos { }
                    leaveAll(id, steps)
                }
                return
            }
        }
        val gone = nav.currentBackStack.value.takeLast(steps).map { it.id }
        if (flying === p) flying = null
        VeraPosters.forget()
        // (one by one: the same search can be on the stack twice, so its route doesn't say how far)
        var left = steps
        while (left > 0 && nav.popBackStack()) left--
        // (the one on the screen is forgotten as it leaves it)
        for (it in gone) if (it !in framed) forget(it)
    }

    private fun close(p: VeraTitlePage, entry: NavBackStackEntry, speed: Pair<Float, Float>?) {
        p.closes()
        p.flight.beginClose(calm)
        // (still on its way in: the NavHost keeps both screens itself, and takes a plain Back)
        if (!p.under && !entry.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
            look(p)
            p.flew = true
            flying = p
            p.popped = true
            p.wake()
            nav.popBackStack()
        } else under(p)
        p.wake()
        scope.launch {
            // The screen under it is composed and laid out within a few frames: then it's known where the poster is
            var frames = 0
            while (!calm && p.poster != null && VeraPosters.away == null && VeraPosters.laidOut == p.laidOutBefore && frames++ < LOOK_FRAMES) withFrameNanos { }
            if (p.flight.phase != FlightPhase.Closing) return@launch
            val home = VeraPosters.away?.takeIf { !calm }
            val slot = home?.let(VeraPosters::slot)
            if (home != null && slot != null) {
                p.takes(home, slot.k)
            } else VeraPosters.forget()
            p.flight.fly(slot, speed)
            p.wake()
        }
    }

    private fun look(p: VeraTitlePage) {
        p.laidOutBefore = VeraPosters.laidOut
        val poster = p.poster
        if (poster != null && !calm) VeraPosters.look(poster.key, p.flight.slot) else VeraPosters.forget()
    }

    /** Puts the screen under the page back, for as long as the page moves */
    private fun under(p: VeraTitlePage) {
        if (p.under) return
        p.flew = true
        flying = p
        look(p)
        p.under = true
        backs.dispatchOnBackStarted(BackEventCompat(0f, 0f, 0f, BackEventCompat.EDGE_LEFT))
        backs.dispatchOnBackProgressed(BackEventCompat(0f, 0f, HELD_BACK, BackEventCompat.EDGE_LEFT))
    }

    /** What a page's own flight says */
    fun changed(p: VeraTitlePage, phase: FlightPhase) {
        when (phase) {
            FlightPhase.Rest -> {
                VeraPosters.forget()
                if (p.under) {
                    p.under = false
                    backs.dispatchOnBackCancelled()
                }
                // (a page with no hero to stand in, as a kids profile's check, just shows)
                if (!p.posterInHero) p.flight.pictureReady()
                // (the screen it came from goes now: a picture of the poster is kept)
                if (p.kept != null) p.poster?.drop()
                if (flying === p) flying = null
            }
            FlightPhase.Landed -> {
                VeraPosters.forget()
                // (popped here, not by the NavHost's own Back: that one is late, so a screen opened meanwhile would go
                // along, and after the app was away another screen's Back handler could get it instead)
                if (p.under) {
                    p.under = false
                    backs.dispatchOnBackCancelled()
                }
                if (!p.popped && nav.currentBackStackEntry?.id == p.host) {
                    p.popped = true
                    // (the tab bar goes by this page until the screens know: [stackChanged])
                    nav.popBackStack()
                } else {
                    if (!p.popped && nav.currentBackStack.value.any { it.id == p.host }) {
                        // (another screen was opened over it: a Back now would take that one)
                        p.flight.stay()
                        p.wake()
                    } else p.popped = true
                    if (flying === p) flying = null
                }
            }
            else -> {}
        }
    }

    /** Whatever [p] is doing, it's done: gone if it was leaving, else open */
    private fun finish(p: VeraTitlePage) {
        if (p.phase != FlightPhase.Closing) return
        p.flight.cut()
        p.wake()
        changed(p, FlightPhase.Landed)
    }

    private fun leavingNow(): VeraTitlePage? = flying?.takeIf { it.phase == FlightPhase.Closing || it.phase == FlightPhase.Landed }

    /** Something else is about to open: a page on its way out is gone first */
    suspend fun settle() {
        val p = leavingNow() ?: return
        finish(p)
        repeat(LOOK_FRAMES) { if (nav.currentBackStackEntry?.id == p.host) withFrameNanos { } }
        if (flying === p) flying = null
    }

    /**
     * True when a page is still on its way out: [go], which opens another screen, then runs once that page is gone (the
     * NavHost would take the new screen off along with it). False: nothing is in the way.
     */
    fun opensAfter(go: () -> Unit): Boolean {
        leavingNow() ?: return false
        val poster = VeraPosters.tapped
        scope.launch {
            settle()
            if (poster != null) poster.open(go) else go()
        }
        return true
    }

    // -------------------------------------------------------------------------------------------- by hand

    private fun grab(p: VeraTitlePage, x: Float, y: Float, side: Boolean, time: Long) {
        p.flight.grab(x, y, side, time)
        if (p.flight.phase != FlightPhase.Held) return
        val entry = top() ?: return
        // (pulled while it was still opening: the screen under it is there until that ends, and is asked for then)
        if (entry.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) under(p)
        else {
            p.flew = true
            flying = p
            look(p)
            scope.launch {
                while (p.flight.phase == FlightPhase.Held && !entry.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) withFrameNanos { }
                if (p.flight.phase == FlightPhase.Held) under(p)
            }
        }
        p.wake()
    }

    private fun release(p: VeraTitlePage, leave: Boolean, speed: Pair<Float, Float>) {
        val entry = top()
        if (leave && entry != null && p.host == entry.id) {
            callOff()
            // (a Play that put up its cover while the page was in the hand)
            if (VeraStarting.text.value != null) VeraStarting.cancel()
            close(p, entry, speed)
        } else {
            p.flight.comeBack(calm, speed)
            p.wake()
        }
    }

    /** The swipe down, watched over every screen so it's seen before the page's own list and buttons */
    fun Modifier.pull(density: Density, focused: () -> Boolean): Modifier = pointerInput(this@VeraTitleMotion, density) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            val d = density.density
            val moving = flying?.takeIf { it.phase == FlightPhase.Closing }
            val p = moving ?: topPage() ?: return@awaitEachGesture
            val caught = moving != null && !p.popped && p.flight.catches(down.position.x / d, down.position.y / d)
            // (the page is gone. A touch beside it is the screen's under it; one on it is nobody's: its buttons are still there)
            if (moving != null && !caught) {
                val onIt = p.flight.covers(down.position.x / d, down.position.y / d)
                finish(p)
                if (onIt) swallow(down)
                return@awaitEachGesture
            }
            if (caught) down.consume()
            else if ((p.phase != FlightPhase.Rest && p.phase != FlightPhase.Opening) || !p.atTop()) return@awaitEachGesture
            val from = down.position / d
            var held = false
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                val c = event.changes.firstOrNull { it.id == down.id }
                val x = (c?.position?.x ?: 0f) / d
                val y = (c?.position?.y ?: 0f) / d
                if (c == null || !c.pressed) {
                    if (held) {
                        // (Android took the touch away: that arrives as an up already consumed)
                        val taken = c == null || c.isConsumed
                        // (it can be lifted further along than the last move that arrived)
                        if (!taken) p.flight.hold(x, y, c!!.uptimeMillis)
                        val speed = if (taken) 0f to 0f else p.flight.speed(c!!.uptimeMillis)
                        event.changes.forEach { it.consume() }
                        release(p, leave = !taken && p.flight.leaves(speed.second), speed = speed)
                    } else if (caught) event.changes.forEach { it.consume() } // (a tap on it: it goes on its way)
                    return@awaitEachGesture
                }
                if (!held) {
                    val dx = x - from.x
                    val dy = y - from.y
                    if (hypot(dx, dy) < TitlePull.SLOP) { if (caught) c.consume(); continue }
                    // (sideways or up is the page's own; so is a pull while a menu is over it)
                    if (!caught && (dy <= abs(dx) || !focused())) return@awaitEachGesture
                    // (Back held took the page off under this finger)
                    if (!caught && nav.currentBackStackEntry?.id != p.host) return@awaitEachGesture
                    if (p.flight.phase == FlightPhase.Landed) return@awaitEachGesture
                    grab(p, x, y, side = false, time = c.uptimeMillis)
                    held = p.flight.phase == FlightPhase.Held
                    if (!held) return@awaitEachGesture
                }
                p.flight.hold(x, y, c.uptimeMillis)
                p.wake()
                // (a second finger changes nothing)
                event.changes.forEach { it.consume() }
            }
        }
    }

    /** The rest of this touch does nothing */
    private suspend fun AwaitPointerEventScope.swallow(down: PointerInputChange) {
        down.consume()
        do {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            event.changes.forEach { it.consume() }
        } while (event.changes.any { it.pressed })
    }

    // -------------------------------------------------------------------------------------------- Android's Back

    /** What the NavHost and the screens in it listen to; [system] passes Android's Back on to it */
    private val backs = OnBackPressedDispatcher(null) { any -> system.isEnabled = any }

    /**
     * [backs], for the NavHost and the screens in it. A sheet or a dialog opened from one is a window of its own, and
     * Android tells that window's dispatcher of Back: a BackHandler in it finds that one, as if nothing was provided here.
     */
    @Composable
    fun rememberBacks(): ProvidedValue<OnBackPressedDispatcherOwner?> {
        val owner = LocalLifecycleOwner.current
        val window = LocalView.current
        return remember(this, owner, window) {
            val mine = object : OnBackPressedDispatcherOwner {
                override val lifecycle = owner.lifecycle
                override val onBackPressedDispatcher = backs
            }
            val local = LocalOnBackPressedDispatcherOwner.provides(mine).compositionLocal as ProvidableCompositionLocal<OnBackPressedDispatcherOwner?>
            // (worked out where it's read)
            local.providesComputed { mine.takeIf { LocalView.currentValue === window } }
        }
    }

    /** What Back means on the title page on top (it also calls off a Play still being looked up) */
    var pageBack: () -> Unit = {}

    /** The part of [pageBack] a page swept away by hand needs too: no Play may start once it's leaving */
    var callOff: () -> Unit = {}

    val system: OnBackPressedCallback = object : OnBackPressedCallback(false) {
        private var side: VeraTitlePage? = null

        override fun handleOnBackStarted(backEvent: BackEventCompat) {
            // (from a button, with no place on the screen: a plain Back)
            if (!backEvent.touchX.isFinite() || !backEvent.touchY.isFinite()) return
            val p = topPage()?.takeIf { !calm && (it.phase == FlightPhase.Rest || it.phase == FlightPhase.Opening) } ?: return
            val d = VeraPosters.density
            grab(p, backEvent.touchX / d, backEvent.touchY / d, side = true, time = android.os.SystemClock.uptimeMillis())
            side = p.takeIf { it.flight.phase == FlightPhase.Held }
        }

        override fun handleOnBackProgressed(backEvent: BackEventCompat) {
            val p = side ?: return
            val d = VeraPosters.density
            p.flight.hold(backEvent.touchX / d, backEvent.touchY / d, android.os.SystemClock.uptimeMillis())
            p.wake()
        }

        override fun handleOnBackCancelled() {
            val p = side ?: return
            side = null
            release(p, leave = false, speed = 0f to 0f)
        }

        override fun handleOnBackPressed() {
            val p = side
            side = null
            if (p != null) release(p, leave = true, speed = p.flight.speed(android.os.SystemClock.uptimeMillis()))
            else if (topPage() != null) pageBack()
            else backs.onBackPressed()
        }
    }

    private companion object {
        /** How far back the NavHost is held: enough for it to keep both screens */
        const val HELD_BACK = .001f
        const val LOOK_FRAMES = 8
    }
}

// ------------------------------------------------------------------------------------------------ drawing it

/** The page's shape: as tall as [k] times its width, its corners round */
private class CardShape(private val k: Float, private val corner: Float) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline =
        Outline.Rounded(RoundRect(0f, 0f, size.width, min(size.height, size.width * k), CornerRadius(corner)))
}

/** A title page in its flight: [content] is the page, [shown] what the NavHost does with it */
@Composable
internal fun VeraTitleFrame(motion: VeraTitleMotion, id: String, shown: Transition<EnterExitState>, content: @Composable BoxScope.() -> Unit) {
    // (left while it still opens, the NavHost turns [veraHoldOut]'s time into a spring that ends at once, and the page
    // would be gone half way home: this one lasts. Only for a flight: a screen on its way out lies on top and takes the taps)
    shown.animateFloat({ if (motion.flysIn(id) || motion.flysOut(id)) spring(stiffness = LASTING, visibilityThreshold = .01f) else snap() }, label = "held") { if (it == EnterExitState.Visible) 1f else 0f }
    val page = remember(id) { motion.page(id) }
    DisposableEffect(id) {
        motion.framed(id)
        onDispose { motion.forget(id) }
    }
    if (page.host == id) LaunchedEffect(page) { page.run { motion.changed(page, it) } }
    Box(
        Modifier.fillMaxSize().layout { m, c ->
            page.flight.resize(c.maxWidth / density, c.maxHeight / density)
            val placed = m.measure(c)
            layout(placed.width, placed.height) { if (page.phase != FlightPhase.Landed) placed.place(0, 0) }
        },
    ) {
        Spacer(Modifier.fillMaxSize().drawBehind {
            if (page.phase != FlightPhase.Rest) drawRect(VeraTokens.ObsidianGround, alpha = (page[FlightValue.Dim] * SCRIM).coerceIn(0f, 1f))
        })
        Box(
            Modifier.fillMaxSize().graphicsLayer {
                if (page.phase == FlightPhase.Rest) return@graphicsLayer
                val z = page[FlightValue.W] / page.flight.width
                transformOrigin = TransformOrigin(0f, 0f)
                scaleX = z
                scaleY = z
                translationX = page[FlightValue.X].dp.toPx()
                translationY = page[FlightValue.Y].dp.toPx()
                alpha = page[FlightValue.Card].coerceIn(0f, 1f)
                clip = true
                shape = CardShape(page[FlightValue.K], max(0f, page[FlightValue.R]).dp.toPx() / max(.01f, z))
            },
        ) {
            CompositionLocalProvider(LocalVeraTitlePage provides page.takeIf { motion.on }) {
                content()
                if (motion.on) VeraPosterStandIn(page, inHero = false)
            }
        }
    }
}

/**
 * The poster over the page's top: it is what grows and shrinks, and it stands in for the page's own picture until that
 * has loaded. In the hero it lies under the logo and the facts ([sharp]: the same poster at full size, for a longer
 * stay); a page scrolled down, or without a hero, has it over everything.
 */
@Composable
internal fun VeraPosterStandIn(page: VeraTitlePage, inHero: Boolean, sharp: String? = null) {
    val poster = page.poster ?: return
    val there by remember(page, inHero) { androidx.compose.runtime.derivedStateOf { if (inHero) page.standsIn else page.phase != FlightPhase.Rest } }
    if (!there) return
    val shape = page.posterShape
    Box(
        Modifier
            .layout { m, c ->
                val w = c.maxWidth
                val h = (max(shape * w, page.hero.dp.toPx())).roundToInt()
                val placed = m.measure(Constraints.fixed(w, h))
                layout(w, min(h, c.maxHeight)) { placed.place(0, 0) }
            }
            .graphicsLayer { alpha = if (page.posterInHero == inHero) page[FlightValue.Poster].coerceIn(0f, 1f) else 0f }
            .drawWithContent {
                val region = regionOf(page, shape, size.width, page.hero.dp.toPx())
                clipRect(bottom = region) {
                    val kept = page.kept
                    val layer = poster.layer
                    val from = kept?.let { IntSize(it.width, it.height) } ?: layer?.size ?: IntSize.Zero
                    if (from.width > 0) {
                        val tall = shape * size.width
                        val cover = max(1f, region / tall)
                        val z = size.width / from.width * cover
                        translate(-(size.width * cover - size.width) / 2f, -(tall * cover - region) * CROP) {
                            scale(z, Offset.Zero) {
                                val picture: DrawScope.() -> Unit = { if (kept != null) drawImage(kept) else if (layer != null) drawLayer(layer) }
                                // (its own round corners would leave gaps in the page's: the same picture, a touch larger, fills them)
                                scale(1f + CORNERS * poster.radius.toPx() / from.width, Offset(from.width / 2f, from.height / 2f)) { picture() }
                                picture()
                                val words = (1f - page[FlightValue.Grown] / WORDS).coerceIn(0f, 1f)
                                if (words > 0f) poster.words.forEach { if (it != null) { it.alpha = words; drawLayer(it) } }
                            }
                        }
                    }
                    this@drawWithContent.drawContent()
                    // (its foot melts into the page as the picture's own does, for as long as it's there: the logo lies on it)
                    val foot = page[FlightValue.Grown].coerceIn(0f, 1f)
                    if (foot > 0f) drawRect(
                        Brush.verticalGradient(listOf(Color.Transparent, VeraTokens.ObsidianGround), startY = region * (1f - FOOT), endY = region),
                        alpha = foot,
                    )
                }
            }
            .clearAndSetSemantics {},
    ) {
        if (inHero && sharp != null && page.phase == FlightPhase.Rest) {
            var loaded by remember(sharp) { mutableStateOf(false) }
            val seen by animateFloatAsState(if (loaded) 1f else 0f, tween(VeraMotion.Dur.Calm), label = "sharp")
            AsyncImage(
                model = sharp,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                alignment = BiasAlignment(0f, CROP * 2f - 1f),
                onSuccess = { loaded = true },
                modifier = Modifier.fillMaxWidth().height(page.hero.dp).graphicsLayer { alpha = seen },
            )
        }
    }
}

/** How tall the picture is now, on the page at full size */
private fun regionOf(page: VeraTitlePage, shape: Float, w: Float, hero: Float): Float {
    val grown = page[FlightValue.Grown].coerceIn(0f, 1f)
    val region = shape * w + (hero - shape * w) * grown
    // (a wide card fills the page until it's as tall as the hero: nothing of the page shows under it)
    return if (shape * w < hero) max(region, min(page[FlightValue.K] * w, hero)) else region
}

private const val SCRIM = .82f
private const val CORNERS = .7f
/** A wide card's words are gone after this share of the way */
private const val WORDS = .25f
/** The foot's share of the picture */
private const val FOOT = .46f
/** How much of what a poster loses to a shorter frame is lost at its top */
private const val CROP = .21f

/** The facts, the buttons and all below them: they come in after the picture and go before it */
@Composable
internal fun rememberVeraFacts(rises: Boolean = true): Modifier {
    val page = LocalVeraTitlePage.current ?: return Modifier
    return remember(page, rises) {
        Modifier.graphicsLayer {
            alpha = page[FlightValue.Facts].coerceIn(0f, 1f)
            if (rises) translationY = page[FlightValue.Rise].dp.toPx()
        }
    }
}

/**
 * What the page shows of [live]: under another title's page, and for a moment after that one has gone, the model holds
 * that title's, and this page would lose its story and jump. Only to look at: its buttons wait for the real ones, and a
 * kids profile's page is never shown from here.
 */
@Composable
internal fun rememberVeraSeen(live: Details?, id: String, kids: Boolean): Details? {
    val page = LocalVeraTitlePage.current ?: return live
    SideEffect { if (live?.state == Load.Ready && !kids) page.seen = live }
    // (a merged show takes over its split's page: that one's details aren't its own)
    val seen = page.seen?.takeIf { it.metaId == id && !kids }
    val kept = remember(seen) { seen?.copy(coreReady = false) }
    // (asked for again, the model can say it's loading before it has anything to show)
    return live?.takeUnless { kept != null && it.title == null && it.state != Load.Ready && it.state != Load.Err } ?: kept
}

/** What [VeraTitlePage] needs to know of the page inside it: the list that scrolls it (null: nothing does) */
@Composable
internal fun VeraTitlePageList(list: LazyListState?) {
    val page = LocalVeraTitlePage.current ?: return
    DisposableEffect(page, list) {
        val mine = { list == null || (list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset == 0) }
        page.atTop = mine
        // (a split's page goes after its merged show's has come: that one's answer stays)
        onDispose { if (page.atTop === mine) page.atTop = VeraTitlePage.ALWAYS }
    }
}

/** The page's hero: how tall it is, whether it's shown ([shown], read while drawing) and whether its picture is there */
@Composable
internal fun VeraTitlePageHero(height: Dp, pictureReady: Boolean, shown: () -> Boolean) {
    val page = LocalVeraTitlePage.current ?: return
    val shownNow by rememberUpdatedState(shown)
    SideEffect { page.hero = height.value }
    DisposableEffect(page) {
        val mine = { shownNow() }
        page.hasHero = mine
        onDispose { if (page.hasHero === mine) page.hasHero = VeraTitlePage.NEVER }
    }
    LaunchedEffect(page, pictureReady) {
        if (pictureReady && page.flight.waiting) {
            page.flight.pictureReady()
            page.wake()
        }
    }
}

/** One for the screens of a viewer; Android's Back comes to it first */
@Composable
internal fun rememberVeraTitleMotion(nav: NavHostController): VeraTitleMotion {
    val scope = rememberCoroutineScope()
    val motion = remember(nav) { VeraTitleMotion(nav, scope) }
    val calm = VeraCalm.current()
    SideEffect { motion.calm = calm }
    val owner = LocalLifecycleOwner.current
    val android = LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
    DisposableEffect(motion, owner, android) {
        android?.addCallback(owner, motion.system)
        onDispose {
            motion.system.remove()
            VeraPosters.forget()
        }
    }
    DisposableEffect(motion) {
        onDispose {
            motion.close()
            VeraPosters.root = null
        }
    }
    LaunchedEffect(motion) { nav.currentBackStack.collect { motion.stackChanged() } }
    return motion
}

/** The screens under a page that flies stay where they are, for as long as it does: a scale nobody sees keeps them there */
internal fun veraHoldIn(): EnterTransition = scaleIn(tween(HOLD, easing = LinearEasing), initialScale = STILL)
internal fun veraHoldOut(): ExitTransition = scaleOut(tween(HOLD, easing = LinearEasing), targetScale = STILL)
private const val STILL = .9999f
/** The flight and a first frame that took long: the hold's time runs on through that one, the flight's doesn't */
private const val HOLD = 720
/** About as long: a spring from 0 to 1 */
private const val LASTING = 90f

/** Where the screens and the page's flight share one box: its size, and the window's focus for [VeraTitleMotion.pull] */
@Composable
internal fun Modifier.veraTitleRoot(motion: VeraTitleMotion, sideways: Boolean): Modifier {
    val density = LocalDensity.current
    SideEffect { motion.on = !sideways }
    val view = LocalView.current
    val pull = with(motion) { Modifier.pull(density) { view.hasWindowFocus() } }
    return this
        .onGloballyPositioned {
            VeraPosters.root = it
            VeraPosters.density = density.density
            motion.width = it.size.width / density.density
            motion.height = it.size.height / density.density
        }
        .then(pull)
}
