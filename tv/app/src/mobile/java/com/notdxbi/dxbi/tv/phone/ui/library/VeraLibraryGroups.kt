package com.notdxbi.dxbi.tv.phone.ui.library

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.ScreenTitle
import com.notdxbi.dxbi.tv.phone.ui.settings.SettingSheet
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraScreenTitleStyle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTriBox
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.veraItem
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

// Library's groups: the viewer's categories,
// picking titles to add to them, and the Edit categories screen.

/** The name a category can have at most (vera/core: libraryCategories.clean keeps 40) */
internal const val LIBRARY_CATEGORY_NAME_MAX = 40

/**
 * This viewer's categories (synced as libraryCategories:<viewer> through the plugin, vera/phone/controls-bridge.js).
 * Read when Library or Edit categories shows; a save shows at once and takes the plugin's cleaned list back, or goes
 * back to what's saved if it fails. Another viewer's list is never shown (it's kept with whose it is).
 */
internal object VeraLibraryCategories {
    data class Kept(val viewer: String?, val list: List<LibraryCategory>)

    private val kept = MutableStateFlow(Kept(null, emptyList()))
    val state: StateFlow<Kept> = kept

    fun of(viewer: String?): List<LibraryCategory> = kept.value.takeIf { it.viewer == viewer }?.list.orEmpty()

    fun parse(a: JSONArray?): List<LibraryCategory> {
        if (a == null) return emptyList()
        return (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val id = o.optString("id").takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val ids = o.optJSONArray("ids")?.let { ids -> (0 until ids.length()).mapNotNull { ids.optString(it).takeIf { s -> s.isNotBlank() } } }.orEmpty()
            LibraryCategory(id, o.optString("name").ifBlank { "Untitled" }, ids)
        }
    }

    fun toJson(list: List<LibraryCategory>): JSONArray = JSONArray().apply {
        list.forEach { c -> put(JSONObject().put("id", c.id).put("name", c.name).put("ids", JSONArray(c.ids))) }
    }

    /** True once [viewer]'s saved list is the one kept; false when the plugin didn't answer for them (nothing changes) */
    suspend fun load(stremio: Stremio, viewer: String?): Boolean {
        if (viewer == null) return false
        val r = stremio.veraCallForViewer(viewer, "phone.veraLibraryCategories") as? JSONObject ?: return false
        if (r.optString("viewer").let { it.isNotEmpty() && it != viewer } || stremio.viewer.value?.id != viewer) return false
        kept.value = Kept(viewer, parse(r.optJSONArray("list")))
        return true
    }

    /** Shown at once; true once the plugin kept it. False: the list is read again, so what shows is what's saved */
    suspend fun save(stremio: Stremio, viewer: String?, list: List<LibraryCategory>): Boolean {
        if (viewer == null) return false
        kept.value = Kept(viewer, list)
        val r = try {
            stremio.veraCallForViewer(viewer, "phone.veraSaveLibraryCategories", toJson(list)) as? JSONObject
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            null
        }
        if (r?.optBoolean("ok") == true && r.optString("viewer").let { it.isEmpty() || it == viewer }) {
            if (stremio.viewer.value?.id == viewer) kept.value = Kept(viewer, parse(r.optJSONArray("list")))
            return true
        }
        runCatching { load(stremio, viewer) }.onFailure { if (it is CancellationException) throw it }
        return false
    }

    fun clear() {
        kept.value = Kept(null, emptyList())
    }

    /** A new category's id: unique, and within what the plugin keeps (/^[\w-]{1,40}$/) */
    fun newId(): String = "c" + java.lang.Long.toString(System.currentTimeMillis(), 36) + (100..999).random()
}

/** Why a name can't be used, or null when it can */
internal fun libraryCategoryNameProblem(name: String, cats: List<LibraryCategory>, renaming: String? = null): String? {
    val n = name.trim()
    return when {
        n.isEmpty() -> "Give it a name."
        n.length > LIBRARY_CATEGORY_NAME_MAX -> "Use $LIBRARY_CATEGORY_NAME_MAX characters or fewer."
        n.equals("Default", ignoreCase = true) -> "Default is the tab for titles in no category."
        cats.any { it.id != renaming && it.name.equals(n, ignoreCase = true) } -> "You already have “${n}”."
        else -> null
    }
}

