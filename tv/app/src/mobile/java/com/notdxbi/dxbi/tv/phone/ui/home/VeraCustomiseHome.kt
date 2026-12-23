package com.notdxbi.dxbi.tv.phone.ui.home

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalDensity
import kotlinx.coroutines.launch
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import com.notdxbi.dxbi.tv.phone.HomeLayout
import com.notdxbi.dxbi.tv.phone.Row as CatalogRow
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.veraName
import com.notdxbi.dxbi.tv.phone.veraRank
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.ScreenTitle
import com.notdxbi.dxbi.tv.phone.ui.search.veraOrderedMoods
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.veraItem
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/** Stable virtual HomeLayout keys for Vera's personalized Home rows (REV 84). */
internal const val VERA_HOME_FOR_YOU_MOVIE = "vera:forYou:movie"
internal const val VERA_HOME_FOR_YOU_SERIES = "vera:forYou:series"
internal const val VERA_HOME_NEW_FOR_YOU = "vera:newForYou"
internal fun veraMoodRowKey(id: String): String = "vera:mood:$id"

/** Unified Home row entry rendered after Continue Watching and Airing in HomeScreen.kt. */
internal sealed class VeraHomeEntry(val layoutKey: String, val itemKey: String) {
    class ForYouMovie(val items: List<Title>) : VeraHomeEntry(VERA_HOME_FOR_YOU_MOVIE, "foryou:movie")
    class ForYouSeries(val items: List<Title>) : VeraHomeEntry(VERA_HOME_FOR_YOU_SERIES, "foryou:series")
    class NewForYou(val name: String, val items: List<Title>) : VeraHomeEntry(VERA_HOME_NEW_FOR_YOU, "verafresh")
    class Mood(val row: Stremio.VeraMoodRow, val items: List<Title>) : VeraHomeEntry(veraMoodRowKey(row.id), "veramood:${row.id}")
    class Catalog(val row: CatalogRow) : VeraHomeEntry(row.key, "row:${row.key}:${row.index}")
}

/**
 * Arranges unified Home rows (personalized + addon catalogs) using [layout].
 * - Keys explicitly present in `layout.order` keep their exact interleaved position.
 * - Unpositioned `vera:*` keys (existing users who customized addon rows before REV 84, or newly pinned moods)
 *   sort above addon rows in canonical order so they never drop below 20 addon rows until moved.
 * - Addon catalog rows keep `veraRank` order when `layout.order` is empty, else `order.size + row.index`.
 * - Hidden keys in `layout.hidden` are omitted when [filterHidden] is true.
 */
internal fun <T> veraArrangeHome(
    items: List<T>,
    layout: HomeLayout,
    keyOf: (T) -> String,
    catalogRankOf: (T, Int) -> Int,
    canonicalVeraOrder: List<String>,
    filterHidden: Boolean = true,
): List<T> {
    val visible = if (filterHidden) items.filter { keyOf(it) !in layout.hidden } else items
    val place = layout.order.withIndex().associate { (i, k) -> k to i }
    val veraPos = canonicalVeraOrder.withIndex().associate { (i, k) -> k to i }
    return visible.withIndex().sortedWith(
        compareBy<IndexedValue<T>> { (idx, item) ->
            val k = keyOf(item)
            val explicit = place[k]
            when {
                explicit != null -> explicit
                k.startsWith("vera:") -> -1000 + (veraPos[k] ?: idx)
                layout.order.isEmpty() -> catalogRankOf(item, idx)
                else -> layout.order.size + idx
            }
        }.thenBy { it.index },
    ).map { it.value }
}

/**
 * Merges a newly ordered list of visible row keys into [existingOrder] while keeping any unshown keys
 * (such as still-loading `vera:mood:*` rows or temporarily unloaded/other-device catalogs) anchored
 * beside their original visible neighbor instead of dropping them.
 */
