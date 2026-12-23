package com.notdxbi.dxbi.tv.phone.ui.library

import androidx.compose.animation.core.tween
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraPoster
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPoster
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterWords
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.heading
import androidx.compose.foundation.selection.selectable
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.foundation.selection.toggleable
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.verticalScroll
import com.notdxbi.dxbi.tv.phone.ui.search.SearchReachScope
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.*
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.search.SearchPoster
import com.notdxbi.dxbi.tv.phone.ui.search.rememberSearchArt
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSwitch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTriBox
import com.notdxbi.dxbi.tv.phone.ui.shared.veraColumns
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/**
 * Library's search box, in the place and size Search's header gives it ([at]: 48 dp tall, rounded, the raised ground;
 * folded, a 48 dp circle with just the magnifier): the field with its words, a Close arrow in place of the
 * magnifier while searching, Clear when something is typed. A tap on the field opens the search ([onFocused]).
 * Folded, the field isn't there at all: the box's own tap (the magnifier's) opens it, as a field in a box shrunk to
 * an icon would take the tap and the focus first.
 */
@Composable
internal fun LibraryBox(
    at: Modifier,
    open: Boolean,
    folded: Boolean,
    query: String,
    onQuery: (String) -> Unit,
    focuser: FocusRequester,
    onFocused: () -> Unit,
    onClose: () -> Unit,
    onDone: () -> Unit,
) {
    Row(at, verticalAlignment = Alignment.CenterVertically) {
        if (open)
            IconButton(onClick = onClose, modifier = Modifier.veraPress(0.92f).size(48.dp)) {
                Icon(VeraUiIcons.ArrowBack, contentDescription = "Close search", tint = Dx.Text, modifier = Modifier.size(22.dp))
            }
        else
            Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                Icon(VeraUiIcons.Search, contentDescription = "Search your library", tint = VeraTokens.TextSecondary, modifier = Modifier.size(22.dp))
            }
        if (!folded) {
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                // (the placeholder is the field's name for TalkBack, read once: UX audit #2)
                if (query.isEmpty()) Text("Search your library", color = Dx.Faint, style = MaterialTheme.typography.bodyLarge, maxLines = 1, softWrap = false, modifier = Modifier.clearAndSetSemantics {})
                BasicTextField(
                    value = query,
                    onValueChange = onQuery,
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = Dx.Text),
                    cursorBrush = SolidColor(Dx.Accent),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { onDone() }),
                    modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Search your library" }.focusRequester(focuser).onFocusChanged { if (it.isFocused) onFocused() },
                )
            }
            if (query.isNotEmpty())
                IconButton(onClick = { onQuery("") }, modifier = Modifier.veraPress(0.92f).size(48.dp)) { Icon(VeraUiIcons.Close, contentDescription = "Clear", tint = Dx.Text, modifier = Modifier.size(22.dp)) }
        }
    }
}
/** A full-width line that takes you somewhere (Search everywhere, Back to your library, Show all types) */
@Composable
internal fun LibraryRow(label: String, icon: androidx.compose.ui.graphics.vector.ImageVector, inGrid: Boolean = false, onClick: () -> Unit) {
    // (inside the wall the grid's own margins apply)
    Column(Modifier.fillMaxWidth().padding(horizontal = if (inGrid) 0.dp else VeraSpace.gutter)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 52.dp).veraPress(0.982f).clickable(onClick = onClick),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, color = Dx.Text, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Icon(icon, contentDescription = null, tint = Dx.Text, modifier = Modifier.size(20.dp))
        }
        HorizontalDivider(color = VeraTokens.Divider)
    }
}

