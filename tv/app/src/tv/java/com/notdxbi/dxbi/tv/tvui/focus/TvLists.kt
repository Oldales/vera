package com.notdxbi.dxbi.tv.tvui.focus

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.exp

/*
 * Long lists under the remote. Only what's near the screen is drawn, so the ring goes by the names of all the controls
 * (TvFocusRules) and the list goes to the ring: never the other way round.
 */

/**
 * A row's things and their controls' names (`id-key`), each once: what draws the row and what lists it read the same.
 * [all]: the row ends in one more card, `id-all`, for the whole list ([TvRow]'s `last`).
 */
@Stable
class TvRowOf<T>(val id: String, items: List<T>, selected: String? = null, val remembers: Boolean = true, val all: Boolean = false, key: (T) -> String) {
    val items: List<T>
    val names: List<TvItem>

    init {
        val seen = HashSet<String>()
        if (all) seen += "$id-all"
        val kept = items.mapNotNull { item -> "$id-${key(item)}".takeIf(seen::add)?.let { it to item } }
        this.items = kept.map { it.second }
        names = kept.map { (name, _) -> TvItem(name, selected = name == selected) } + listOfNotNull(TvItem("$id-all").takeIf { all && kept.isNotEmpty() })
    }

    val group: TvGroup get() = TvGroup(id, TvAxis.X, names, remembers = remembers)
}

/** Where a part of a [TvColumn] goes when the ring comes to it. */
sealed interface TvLand {
    /** Its top at this height, whatever is on it */
    data class At(val top: Dp) : TvLand

    /** Only as far as needed: this much room above and under it. The first line goes back to the very top. */
    data class Within(val above: Dp, val under: Dp) : TvLand
}

@Stable
class TvColumnScope internal constructor(private val id: String, private val land: TvLand) {
    internal class Part(val key: String, val type: String, val land: TvLand, val has: (String) -> Boolean, val draw: @Composable () -> Unit)

    internal val parts = mutableListOf<Part>()
    internal val groups = mutableListOf<TvGroup>()
    private var line = 0

    private fun list(group: TvGroup) {
        groups += group.copy(column = id, line = line)
    }

    /** A part with nothing to press: a heading, some room. */
    fun plain(key: String, content: @Composable () -> Unit) {
        parts += Part(key, "plain", land, { false }, content)
    }

    /** A part of the page with its [groups] from top to bottom, all of it drawn at once ([TvRow]s inside draw what's near). */
    fun part(key: String, vararg groups: TvGroup, land: TvLand = this.land, type: String = "part", content: @Composable () -> Unit) {
        groups.forEach(::list)
        parts += Part(key, type, land, { id -> groups.any { id in it } }, content)
        line++
    }

    /** One group, one control to a line: settings, streams, a long menu. */
    fun <T> lines(of: TvRowOf<T>, pane: String? = null, left: String? = null, right: String? = null, up: String? = null, item: @Composable (T, String) -> Unit) {
        require(!of.all) { "${of.id}: only a row ends in a card for the whole list" }
        if (of.items.isEmpty()) return
        val group = TvGroup(of.id, TvAxis.Y, of.names, remembers = of.remembers, pane = pane, left = left, right = right, up = up)
        list(group)
        of.items.forEachIndexed { i, thing ->
            val name = of.names[i].id
            parts += Part(name, of.id, land, { it == name }) { TvCluster(of.id, TvAxis.Y) { item(thing, name) } }
        }
        line++
    }

