package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.foundation.selection.toggleable
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.strings
import org.json.JSONArray
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSwitch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTriBox
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/** Each order's two ways, as the Sort tab says them: (first way, turned around) */
private val searchSortWays =
    mapOf(
        "popular" to ("Most popular first" to "Least popular first"),
        "votes" to ("Most watched first" to "Least watched first"),
        "newest" to ("Newest first" to "Oldest first"),
        "rated" to ("Highest first" to "Lowest first"),
        "az" to ("A to Z" to "Z to A"),
    )

/** Every decade from one end to the other, as the plugin takes them (both ends at the slider's ends: any) */
private fun searchDecadeList(lo: Int, hi: Int): JSONArray =
    if (lo == 0 && hi == searchDecades.lastIndex) JSONArray() else JSONArray(searchDecades.subList(lo, hi + 1))

private val ChoicePillShape = VeraRadius.Pill
private val SheetTabIndicatorShape = VeraRadius.Pill

/** A choice in the sheet: white when on, as Library's pills */
@Composable
internal fun SearchChoice(label: String, on: Boolean, onClick: () -> Unit) {
    val view = LocalView.current
    val calm = VeraCalm.current()
    val colorSpec = if (calm) snap<Color>() else VeraMotion.liquidColorSpec
    // (the ground and the words change together on the shared liquid spring, snap under reduced motion)
    val bgState = animateColorAsState(if (on) VeraTokens.ChipSelectedBg else VeraTokens.ChipBg, colorSpec, label = "choice")
    val ink by animateColorAsState(if (on) VeraTokens.OnLight else Dx.Text, colorSpec, label = "choice words")
    Box(
        Modifier.heightIn(min = 34.dp).veraPress(0.94f).clip(ChoicePillShape).drawBehind { drawRect(bgState.value) }.clickable {
            VeraHaptics.tick(view)
            onClick()
        }
            // (TalkBack: "Japanese, selected")
            .semantics { selected = on }
            .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = ink, style = MaterialTheme.typography.labelMedium, fontWeight = if (on) FontWeight.Bold else FontWeight.Medium)
    }
}

/** Library's three-state box: ticked (only these), a dash (none of these), empty (either) */
@Composable
private fun SearchTriBox(v: Int) = VeraTriBox(v)

/**
 * The filter button's sheet, as the mockup's: Filter and Sort tabs with a sliding line, no ✕ (the dim space or a
 * swipe down closes it). It sits in [SearchReachSheet]: one height on both tabs (half the window, growing to 70% as
 * its list scrolls up). Filter, most used first (main quest phase 2): Minimum rating, Decades (one slider, two
 * ends), Languages, Length (a drop-down, films only), the two switches, then Genres; the count and Reset at its foot
 * (Reset: back to what was opened). Sort: tap the chosen order again to turn it around; no foot. Genres opens
 * inside the sheet at the same height, its one Reset at the foot. Every change applies at once (the grid behind
 * follows). Only the viewer's own choices are here: a mood's or list's own filters stay apart (swiping its title
 * away leaves it).
 */