/**
 * The titles picked to add to categories: on from the hold menu's Add to category with the held title ticked, off
 * on ✕, Back or the sheet's Done. Kept apart from the header and posters that show it.
 */
@Stable
internal class LibrarySelection {
    var on by mutableStateOf(false)
        private set
    /** The ticked titles' ids, in the order they were ticked */
    var ids by mutableStateOf<List<String>>(emptyList())
        private set
    val count get() = ids.size
    /** The titles ticked when picking ended, so their marks fade out as they were */
    var left by mutableStateOf<Set<String>>(emptySet())
        private set

    fun start(id: String) {
        on = true
        ids = listOf(id)
        left = emptySet()
    }

    /**
     * Range select: a long press on [held] while picking ticks every title from the anchor through it in [order] (the
     * tab's titles as they show), both ends included, in either direction. See [libraryRange].
     */
    fun rangeTo(held: String, order: List<String>) {
        if (!on) return
        ids = libraryRange(ids, held, order)
    }

    /** Whether [id]'s mark shows ticked: while picking, or fading out after it */
    fun shown(id: String) = if (on) id in ids else id in left

    fun toggle(id: String) {
        if (!on) return
        ids = if (id in ids) ids - id else ids + id
    }

    fun has(id: String) = on && id in ids

    fun leave() {
        left = ids.toSet()
        on = false
        ids = emptyList()
    }
}

/**
 * [ids] after a range select up to [held] in [order]. The anchor is the first title ticked when it's in [order], else the
 * most recently ticked one that is; with none in [order], only [held] is ticked. Titles already ticked stay ticked; the
 * new ones join in order from the anchor toward [held].
 */
internal fun libraryRange(ids: List<String>, held: String, order: List<String>): List<String> {
    val at = order.indexOf(held)
    val anchor = ids.firstOrNull()?.takeIf { it in order } ?: ids.lastOrNull { it in order }
    if (at < 0 || anchor == null) return if (held in ids) ids else ids + held
    val from = order.indexOf(anchor)
    val span = if (from <= at) order.subList(from, at + 1) else order.subList(at, from + 1).asReversed()
    val have = ids.toHashSet()
    return ids + span.filter { have.add(it) }
}

/** What TalkBack says for the count: "3 titles selected", "No titles selected" */
internal fun librarySelectedWords(n: Int) = com.notdxbi.dxbi.tv.phone.ui.shared.veraSelectedWords(n)

/**
 * Picking titles (header style): ✕, "N selected" in the title's place and style, and Confirm, an ivory pill (at 45%
 * and doing nothing with none ticked). Drawn where Library's title row is; [shown] 0..1 brings it in from 8 dp lower.
 */
@Composable
internal fun LibrarySelectHeader(count: Int, shown: Float, onCancel: () -> Unit, onConfirm: () -> Unit, modifier: Modifier = Modifier) {
    val view = LocalView.current
    val lift = if (VeraCalm.current()) 0f else with(LocalDensity.current) { VeraSpace.sm.toPx() }
    Row(
        modifier.fillMaxWidth().height(VeraSize.touch).graphicsLayer {
            alpha = shown
            translationY = lift * (1f - shown)
        }.padding(start = VeraSpace.xs, end = Gutter),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onCancel, modifier = Modifier.veraPress(0.92f).size(VeraSize.touch)) {
            Icon(VeraUiIcons.Close, contentDescription = "Cancel selection", tint = Dx.Text, modifier = Modifier.size(24.dp))
        }
        Text(
            if (count > 0) "$count selected" else "Select titles",
            style = VeraScreenTitleStyle(),
            color = Dx.Text,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).padding(start = VeraSpace.xs).semantics {
                liveRegion = LiveRegionMode.Polite
                contentDescription = librarySelectedWords(count)
            },
        )
        val enabled = count > 0
        Box(
            Modifier.height(VeraSize.touch)
                .clearAndSetSemantics {
                    role = Role.Button
                    contentDescription = if (enabled) "Add ${if (count == 1) "1 title" else "$count titles"} to a category" else "Add to a category"
                    if (enabled) onClick { onConfirm(); true } else disabled()
                }
                .then(if (enabled) Modifier.veraPress(0.95f).clickable { VeraHaptics.confirm(view); onConfirm() } else Modifier),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier.height(LIBRARY_CONFIRM_HEIGHT).widthIn(min = LIBRARY_CONFIRM_WIDTH)
                    .graphicsLayer { alpha = if (enabled) 1f else LIBRARY_DISABLED_ALPHA }
                    .clip(RoundedCornerShape(VeraRadius.Control)).background(VeraTokens.Ivory)
                    .padding(horizontal = VeraSpace.lg),
                contentAlignment = Alignment.Center,
            ) { Text("Confirm", color = VeraTokens.OnLight, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, maxLines = 1) }
        }
    }
}