    /** One group, [columns] to a line. [gap] between them, [under] between lines, [start] before the first. */
    fun <T> grid(
        of: TvRowOf<T>,
        columns: Int,
        gap: Dp,
        under: Dp,
        start: Dp,
        pane: String? = null,
        left: String? = null,
        right: String? = null,
        item: @Composable (T, String) -> Unit,
    ) {
        require(!of.all) { "${of.id}: only a row ends in a card for the whole list" }
        if (of.items.isEmpty()) return
        list(TvGroup(of.id, TvAxis.GRID, of.names, remembers = of.remembers, pane = pane, left = left, right = right, columns = columns))
        for (from in of.items.indices step columns) {
            val to = minOf(from + columns, of.items.size)
            val names = of.names.subList(from, to)
            // (the last line needs no room under it: what comes next brings its own)
            parts += Part("${of.id}#${from / columns}", of.id, land, { id -> names.any { it.id == id } }) {
                TvCluster(of.id, TvAxis.GRID) {
                    Row(Modifier.padding(start = start, bottom = if (to < of.items.size) under else 0.dp), horizontalArrangement = Arrangement.spacedBy(gap)) {
                        for (i in from until to) item(of.items[i], of.names[i].id)
                    }
                }
            }
        }
        line++
    }
}

/**
 * A page of rows, a grid or a long list, from top to bottom. It's the ring's list: Up and Down go by what
 * [content] says is there, and the column goes along. [land]: where a part goes when the ring comes to it.
 */
@Composable
fun TvColumn(
    id: String,
    modifier: Modifier = Modifier,
    land: TvLand,
    padding: PaddingValues = PaddingValues(0.dp),
    state: LazyListState = rememberLazyListState(),
    content: TvColumnScope.() -> Unit,
) {
    val host = LocalTvHost.current
    val area = LocalTvArea.current
    val scope = TvColumnScope(id, land).apply(content)
    SideEffect {
        if (area.columns[id] != scope.groups) {
            area.columns[id] = scope.groups
            host.changed()
        }
    }
    DisposableEffect(area, id) {
        onDispose {
            area.columns.remove(id)
            host.changed()
        }
    }
    // (with nothing on it yet it has no place to keep: made once there is, it starts where the page was left)
    if (scope.parts.isEmpty()) return
    val parts by rememberUpdatedState(scope.parts)
    val at by remember(host, area) {
        derivedStateOf { host.ringOn(area.key)?.let { ring -> parts.indexOfFirst { it.has(ring) } } ?: -1 }
    }
    // (the first line with a control brings back all that's above it)
    val first by remember { derivedStateOf { parts.indexOfFirst { it.type != "plain" } } }
    TvFollow(state, { if (at >= 0 && at == first && parts[at].land is TvLand.Within) 0 else at }) { to, item, space ->
        when (val land = parts.getOrNull(maxOf(to, first))?.land) {
            null -> 0f
            is TvLand.At -> item.offset - land.top.toPx()
            is TvLand.Within -> when {
                to <= first -> item.offset - item.rest
                item.offset < land.above.toPx() -> item.offset - land.above.toPx()
                item.offset + item.size > space - land.under.toPx() -> item.offset + item.size + land.under.toPx() - space
                else -> 0f
            }
        }
    }
    CompositionLocalProvider(LocalTvLed provides true) {
        LazyColumn(modifier.fillMaxSize(), state, padding, userScrollEnabled = false) {
            itemsIndexed(scope.parts, { _, part -> part.key }, { _, part -> part.type }) { _, part -> part.draw() }
        }
    }
}

/** One of a row's controls opened wider: those after it move over. Only positions change, so nothing is measured again. */
@Stable
class TvRowOpen(val by: Dp) {
    /** Which control, null: none. It stays known until it has closed: the ones after it are on their way back. */
    var id by mutableStateOf<String?>(null)
        private set
    private val much = Animatable(0f)
    private val ring = Animatable(0f)

    /** How far open it is, 0 to 1. */
    val shown: Float get() = much.value

    /** It's open far enough for the ring to be around all of it. */
    val ringed: Boolean get() = ring.value > 0f

    suspend fun open(which: String, calm: Boolean) = coroutineScope {
        much.snapTo(0f)
        ring.snapTo(0f)
        id = which
        launch { ring.animateTo(1f, tween(if (calm) 0 else MS - RING_MS, delayMillis = if (calm) 0 else RING_MS)) }
        much.animateTo(1f, tween(if (calm) 0 else MS, easing = VeraMotion.EaseOut))
    }

    suspend fun close(calm: Boolean) {
        if (id == null) return
        ring.snapTo(0f)
        much.animateTo(0f, tween(if (calm) 0 else MS, easing = VeraMotion.EaseOut))
        id = null
    }