@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
internal fun SearchSheet(
    f: JSONObject,
    config: JSONObject?,
    tmdb: Boolean,
    tab: String,
    genresOpen: Boolean,
    total: Int?,
    loading: Boolean,
    shown: Int,
    more: Boolean,
    failed: Boolean,
    // what Reset goes back to: (type, order)
    base: Pair<String, String>,
    onTab: (String) -> Unit,
    onGenres: (Boolean) -> Unit,
    onChange: (JSONObject) -> Unit,
    onReset: () -> Unit,
    reach: SearchReachScope,
) {
    val view = LocalView.current
    val calm = VeraCalm.current()
    // a Home row's addon list: its own genres (the addon's names), one at a time, and the list stays; none when
    // the addon's list takes none
    val row = f.optJSONObject("base")?.optString("catalog")?.ifEmpty { null }
    val genreList = if (row == null) config?.optJSONArray("genres").objects()
        else searchRowList(config, row)?.takeIf { it.optBoolean("acceptsGenre") }?.optJSONArray("genres").strings()
            .map { JSONObject().put("id", it).put("name", it) }
    // (one genre at a time: without TMDB, or an addon's own genres)
    val single = !tmdb || row != null
    val chosen = f.optJSONObject("genres") ?: JSONObject()
    // (an addon's own list can't be turned around, nor the installed catalogs without TMDB)
    val reversible = tmdb && f.isNull("catalog")
    val sorts = searchSorts.entries.filter { tmdb || it.key in listOf("popular", "newest") }
    val changed = searchChoiceCount(f) > 0 || f.optBoolean("reverse") ||
        f.optString("type") != base.first || f.optString("sort", "popular") != base.second
    fun set(key: String, value: Any) = onChange(f.copySearch().put(key, value))
    fun multi(key: String, value: String) {
        val values = f.optJSONArray(key).strings().toMutableList()
        if (!values.remove(value)) values.add(value)
        onChange(f.copySearch().put(key, JSONArray(values)))
    }
    // (each page starts at its top)
    LaunchedEffect(tab, genresOpen) { reach.scroll.scrollTo(0) }

    // (the sheet's parts are shared with typed results' sheet, SearchTypedSheet, so the two look the same)
    @Composable
    fun group(label: String, value: String? = null, first: Boolean = false, content: @Composable () -> Unit) = SearchSheetGroup(label, value, first, content)
    @Composable
    fun switchRow(label: String, line: String, on: Boolean, onSet: (Boolean) -> Unit) = SearchSheetSwitch(label, line, on, onSet)
    @Composable
    fun foot() = SearchSheetFoot(
        listOfNotNull(searchCountText(total, loading, shown, more, failed) ?: if (failed) null else "Counting…", "changes apply live").joinToString(" · "),
        changed, onReset,
    )

    // One page of the sheet: Genres, or the tabs with Filter or Sort
    @Composable
    fun page(genres: Boolean, tab: String, modifier: Modifier) {
        Column(modifier) {
            if (genres) {
                // The genre list, in the sheet at Filter's height: TMDB's three states (only, not, either); without
                // TMDB one genre at a time
                SearchGenresHeader(reach.drag) { onGenres(false) }
                Column(Modifier.weight(1f).verticalScroll(reach.scroll).padding(horizontal = VeraSpace.xl).padding(bottom = VeraSpace.sm)) {
                    Text(
                        if (!single) "Tap: only · again: hide · again: off" else "Tap one to show only that genre",
                        color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.md, bottom = VeraSpace.hair),
                    )
                    genreList.forEach { g ->
                        val id = g.optString("id")
                        val v = chosen.optInt(id)
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 52.dp).veraPress(0.982f).clickable {
                                VeraHaptics.tick(view)
                                val gs = JSONObject(chosen.toString())
                                if (single) {
                                    gs.keys().asSequence().toList().forEach { gs.remove(it) }
                                    if (v == 0) gs.put(id, 1)
                                } else when (v) {
                                    0 -> gs.put(id, 1)
                                    1 -> gs.put(id, -1)
                                    else -> gs.remove(id)
                                }
                                onChange(f.copySearch().put("genres", gs).also { if (row == null) it.remove("catalog") })
                            }
                                // (TalkBack: "Horror, hidden"; what a tap does next is the list's line above)
                                .semantics(mergeDescendants = true) {
                                    stateDescription = when (v) { 1 -> "only"; -1 -> "hidden"; else -> "either" }
                                },
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            // (the mockup's list: the name, Only/Hidden word status matching Library, and its box)
                            Text(
                                g.optString("name"), color = if (v == -1) Dx.Muted else Dx.Text, style = MaterialTheme.typography.bodyLarge,
                                fontWeight = if (v == 1) FontWeight.SemiBold else FontWeight.Normal,
                                textDecoration = if (v == -1) TextDecoration.LineThrough else null,
                                modifier = Modifier.weight(1f),
                            )
                            if (!single) {
                                when (v) {
                                    1 -> Text("Only", color = Dx.Accent, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(end = VeraSpace.md))
                                    -1 -> Text("Hidden", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(end = VeraSpace.md))
                                }
                                SearchTriBox(v)
                            } else if (v == 1) Icon(VeraUiIcons.Check, contentDescription = "Chosen", tint = Dx.Accent)
                        }
                        HorizontalDivider(color = VeraTokens.Hairline)
                    }
                }
                foot()
                return@Column
            }
            // the tabs: an accent line under the chosen one, sliding to the other
            SearchSheetTabs(tab, onTab, reach.drag)
            if (tab == "sort") {
                Column(Modifier.weight(1f).verticalScroll(reach.scroll).padding(horizontal = VeraSpace.xl)) {
                    // (Most watched saved while TMDB isn't answering: its row is hidden, so Popular, the order the
                    // installed catalogs give, is marked, as the header says: review 5)
                    val (shownSort, shownReverse) = veraShownSort(f.optString("sort", "popular"), f.optBoolean("reverse"), installed = !tmdb)
                    sorts.forEach { (key, label) ->
                        val on = shownSort == key
                        val up = on && shownReverse
                        // (turning, it overshoots a little and settles on VeraMotion's unified droplet spring)
                        val turnState = animateFloatAsState(
                            if (up) 180f else 0f,
                            if (calm) snap() else VeraMotion.dropletSpring,
                            label = "sort arrow",
                        )
                        val ways = searchSortWays[key] ?: ("" to "")
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 58.dp).veraPress(0.982f).clickable {
                                // (explicit manual sort/reverse clears Home's rankForYou so user's chosen order is respected)
                                val next = f.copySearch().apply { optJSONObject("base")?.optJSONObject("mood")?.remove("rankForYou") }
                                // (the chosen one again: turned around)
                                if (on) { if (reversible) onChange(next.put("reverse", !f.optBoolean("reverse"))) }
                                else onChange(next.put("sort", key).put("reverse", false))
                            },
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) {
                                if (on) Icon(VeraUiIcons.ArrowDown, contentDescription = null, tint = Dx.Accent, modifier = Modifier.size(VeraSize.sheetMark).graphicsLayer { rotationZ = turnState.value })
                            }
                            Spacer(Modifier.width(VeraSpace.xl))
                            Text(label, color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal, modifier = Modifier.weight(1f))
                            if (on) Text(if (up) ways.second else ways.first, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    if (reversible) Text("Tap the chosen one again to turn it around", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.md, bottom = VeraSpace.md))
                }
                return@Column
            }
            Column(
                Modifier.weight(1f).verticalScroll(reach.scroll).padding(horizontal = VeraSpace.xl).padding(bottom = VeraSpace.sm)
            ) {
                if (!tmdb || !f.isNull("catalog"))
                    Text(
                        if (!tmdb) "Add a TMDB key in Vera settings for more filters" else "An addon's own list: the other filters don't apply to it",
                        color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(vertical = VeraSpace.lg),
                    )
                if (tmdb && f.isNull("catalog")) {
                    group("Minimum rating", first = true) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                            listOf(0, 6, 7, 8).forEach { r -> SearchChoice(if (r == 0) "Any" else "$r+", f.optInt("rating") == r) { set("rating", r) } }
                        }
                    }
                    // Decades: one slider, two ends, ten years a step
                    val range = searchDecadeRange(f)
                    val lo = range?.let { searchDecades.indexOf(it.first).coerceAtLeast(0) } ?: 0
                    val hi = range?.let { searchDecades.indexOf(it.second).takeIf { i -> i >= 0 } } ?: searchDecades.lastIndex
                    SearchDecadeSlider(lo, hi) { na, nb -> onChange(f.copySearch().put("decades", searchDecadeList(na, nb))) }
                    val languages = f.optJSONArray("languages").strings()
                    group("Languages") {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm), verticalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                            listOf("en" to "English", "ja" to "Japanese", "ko" to "Korean", "other" to "Other").forEach { (k, l) ->
                                SearchChoice(l, k in languages) { multi("languages", k) }
                            }
                        }
                    }
                    // Length: a drop-down on its line (films only)
                    if (f.optString("type") == "movie") {
                        HorizontalDivider(color = VeraTokens.Hairline)
                        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("Length", color = Dx.Text, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                            var open by remember { mutableStateOf(false) }
                            val now = f.optString("length", "any")
                            Box {
                                Row(
                                    Modifier.widthIn(min = 150.dp).heightIn(min = 38.dp).clip(RoundedCornerShape(VeraRadius.Control))
                                        .background(VeraTokens.PlaceholderTile)
                                        .border(1.dp, VeraTokens.BorderSubtle, RoundedCornerShape(VeraRadius.Control))
                                        .veraPress(0.95f).clickable { open = true }.padding(start = VeraSpace.lg, end = VeraSpace.md, top = VeraSpace.sm, bottom = VeraSpace.sm),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(searchLengths.toMap()[now] ?: "Any", color = Dx.Text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.widthIn(min = 104.dp))
                                    Icon(VeraUiIcons.ChevronDown, contentDescription = "Length: ${searchLengths.toMap()[now] ?: "Any"}", tint = Dx.Muted, modifier = Modifier.padding(start = VeraSpace.sm).size(18.dp))
                                }
                                DropdownMenu(open, { open = false }, containerColor = Dx.Surface) {
                                    searchLengths.forEach { (k, l) ->
                                        DropdownMenuItem(
                                            text = { Text(l, color = Dx.Text, fontWeight = if (k == now) FontWeight.Bold else FontWeight.Normal) },
                                            onClick = { open = false; set("length", k) },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                switchRow("Hide what I've watched", "Just for this profile", f.optBoolean("hideWatched", true)) { set("hideWatched", it) }
                if (tmdb && f.isNull("catalog"))
                    switchRow("Include unreleased", "With its release date", f.optBoolean("unreleased")) { set("unreleased", it) }
                // Genres: the list in the sheet
                val names = chosen.keys().asSequence().toList().mapNotNull { id ->
                    // (or one kept from the other type, which this type's list hasn't: REV 61)
                    val name = genreList.find { it.optString("id") == id }?.optString("name")
                        ?: f.optJSONObject("genreNames")?.optString(id)?.ifEmpty { null } ?: return@mapNotNull null
                    if (chosen.optInt(id) == -1) "not $name" else name
                }
                val catalog = if (f.isNull("catalog") || row != null) null
                    else config?.optJSONArray("catalogs").objects().find { it.optString("key") == f.optString("catalog") }?.optString("name")
                // (a Home row's list without genres of its own: no Genres line)
                if (genreList.isNotEmpty() || row == null) {
                    HorizontalDivider(color = VeraTokens.Hairline)
                    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).veraPress(0.982f).clickable { onGenres(true) }, verticalAlignment = Alignment.CenterVertically) {
                        Text("Genres", color = Dx.Text, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        Text(
                            catalog ?: names.joinToString(", ").replaceFirstChar { it.uppercase() }.ifEmpty { "Any" },
                            color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 180.dp),
                        )
                        Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = Dx.Muted, modifier = Modifier.padding(start = VeraSpace.xs))
                    }
                }
            }
            foot()
        }
    }

    page(genresOpen, tab, Modifier.fillMaxSize())
}

