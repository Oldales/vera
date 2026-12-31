package com.notdxbi.dxbi.tv.tvui.focus

import android.util.Log
import android.view.KeyEvent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.findRootCoordinates
import com.notdxbi.dxbi.tv.BuildConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Something that can be open over a page: a menu, a panel, a dialog. Each draws itself, so a new one is a class in its
 * own screen's folder. [Layer]: [key] is for its [TvPlace]; [leaving]: it was closed, and is fading.
 */
interface TvOver {
    @Composable
    fun Layer(key: Int, leaving: Boolean)
}

/** A page's own part of Back: what there is to undo on it now ([here]), and undoing it ([step], one of its own steps). */
class TvBack(val here: () -> TvHere, val step: (TvStep) -> Unit)

/** Typed on a real keyboard, for a screen that takes text. */
sealed interface TvTyped {
    data class Letter(val char: Char) : TvTyped
    data object Delete : TvTyped
}

/** One control on the screen. */
internal class TvSpot(val id: String) {
    var press: () -> Unit = {}
    var hold: (() -> Unit)? = null
    var landed: (() -> Unit)? = null
    var label: String? = null
    var selected = false
    var first = false
    var place: LayoutCoordinates? = null
}

/** One group of controls on the screen. [rules]: the group without its controls, or with all their names ([TvRow]). */
internal class TvPack(var rules: TvGroup) {
    val spots = mutableListOf<TvSpot>()
}

/** What one page, one layer or the top bar has on the screen. */
internal class TvArea(val key: Any) {
    val packs = mutableListOf<TvPack>()
    /** The lists of rows on it, with every control of theirs, drawn or not */
    val columns = LinkedHashMap<String, List<TvGroup>>()
    var start: String? = null
    var back: TvBack? = null
    var typed: ((TvTyped) -> Unit)? = null
    var steer: ((TvDir) -> Boolean)? = null
    /** Its page as it was when the ring was last put on it */
    var before = TvPage()
    /** Which visit of its page this is */
    var visit: String? = null
}

/**
 * Where the remote is, and what its keys do. The ring is this object's own state, not Compose's focus: what decides it
 * is pure ([TvNav], [TvFocus], [TvFocusRules]), and a control that leaves the screen can't take the ring with it.
 * Main thread only.
 */
@Stable
class TvHost(private val scope: CoroutineScope) {
    var nav by mutableStateOf(TvNav<TvOver>(gate = TvRoute(TvScreen.START)))
        private set

    /** Layers on their way out: still drawn while they fade */
    var closing by mutableStateOf(emptyList<TvLayer<TvOver>>())
        private set

    private var ok by mutableStateOf(TvOkKey())
    private var okTimer: Job? = null
    private val areas = HashMap<Any, TvArea>()

    /** Pages under the one that's up, as they were: when Back comes to one whose control has gone, a neighbour gets the ring */
    private val left = HashMap<String, TvPage>()
    private val changes = Channel<Unit>(Channel.CONFLATED)

    /** A control the ring went to before it was drawn: it's told so once it is */
    private var awaited: String? = null

    /** While true the remote does nothing (the launch film is over the page) */
    var held: () -> Boolean = { false }

    /** Tells a screen reader where the ring went */
    var say: ((String) -> Unit)? = null

    init {
        scope.launch { for (change in changes) settle() }
    }

    /** Every change of page, layer or ring goes through here. */
    fun update(to: TvNav<TvOver>) {
        val was = nav
        if (to == was) return
        nav = to
        // (a push belongs to the control it went down on: anything else in its place ends it)
        if (was.top?.key != to.top?.key || was.page != to.page || was.current.shown != to.current.shown) letGo()
        val gone = was.layers.filter { old -> to.layers.none { it.key == old.key } }
        if (gone.isNotEmpty()) {
            closing = closing + gone
            scope.launch {
                delay(CLOSE_MS)
                closing = closing - gone.toSet()
            }
        }
        changed()
    }

    fun open(what: TvOver) = update(nav.open(what))
    fun close() = update(nav.close())

    /** Whether the ring is on [id] of [area]: only on what's in front. */
    internal fun on(area: Any, id: String): Boolean {
        val nav = nav
        val front = nav.top?.key ?: if (area == BAR) BAR else nav.page
        return front == area && nav.current.shown == id
    }

    internal fun pressed(area: Any, id: String): Boolean = ok.down == id && !ok.fired && on(area, id)

    /** Where the ring is on [area], or was when something opened over it. */
    internal fun ringOn(area: Any): String? {
        val nav = nav
        return if (area == nav.page) nav.focus[nav.page]?.shown else nav.layers.firstOrNull { it.key == area }?.focus?.shown
    }

    /** What the page or layer in front has for Back to undo. */
    fun here(): TvHere = front()?.back?.here?.invoke() ?: TvHere()