/** An empty or error state: Lumi companion, display headline, concise line, one way out */
@Composable
internal fun LibraryEmpty(title: String, line: String, action: String, modifier: Modifier = Modifier, top: androidx.compose.ui.unit.Dp = 90.dp, onAction: () -> Unit) {
    // (a phone on its side has no room for the gap above: it squashed the button)
    val short = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp < 480
    val isError = title.contains("didn’t") || title.contains("didn't") || title.contains("couldn't", ignoreCase = true)
    Column(modifier.padding(top = if (short) (top - VeraSpace.section).coerceAtLeast(VeraSpace.md) else (top - VeraSpace.lg).coerceAtLeast(VeraSpace.lg), bottom = if (short) 0.dp else VeraSpace.xl)) {
        if (!short) {
            com.notdxbi.dxbi.tv.phone.ui.shared.LumiCompanion(
                mood = if (isError) com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood.Error else com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood.Empty,
                size = 88.dp,
            )
            Spacer(Modifier.height(VeraSpace.xl))
        } else {
            Box(Modifier.width(38.dp).height(2.dp).background(Dx.Accent))
            Spacer(Modifier.height(VeraSpace.lg))
        }
        Text(
            title,
            color = com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens.Ivory,
            style = MaterialTheme.typography.displaySmall,
            // (TalkBack: the empty state's line is a heading, "Make it yours.": public-gate audit #8)
            modifier = Modifier.semantics { heading() },
        )
        Text(line, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = VeraSpace.sm, bottom = VeraSpace.xl).widthIn(max = 290.dp))
        Box(
            Modifier.veraPress(0.96f).heightIn(min = 44.dp).clip(VeraRadius.Pill).background(VeraTokens.LightSurface).clickable(onClick = onAction).padding(horizontal = VeraSpace.xxl, vertical = VeraSpace.md),
            contentAlignment = Alignment.Center,
        ) { Text(action, color = VeraTokens.OnLight, style = MaterialTheme.typography.labelLarge) }
    }
}

/** First load: fixed placeholders, no shimmer */
@Composable
internal fun LibraryPlaceholders(bottom: androidx.compose.ui.unit.Dp) {
    LazyVerticalGrid(
        columns = GridCells.Fixed(veraColumns()),
        contentPadding = PaddingValues(start = VeraSpace.gutter, end = VeraSpace.gutter, top = VeraSpace.hair, bottom = bottom),
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.posterGap),
        verticalArrangement = Arrangement.spacedBy(VeraSpace.gridRowGap),
        userScrollEnabled = false,
    ) {
        items(9, contentType = { "placeholder" }) { Box(Modifier.aspectRatio(2f / 3f).clip(RoundedCornerShape(VeraRadius.Poster)).background(VeraTokens.PlaceholderTile)) }
    }
}