/** The Sort list's height in the grid's sheet (handle, tabs, rows and the line under them): the least it rests at */
internal fun searchSortHeight(f: JSONObject, tmdb: Boolean): Dp {
    val reversible = tmdb && f.isNull("catalog")
    val n = searchSorts.keys.count { tmdb || it in listOf("popular", "newest") }
    return 51.dp + 58.dp * n + (if (reversible) 44.dp else 12.dp)
}

/** The Sort list's height in typed results' sheet */
internal fun searchTypedSortHeight(tmdb: Boolean): Dp = 51.dp + 58.dp * typedSortsFor(tmdb).size + 12.dp

/** Genres' header in a sheet: back to Filter, and the title; it drags the sheet as its handle does */
@Composable
private fun SearchGenresHeader(drag: Modifier, onBack: () -> Unit) {
    Row(Modifier.fillMaxWidth().then(drag).heightIn(min = 50.dp).padding(start = VeraSpace.xs, end = VeraSpace.sm), verticalAlignment = Alignment.CenterVertically) {
        IconButton(modifier = Modifier.veraPress(0.92f), onClick = onBack) { Icon(VeraUiIcons.ArrowBack, contentDescription = "Back to Filter", tint = Dx.Text) }
        Text("Genres", color = Dx.Text, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
    }
    HorizontalDivider(color = VeraTokens.Divider)
}

private fun Float.roundToIntSafe(): Int = kotlin.math.round(this).toInt()

/** One end of the decades slider: a white dot with a soft shadow; TalkBack says which end and its decade */
@Composable
private fun SearchSliderEnd(end: String = "", decade: String = "") {
    Box(
        Modifier.size(22.dp).shadow(3.dp, CircleShape).background(Color.White, CircleShape)
            .semantics { if (end.isNotEmpty()) { contentDescription = "$end, decades"; stateDescription = decade } }
    )
}

/**
 * A group in a sheet's Filter: a line above, its label (and its value at the right), then its choices. The [first]
 * group has no line: under the tabs' own line a second one read as a list opened part way scrolled (phase 2 review 04).
 */
@Composable
private fun SearchSheetGroup(label: String, value: String? = null, first: Boolean = false, content: @Composable () -> Unit) {
    if (!first) HorizontalDivider(color = VeraTokens.Hairline)
    Column(Modifier.fillMaxWidth().padding(top = VeraSpace.md, bottom = VeraSpace.lg)) {
        Row(Modifier.fillMaxWidth().padding(bottom = VeraSpace.md)) {
            Text(label, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
            if (value != null) Text(value, color = Dx.Text, style = MaterialTheme.typography.bodySmall)
        }
        content()
    }
}

/** A switch on its own line in a sheet's Filter, with a line under its label */
@Composable
private fun SearchSheetSwitch(label: String, line: String, on: Boolean, onSet: (Boolean) -> Unit) {
    HorizontalDivider(color = VeraTokens.Hairline)
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).veraPress(0.982f).toggleable(on, role = Role.Switch) { onSet(it) }, verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(label, color = Dx.Text, style = MaterialTheme.typography.bodyLarge)
            Text(line, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
        }
        SearchToggle(on)
    }
}