/** Confirm's pill: 92 × 36 (mockup R2d), inside a 48 dp touch height */
internal val LIBRARY_CONFIRM_WIDTH = 92.dp

/** The selection row arrives this long after Library's title row starts to leave (mockup: 100 ms) */
internal const val LIBRARY_SELECT_DELAY = 100
/** The snackbar after Done waits for the sheet (Exit 150) and the leave motion (300) */
internal const val LIBRARY_SNACK_AFTER = 450L
internal val LIBRARY_CONFIRM_HEIGHT = 36.dp
/** A control that does nothing now: the same 45% as a disabled Settings button */
internal const val LIBRARY_DISABLED_ALPHA = .45f
/** A poster's tick circle (24 dp, ink check 16 dp), 8 dp in from its top-left corner */
internal val LIBRARY_TICK = 24.dp
internal val LIBRARY_TICK_CHECK = 16.dp
/**
 * A ticked poster's ring (owner, Round 2): 2 dp of page ground, then a 2 dp ivory ring at 90% on the poster's corners
 * grown by the gap, while the poster eases to 95% so the ring reads cleanly. The ring reaches at most 4 dp past the
 * poster's own edge, so two ticked neighbours 12 dp apart keep 4 dp between their rings, and the grid's 20 dp gutter
 * keeps the outer ones clear of the screen's edge.
 */
internal val LIBRARY_RING = 2.dp
internal val LIBRARY_RING_GAP = 2.dp
internal const val LIBRARY_RING_ALPHA = .9f
internal const val LIBRARY_PICKED_SCALE = .95f

/**
 * A poster's tick while picking: a hollow circle (2 dp white ring at 85% on the ground at 45%), or an ivory circle with
 * an ink check. [shown] 0..1 brings it in (R2c: it fades and grows from 60%); the ring round the poster is
 * [LibraryPoster]'s.
 */
@Composable
internal fun BoxScope.LibraryTickMark(selected: Boolean, shown: Float = 1f) {
    val calm = VeraCalm.current()
    val fill by animateColorAsState(
        if (selected) VeraTokens.Ivory else VeraTokens.ObsidianGround.copy(alpha = .45f),
        if (calm) snap() else VeraMotion.liquidColorSpec,
        label = "tick fill",
    )
    val check by animateFloatAsState(if (selected) 1f else 0f, if (calm) snap() else VeraMotion.dropletSpring, label = "tick check")
    Box(
        Modifier.align(Alignment.TopStart).padding(VeraSpace.sm).size(LIBRARY_TICK)
            .graphicsLayer { alpha = shown; val k = .6f + .4f * shown; scaleX = k; scaleY = k }
            .clip(CircleShape).background(fill)
            .then(if (!selected) Modifier.border(2.dp, Color.White.copy(alpha = .85f), CircleShape) else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        if (check > 0.01f)
            Icon(VeraUiIcons.Check, contentDescription = null, tint = VeraTokens.OnLight, modifier = Modifier.size(LIBRARY_TICK_CHECK).graphicsLayer { scaleX = check; scaleY = check })
    }
}

/** A category name asked for in today's text dialog (Addons' "Add an addon"): new, or renamed */
@Composable
internal fun LibraryNameDialog(
    title: String,
    confirmLabel: String,
    initial: String,
    cats: List<LibraryCategory>,
    renaming: String? = null,
    onDismiss: () -> Unit,
    onConfirm: (String) -> Unit,
) {
    var name by remember { mutableStateOf(initial) }
    var tried by remember { mutableStateOf(false) }
    val problem = libraryCategoryNameProblem(name, cats, renaming)
    fun go() {
        tried = true
        if (problem == null) onConfirm(name.trim())
    }
    VeraDialog(
        title = title,
        onDismiss = onDismiss,
        confirmLabel = confirmLabel,
        confirmEnabled = name.isNotBlank(),
        onConfirm = { go() },
    ) {
        Column {
            OutlinedTextField(
                name, { if (it.length <= LIBRARY_CATEGORY_NAME_MAX) name = it },
                singleLine = true,
                placeholder = { Text("Comfort, Date night…") },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { go() }),
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Category name" },
            )
            if (tried && problem != null)
                Text(problem, color = VeraTokens.DestructiveSoft, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.sm))
        }
    }
}