internal fun veraMergeHomeOrder(existingOrder: List<String>, visibleKeys: List<String>): List<String> {
    val visible = visibleKeys.distinct()
    val visibleSet = visible.toHashSet()
    val existing = existingOrder.distinct()
    val out = visible.toMutableList()
    var i = 0
    while (i < existing.size) {
        if (existing[i] in visibleSet) { i++; continue }
        val start = i
        while (i < existing.size && existing[i] !in visibleSet) i++
        val block = existing.subList(start, i)
        val prevVis = (start - 1 downTo 0).firstOrNull { existing[it] in visibleSet }?.let { existing[it] }
        val insertAt = if (prevVis != null) {
            out.indexOf(prevVis).let { if (it >= 0) it + 1 else out.size }
        } else {
            val nextVis = (i until existing.size).firstOrNull { existing[it] in visibleSet }?.let { existing[it] }
            if (nextVis != null) out.indexOf(nextVis).coerceAtLeast(0) else 0
        }
        out.addAll(insertAt, block)
    }
    return out
}

private data class CustomiseRowItem(
    val key: String,
    val name: String,
    val subtitle: String,
    val isVera: Boolean,
    val catalogIndex: Int = 0,
)

/**
 * Vera: Customise Home (REV 84).
 * Lets the viewer reorder and hide/show BOTH Vera's personalized rows (Films for you, Series for you,
 * New for you, pinned Mood rows) and addon catalog rows via effortless drag-to-reorder handles,
 * one-tap Move to top, and eye toggles (serialized optimistic saves with zero Home refetch storms).
 */