/** A sheet's foot: the count ("N titles · changes apply live") and Reset */
@Composable
private fun SearchSheetFoot(text: String, changed: Boolean, onReset: () -> Unit) {
    HorizontalDivider(color = VeraTokens.Hairline)
    // (the mockup's strip: 2 dp above, 12 below, Reset a plain bold word 34 dp tall)
    Row(Modifier.fillMaxWidth().padding(start = VeraSpace.xl, end = VeraSpace.md, top = VeraSpace.hair, bottom = VeraSpace.md), verticalAlignment = Alignment.CenterVertically) {
        Text(text, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
        Box(
            Modifier.heightIn(min = 34.dp).veraPress(0.95f, enabled = changed).clip(RoundedCornerShape(VeraRadius.Poster)).clickable(enabled = changed, onClickLabel = "Reset", onClick = onReset)
                .padding(horizontal = VeraSpace.sm),
            contentAlignment = Alignment.Center,
        ) {
            Text("Reset", color = if (changed) Dx.Text else Dx.Faint, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
        }
    }
}

/** A sheet's Filter and Sort tabs: an accent line under the chosen one, sliding to the other, and a line under them */
@Composable
private fun SearchSheetTabs(tab: String, onTab: (String) -> Unit, drag: Modifier = Modifier) {
    val calm = VeraCalm.current()
    BoxWithConstraints(Modifier.fillMaxWidth().then(drag)) {
        val half = maxWidth / 2
        val lineState = animateDpAsState(half * (if (tab == "sort") 1 else 0) + half / 2 - 22.dp, if (calm) snap() else VeraMotion.dropletDpSpring, label = "tab line")
        Row(Modifier.fillMaxWidth()) {
            listOf("filter" to "Filter", "sort" to "Sort").forEach { (key, label) ->
                Box(
                    Modifier.weight(1f).heightIn(min = 50.dp).veraPress(0.95f).clickable { onTab(key) }
                        .semantics { role = Role.Tab; selected = tab == key },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(label, color = if (tab == key) Dx.Text else Dx.Muted, style = MaterialTheme.typography.labelLarge)
                }
            }
        }
        Box(Modifier.align(Alignment.BottomStart).offset { IntOffset(lineState.value.roundToPx(), 0) }.width(44.dp).height(3.dp).clip(SheetTabIndicatorShape).background(Dx.Accent))
    }
    HorizontalDivider(color = VeraTokens.Divider)
}

/**
 * Decades: one slider, two ends, ten years a step, from Older to the 2020s ([lo] and [hi]: places in
 * searchDecades). Each step applies as it passes, only when an end moves to another decade.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SearchDecadeSlider(lo: Int, hi: Int, onChange: (Int, Int) -> Unit) {
    var ends by remember(lo, hi) { mutableStateOf(lo.toFloat()..hi.toFloat()) }
    val a = ends.start.roundToIntSafe()
    val b = ends.endInclusive.roundToIntSafe()
    SearchSheetGroup(
        "Decades",
        if (a == 0 && b == searchDecades.lastIndex) "Any"
        else if (a == b) searchDecadeName(searchDecades[a])
        else "${searchDecadeName(searchDecades[a])} – ${searchDecadeName(searchDecades[b])}",
    ) {
        RangeSlider(
            value = ends,
            onValueChange = { v ->
                ends = v
                val na = v.start.roundToIntSafe()
                val nb = v.endInclusive.roundToIntSafe()
                if (na != lo || nb != hi) onChange(na, nb)
            },
            valueRange = 0f..searchDecades.lastIndex.toFloat(),
            steps = searchDecades.size - 2,
            // (the mockup's: round white ends, a thin line, a short tick under each decade)
            // (TalkBack: each end says its decade, "From 1990s", "Through 2010s", not a step number)
            startThumb = { SearchSliderEnd("From", searchDecadeName(searchDecades[ends.start.roundToIntSafe()])) },
            endThumb = { SearchSliderEnd("Through", searchDecadeName(searchDecades[ends.endInclusive.roundToIntSafe()])) },
            track = { st ->
                val accent = Dx.Accent
                Canvas(Modifier.fillMaxWidth().height(22.dp)) {
                    val span = st.valueRange.endInclusive - st.valueRange.start
                    val x0 = size.width * ((st.activeRangeStart - st.valueRange.start) / span)
                    val x1 = size.width * ((st.activeRangeEnd - st.valueRange.start) / span)
                    val y = size.height / 2
                    val thick = 4.dp.toPx()
                    drawLine(VeraTokens.FillStrong, Offset(0f, y), Offset(size.width, y), thick, StrokeCap.Round)
                    drawLine(accent, Offset(x0, y), Offset(x1, y), thick, StrokeCap.Round)
                    val n = searchDecades.lastIndex
                    for (i in 0..n) {
                        val x = size.width * i / n
                        drawLine(VeraTokens.BorderStrong, Offset(x, y + 6.dp.toPx()), Offset(x, y + 11.dp.toPx()), 1.dp.toPx())
                    }
                }
            },
        )
        Row(Modifier.fillMaxWidth().padding(horizontal = VeraSpace.xs)) {
            Text("Older", color = Dx.Faint, style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.weight(1f))
            Text("1970s", color = Dx.Faint, style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.weight(1f))
            Text("2020s", color = Dx.Faint, style = MaterialTheme.typography.bodySmall)
        }
    }
}

/** The sheet's handle, as the mockup's: a 34 × 4 dp bar in a 24 dp strip */
@Composable
internal fun SearchSheetHandle() = VeraSheetHandle()

/**
 * The sheet's switch, the mockup's size: a 40 × 24 dp track, an 18 dp knob that slides 16 dp; the accent
 * when on. The row around it takes the tap (its words and the switch alike).
 */
@Composable
private fun SearchToggle(on: Boolean) = VeraSwitch(checked = on, onCheckedChange = null)

/**
 * Typed results' sheet, the grid's own (SearchSheet's parts, so the two look and behave the same): Filter and
 * Sort tabs, every change applied at once (the results behind follow), "N titles · changes apply live" and Reset
 * at its foot. Filter, most used first: Minimum rating, Decades (the same slider), Hide what I've watched, then
 * Genres (TMDB's genres of these results, three states, with counts and Only/Hidden labels; opens inside the sheet).
 * Sort: Best match, Highest rated (TMDB's rating, with a key), Newest, Oldest, A–Z.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SearchTypedSheet(
    f: TypedFilters,
    base: List<Title>,
    details: Map<String, JSONObject?>,
    marks: Map<String, JSONObject>,
    tmdb: Boolean,
    detailsState: String,
    tab: String,
    genresOpen: Boolean,
    onTab: (String) -> Unit,
    onGenres: (Boolean) -> Unit,
    onChange: (TypedFilters) -> Unit,
    reach: SearchReachScope,
) {
    val view = LocalView.current
    val calm = VeraCalm.current()
    val n = searchTyped(base, f, details, marks).size
    // (Reset: the viewer's choices off and the order back to Best match, as the grid's Reset takes its order back; the type tab stays)
    val changed = f.count > 0 || f.sort != "best"
    val footText = "${searchNumber(n)} ${if (n == 1) "title" else "titles"} · changes apply live"
    fun reset() = onChange(f.cleared())
    val byGenre = searchTyped(base, f, details, marks, ignore = "genres").flatMap { searchGenresOf(it, details) }.groupingBy { it }.eachCount()
    val genres = (byGenre.keys + f.genres.keys).distinct().sortedByDescending { byGenre[it] ?: 0 }
    // (each page starts at its top)
    LaunchedEffect(tab, genresOpen) { reach.scroll.scrollTo(0) }
    Column(Modifier.fillMaxSize()) {
        if (genresOpen) {
            // The genre list, in the sheet: TMDB's genres of these results, three states (only, not, either)
            SearchGenresHeader(reach.drag) { onGenres(false) }
            Column(Modifier.weight(1f).verticalScroll(reach.scroll).padding(horizontal = VeraSpace.xl).padding(bottom = VeraSpace.sm)) {
                when {
                    genres.isEmpty() && detailsState == "loading" ->
                        Row(Modifier.padding(vertical = VeraSpace.xl), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
                            CircularProgressIndicator(Modifier.size(16.dp), color = Dx.Muted, strokeWidth = 2.dp)
                            Text("Getting genres…", color = Dx.Muted, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal)
                        }
                    genres.isEmpty() ->
                        Text(
                            if (detailsState == "failed") "Couldn't get genres. Search again to retry." else "No genres for these titles",
                            color = Dx.Muted, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal, modifier = Modifier.padding(vertical = VeraSpace.xl),
                        )
                    else -> {
                        Text("Tap: only · again: hide · again: off", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.md, bottom = VeraSpace.hair))
                        genres.forEach { g ->
                            val v = f.genres[g] ?: 0
                            val nGenre = byGenre[g] ?: 0
                            Row(
                                Modifier.fillMaxWidth().heightIn(min = 52.dp).veraPress(0.982f).clickable {
                                    VeraHaptics.tick(view)
                                    onChange(f.copy(genres = when (v) { 0 -> f.genres + (g to 1); 1 -> f.genres + (g to -1); else -> f.genres - g }))
                                }
                                    // (TalkBack: "Horror, hidden"; what a tap does next is the list's line above)
                                    .semantics(mergeDescendants = true) { stateDescription = when (v) { 1 -> "only"; -1 -> "hidden"; else -> "either" } },
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    g, color = if (v == -1) Dx.Muted else Dx.Text, style = MaterialTheme.typography.bodyLarge,
                                    fontWeight = if (v == 1) FontWeight.SemiBold else FontWeight.Normal,
                                    textDecoration = if (v == -1) TextDecoration.LineThrough else null,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    when (v) {
                                        1 -> "Only · $nGenre"
                                        -1 -> "Hidden"
                                        else -> "$nGenre"
                                    },
                                    color = if (v == 1) Dx.Accent else if (v == -1) Dx.Muted else Dx.Faint,
                                    style = MaterialTheme.typography.bodySmall,
                                    fontWeight = if (v != 0) FontWeight.SemiBold else FontWeight.Normal,
                                    modifier = Modifier.padding(end = VeraSpace.md),
                                )
                                SearchTriBox(v)
                            }
                            HorizontalDivider(color = VeraTokens.Hairline)
                        }
                        if (detailsState == "loading" || detailsState == "partial")
                            Text(
                                if (detailsState == "loading") "Still checking some titles…" else "Some titles couldn't be checked",
                                color = Dx.Faint, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.sm),
                            )
                    }
                }
            }
            SearchSheetFoot(footText, changed, @androidx.compose.runtime.DontMemoize { reset() })
            return@Column
        }
        SearchSheetTabs(tab, onTab, reach.drag)
        if (tab == "sort") {
            // (the chosen order bold with an accent tick; Highest rated, the one with another way round, with the grid's
            // turning arrow and its way said at the end: tapped again, it turns around)
            Column(Modifier.weight(1f).verticalScroll(reach.scroll).padding(horizontal = VeraSpace.xl).padding(bottom = VeraSpace.md)) {
                typedSortsFor(tmdb).forEach { (key, label) ->
                    val on = f.sort == key
                    val turns = key == "rated"
                    val ways = searchSortWays[key] ?: ("" to "")
                    val turnState = animateFloatAsState(
                        if (on && turns && f.reverse) 180f else 0f,
                        if (calm) snap() else VeraMotion.dropletSpring,
                        label = "typed sort arrow",
                    )
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 58.dp).veraPress(0.982f)
                            .clickable(onClickLabel = if (on && turns) "Turn around" else null) {
                                if (on && turns) onChange(f.copy(reverse = !f.reverse)) else onChange(f.copy(sort = key, reverse = false))
                            }
                            .semantics { selected = on; if (on && turns) stateDescription = if (f.reverse) ways.second else ways.first },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) {
                            if (on && turns) Icon(VeraUiIcons.ArrowDown, contentDescription = null, tint = Dx.Accent, modifier = Modifier.size(VeraSize.sheetMark).graphicsLayer { rotationZ = turnState.value })
                            else if (on) Icon(VeraUiIcons.Check, contentDescription = null, tint = Dx.Accent, modifier = Modifier.size(VeraSize.sheetMark))
                        }
                        Spacer(Modifier.width(VeraSpace.xl))
                        Text(label, color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal, modifier = Modifier.weight(1f))
                        if (on && turns) Text(if (f.reverse) ways.second else ways.first, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.clearAndSetSemantics {})
                    }
                }
            }
            return@Column
        }
        Column(Modifier.weight(1f).verticalScroll(reach.scroll).padding(horizontal = VeraSpace.xl).padding(bottom = VeraSpace.sm)) {
            if (!tmdb)
                Text("Add a TMDB key in Vera settings for genre and rating filters", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(vertical = VeraSpace.lg))
            else
                SearchSheetGroup("Minimum rating", first = true) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                        listOf(0, 6, 7, 8).forEach { r -> SearchChoice(if (r == 0) "Any" else "$r+", f.rating == r) { onChange(f.copy(rating = r)) } }
                    }
                }
            val lo = f.decades.minOrNull()?.let { searchDecades.indexOf(it).coerceAtLeast(0) } ?: 0
            val hi = f.decades.maxOrNull()?.let { searchDecades.indexOf(it).takeIf { i -> i >= 0 } } ?: searchDecades.lastIndex
            SearchDecadeSlider(lo, hi) { na, nb -> onChange(f.copy(decades = typedDecades(na, nb))) }
            SearchSheetSwitch("Hide what I've watched", "Just for this profile", f.hideWatched) { onChange(f.copy(hideWatched = it)) }
            // Genres: the list in the sheet (TMDB's: none without a key)
            val names = f.genres.map { (g, v) -> if (v == -1) "not $g" else g }
            if (tmdb) {
                HorizontalDivider(color = VeraTokens.Hairline)
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).veraPress(0.982f).clickable { onGenres(true) }, verticalAlignment = Alignment.CenterVertically) {
                    Text("Genres", color = Dx.Text, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                    Text(
                        names.joinToString(", ").replaceFirstChar { it.uppercase() }.ifEmpty { "Any" },
                        color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.widthIn(max = 180.dp),
                    )
                    Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = Dx.Muted, modifier = Modifier.padding(start = VeraSpace.xs))
                }
            }
        }
        SearchSheetFoot(footText, changed, @androidx.compose.runtime.DontMemoize { reset() })
    }
}