    /** One of the steps only that page knows. */
    fun back(step: TvStep) {
        areas[nav.top?.key ?: nav.page]?.back?.step?.invoke(step)
    }

    // ---- what's on the screen ----

    internal fun enter(area: TvArea) {
        areas[area.key] = area
        area.visit = (area.key as? TvRoute)?.let(nav::visitOf)
        left.remove(area.visit)?.let { area.before = it }
        changed()
    }

    internal fun leave(area: TvArea) {
        if (areas[area.key] === area) areas.remove(area.key)
        area.visit?.let { left[it] = area.before }
        left.keys.retainAll(nav.kept)
        changed()
    }

    internal fun changed() {
        changes.trySend(Unit)
    }

    /** The page or layer in front, once it's on the screen */
    private fun front(): TvArea? = areas[nav.top?.key ?: nav.page]

    private fun page(): TvPage {
        val top = nav.top
        val shown = if (top != null) listOfNotNull(areas[top.key]) else listOfNotNull(areas[BAR], areas[nav.page])
        return TvPage(shown.flatMap(::groups), layer = top != null)
    }

    private fun groups(area: TvArea): List<TvGroup> {
        if (area.columns.isEmpty()) return area.packs.map(::group)
        val listed = area.columns.values.flatten()
        return area.packs.filter { pack -> listed.none { it.id == pack.rules.id } }.map(::group) +
            listed.map { group -> named(group, area.packs.filter { it.rules.id == group.id }.flatMap { it.spots }) }
    }

    /** A group that said all its controls, with the places of those that are drawn ([spots]) */
    private fun named(group: TvGroup, spots: List<TvSpot>): TvGroup {
        if (spots.isEmpty()) return group
        val drawn = spots.associateBy { it.id }
        return group.copy(items = group.items.map { item ->
            val spot = drawn[item.id] ?: return@map item
            TvItem(item.id, box(spot.place), item.selected || spot.selected, item.first || spot.first)
        })
    }

    private fun group(pack: TvPack): TvGroup {
        if (pack.rules.items.isNotEmpty()) return named(pack.rules, pack.spots)
        val items = pack.spots.distinctBy { it.id }.map { TvItem(it.id, box(it.place), it.selected, it.first) }
        if (items.any { it.box == null }) return pack.rules.copy(items = items)
        return pack.rules.copy(
            items = when (pack.rules.axis) {
                TvAxis.X -> items.sortedBy { it.box!!.left }
                TvAxis.Y -> items.sortedBy { it.box!!.top }
                TvAxis.GRID -> items.sortedWith(compareBy({ it.box!!.top }, { it.box!!.left }))
            },
        )
    }

    private fun box(place: LayoutCoordinates?): TvBox? {
        if (place == null || !place.isAttached) return null
        val root = place.findRootCoordinates()
        val scale = 1920f / root.size.width.coerceAtLeast(1)
        val at = root.localPositionOf(place, Offset.Zero)
        return TvBox(at.x * scale, at.y * scale, (at.x + place.size.width) * scale, (at.y + place.size.height) * scale)
    }

    /** Where a control is, in the mockup's pixels: for what opens beside it. */
    fun place(id: String): TvBox? = box(spot(id)?.place)

    private fun spot(id: String): TvSpot? {
        val shown = nav.top?.let { listOf(areas[it.key]) } ?: listOf(areas[nav.page], areas[BAR])
        return shown.firstNotNullOfOrNull { area -> area?.packs?.firstNotNullOfOrNull { pack -> pack.spots.firstOrNull { it.id == id } } }
    }

    /** The ring onto something that's there. A page not on the screen yet is waited for: the ring isn't sent to the bar meanwhile. */
    private fun settle(): TvPage {
        val area = front() ?: return TvPage()
        val now = page()
        if (now.empty) return now
        if (BuildConfig.DEBUG) twice(now)
        val to = nav.current.settle(area.before, now, area.start)
        area.before = now
        val moved = to.shown != nav.current.shown
        update(nav.focused(to))
        if (moved) landed(to.shown) else awaited?.let { if (it == to.shown) landed(it) else awaited = null }
        return now
    }

    /** Two controls with one name: the ring would be on both, and an arrow from the second goes from the first. */
    private fun twice(page: TvPage) {
        val names = page.groups.flatMap { group -> group.items.map { it.id } }
        if (names.size != page.ids.size) Log.e("VeraTv", "More than one control called ${names.groupBy { it }.filter { it.value.size > 1 }.keys}")
    }

    private fun landed(id: String?) {
        val spot = id?.let(::spot)
        awaited = id.takeIf { spot == null }
        if (spot == null) return
        spot.landed?.invoke()
        spot.label?.let { say?.invoke(it) }
    }

    /** The viewer put the ring on [id]. */
    fun focus(id: String) = focus(id, page())