    companion object {
        const val MS = 320
        private const val RING_MS = 200
    }
}

/**
 * A row that draws only what's near the screen. The ring's control stays [start] from the left edge or further, and
 * half of the next one shows at the right. [end]: how far past its last one it can go (room for one that opened).
 * [pane], [left], [right]: as in [TvGroup], for a row in a panel. [last]: draws the card for the whole list, for a row
 * that has one ([TvRowOf]).
 */
@Composable
fun <T> TvRow(
    of: TvRowOf<T>,
    modifier: Modifier = Modifier,
    gap: Dp = 12.dp,
    start: Dp = 36.dp,
    end: Dp = 36.dp,
    open: TvRowOpen? = null,
    pane: String? = null,
    left: String? = null,
    right: String? = null,
    state: LazyListState = rememberLazyListState(),
    last: (@Composable (name: String) -> Unit)? = null,
    item: @Composable (index: Int, thing: T, name: String) -> Unit,
) {
    require((last != null) == of.all) { "${of.id}: its last card is both named (TvRowOf's all) and drawn (last), or neither" }
    val host = LocalTvHost.current
    val area = LocalTvArea.current
    TvCluster(of.id, TvAxis.X, remembers = of.remembers, pane = pane, left = left, right = right, names = of.names) {
        if (of.items.isEmpty()) return@TvCluster
        val names by rememberUpdatedState(of.names)
        val at by remember(host, area) {
            derivedStateOf { host.ringOn(area.key)?.let { ring -> names.indexOfFirst { it.id == ring } } ?: -1 }
        }
        TvFollow(state, { at }) { to, item, space ->
            val from = start.toPx()
            val room = item.size * .5f + from
            val wide = if (open != null && open.id != null && names.getOrNull(to)?.id == open.id) item.offset + item.size + open.by.toPx() + OPEN_ROOM.toPx() - space else 0f
            when {
                item.offset < from -> item.offset - from
                wide > 0 -> wide
                item.offset + item.size > space - room -> item.offset + item.size + room - space
                else -> 0f
            }
        }
        // (by its name: its place changes when others come or go)
        val opened by remember(open) { derivedStateOf { open?.id?.let { id -> names.indexOfFirst { it.id == id } } ?: -1 } }
        // (one control's own share of what the ring does: only those it comes to or leaves are composed again)
        @Composable
        fun Place(i: Int, content: @Composable () -> Unit) {
            if (open == null) return content()
            val on by remember(i) { derivedStateOf { at == i } }
            Box(Modifier.zIndex(if (on) 1f else 0f).graphicsLayer { translationX = if (opened in 0 until i) open.by.toPx() * open.shown else 0f }) { content() }
        }
        CompositionLocalProvider(LocalTvLed provides true) {
            LazyRow(modifier.fillMaxWidth(), state, PaddingValues(start = start, end = end), horizontalArrangement = Arrangement.spacedBy(gap), userScrollEnabled = false) {
                itemsIndexed(of.items, { i, _ -> of.names[i].id }, { _, _ -> of.id }) { i, thing ->
                    Place(i) { item(i, thing, of.names[i].id) }
                }
                if (last != null && of.names.size > of.items.size) item(of.names.last().id, "all") { Place(of.items.size) { last(of.names.last().id) } }
            }
        }
    }
}

/**
 * The list goes to its item [at] (-1: the ring isn't in it; then it only ends what it was doing). [left]: how far it
 * still has to go, from where that item is on it and how long it is; asked again each frame, so a list that changes on
 * the way, or a ring that has moved on, only changes where it's going. The first time it's there at once: a page that
 * comes back doesn't move. Under a held arrow it goes as fast as the ring does: easing out to each control in turn, it
 * would fall behind.
 */