/** A poster on the wall: the art, and only the marks Library sorts and filters by */
@Composable
internal fun LibraryPoster(
    t: Title,
    o: JSONObject,
    downloaded: Boolean,
    lifted: Boolean,
    modifier: Modifier = Modifier,
    onOpen: (Title) -> Unit = {},
    onHold: () -> Unit = {},
    selecting: Boolean = false,
    selected: Boolean = false,
    onToggle: () -> Unit = {},
    onRange: () -> Unit = onToggle,
    tickShown: Float = if (selecting) 1f else 0f,
) {
    val art = rememberSearchArt(t)
    val watched = o.optBoolean("watched")
    val started = o.optBoolean("started")
    val progress = o.optDouble("progress", 0.0).toFloat().coerceIn(0f, 1f)
    // (the gesture lives as long as the title's id; a refresh hands it the title as it is now)
    // (the page grows out of the poster: VeraTitlePage.kt)
    val page = rememberVeraPoster(t.takeUnless { lifted })
    val open by rememberUpdatedState { if (page != null) page.open { onOpen(art.preview(t)) } else onOpen(art.preview(t)) }
    val hold by rememberUpdatedState(onHold)
    val toggle by rememberUpdatedState(onToggle)
    val range by rememberUpdatedState(onRange)
    val picking by rememberUpdatedState(selecting)
    // (ticked: the poster eases to 95% (Ui, ease-out; Exit on untick) inside a ring with 2 dp of ground before it; under
    // reduced motion the poster keeps its size and the ring just fades)
    val calm = VeraCalm.current()
    val ticked = selecting && selected
    val shrink by animateFloatAsState(
        if (ticked && !calm) LIBRARY_PICKED_SCALE else 1f,
        if (ticked) tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut) else tween(VeraMotion.Dur.Exit, easing = VeraMotion.Standard),
        label = "picked scale",
    )
    val ring by animateFloatAsState(
        if (ticked) 1f else 0f,
        when {
            calm -> tween(VeraMotion.Dur.Calm)
            ticked -> tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)
            else -> tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)
        },
        label = "picked ring",
    )
    Box(
        modifier.aspectRatio(2f / 3f).veraPoster(page).veraPress(0.96f, enabled = !lifted)
            .drawBehind {
                if (ring > 0f) {
                    val line = LIBRARY_RING.toPx()
                    val out = LIBRARY_RING_GAP.toPx() + line / 2f
                    val w = size.width * shrink
                    val h = size.height * shrink
                    drawRoundRect(
                        VeraTokens.Ivory.copy(alpha = LIBRARY_RING_ALPHA * ring),
                        topLeft = Offset((size.width - w) / 2f - out, (size.height - h) / 2f - out),
                        size = Size(w + out * 2f, h + out * 2f),
                        cornerRadius = CornerRadius(VeraRadius.Poster.toPx() * shrink + out),
                        style = Stroke(line),
                    )
                }
            }
            // (the lifted copy over the hold menu does nothing, so it offers nothing)
            .semantics(mergeDescendants = true) {
                contentDescription = t.name
                if (selecting) {
                    // (picking titles: a checkbox, "Dune, selected")
                    role = Role.Checkbox
                    stateDescription = if (selected) "selected" else "not selected"
                    onClick(if (selected) "Unselect" else "Select") { toggle(); true }
                    customActions = listOf(CustomAccessibilityAction("Select up to here") { range(); true })
                } else if (!lifted) {
                    role = Role.Button
                    onClick("Open") { open(); true }
                    onLongClick("More options") { hold(); true }
                }
            }
            .pointerInput(t.id) {
                detectTapGestures(
                    onTap = { if (picking) toggle() else open() },
                    onLongPress = { if (picking) range() else hold() },
                )
            },
    ) {
    Box(Modifier.fillMaxSize().graphicsLayer { scaleX = shrink; scaleY = shrink }.clip(RoundedCornerShape(VeraRadius.Poster))) {
        // (watched art is dimmed on the wall; lifted for the hold menu it shows at full brightness)
        // (the poster's own name is cleared: the card already says it, which read "Dune, Dune": public-gate audit #8)
        Box(Modifier.fillMaxSize().alpha(if (watched && !lifted) .5f else 1f).clearAndSetSemantics {}) { SearchPoster(t, art) }
        Box(Modifier.fillMaxSize().veraPosterWords(page).clip(RoundedCornerShape(VeraRadius.Poster))) {
        if (watched)
            Box(Modifier.align(Alignment.TopEnd).padding(VeraSpace.sm).size(21.dp).clip(CircleShape).background(Color.Black.copy(alpha = .72f)), contentAlignment = Alignment.Center) {
                Icon(VeraUiIcons.Check, contentDescription = "Watched", tint = Color.White, modifier = Modifier.size(13.dp))
            }
        if (downloaded)
            Box(Modifier.align(Alignment.BottomStart).padding(start = VeraSpace.sm, bottom = VeraSpace.sm).size(21.dp).clip(CircleShape).background(Color.Black.copy(alpha = .72f)), contentAlignment = Alignment.Center) {
                Icon(VeraUiIcons.ArrowDown, contentDescription = "Downloaded", tint = Color.White, modifier = Modifier.size(13.dp))
            }
        if (started)
            Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(3.dp).background(VeraTokens.FillStrong)) {
                if (progress > 0f) Box(Modifier.fillMaxHeight().fillMaxWidth(progress.coerceAtLeast(.04f)).background(Dx.Accent))
            }
        }
        if (tickShown > 0f) LibraryTickMark(selected, tickShown)
    }
    }
}

/** The filter button's sheet: Filter, Sort and Group, as tabs; changes apply at once, the wall behind follows */
internal val LibraryTabIndicatorShape = VeraRadius.Pill