/**
 * "Add N titles to": a checkbox per category with how many titles it has, New category, then Done (full width on the
 * gutter). A category starts ticked when every picked title is in it; Done adds the picked titles to each ticked one,
 * takes them out of one unticked here, saves, and ends picking ([onDone] with whether it saved). [afterSave], from
 * outside Library (VeraCategoryPick), runs once the categories are saved (or didn't change) with the ticked ones:
 * false makes Done report it didn't save (the categories stay saved; [onDone]'s undo still names what they were).
 */
@Composable
internal fun LibraryAddToSheet(
    stremio: Stremio,
    viewer: String?,
    ids: List<String>,
    library: Set<String>,
    onDismiss: () -> Unit,
    afterSave: (suspend (ticked: Set<String>) -> Boolean)? = null,
    work: kotlinx.coroutines.CoroutineScope? = null,
    onDone: (saved: Boolean, undo: List<LibraryCategory>?, message: String?) -> Unit,
) {
    val all by VeraLibraryCategories.state.collectAsState()
    val cats = all.takeIf { it.viewer == viewer }?.list.orEmpty()
    val before = remember { libraryCheckedFor(cats, ids) }
    var ticked by remember { mutableStateOf(before) }
    var naming by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val view = LocalView.current
    SettingSheet(onDismiss) {
        Text(
            "Add ${if (ids.size == 1) "1 title" else "${ids.size} titles"} to",
            color = Dx.Text,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = Gutter).padding(top = VeraSpace.xs, bottom = VeraSpace.lg).semantics { heading() },
        )
        HorizontalDivider(color = VeraTokens.Divider)
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
            cats.forEach { c ->
                val on = c.id in ticked
                Row(
                    Modifier.fillMaxWidth().heightIn(min = LIBRARY_PICK_ROW).veraPress(0.982f)
                        .toggleable(on, role = Role.Checkbox) { ticked = if (it) ticked + c.id else ticked - c.id; view.tick() }
                        .padding(horizontal = Gutter),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    VeraTriBox(if (on) 1 else 0)
                    Spacer(Modifier.width(Gutter))
                    Text(c.name, color = Dx.Text, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    val n = libraryCategoryCount(c, library)
                    Text("$n", color = Dx.Faint, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = VeraSpace.md).semantics { contentDescription = if (n == 1) "1 title" else "$n titles" })
                }
            }
            Row(
                Modifier.fillMaxWidth().heightIn(min = LIBRARY_PICK_ROW).veraPress(0.982f).clickable(role = Role.Button) { naming = true }.padding(horizontal = Gutter),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) { Icon(VeraUiIcons.Add, contentDescription = null, tint = VeraTokens.TextSecondary, modifier = Modifier.size(VeraSize.iconSmall)) }
                Spacer(Modifier.width(Gutter))
                Text("New category", color = Dx.Text, style = MaterialTheme.typography.bodyLarge)
            }
        }
        Box(
            Modifier.padding(horizontal = Gutter).padding(top = VeraSpace.lg).fillMaxWidth().height(VeraSize.touch)
                .veraPress(0.97f, enabled = !saving).clip(RoundedCornerShape(VeraRadius.Control)).background(VeraTokens.Ivory)
                .clickable(enabled = !saving, role = Role.Button) {
                    saving = true
                    // ([work]: a scope that outlives the sheet, so Done finishes and reports even if the sheet is
                    // swiped away while it saves)
                    (work ?: scope).launch {
                        val now = VeraLibraryCategories.of(viewer)
                        val next = libraryApplyPick(now, ids, before, ticked)
                        val saved = (next == now || VeraLibraryCategories.save(stremio, viewer, next)) &&
                            (afterSave?.invoke(ticked) ?: true)
                        saving = false
                        if (saved) view.tick(CONFIRM)
                        onDone(saved, now.takeIf { next != now }, libraryAddedWords(ids.size, next.filter { it.id in ticked }.map { it.name }).takeIf { next != now })
                    }
                },
            contentAlignment = Alignment.Center,
        ) { Text("Done", color = VeraTokens.OnLight, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold) }
    }
    if (naming)
        LibraryNameDialog("New category", "Add", "", cats, onDismiss = { naming = false }) { name ->
            naming = false
            val c = LibraryCategory(VeraLibraryCategories.newId(), name, emptyList())
            ticked = ticked + c.id
            scope.launch { VeraLibraryCategories.save(stremio, viewer, VeraLibraryCategories.of(viewer) + c) }
        }
}