@Composable
private fun TvFollow(state: LazyListState, at: () -> Int, left: Density.(at: Int, item: TvListed, space: Int) -> Float) {
    val calm by rememberUpdatedState(VeraCalm.current())
    val density by rememberUpdatedState(LocalDensity.current)
    val ring by rememberUpdatedState(at)
    val way by rememberUpdatedState(left)
    LaunchedEffect(state) {
        fun left(to: Int): Float {
            val info = state.layoutInfo
            val space = if (info.orientation == Orientation.Vertical) info.viewportSize.height else info.viewportSize.width
            val item = if (to < 0) null else info.visibleItemsInfo.where(to, info.beforeContentPadding, info.mainAxisItemSpacing)
            return item?.let { density.way(to, it, space) } ?: 0f
        }
        // (from far away it starts close by: what's between them isn't drawn on the way)
        fun far(to: Int) = state.layoutInfo.visibleItemsInfo.let { it.isNotEmpty() && (to < it.first().index - FAR || to > it.last().index + FAR) }
        snapshotFlow { state.layoutInfo.visibleItemsInfo.isNotEmpty() }.first { it }
        var placed = ring() < 0 || abs(left(ring())) < .5f
        // (at the end of the list there's no going further: no trying again until something has changed)
        var ended = -1
        var stuck = 0f
        while (true) {
            // (once the ring has left, the list stays as it is, whatever comes or goes in it)
            snapshotFlow { ring().let { it to left(it) } }.first { (goal, much) -> goal >= 0 && abs(much) >= .5f && !(goal == ended && much == stuck) }
            stuck = 0f
            val still = calm || !placed
            val goal = ring()
            if (goal < 0) continue
            var to = goal
            if (far(goal)) state.scrollToItem(if (goal > state.firstVisibleItemIndex) (goal - FAR).coerceAtLeast(0) else (goal + FAR).coerceAtMost(state.layoutInfo.totalItemsCount - 1))
            state.scroll {
                var since = 0L
                var before = 0L
                // (time to go: until the next one, if a held arrow goes on as it did)
                var time = 0f
                while (true) {
                    val now = if (still) 0L else withFrameNanos { it }
                    val next = ring()
                    if (next >= 0 && next != to) {
                        val took = (now - since) / 1e6f
                        time = if (since > 0 && took < HELD_MS) took else 0f
                        since = now
                        to = next
                    }
                    if (since == 0L) since = now
                    if (before == 0L) before = now - FRAME
                    val much = left(to)
                    if (abs(much) < .5f || far(to)) break
                    // (what's left of the way falls off as the design's 260 ms ease-out does, wherever it starts from)
                    val took = (now - before) / 1e6f
                    val part = if (still) 1f else if (time > 0f) (took / time).coerceAtMost(1f) else 1f - exp(-took / PACE_MS)
                    if (time > 0f) time = (time - took).coerceAtLeast(.1f)
                    before = now
                    if (abs(scrollBy(if (abs(much) < 1f) much else much * part)) < .01f) {
                        stuck = left(to)
                        break
                    }
                }
            }
            placed = true
            ended = to
        }
    }
}

/** An item of a list: how far its start is from the list's own edge, and how long it is. [rest]: the room before the first one. */
internal class TvListed(val offset: Float, val size: Int, val rest: Int)

/** Where item [at] is: as it was laid out, or, for one further on, as far as the ones that were say it should be */
private fun List<LazyListItemInfo>.where(at: Int, padding: Int, gap: Int): TvListed? {
    if (isEmpty()) return null
    firstOrNull { it.index == at }?.let { return TvListed((it.offset + padding).toFloat(), it.size, padding) }
    val each = sumOf { it.size } / size + gap
    val near = if (at < first().index) first() else last()
    return TvListed((near.offset + padding + (at - near.index) * each).toFloat(), near.size, padding)
}

/** 260 ms of the design's ease-out: a thousandth of the way is left at its end */
private const val PACE_MS = 260f / 6.9f

private const val FRAME = 16_666_667L

/** Controls that follow each other faster than this (ms) are a held arrow's, not presses */
private const val HELD_MS = 200f

/** Further than this many items away isn't scrolled through */
private const val FAR = 6

/** What stays free to the right of one that opened */
private val OPEN_ROOM = 50.dp