@Composable
internal fun ColumnScope.LibrarySheet(
    c: LibraryChoice,
    tab: Int,
    onTab: (Int) -> Unit,
    counts: Map<String, Int>,
    reach: SearchReachScope,
    onChoose: (LibraryChoice) -> Unit,
    hasCategories: Boolean = false,
    onEditCategories: () -> Unit = {},
) {
    val calm = VeraCalm.current()
    // (each tab opens at its top)
    LaunchedEffect(tab) { reach.scroll.scrollTo(0) }
    // (the tabs drag the sheet, as its handle does)
    BoxWithConstraints(Modifier.fillMaxWidth().then(reach.drag)) {
        val third = maxWidth / 3
        val lineState = animateDpAsState(third * tab + third / 2 - 22.dp, if (calm) androidx.compose.animation.core.snap() else VeraMotion.dropletDpSpring, label = "tab line")
        Row(Modifier.fillMaxWidth()) {
            listOf(if (c.count > 0) "Filter · ${c.count}" else "Filter", "Sort", "Group").forEachIndexed { i, label ->
                // (TalkBack: three tabs, the one showing read as selected: UX audit #6)
                Box(Modifier.weight(1f).heightIn(min = 50.dp).veraPress(0.95f).selectable(tab == i, role = Role.Tab) { onTab(i) }, contentAlignment = Alignment.Center) {
                    Text(label, color = if (tab == i) Dx.Text else Dx.Muted, style = MaterialTheme.typography.labelLarge)
                }
            }
        }
        Box(Modifier.align(Alignment.BottomStart).offset { IntOffset(lineState.value.roundToPx(), 0) }.width(44.dp).height(3.dp).clip(LibraryTabIndicatorShape).background(Dx.Accent))
    }
    HorizontalDivider(color = VeraTokens.Divider)
    Column(Modifier.fillMaxWidth().weight(1f).verticalScroll(reach.scroll).padding(bottom = VeraSpace.xxl)) {
        if (tab == 0) {
            // (grouped, Films and Series join the filters; grouped by status, the statuses are the tabs instead)
            c.active.forEach { key ->
                val name = LIBRARY_TYPE_FILTERS[key] ?: LIBRARY_FILTERS[key] ?: key
                val v = c.filters[key] ?: 0
                val count = counts[key] ?: 0
                val dim = libraryFilterDim(v, count)
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 54.dp).veraPress(0.982f).clickable {
                        // (off, then only those, then hidden, then off)
                        onChoose(c.copy(filters = c.filters + (key to when (v) { 0 -> 1; 1 -> -1; else -> 0 })))
                    }.padding(horizontal = VeraSpace.xl)
                        // (TalkBack: "In progress, only"; what a tap does next is the line under the list)
                        .semantics(mergeDescendants = true) { selected = v == 1; stateDescription = libraryFilterState(v) }
                        // (none to match and unused: dimmed, still readable and still tappable)
                        .alpha(if (dim) .55f else 1f),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    VeraTriBox(v)
                    Spacer(Modifier.width(VeraSpace.xl))
                    Column(Modifier.weight(1f)) {
                        Text(name, color = Dx.Text, style = MaterialTheme.typography.bodyLarge)
                        // (Downloaded counts this list's titles saved on this phone, not every download)
                        if (key == "downloaded") Text("Saved on this phone, from your library", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                    // (the box's three states said in words too: Only, Hidden, or the count when off)
                    Text(
                        when (v) { 1 -> "Only · $count"; -1 -> "Hidden"; else -> "$count" },
                        color = if (v != 0) VeraTokens.TextSecondary else Dx.Faint,
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = if (v != 0) FontWeight.SemiBold else FontWeight.Normal,
                    )
                }
            }
            HorizontalDivider(color = VeraTokens.Hairline, modifier = Modifier.padding(horizontal = VeraSpace.xl, vertical = VeraSpace.xs))
            Row(
                Modifier.fillMaxWidth().heightIn(min = 52.dp)
                    .veraPress(0.95f).toggleable(c.showTitles, role = Role.Switch) { onChoose(c.copy(showTitles = it)) }
                    .padding(horizontal = VeraSpace.xl),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Show titles", color = Dx.Text, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                VeraSwitch(checked = c.showTitles, onCheckedChange = null)
            }
            Row(Modifier.fillMaxWidth().heightIn(min = 40.dp).padding(horizontal = VeraSpace.xl), verticalAlignment = Alignment.CenterVertically) {
                Text("Tap: only · again: hide · again: off", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                if (c.filtering)
                    Text("Reset", color = Dx.Text, style = MaterialTheme.typography.labelMedium,
                        modifier = Modifier.veraPress(0.95f).clip(RoundedCornerShape(VeraRadius.Poster)).clickable { onChoose(c.cleared()) }.padding(VeraSpace.sm))
            }
        } else if (tab == 2) {
            LibraryGroupRows(c, hasCategories, onChoose, onEditCategories)
        } else {
            LIBRARY_SORTS.forEach { (key, def) ->
                val (label, firstDown) = def
                val on = c.sort == key
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 54.dp).veraPress(0.982f).background(if (on) VeraTokens.Surface1 else Color.Transparent).clickable(
                        onClickLabel = if (on) "Turn around" else "Sort by ${label.lowercase()}",
                    ) {
                        // (the chosen one again turns it around; another starts its own way)
                        onChoose(if (on) c.copy(down = !c.down) else c.copy(sort = key, down = firstDown))
                    }.padding(horizontal = VeraSpace.xl)
                        // (TalkBack: the chosen sort as selected, with its way round: UX audit #6)
                        .semantics(mergeDescendants = true) { selected = on; if (on) stateDescription = sortSpoken(key, c.down) },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val turnState = animateFloatAsState(
                        if (on && !c.down) 180f else 0f,
                        if (calm) androidx.compose.animation.core.snap() else VeraMotion.dropletSpring,
                        label = "arrow",
                    )
                    Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) {
                        // (the way round is in the row's state description: UX audit #6)
                        if (on) Icon(VeraUiIcons.ArrowDown, contentDescription = null, tint = Dx.Accent, modifier = Modifier.size(VeraSize.sheetMark).graphicsLayer { rotationZ = turnState.value })
                    }
                    Spacer(Modifier.width(VeraSpace.xl))
                    Text(label, color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal, modifier = Modifier.weight(1f))
                    if (on) Text(sortWords(key, c.down), color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.clearAndSetSemantics {})
                }
            }
            Text("Tap the chosen one again to turn it around", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = VeraSpace.xl, vertical = VeraSpace.md))
        }
    }
}