@Composable
fun VeraCustomiseHomeScreen(stremio: Stremio, onBack: () -> Unit) {
    val all by stremio.allRows.collectAsState()
    val saved by stremio.layout.collectAsState()
    val viewer by stremio.viewer.collectAsState()
    val viewerId = viewer?.id
    val kids = viewer?.kids == true
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var lockState by remember(viewerId) { mutableStateOf<Boolean?>(if (kids) true else null) }
    var gatePinWrong by remember(viewerId) { mutableStateOf<String?>(null) }
    LaunchedEffect(viewerId, kids) {
        when (stremio.veraLocked()) {
            false -> lockState = false
            true -> lockState = stremio.veraUnlock(null)?.optBoolean("ok") != true
            null -> {
                lockState = true
                com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(context, "Vera isn't ready yet. Try again in a moment.")
                onBack()
            }
        }
    }

    var layout by remember(viewerId) { mutableStateOf(saved) }
    LaunchedEffect(saved, viewerId) { layout = saved }

    // Flush any debounced save when leaving so Home's refreshExtras() never overwrites an in-flight edit
    DisposableEffect(Unit) {
        onDispose { stremio.veraFlushLayoutSave() }
    }

    var moodsState by remember(viewerId) { mutableStateOf<JSONObject?>(null) }
    var forYouEnabled by remember(viewerId) { mutableStateOf(true) }
    LaunchedEffect(viewerId) {
        val v = viewerId ?: return@LaunchedEffect
        moodsState = runCatching { stremio.veraCallForViewer(v, "phone.veraMoodsState") as? JSONObject }.getOrNull()
        val settings = runCatching { stremio.settings() }.getOrNull()
        val fy = settings?.firstOrNull { it.key == "forYou" }?.value
        if (fy is Boolean) forYouEnabled = fy
    }

    val pinnedMoods = remember(kids, moodsState) {
        val st = moodsState ?: return@remember emptyList()
        val byId = veraOrderedMoods(kids, st).associateBy { it.id }
        val arr = st.optJSONArray("pinnedHome") ?: return@remember emptyList()
        (0 until arr.length()).mapNotNull { i -> byId[arr.optString(i)] }
    }

    val baseRows = remember(all, kids, pinnedMoods, forYouEnabled, layout.names) {
        val veraRows = buildList {
            if (!kids) {
                val fyNote = if (forYouEnabled) "Vera" else "Vera · Off in Settings"
                add(CustomiseRowItem(VERA_HOME_FOR_YOU_MOVIE, "Films for you", "Films · $fyNote", isVera = true))
                add(CustomiseRowItem(VERA_HOME_FOR_YOU_SERIES, "Series for you", "Series · $fyNote", isVera = true))
                add(CustomiseRowItem(VERA_HOME_NEW_FOR_YOU, "New for you", "Films & Series · $fyNote", isVera = true))
            }
            pinnedMoods.forEach { m ->
                val kind = when (m.pinnedType ?: m.defaultType) {
                    "movie" -> "Films"
                    "series" -> "Series"
                    else -> "All"
                }
                add(CustomiseRowItem(veraMoodRowKey(m.id), m.name, "Mood · $kind · Vera", isVera = true))
            }
        }
        val catalogRows = all.distinctBy { it.key }.map { r ->
            val kind = when (r.type) { "movie" -> "Films"; "series" -> "Series"; else -> r.type.replaceFirstChar { it.uppercase() } }
            CustomiseRowItem(r.key, layout.names[r.key] ?: veraName(r.name), "$kind · ${r.addon}", isVera = false, catalogIndex = r.index)
        }
        (veraRows + catalogRows).distinctBy { it.key }
    }

    val canonicalVeraKeys = remember(baseRows) { baseRows.filter { it.isVera }.map { it.key } }
    val orderedRows = remember(baseRows, layout, canonicalVeraKeys) {
        veraArrangeHome(
            items = baseRows,
            layout = layout,
            keyOf = { it.key },
            catalogRankOf = { item, _ -> veraRank(item.name) * 1000 + item.catalogIndex },
            canonicalVeraOrder = canonicalVeraKeys,
            filterHidden = false,
        )
    }

    // Local mutable order while dragging so visual reordering is 60fps and saves once on drop
    var activeRows by remember(viewerId) { mutableStateOf(orderedRows) }
    var draggingKey by remember(viewerId) { mutableStateOf<String?>(null) }
    var dragStartViewer by remember(viewerId) { mutableStateOf<String?>(null) }
    var dragOffsetY by remember(viewerId) { mutableFloatStateOf(0f) }
    var edgeScrollSpeedPx by remember(viewerId) { mutableFloatStateOf(0f) }
    LaunchedEffect(orderedRows, draggingKey, viewerId) {
        if (draggingKey == null) activeRows = orderedRows
    }

    val listState = rememberLazyListState()
    val view = LocalView.current
    val density = LocalDensity.current
    val edgePx = remember(density) { with(density) { 72.dp.toPx() } }
    val maxStepPx = remember(density) { with(density) { 14.dp.toPx() } }

    fun persist(next: HomeLayout) {
        if (viewerId == null || stremio.viewer.value?.id != viewerId) return
        layout = next
        stremio.veraSaveLayoutQuiet(next)
    }

    val currentOrderedRows by rememberUpdatedState(orderedRows)

    fun moveAndSave(from: Int, to: Int) {
        if (draggingKey != null) return
        val rows = activeRows
        val curLayout = layout
        if (from !in rows.indices || to !in rows.indices || from == to) return
        val nextList = rows.toMutableList()
        nextList.add(to, nextList.removeAt(from))
        activeRows = nextList
        val merged = veraMergeHomeOrder(curLayout.order, nextList.map { it.key })
        persist(curLayout.copy(order = merged))
    }

    fun trySwapDragged(key: String) {
        val rows = activeRows
        val curIdx = rows.indexOfFirst { it.key == key }
        if (curIdx < 0) return
        val info = listState.layoutInfo
        val draggedInfo = info.visibleItemsInfo.firstOrNull { it.key == key } ?: return
        // Wait for Compose to commit the previous swap's layout before evaluating another swap
        if (draggedInfo.index != curIdx) return
        val firstVis = info.visibleItemsInfo.firstOrNull() ?: return
        val lastVis = info.visibleItemsInfo.lastOrNull() ?: return
        val draggedCenter = draggedInfo.offset + dragOffsetY + draggedInfo.size / 2f
        val clampedCenter = draggedCenter.coerceIn(firstVis.offset.toFloat(), (lastVis.offset + lastVis.size).toFloat())
        val target = info.visibleItemsInfo.firstOrNull { other ->
            other.key != key && clampedCenter in other.offset.toFloat()..(other.offset + other.size).toFloat()
        } ?: return
        val toIdx = rows.indexOfFirst { it.key == target.key }
        if (toIdx !in rows.indices || toIdx == curIdx) return
        val delta = target.offset - draggedInfo.offset
        val firstIdx = listState.firstVisibleItemIndex
        val firstOff = listState.firstVisibleItemScrollOffset
        val nextList = rows.toMutableList()
        nextList.add(toIdx, nextList.removeAt(curIdx))
        activeRows = nextList
        dragOffsetY -= delta
        // Pin firstVisibleItemIndex when swapping with the top visible row so LazyColumn doesn't follow the moved key
        if (curIdx == firstIdx || toIdx == firstIdx) {
            listState.requestScrollToItem(firstIdx, firstOff)
        }
        VeraHaptics.tick(view)
    }

    fun updateEdgeScroll(key: String) {
        val info = listState.layoutInfo
        val draggedInfo = info.visibleItemsInfo.firstOrNull { it.key == key }
        if (draggedInfo == null) {
            edgeScrollSpeedPx = 0f
            return
        }
        val topDist = (draggedInfo.offset + dragOffsetY) - info.viewportStartOffset
        val botDist = info.viewportEndOffset - (draggedInfo.offset + dragOffsetY + draggedInfo.size)
        edgeScrollSpeedPx = when {
            topDist < edgePx && listState.canScrollBackward ->
                -maxStepPx * ((edgePx - topDist) / edgePx).coerceIn(0.25f, 1.5f)
            botDist < edgePx && listState.canScrollForward ->
                maxStepPx * ((edgePx - botDist) / edgePx).coerceAtLeast(0.25f).coerceAtMost(1.5f)
            else -> 0f
        }
    }

    // Single frame-driven edge auto-scroll loop: keeps the dragged row anchored under the finger while scrolling
    LaunchedEffect(draggingKey) {
        val key = draggingKey ?: return@LaunchedEffect
        while (draggingKey == key) {
            withFrameNanos { }
            val step = edgeScrollSpeedPx
            if (step != 0f) {
                val consumed = listState.scrollBy(step)
                if (consumed != 0f) {
                    dragOffsetY += consumed
                    trySwapDragged(key)
                    updateEdgeScroll(key)
                } else {
                    edgeScrollSpeedPx = 0f
                }
            }
        }
    }

    Column(Modifier.fillMaxSize().then(VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing)) {
        ScreenTitle("Customise Home", onBack) {
            if (lockState == false) {
                TextButton(
                    modifier = Modifier.veraPress(0.95f, enabled = draggingKey == null),
                    enabled = draggingKey == null,
                    onClick = { persist(HomeLayout.NONE) },
                ) { Text("Reset", color = Dx.Muted) }
            }
        }
        if (lockState != false) {
            if (lockState == null) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    androidx.compose.material3.CircularProgressIndicator(color = Dx.Accent)
                }
            } else {
                com.notdxbi.dxbi.tv.phone.ui.settings.PinDialog(
                    "Settings need the parental PIN.",
                    error = gatePinWrong,
                    onCancel = { gatePinWrong = null; onBack() },
                ) { pin ->
                    gatePinWrong = null
                    scope.launch {
                        val r = stremio.veraUnlock(pin)
                        if (r?.optBoolean("ok") == true) lockState = false
                        else gatePinWrong = com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(r)
                            ?: "That isn't the parental PIN."
                    }
                }
            }
            return@Column
        }
        Text(
            "Drag rows to reorder, jump one to the top, or hide them. Continue Watching and Airing always come first.",
            color = Dx.Faint,
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(horizontal = Gutter),
        )
        Spacer(Modifier.height(VeraSpace.sm))
        LazyColumn(
            state = listState,
            contentPadding = PaddingValues(bottom = VeraSpace.xxxl),
            modifier = Modifier.fillMaxSize(),
        ) {
            itemsIndexed(activeRows, key = { _, r -> r.key }) { i, r ->
                val hidden = r.key in layout.hidden
                val isDragging = draggingKey == r.key
                val calm = VeraCalm.current()
                val rowBg by animateColorAsState(
                    if (isDragging) Dx.Raised else Color.Transparent,
                    if (calm) snap() else tween(VeraMotion.Dur.Exit),
                    label = "customiseRowBg",
                )
                // Jump to top, Reset and TalkBack's Move actions slide the rows to their new places. The dragged
                // row follows the finger by its own translationY (trySwapDragged takes each swap's jump off
                // dragOffsetY), so it gets no placement animation: one would fight that offset.
                val itemMotion = veraItem()
                Row(
                    Modifier
                        .then(if (isDragging) Modifier else itemMotion)
                        .fillMaxWidth()
                        .zIndex(if (isDragging) 1f else 0f)
                        .graphicsLayer {
                            translationY = if (isDragging) dragOffsetY else 0f
                            shadowElevation = if (isDragging) 12f else 0f
                        }
                        .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.hair)
                        .clip(RoundedCornerShape(VeraRadius.Control))
                        .background(rowBg)
                        .then(if (isDragging) Modifier.border(1.dp, Dx.Accent.copy(alpha = 0.55f), RoundedCornerShape(VeraRadius.Control)) else Modifier)
                        .semantics {
                            customActions = buildList {
                                if (i > 0) {
                                    add(CustomAccessibilityAction("Move up") { moveAndSave(i, i - 1); true })
                                    add(CustomAccessibilityAction("Move to top") { moveAndSave(i, 0); true })
                                }
                                if (i < activeRows.lastIndex) {
                                    add(CustomAccessibilityAction("Move down") { moveAndSave(i, i + 1); true })
                                }
                            }
                        }
                        .padding(start = VeraSpace.xs, end = VeraSpace.xs, top = VeraSpace.xs, bottom = VeraSpace.xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // Direct drag handle — touch and slide straight to any position without repeated tapping
                    Box(
                        Modifier
                            .size(44.dp)
                            .pointerInput(r.key, viewerId) {
                                detectDragGestures(
                                    onDragStart = {
                                        if (draggingKey != null) return@detectDragGestures
                                        draggingKey = r.key
                                        dragStartViewer = viewerId
                                        dragOffsetY = 0f
                                        edgeScrollSpeedPx = 0f
                                        VeraHaptics.hold(view)
                                    },
                                    onDragCancel = {
                                        if (draggingKey != r.key) return@detectDragGestures
                                        draggingKey = null
                                        dragStartViewer = null
                                        dragOffsetY = 0f
                                        edgeScrollSpeedPx = 0f
                                        activeRows = currentOrderedRows
                                    },
                                    onDragEnd = {
                                        if (draggingKey != r.key) return@detectDragGestures
                                        val startedFor = dragStartViewer
                                        val finalVisible = activeRows.map { it.key }
                                        val curLayout = layout
                                        val merged = veraMergeHomeOrder(curLayout.order, finalVisible)
                                        draggingKey = null
                                        dragStartViewer = null
                                        dragOffsetY = 0f
                                        edgeScrollSpeedPx = 0f
                                        if (startedFor != null && stremio.viewer.value?.id == startedFor) {
                                            persist(curLayout.copy(order = merged))
                                        }
                                    },
                                    onDrag = { change, dragAmount ->
                                        if (draggingKey != r.key) return@detectDragGestures
                                        change.consume()
                                        dragOffsetY += dragAmount.y
                                        trySwapDragged(r.key)
                                        updateEdgeScroll(r.key)
                                    },
                                )
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            VeraUiIcons.DragHandle,
                            contentDescription = "Drag to reorder",
                            tint = if (isDragging) Dx.Accent else Dx.Muted,
                            modifier = Modifier.size(22.dp),
                        )
                    }
                    Column(Modifier.weight(1f).padding(horizontal = VeraSpace.xs)) {
                        Text(
                            r.name,
                            color = if (hidden) Dx.Faint else Dx.Text,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = if (r.isVera) FontWeight.SemiBold else FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            r.subtitle,
                            color = Dx.Faint,
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (i > 0) {
                        IconButton(
                            modifier = Modifier.veraPress(0.92f, enabled = draggingKey == null),
                            enabled = draggingKey == null,
                            onClick = { moveAndSave(i, 0) },
                        ) {
                            Icon(VeraUiIcons.MoveToTop, contentDescription = "Move to top", tint = Dx.Muted, modifier = Modifier.size(20.dp))
                        }
                    }
                    IconButton(
                        modifier = Modifier.veraPress(0.92f, enabled = draggingKey == null),
                        enabled = draggingKey == null,
                        onClick = {
                            val curLayout = layout
                            val nextHidden = if (r.key in curLayout.hidden) curLayout.hidden - r.key else curLayout.hidden + r.key
                            persist(curLayout.copy(hidden = nextHidden))
                        },
                    ) {
                        Icon(
                            if (hidden) VeraUiIcons.EyeOff else VeraUiIcons.Eye,
                            contentDescription = if (hidden) "Show" else "Hide",
                            tint = if (hidden) Dx.Faint else Dx.Text,
                        )
                    }
                }
            }
        }
    }
}