/** The snackbar after Done (R2e): "3 titles added to Comfort", "… to 2 categories", or taken out of every one */
internal fun libraryAddedWords(n: Int, names: List<String>): String {
    val what = if (n == 1) "1 title" else "$n titles"
    return when (names.size) {
        0 -> "$what taken out of every category"
        1 -> "$what added to ${names[0]}"
        else -> "$what added to ${names.size} categories"
    }
}

/** A row of the Add-to sheet (mockup: 51.2 dp) */
internal val LIBRARY_PICK_ROW = 51.dp
/** A row of Edit categories: Customise Home's */
internal val LIBRARY_EDIT_ROW = 60.dp

/**
 * Edit categories, built as Customise Home is (VeraCustomiseHome.kt): the same header without Reset, the help line, and
 * 60 dp rows with the drag handle, the name and its count, rename (pencil) and delete (bin); New category at the end.
 * Default isn't listed: it can't be renamed, moved or deleted. Deleting keeps the titles in the Library.
 */
@Composable
fun VeraLibraryCategoriesScreen(stremio: Stremio, onBack: () -> Unit) {
    val viewer by stremio.viewer.collectAsState()
    val viewerId = viewer?.id
    LaunchedEffect(viewerId) { runCatching { VeraLibraryCategories.load(stremio, viewerId) }.onFailure { if (it is CancellationException) throw it } }
    val all by VeraLibraryCategories.state.collectAsState()
    val cats = all.takeIf { it.viewer == viewerId }?.list.orEmpty().distinctBy { it.id }
    val library = remember(viewerId) { VeraLibraryMemory.all(viewerId)?.map { it.optString("id") }?.toSet() }
    val scope = rememberCoroutineScope()
    var failed by remember { mutableStateOf(false) }
    fun persist(next: List<LibraryCategory>) {
        val who = viewerId ?: return
        if (stremio.viewer.value?.id != who) return
        scope.launch { failed = !VeraLibraryCategories.save(stremio, who, next) }
    }

    var rows by remember(viewerId) { mutableStateOf(cats) }
    var dragging by remember(viewerId) { mutableStateOf<String?>(null) }
    var dragY by remember(viewerId) { mutableFloatStateOf(0f) }
    var edgeSpeed by remember(viewerId) { mutableFloatStateOf(0f) }
    LaunchedEffect(cats, dragging) { if (dragging == null) rows = cats }
    var naming by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf<LibraryCategory?>(null) }
    var deleting by remember { mutableStateOf<LibraryCategory?>(null) }

    val listState = rememberLazyListState()
    val view = LocalView.current
    val density = LocalDensity.current
    val edgePx = remember(density) { with(density) { 72.dp.toPx() } }
    val maxStepPx = remember(density) { with(density) { 14.dp.toPx() } }
    val currentCats by rememberUpdatedState(cats)

    fun move(from: Int, to: Int) {
        if (dragging != null || from !in rows.indices || to !in rows.indices || from == to) return
        val next = rows.toMutableList().apply { add(to, removeAt(from)) }
        rows = next
        persist(next)
    }

    fun trySwap(key: String) {
        val curIdx = rows.indexOfFirst { it.id == key }
        if (curIdx < 0) return
        val info = listState.layoutInfo
        val dragged = info.visibleItemsInfo.firstOrNull { it.key == key } ?: return
        if (dragged.index != curIdx) return
        val firstVis = info.visibleItemsInfo.firstOrNull() ?: return
        val lastVis = info.visibleItemsInfo.lastOrNull { it.key is String && rows.any { r -> r.id == it.key } } ?: return
        val center = (dragged.offset + dragY + dragged.size / 2f).coerceIn(firstVis.offset.toFloat(), (lastVis.offset + lastVis.size).toFloat())
        val target = info.visibleItemsInfo.firstOrNull { o -> o.key != key && rows.any { it.id == o.key } && center in o.offset.toFloat()..(o.offset + o.size).toFloat() } ?: return
        val toIdx = rows.indexOfFirst { it.id == target.key }
        if (toIdx < 0 || toIdx == curIdx) return
        val firstIdx = listState.firstVisibleItemIndex
        val firstOff = listState.firstVisibleItemScrollOffset
        rows = rows.toMutableList().apply { add(toIdx, removeAt(curIdx)) }
        dragY -= target.offset - dragged.offset
        if (curIdx == firstIdx || toIdx == firstIdx) listState.requestScrollToItem(firstIdx, firstOff)
        VeraHaptics.tick(view)
    }

    fun updateEdge(key: String) {
        val info = listState.layoutInfo
        val dragged = info.visibleItemsInfo.firstOrNull { it.key == key }
        if (dragged == null) { edgeSpeed = 0f; return }
        val top = dragged.offset + dragY - info.viewportStartOffset
        val bottom = info.viewportEndOffset - (dragged.offset + dragY + dragged.size)
        edgeSpeed = when {
            top < edgePx && listState.canScrollBackward -> -maxStepPx * ((edgePx - top) / edgePx).coerceIn(0.25f, 1.5f)
            bottom < edgePx && listState.canScrollForward -> maxStepPx * ((edgePx - bottom) / edgePx).coerceIn(0.25f, 1.5f)
            else -> 0f
        }
    }

    LaunchedEffect(dragging) {
        val key = dragging ?: return@LaunchedEffect
        while (dragging == key) {
            withFrameNanos { }
            val step = edgeSpeed
            if (step != 0f) {
                val used = listState.scrollBy(step)
                if (used != 0f) {
                    dragY += used
                    trySwap(key)
                    updateEdge(key)
                } else edgeSpeed = 0f
            }
        }
    }

    Column(Modifier.fillMaxSize().then(VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing)) {
        ScreenTitle("Edit categories", onBack)
        Text(
            "Drag to reorder. Tap the pencil to rename. Deleting a category keeps its titles in your Library.",
            color = Dx.Faint,
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(horizontal = Gutter),
        )
        if (failed)
            Text("Couldn't save your categories. Check your connection and try again.", color = VeraTokens.DestructiveSoft, style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(horizontal = Gutter).padding(top = VeraSpace.xs).semantics { liveRegion = LiveRegionMode.Polite })
        Spacer(Modifier.height(VeraSpace.sm))
        LazyColumn(state = listState, contentPadding = PaddingValues(bottom = VeraSpace.xxxl), modifier = Modifier.fillMaxSize()) {
            itemsIndexed(rows, key = { _, c -> c.id }) { i, c ->
                val isDragging = dragging == c.id
                val calm = VeraCalm.current()
                val rowBg by animateColorAsState(if (isDragging) Dx.Raised else Color.Transparent, if (calm) snap() else tween(VeraMotion.Dur.Exit), label = "categoryRowBg")
                val itemMotion = veraItem()
                val count = library?.let { libraryCategoryCount(c, it) } ?: c.ids.size
                Row(
                    Modifier
                        .then(if (isDragging) Modifier else itemMotion)
                        .fillMaxWidth()
                        .zIndex(if (isDragging) 1f else 0f)
                        .graphicsLayer {
                            translationY = if (isDragging) dragY else 0f
                            shadowElevation = if (isDragging) 12f else 0f
                        }
                        .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.hair)
                        .heightIn(min = LIBRARY_EDIT_ROW - VeraSpace.hair * 2)
                        .clip(RoundedCornerShape(VeraRadius.Control))
                        .background(rowBg)
                        .then(if (isDragging) Modifier.border(1.dp, Dx.Accent.copy(alpha = 0.55f), RoundedCornerShape(VeraRadius.Control)) else Modifier)
                        .semantics {
                            customActions = buildList {
                                if (i > 0) {
                                    add(CustomAccessibilityAction("Move up") { move(i, i - 1); true })
                                    add(CustomAccessibilityAction("Move to top") { move(i, 0); true })
                                }
                                if (i < rows.lastIndex) add(CustomAccessibilityAction("Move down") { move(i, i + 1); true })
                            }
                        }
                        .padding(horizontal = VeraSpace.xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        Modifier.size(44.dp).pointerInput(c.id, viewerId) {
                            detectDragGestures(
                                onDragStart = {
                                    if (dragging != null) return@detectDragGestures
                                    dragging = c.id
                                    dragY = 0f
                                    edgeSpeed = 0f
                                    VeraHaptics.hold(view)
                                },
                                onDragCancel = {
                                    if (dragging != c.id) return@detectDragGestures
                                    dragging = null
                                    dragY = 0f
                                    edgeSpeed = 0f
                                    rows = currentCats
                                },
                                onDragEnd = {
                                    if (dragging != c.id) return@detectDragGestures
                                    val next = rows
                                    dragging = null
                                    dragY = 0f
                                    edgeSpeed = 0f
                                    if (next.map { it.id } != currentCats.map { it.id }) persist(next)
                                },
                                onDrag = { change, amount ->
                                    if (dragging != c.id) return@detectDragGestures
                                    change.consume()
                                    dragY += amount.y
                                    trySwap(c.id)
                                    updateEdge(c.id)
                                },
                            )
                        },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(VeraUiIcons.DragHandle, contentDescription = "Drag to reorder", tint = if (isDragging) Dx.Accent else Dx.Muted, modifier = Modifier.size(22.dp))
                    }
                    Column(Modifier.weight(1f).padding(horizontal = VeraSpace.xs)) {
                        Text(c.name, color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(if (count == 1) "1 title" else "$count titles", color = Dx.Faint, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                    }
                    IconButton(modifier = Modifier.veraPress(0.92f, enabled = dragging == null), enabled = dragging == null, onClick = { renaming = c }) {
                        Icon(VeraUiIcons.Edit, contentDescription = "Rename ${c.name}", tint = Dx.Text, modifier = Modifier.size(21.dp))
                    }
                    IconButton(modifier = Modifier.veraPress(0.92f, enabled = dragging == null), enabled = dragging == null, onClick = { deleting = c }) {
                        Icon(VeraUiIcons.Trash, contentDescription = "Delete ${c.name}", tint = Dx.Text, modifier = Modifier.size(21.dp))
                    }
                }
            }
            item(key = "new") {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = VeraSpace.sm, vertical = VeraSpace.hair).heightIn(min = LIBRARY_EDIT_ROW - VeraSpace.hair * 2)
                        .clip(RoundedCornerShape(VeraRadius.Control)).veraPress(0.982f, enabled = dragging == null)
                        .clickable(enabled = dragging == null, role = Role.Button) { naming = true }.padding(horizontal = VeraSpace.xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) { Icon(VeraUiIcons.Add, contentDescription = null, tint = Dx.Text, modifier = Modifier.size(21.dp)) }
                    Text("New category", color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Medium, modifier = Modifier.padding(horizontal = VeraSpace.xs))
                }
            }
        }
    }

    if (naming)
        LibraryNameDialog("New category", "Add", "", cats, onDismiss = { naming = false }) { name ->
            naming = false
            persist(cats + LibraryCategory(VeraLibraryCategories.newId(), name, emptyList()))
        }
    renaming?.let { c ->
        LibraryNameDialog("Rename category", "Rename", c.name, cats, renaming = c.id, onDismiss = { renaming = null }) { name ->
            renaming = null
            persist(cats.map { if (it.id == c.id) it.copy(name = name) else it })
        }
    }
    deleting?.let { c ->
        val n = library?.let { libraryCategoryCount(c, it) } ?: c.ids.size
        VeraDialog(
            title = "Delete “${c.name}”?",
            onDismiss = { deleting = null },
            confirmLabel = "Delete",
            confirmColor = VeraTokens.DestructiveSoft,
            onConfirm = {
                deleting = null
                persist(cats.filter { it.id != c.id })
            },
        ) {
            Text(
                when (n) {
                    0 -> "It has no titles."
                    1 -> "Its title stays in your Library."
                    else -> "Its $n titles stay in your Library."
                },
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}