    private fun focus(id: String, page: TvPage) {
        if (id !in page) return
        val moved = nav.current.shown != id
        update(nav.focused(nav.current.moved(page, id)))
        if (moved) landed(id)
    }

    /** The viewer goes to a group: where it was left, or its first choice. */
    fun enter(group: String) {
        page().group(group)?.let { TvFocusRules.enter(it, nav.current.last) }?.let(::focus)
    }

    /** The first control of a group, wherever that is scrolled to. */
    fun first(group: String) {
        page().group(group)?.items?.firstOrNull()?.let { focus(it.id) }
    }

    /** Coming back to the group of [id] goes to it (the field being typed in, when the keyboard's own key went on to it). */
    fun keep(id: String) = update(nav.focused(nav.current.kept(page(), id)))

    /** The page under what's open shows other things from now on (another year): each of its groups starts anew, only [but] goes on. */
    fun forget(but: String) = update(nav.copy(focus = nav.focus + (nav.page to (nav.focus[nav.page] ?: TvFocus()).forgot(but))))

    // ---- the remote ----

    /** True when the key was this app's to use. Back isn't: Android sends it round as Back (TvApp). */
    fun key(event: KeyEvent): Boolean {
        val down = event.action == KeyEvent.ACTION_DOWN
        val way = when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> TvDir.LEFT
            KeyEvent.KEYCODE_DPAD_RIGHT -> TvDir.RIGHT
            KeyEvent.KEYCODE_DPAD_UP -> TvDir.UP
            KeyEvent.KEYCODE_DPAD_DOWN -> TvDir.DOWN
            else -> null
        }
        when {
            // (a held arrow waits for what it's on to be drawn: it can't run ahead of a long list)
            way != null -> if (down) ready { page -> if (event.repeatCount == 0 || drawn()) move(way, page) }
            event.keyCode in OK_KEYS -> when {
                !down -> up()
                event.repeatCount == 0 -> ready { page -> push(page) }
                // (the system's own long press, for a remote whose key-down came late)
                event.isLongPress -> time()
            }
            event.keyCode == KeyEvent.KEYCODE_MENU -> if (down && event.repeatCount == 0) ready { nav.current.shown?.let(::hold) }
            event.keyCode == KeyEvent.KEYCODE_DEL -> if (down) ready { type(TvTyped.Delete) }
            event.keyCode == KeyEvent.KEYCODE_TAB -> Unit
            event.isPrintingKey || event.keyCode == KeyEvent.KEYCODE_SPACE ->
                if (down && event.unicodeChar > 0) ready { type(TvTyped.Letter(event.unicodeChar.toChar())) }
            else -> return false
        }
        return true
    }

    private inline fun ready(act: (TvPage) -> Unit) {
        if (held()) return
        act(settle())
    }

    private fun drawn(): Boolean = nav.current.shown?.let(::spot)?.place?.isAttached == true

    private fun move(way: TvDir, page: TvPage) {
        if (front()?.steer?.invoke(way) == true) return
        val start = front()?.start
        TvFocusRules.move(page, nav.current, start, way)?.let { focus(it, page) }
    }

    private fun push(page: TvPage) {
        val id = nav.current.shown?.takeIf { spot(it) != null } ?: return
        update(nav.focused(nav.current.chosen(page)))
        ok = ok.push(id)
        okTimer?.cancel()
        okTimer = scope.launch {
            delay(TvOkKey.HOLD_MS)
            time()
        }
    }

    private fun time() {
        val (key, act) = ok.time(holds = ok.down?.let(::spot)?.hold != null)
        ok = key
        act(act)
    }

    private fun up() {
        okTimer?.cancel()
        val (key, act) = ok.up()
        ok = key
        act(act)
    }

    private fun letGo() {
        okTimer?.cancel()
        ok = TvOkKey()
    }

    private fun act(act: TvOkKey.Act?) {
        when (act) {
            is TvOkKey.Act.Press -> spot(act.id)?.press?.invoke()
            is TvOkKey.Act.Hold -> hold(act.id)
            null -> Unit
        }
    }

    private fun hold(id: String) {
        spot(id)?.hold?.invoke()
    }

    private fun type(what: TvTyped) {
        front()?.typed?.invoke(what)
    }

    // ---- a finger, a mouse or a screen reader: the ring goes there, then the same as OK ----

    internal fun tap(id: String, long: Boolean) {
        if (held()) return
        focus(id)
        if (nav.current.shown != id) return
        val spot = spot(id) ?: return
        if (long) spot.hold?.invoke() else spot.press()
    }

    companion object {
        /** The top bar's own area: it stays while the page under it changes */
        const val BAR = "bar"
        const val CLOSE_MS = 150L
        private val OK_KEYS = setOf(KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_BUTTON_A)
    }
}