/** The Group tab's choices: the groups become Library's tabs */
internal val LIBRARY_GROUP_ROWS = listOf(
    Triple("none", "Ungrouped", VeraUiIcons.Squares),
    Triple("categories", "Categories", VeraUiIcons.Tag),
    Triple("status", "Status", VeraUiIcons.ClockDash),
)

/** Group: Ungrouped, Categories, Status (as the Sort rows are), then Edit categories. Categories with none made yet
 *  opens Edit categories instead */
@Composable
private fun LibraryGroupRows(c: LibraryChoice, hasCategories: Boolean, onChoose: (LibraryChoice) -> Unit, onEditCategories: () -> Unit) {
    LIBRARY_GROUP_ROWS.forEach { (key, label, icon) ->
        val on = c.group == key
        Row(
            Modifier.fillMaxWidth().heightIn(min = 54.dp).veraPress(0.982f).background(if (on) VeraTokens.Surface1 else Color.Transparent)
                .selectable(on, role = Role.RadioButton) {
                    if (key == "categories" && !hasCategories) onEditCategories()
                    else if (!on) onChoose(c.copy(group = key))
                }
                .padding(horizontal = VeraSpace.xl),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = if (on) Dx.Accent else Dx.Muted, modifier = Modifier.size(VeraSize.sheetMark))
            }
            Spacer(Modifier.width(VeraSpace.xl))
            Text(label, color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal, modifier = Modifier.weight(1f))
        }
    }
    HorizontalDivider(color = VeraTokens.Hairline, modifier = Modifier.padding(horizontal = VeraSpace.xl, vertical = VeraSpace.xs))
    Row(
        Modifier.fillMaxWidth().heightIn(min = 54.dp).veraPress(0.982f).clickable(role = Role.Button) { onEditCategories() }.padding(horizontal = VeraSpace.xl),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("Edit categories", color = Dx.Text, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(VeraSize.iconSmall))
    }
    Text("Groups become the tabs. Films and Series move to Filter.", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = VeraSpace.xl, vertical = VeraSpace.md))
}
