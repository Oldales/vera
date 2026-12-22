package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import android.net.Uri
import android.util.Log
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.activity.compose.BackHandler
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.Row as CatalogRow
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.Viewer
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.LocalBarSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.LocalVeraHoldLifted
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCardSwipe
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHold
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldAction
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldBox
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldMenu
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldScrolls
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSearchHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraCardSwipe
import com.notdxbi.dxbi.tv.phone.ui.shared.veraCardSwipe
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterWidth
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.veraSwipedCard
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

private class VeraIconPaths(val fill: List<Path>, val line: List<Path>, val solid: List<Path>)

private val veraIconCache = HashMap<VeraIconShape, VeraIconPaths>()

private fun veraIconPaths(shape: VeraIconShape): VeraIconPaths = synchronized(veraIconCache) {
    veraIconCache.getOrPut(shape) {
        fun parse(d: String) = PathParser().parsePathString(d).toPath()
        VeraIconPaths(
            shape.fill.map(::parse),
            shape.line.map(::parse),
            // Together cuts the smaller Lumi's eyes out of a single solid shape.
            shape.solid.map { parse(it).apply { fillType = PathFillType.EvenOdd } },
        )
    }
}

@Composable
private fun VeraIcon(name: String, colour: Color, size: Dp) {
    val compact = size <= 18.dp
    val shape = veraIconShape(name, compact) ?: return
    val paths = remember(shape) { veraIconPaths(shape) }
    val stroke = remember(shape, compact) {
        Stroke(width = if (compact) 2f else shape.stroke, cap = StrokeCap.Round, join = StrokeJoin.Round)
    }
    Canvas(Modifier.size(size)) {
        scale(this.size.minDimension / 24f, pivot = Offset.Zero) {
            paths.fill.forEach { drawPath(it, colour.copy(alpha = colour.alpha * .2f)) }
            paths.line.forEach { drawPath(it, colour, style = stroke) }
            paths.solid.forEach { drawPath(it, colour) }
        }
    }
}

@Composable
internal fun VeraMoodDisc(mood: VeraMood, iconSize: Dp) {
    Box(
        Modifier.size(VeraSize.leadSlot)
            .drawWithCache {
                val tint = Brush.radialGradient(
                    colors = listOf(lerp(mood.ground, mood.light, .1f), mood.ground),
                    center = Offset(size.width / 2f, 0f),
                    radius = size.height,
                )
                onDrawBehind { drawCircle(tint) }
            }
            .border(VeraSpace.nudge, mood.light.copy(alpha = .16f), CircleShape),
        contentAlignment = Alignment.Center,
    ) { VeraIcon(mood.icon, mood.light, iconSize) }
}

/** A film still in two colours of its own: its darks become [dark], its lights [light]. */
fun veraDuotone(dark: Color, light: Color): ColorFilter {
    fun row(d: Float, l: Float) = floatArrayOf((l - d) * .2126f, (l - d) * .7152f, (l - d) * .0722f, 0f, d * 255f)
    return ColorFilter.colorMatrix(ColorMatrix(row(dark.red, light.red) + row(dark.green, light.green) + row(dark.blue, light.blue) + floatArrayOf(0f, 0f, 0f, 1f, 0f)))
}

/** Grid header context: title, subtitle line, and optional colour dot. */
class VeraGridContext(val title: String, val line: String, val dot: Color?)

fun veraGridContext(f: JSONObject, seeAll: Boolean, kids: Boolean, sort: String, named: String? = null, reverse: Boolean = false): VeraGridContext {
    val spec = veraGridContextSpec(f, seeAll, kids, sort, named, reverse)
    return VeraGridContext(spec.title, spec.line, spec.dotArgb?.let(::Color))
}

/** Compose-backed Mood view model wrapping pure-JVM [VeraMoodSpec]. */
class VeraMood(
    val name: String,
    val icon: String,
    val light: Color,
    val ground: Color,
    val id: String = name.lowercase().replace(" ", "-"),
    val line: String = "",
    val custom: Boolean = false,
    val favorited: Boolean = false,
    val pinned: Boolean = false,
    val defaultType: String = "all",
    val supportsSeries: Boolean = true,
    val supportsMovies: Boolean = true,
    val pinnedType: String? = null,
    val pinnedSort: String = "popular",
    val rawCustom: JSONObject? = null,
    val recipeSig: String = "",
    val apply: (JSONObject) -> JSONObject,
)

private fun VeraMoodSpec.toCompose(): VeraMood = VeraMood(
    name = name,
    icon = icon,
    light = Color(lightArgb),
    ground = Color(groundArgb),
    id = id,
    line = line,
    custom = custom,
    favorited = favorited,
    pinned = pinned,
    defaultType = defaultType,
    supportsSeries = supportsSeries,
    supportsMovies = supportsMovies,
    pinnedType = pinnedType,
    pinnedSort = pinnedSort,
    rawCustom = rawCustom,
    recipeSig = recipeSig,
    apply = apply,
)

/** Compose-backed Spotlight card model wrapping pure-JVM [VeraSpotSpec]. */
class VeraSpot(
    val key: String,
    val kicker: String,
    val title: String,
    val line: String,
    val dark: Color,
    val light: Color,
    val dot: Color? = null,
)

private fun VeraSpotSpec.toCompose(): VeraSpot = VeraSpot(
    key = key,
    kicker = kicker,
    title = title,
    line = line,
    dark = Color(darkArgb),
    light = Color(lightArgb),
    dot = dotArgb?.let(::Color),
)

val VERA_SPOTS: List<VeraSpot> = VERA_SPOT_SPECS.map { it.toCompose() }

fun veraMoods(kids: Boolean): List<VeraMood> = veraMoodSpecs(kids).map { it.toCompose() }

fun veraCustomMood(
    obj: JSONObject,
    favorited: Boolean = false,
    pinned: Boolean = false,
    pinnedType: String? = null,
    pinnedSort: String = "popular",
): VeraMood = veraCustomMoodSpec(obj, favorited, pinned, pinnedType, pinnedSort).toCompose()

fun veraOrderedMoods(kids: Boolean, state: JSONObject?): List<VeraMood> =
    veraOrderedMoodSpecs(kids, state).map { it.toCompose() }

/** Compose-backed Studio or Network brand tile wrapping pure-JVM [VeraBrandSpec]. */
class VeraBrand(
    val id: Int,
    val name: String,
    val line: String,
    val isNetwork: Boolean,
    val logoPath: String,
    val tintWhite: Boolean,
    val ground: Color,
    val light: Color,
    val lightHex: String,
    val kidsSafe: Boolean,
) {
    val key: String get() = "${if (isNetwork) "n" else "c"}:$id:$name"
    val apply: (JSONObject) -> JSONObject
        get() = { home ->
            val base = JSONObject()
                .put(if (isNetwork) "network" else "company", id)
                .put("brand", JSONObject().put("kind", if (isNetwork) "network" else "studio").put("name", name).put("line", line).put("light", lightHex))
            veraPreset(home.put("presetFrom", home.optString("type")).put("type", if (isNetwork) "series" else "movie"), name, base)
        }
}

private fun VeraBrandSpec.toCompose(): VeraBrand = VeraBrand(
    id = id,
    name = name,
    line = line,
    isNetwork = isNetwork,
    logoPath = logoPath,
    tintWhite = tintWhite,
    ground = Color(groundArgb),
    light = Color(lightArgb),
    lightHex = lightHex,
    kidsSafe = kidsSafe,
)

fun veraBrands(type: String, kids: Boolean): List<VeraBrand> = veraBrandSpecs(type, kids).map { it.toCompose() }

/** Home row See all -> Search grid filter for a catalog Discover link or pinned Mood row. */
fun veraRowGrid(link: String, rows: List<CatalogRow>): JSONObject? =
    veraRowGridPure(
        link = link,
        rows = rows,
        decode = Uri::decode,
        takePendingMood = { VeraSearchFocus.pendingMood.also { VeraSearchFocus.pendingMood = null } },
    )

/** What Search Home shows before its "All moods" button, and the Recent searches it lists: all that are kept, as the beta's chips did */
private const val HOME_MOODS = 5
private const val HOME_RECENT = VeraRecent.KEEP

/**
 * Search Home (main quest phase 2, mockup frames 1a/1b): under the field and the type tabs, Recent (when there is
 * any), one Browse card, then Moods, Genres and Studios as rows. Three styles only: the card, the row, the tab.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun VeraSearchFirst(
    tmdb: Boolean,
    kids: Boolean,
    genres: List<JSONObject>,
    chosen: List<JSONObject>?,
    spots: List<Pair<VeraSpot, List<Title>?>>,
    onSpot: (VeraSpot, List<Title>) -> Unit,
    onPreset: ((JSONObject) -> JSONObject) -> Unit,
    onAllGenres: () -> Unit,
    recent: List<VeraRecent.Entry> = emptyList(),
    onRecent: (String) -> Unit = {},
    onClearRecent: () -> Unit = {},
    moodList: List<VeraMood>? = null,
    onNewMood: () -> Unit = {},
    onHoldMood: (VeraMood) -> Unit = {},
    moodActions: (VeraMood) -> List<VeraHoldAction> = { emptyList() },
    type: String = "movie",
    still: Boolean = false,
    onAllMoods: () -> Unit = {},
) {
    val calm = VeraCalm.current()
    val calmNow by rememberUpdatedState(calm)
    val view = LocalView.current
    val moods = moodList ?: remember(kids) { veraMoods(kids) }
    val brands = remember(tmdb, type, kids) { if (tmdb) veraBrands(type, kids) else emptyList() }
    val shown = remember(genres, kids, chosen) { chosen ?: veraDefaultFirstGenres(genres, kids) }

    // The Browse card turns only by hand (it used to turn every 8 s), and opens on the page last shown.
    var spotAt by remember { mutableIntStateOf(spots.indexOfFirst { it.first.key == VeraFirstSeen.spot }.coerceAtLeast(0)) }
    val swipe = rememberVeraCardSwipe()
    val spotCount by rememberUpdatedState(spots.size)
    val spotShown = if (spots.isEmpty()) 0
        else if (still) spots.indexOfFirst { it.first.key == VeraFirstSeen.spot }.coerceAtLeast(0)
        else spotAt.mod(spots.size)
    val spotKey = spots.getOrNull(spotShown)?.first?.key
    if (!still) SideEffect { if (spotKey != null) VeraFirstSeen.spot = spotKey }
    val turn: (Int, Float) -> Unit = { by, velocity ->
        if (spotCount > 1) {
            val to = (spotAt + by).mod(spotCount)
            swipe.go(spotAt.mod(spotCount), to, by, velocity, calmNow)
            spotAt = to
        }
    }
    val firstList = rememberLazyListState()

    VeraHoldScrolls(firstList, topPx = { VeraSearchHeader.bottom }) {
        LazyColumn(state = firstList, contentPadding = PaddingValues(bottom = VeraSpace.xxl + LocalBarSpace.current)) {
            if (recent.isNotEmpty()) item(key = "recent") {
                VeraHomeHead("Recent", "Clear", onClearRecent, first = true, chevron = false)
                recent.take(HOME_RECENT).forEachIndexed { i, r ->
                    VeraHomeRow(
                        lead = { Icon(VeraUiIcons.History, null, tint = Dx.Muted, modifier = Modifier.size(VeraSize.iconSmall)) },
                        min = VeraSize.recentRow,
                        rule = i > 0,
                        modifier = Modifier.veraPress(0.982f).clickable(onClickLabel = "Search") { onRecent(r.query) },
                    ) {
                        Text(r.query, color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            if (spots.isNotEmpty()) item(key = "browse") {
                VeraHomeHead("Browse", first = recent.isEmpty())
                val page = spots.getOrNull(spotShown)
                AnimatedContent(
                    targetState = spotShown,
                    transitionSpec = { VeraCardSwipe.change() },
                    modifier = Modifier.padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.xs)
                        .veraCardSwipe(swipe, enabled = spots.size > 1, calm = calm, onHeld = {}, onHoldEnd = {}, onStep = turn)
                        .semantics {
                            if (spots.size > 1) customActions = listOf(
                                CustomAccessibilityAction("Next list") { turn(1, 0f); true },
                                CustomAccessibilityAction("Previous list") { turn(-1, 0f); true },
                            )
                        },
                    label = "browse",
                ) { i ->
                    val (spot, items) = spots.getOrNull(i) ?: return@AnimatedContent
                    Box(Modifier.veraSwipedCard(swipe, i, this@AnimatedContent, calmNow)) {
                        VeraBrowseCard(spot, items) { onSpot(spot, items.orEmpty()) }
                    }
                }
                if (spots.size > 1 && page != null) VeraBrowseDots(spots.size, spotShown)
            }
            if (tmdb && moods.isNotEmpty()) item(key = "moods") {
                // ("All moods" opens the full list, the title switcher's, in a sheet: main quest phase 2 mockup 1a)
                VeraHomeHead("Moods", if (moods.size > HOME_MOODS) "All moods" else null, onAllMoods)
                VeraHomeRow(
                    lead = {
                        Box(Modifier.fillMaxSize().drawBehind {
                            val stroke = VeraSize.dashStroke.toPx()
                            drawCircle(
                                VeraTokens.BorderStrong, radius = (size.minDimension - stroke) / 2f,
                                style = Stroke(stroke, cap = StrokeCap.Round, pathEffect = PathEffect.dashPathEffect(floatArrayOf(VeraSize.dashOn.toPx(), VeraSize.dashOff.toPx()), 0f)),
                            )
                        }, contentAlignment = Alignment.Center) {
                            Icon(VeraUiIcons.Add, null, tint = VeraTokens.TextSecondary, modifier = Modifier.size(VeraSize.iconSmall))
                        }
                    },
                    modifier = Modifier.veraPress(0.982f).clickable(role = Role.Button, onClick = onNewMood),
                ) { VeraRowWords("Create a mood", "Say what you're in the mood for") }
                moods.take(HOME_MOODS).forEach { m -> VeraMoodRow(m, moodActions(m), { onPreset(m.apply) }, { onHoldMood(m) }) }
            }
            if (shown.isNotEmpty()) item(key = "genres") {
                VeraHomeHead("Genres", "All genres", onAllGenres)
                VeraHomePairs(shown) { g ->
                    val name = g.optString("name")
                    Row(
                        Modifier.fillMaxSize().veraPress(0.97f)
                            .clickable(role = Role.Button) { onPreset { home -> home.put("genres", JSONObject().put(g.optString("id"), 1)) } },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
                    ) {
                        VeraIcon(veraGenreIcon(name), VeraTokens.TextSecondary, VeraSize.icon)
                        Text(
                            if (name.equals("Science Fiction", true)) "Sci-Fi" else name,
                            color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium,
                            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false),
                        )
                        if (g.optBoolean("fresh")) {
                            // (the neutral micro badge, Phase 0: no red)
                            Text(
                                "NEW", color = VeraTokens.TextSecondary, style = MaterialTheme.typography.labelSmall,
                                modifier = Modifier.border(VeraSpace.nudge, VeraTokens.BorderStrong, RoundedCornerShape(VeraRadius.Micro))
                                    .padding(horizontal = VeraSpace.xs, vertical = VeraSpace.hair),
                            )
                        }
                    }
                }
            }
            if (tmdb && brands.isNotEmpty()) item(key = "brands") {
                // (every curated studio or network, as the beta's tiles were: about ten, nothing behind an "All")
                VeraHomeHead(when (type) { "movie" -> "Studios"; "series" -> "Networks"; else -> "Studios & networks" })
                VeraHomePairs(brands) { b ->
                    Box(
                        Modifier.fillMaxSize().veraPress(0.97f)
                            .semantics { contentDescription = "${b.name}, ${if (b.isNetwork) "Network" else "Studio"}" }
                            .clickable(role = Role.Button) { VeraHaptics.segment(view); onPreset(b.apply) },
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        Text(b.name, color = Dx.Text, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

/** A Search Home section head: Bricolage 20, 48 tall, and a text button at its end */
@Composable
private fun VeraHomeHead(title: String, action: String? = null, onAction: () -> Unit = {}, first: Boolean = false, chevron: Boolean = true) {
    Row(
        Modifier.fillMaxWidth().padding(top = if (first) VeraSpace.sm else VeraSpace.xl)
            .heightIn(min = VeraSize.touch).padding(start = VeraSpace.gutter, end = VeraSpace.actionEnd),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, color = VeraTokens.Ivory, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f).semantics { heading() })
        if (action != null) {
            Row(
                Modifier.heightIn(min = VeraSize.touch).clip(RoundedCornerShape(VeraRadius.Control)).veraPress(0.95f)
                    .clickable(role = Role.Button, onClick = onAction).padding(horizontal = VeraSpace.md),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
            ) {
                Text(action, color = Dx.Text, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                if (chevron) Icon(VeraUiIcons.ChevronRight, null, tint = VeraTokens.TextSecondary, modifier = Modifier.size(VeraSize.iconTiny))
            }
        }
    }
}

/** A Search Home row: a 36 lead slot, its words, an optional end; a hairline above it (from the words' start) when [rule] */
@Composable
private fun VeraHomeRow(
    lead: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    min: Dp = VeraSize.homeRow,
    rule: Boolean = true,
    end: (@Composable () -> Unit)? = null,
    words: @Composable () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth()
            .drawBehind {
                if (rule) drawLine(
                    VeraTokens.Hairline, Offset(VeraSize.rowRuleStart.toPx(), 0f), Offset(size.width - VeraSpace.gutter.toPx(), 0f),
                    strokeWidth = VeraSpace.nudge.toPx(),
                )
            }
            .then(modifier)
            .heightIn(min = min)
            .padding(horizontal = VeraSpace.gutter),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSize.leadGap),
    ) {
        Box(Modifier.size(VeraSize.leadSlot), contentAlignment = Alignment.Center) { lead() }
        Column(Modifier.weight(1f)) { words() }
        if (end != null) end()
    }
}

@Composable
private fun VeraRowWords(title: String, line: String?) {
    Text(title, color = Dx.Text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
    if (!line.isNullOrEmpty()) {
        Text(line, color = Dx.Muted, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * A mood as a row: its tinted icon, its name and line ("Your mood · …" for one of the viewer's own), a
 * filled heart when it's a favorite and a house when it's on Home. Held, it opens the same menu as before; TalkBack
 * offers that menu's items as actions on the row.
 */
@Composable
private fun VeraMoodRow(m: VeraMood, actions: List<VeraHoldAction>, onOpen: () -> Unit, onHold: () -> Unit) {
    val line = if (m.custom) "Your mood · ${m.line}" else m.line.ifEmpty { veraMoodDesc(m.name) }
    val said = listOfNotNull(m.name, if (m.favorited) "favorite" else null, if (m.pinned) "on Home" else null).joinToString(", ")
    VeraHoldBox(
        modifier = Modifier.fillMaxWidth().semantics {
            contentDescription = said
            if (actions.isNotEmpty()) customActions = actions.map { a -> CustomAccessibilityAction(a.label) { a.onClick(); true } }
        },
        shape = RectangleShape,
        onOpen = onOpen,
        onHold = onHold,
    ) {
        // (only the lifted copy, over the menu's dim, needs a ground of its own. In the list the page's shows through:
        // a flat fill here cut off the theme's gradient and the poster's colour at the first mood)
        if (LocalVeraHoldLifted.current) Box(Modifier.matchParentSize().then(VeraLook.ground()))
        VeraHomeRow(
            lead = { VeraMoodDisc(m, VeraSize.iconSmall) },
            end = if (!m.favorited && !m.pinned) null else {
                {
                    Row(Modifier.clearAndSetSemantics {}, horizontalArrangement = Arrangement.spacedBy(VeraSpace.md - VeraSpace.hair)) {
                        if (m.favorited) Icon(VeraUiIcons.HeartOn, null, tint = Dx.Muted, modifier = Modifier.size(VeraSize.iconTiny))
                        if (m.pinned) Icon(VeraUiIcons.HomeOff, null, tint = Dx.Muted, modifier = Modifier.size(VeraSize.iconTiny))
                    }
                }
            },
        ) { Box(Modifier.clearAndSetSemantics {}) { Column { VeraRowWords(m.name, line) } } }
    }
}

/** Genres and studios: two columns of 52 tall rows, 16 apart, a hairline under each */
@Composable
private fun <T> VeraHomePairs(list: List<T>, cell: @Composable (T) -> Unit) {
    Column(Modifier.padding(horizontal = VeraSpace.gutter)) {
        list.chunked(2).forEach { pair ->
            Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.lg)) {
                pair.forEach { item ->
                    Box(
                        Modifier.weight(1f).height(VeraSize.pairRow)
                            .drawBehind {
                                val y = size.height - VeraSpace.nudge.toPx() / 2f
                                drawLine(VeraTokens.Hairline, Offset(0f, y), Offset(size.width, y), strokeWidth = VeraSpace.nudge.toPx())
                            },
                    ) { cell(item) }
                }
                if (pair.size == 1) Spacer(Modifier.weight(1f))
            }
        }
    }
}

/**
 * The Browse card: the list's name and line, "Browse ›" at the bottom, three of its posters fanned at the end. The
 * whole card opens the list in Browse.
 */
@Composable
private fun VeraBrowseCard(spot: VeraSpot, items: List<Title>?, onClick: () -> Unit) {
    val cardShape = RoundedCornerShape(VeraRadius.Hero)
    Box(
        Modifier.fillMaxWidth().height(VeraSize.browseCard).veraPress(0.98f).clip(cardShape).background(Dx.Surface)
            .border(VeraSpace.nudge, VeraTokens.Hairline, cardShape)
            .semantics(mergeDescendants = true) { role = Role.Button; contentDescription = "${spot.title}. ${spot.line} Open in Browse" }
            .clickable(onClick = onClick),
    ) {
        val posters = items.orEmpty().take(3)
        Box(
            Modifier.align(Alignment.TopEnd).padding(top = VeraSize.browseFanTop, end = VeraSize.browseFanEnd)
                .size(VeraSize.browseFanBoxWidth, VeraSize.browseFanBoxHeight),
        ) {
            // (back to front: the right one, the middle, the left one on top, as in the mockup)
            val tilts = listOf(7f, -1f, -8f)
            posters.indices.forEach { i ->
                Box(
                    Modifier.offset(x = VeraSize.browseFanStarts[i], y = VeraSize.browseFanDrops[i])
                        .width(VeraSize.browseFan).aspectRatio(2f / 3f)
                        .graphicsLayer { rotationZ = tilts[i]; shadowElevation = 12f; shape = RoundedCornerShape(VeraRadius.Poster); clip = true }
                        .background(VeraTokens.PlaceholderTile),
                ) {
                    AsyncImage(model = posters[i].art, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                }
            }
        }
        Column(Modifier.padding(VeraSpace.xl)) {
            Text(spot.title, color = VeraTokens.Ivory, style = MaterialTheme.typography.headlineSmall, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.width(VeraSize.browseLine))
            Text(
                spot.line, color = VeraTokens.TextSecondary, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(top = VeraSpace.xs + VeraSpace.hair).width(VeraSize.browseLine),
            )
        }
        Row(
            Modifier.align(Alignment.BottomStart).padding(start = VeraSpace.xl, bottom = VeraSpace.lg + VeraSpace.hair),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
        ) {
            Text("Browse", color = Dx.Text, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
            Icon(VeraUiIcons.ChevronRight, null, tint = Dx.Text, modifier = Modifier.size(VeraSize.iconTiny))
        }
    }
}

/** The Browse card's page dots: 6 apart, the shown one wider and ivory */
@Composable
private fun VeraBrowseDots(count: Int, on: Int) {
    Row(
        Modifier.fillMaxWidth().padding(top = VeraSpace.md - VeraSpace.xs).clearAndSetSemantics {},
        horizontalArrangement = Arrangement.spacedBy(VeraSize.dot, Alignment.CenterHorizontally),
    ) {
        repeat(count) { i ->
            val width by animateDpAsState(if (i == on) VeraSize.dotOn else VeraSize.dot, label = "dot")
            Box(Modifier.size(width, VeraSize.dot).clip(VeraRadius.Pill).background(if (i == on) VeraTokens.Ivory else VeraTokens.BorderStrong))
        }
    }
}

@Composable
fun VeraSearchFirstWaiting(tmdb: Boolean, viewerId: String?, kids: Boolean, type: String, recent: List<VeraRecent.Entry>) {
    val moods = remember(viewerId, kids) { VeraFirstSeen.moods(viewerId)?.let { veraOrderedMoods(kids, it) } }
    val genres = remember(viewerId, type) { VeraFirstSeen.genres(viewerId, type) }
    val chosen = remember(viewerId, kids, genres) { VeraFirstSeen.chosen(viewerId, kids, veraGenresKey(genres)) }
    val pages = remember(tmdb) { veraBrowseCardPages(tmdb, emptyMap(), null).map { (sp, _) -> sp.toCompose() to null } }
    VeraSearchFirst(
        tmdb, kids, genres, chosen, pages, { _, _ -> }, {}, {},
        recent = recent, moodList = moods, type = type, still = true,
    )
}

internal object VeraFirstSeen {
    var spot by mutableStateOf<String?>(null)
    private val moods = ConcurrentHashMap<String, JSONObject>()
    private val genres = ConcurrentHashMap<String, List<JSONObject>>()
    private val chosen = ConcurrentHashMap<String, List<JSONObject>>()
    private val restored = ConcurrentHashMap.newKeySet<String>()
    @Volatile private var store: android.content.SharedPreferences? = null

    /** A cold launch: reads the viewer's saved copy into memory once, so Search Home paints whole before its config. */
    fun restore(context: android.content.Context, viewerId: String?) {
        val p = context.getSharedPreferences(SEARCH_LAUNCH, android.content.Context.MODE_PRIVATE).also { store = it }
        val v = viewerId ?: return
        if (!restored.add(v)) return
        if (moods[v] == null) p.getString("moods.$v", null)?.let { runCatching { JSONObject(it) }.getOrNull() }?.let { moods[v] = it }
        for ((k, value) in p.all) {
            val list = (value as? String)?.let { runCatching { JSONArray(it).objects() }.getOrNull() } ?: continue
            if (k.startsWith("genres.$v|")) genres.putIfAbsent(k.removePrefix("genres."), list)
        }
        for (kids in listOf(false, true)) {
            val o = p.getString("chosen.$v|$kids", null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: continue
            chosen.putIfAbsent("$v|$kids|${o.optString("key")}", o.optJSONArray("list").objects())
        }
    }
    /** Sign-out or account switch (with [SearchLaunchHint.clearAll]). */
    fun forget() {
        moods.clear(); genres.clear(); chosen.clear(); restored.clear()
    }
    private fun save(key: String, value: String) { store?.edit()?.putString(key, value)?.apply() }

    fun moods(viewerId: String?): JSONObject? = viewerId?.let { moods[it] }
    fun moods(viewerId: String?, state: JSONObject?) {
        if (viewerId != null && state != null && moods.put(viewerId, state) !== state) save("moods.$viewerId", state.toString())
    }
    fun genres(viewerId: String?, type: String): List<JSONObject> = viewerId?.let { genres["$it|$type"] }.orEmpty()
    fun config(viewerId: String?, type: Any?, config: JSONObject) {
        if (viewerId == null || type !is String) return
        val list = config.optJSONArray("genres").objects()
        genres["$viewerId|$type"] = list
        save("genres.$viewerId|$type", JSONArray(list).toString())
    }
    fun chosen(viewerId: String?, kids: Boolean, genresKey: String): List<JSONObject>? = viewerId?.let { chosen["$it|$kids|$genresKey"] }
    fun chosen(viewerId: String?, kids: Boolean, genresKey: String, list: List<JSONObject>?) {
        if (viewerId == null || list == null) return
        if (chosen.put("$viewerId|$kids|$genresKey", list) !== list) {
            save("chosen.$viewerId|$kids", JSONObject().put("key", genresKey).put("list", JSONArray(list)).toString())
        }
    }
}

private fun veraGenresKey(genres: List<JSONObject>) = genres.joinToString(",") { it.optString("id") }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VeraSearchFirstFor(
    stremio: Stremio,
    viewer: Viewer?,
    tmdb: Boolean,
    config: JSONObject?,
    type: String,
    popular: List<JSONObject>,
    popularLoading: Boolean,
    reload: Int,
    call: suspend (JSONObject) -> JSONObject,
    onSpot: (VeraSpot, List<Title>) -> Unit,
    onPreset: ((JSONObject) -> JSONObject) -> Unit,
    onAllGenres: () -> Unit,
    recent: List<VeraRecent.Entry> = emptyList(),
    onRecent: (String) -> Unit = {},
    onClearRecent: () -> Unit = {},
    snackbar: SnackbarHostState? = null,
) {
    val scope = rememberCoroutineScope()
    val viewerId = viewer?.id
    val kids = viewer?.kids == true
    var moodsState by remember(viewerId) { mutableStateOf(VeraFirstSeen.moods(viewerId)) }
    // (no saved copy yet, the first open after install or sign-in: plain ground until the viewer's moods answer,
    // so the built-in order never shows and then reshuffles)
    var moodsAsked by remember(viewerId) { mutableStateOf(moodsState != null) }
    fun updateMoodsState(forViewer: String?, state: JSONObject) {
        moodsState = state
        VeraFirstSeen.moods(forViewer, state)
    }
    var createOpen by remember(viewerId) { mutableStateOf(false) }
    var editingMood by remember(viewerId) { mutableStateOf<JSONObject?>(null) }
    var creating by remember(viewerId) { mutableStateOf(false) }
    var createError by remember(viewerId) { mutableStateOf<String?>(null) }
    var heldMood by remember(viewerId) { mutableStateOf<VeraMood?>(null) }
    var pinMood by remember(viewerId) { mutableStateOf<VeraMood?>(null) }
    var pinSaving by remember(viewerId) { mutableStateOf(false) }
    var allMoodsOpen by remember(viewerId) { mutableStateOf(false) }

    LaunchedEffect(viewerId) {
        try {
            run ask@{
                val v = viewerId ?: return@ask
                if (!stremio.ready.value) stremio.ready.first { it }
                if (stremio.viewer.value?.id != v) return@ask
                for (attempt in 0 until 2) {
                    val answer = try {
                        stremio.veraCallForViewer(v, "phone.veraMoodsState") as? JSONObject
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null
                    }
                    if (stremio.viewer.value?.id != v) return@ask
                    if (answer != null) { updateMoodsState(v, answer); break }
                    if (attempt < 1) delay(1000)
                }
            }
        } finally {
            moodsAsked = true
        }
    }
    val orderedMoods = remember(kids, moodsState) { veraOrderedMoods(kids, moodsState) }
    val loaded = remember(viewer?.id, kids, type, reload) { mutableStateMapOf<String, List<Title>>() }
    LaunchedEffect(viewer?.id, kids, type, tmdb, reload) {
        if (!tmdb) return@LaunchedEffect
        val vId = viewer?.id
        val vKids = kids
        coroutineScope {
            for (spot in VERA_BROWSE_CARD_LOADS) {
                if (spot.key in loaded) continue
                launch {
                    var items: List<Title>? = null
                    for (attempt in 0 until 3) {
                        val answer = try {
                            call(veraSearchEffective(veraSpotFilters(spot.key)(JSONObject().put("type", type))))
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            Log.w("VeraSearch", "spotlight ${spot.key} failed: ${e.message}")
                            null
                        }
                        if (stremio.viewer.value?.id != vId || (stremio.viewer.value?.kids == true) != vKids) return@launch
                        if (answer != null) {
                            val got = answer.optJSONArray("items").objects().map(Title::from)
                            if (got.size > (items?.size ?: -1)) items = got
                            if (!answer.optBoolean("incomplete")) break
                        }
                        if (attempt < 2) delay(3000)
                    }
                    if (stremio.viewer.value?.id != vId || (stremio.viewer.value?.kids == true) != vKids) return@launch
                    loaded[spot.key] = items.orEmpty()
                }
            }
        }
    }
    val spots: List<Pair<VeraSpot, List<Title>?>> = veraBrowseCardPages(
        tmdb, loaded, if (popularLoading && popular.isEmpty()) null else popular.map(Title::from),
    ).map { (sp, items) -> sp.toCompose() to items }

    val genres = VeraFirstSeen.genres(viewerId, type).ifEmpty { config?.optJSONArray("genres").objects() }
    val genresKey = remember(config, type) { veraGenresKey(genres) }
    var chosen by remember(viewer?.id, kids, genresKey) { mutableStateOf(VeraFirstSeen.chosen(viewerId, kids, genresKey)) }
    SideEffect { VeraFirstSeen.chosen(viewerId, kids, genresKey, chosen) }
    LaunchedEffect(viewer?.id, kids, genresKey) {
        val v = viewer ?: return@LaunchedEffect
        if (genres.isEmpty()) return@LaunchedEffect
        if (!stremio.ready.value) stremio.ready.first { it }
        if (stremio.viewer.value?.id != v.id || stremio.viewer.value?.kids != v.kids) return@LaunchedEffect
        val available = JSONArray().apply { genres.forEach { put(JSONObject().put("id", it.optString("id")).put("name", it.optString("name"))) } }
        for (attempt in 0 until 8) {
            val answer = try {
                stremio.veraCallForViewer(v.id, "phone.veraSearchGenres", available, v.kids) as? JSONObject
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            if (stremio.viewer.value?.id != v.id || stremio.viewer.value?.kids != v.kids) return@LaunchedEffect
            if (answer != null && answer.optString("viewer") == v.id) {
                chosen = answer.optJSONArray("genres").objects().takeIf { it.isNotEmpty() }
                if (!answer.optBoolean("loading")) break
            } else if (answer == null) {
                break
            }
            if (attempt < 7) delay(2000)
        }
    }
    // (the hold menu's items: the menu shows them, and TalkBack offers them as actions on each mood row)
    fun moodActions(m: VeraMood): List<VeraHoldAction> {
        val who = viewerId
        val activePinCount = moodsState?.optJSONArray("pinnedHome")?.length() ?: 0
        return listOfNotNull(
            if (!m.custom || m.rawCustom == null) null else VeraHoldAction("Edit mood", VeraUiIcons.Edit) {
                heldMood = null; createError = null; editingMood = m.rawCustom; createOpen = true
            },
            VeraHoldAction(
                if (m.favorited) "Remove from favorites" else "Favorite",
                if (m.favorited) VeraUiIcons.HeartOn else VeraUiIcons.HeartOff,
            ) {
                heldMood = null
                scope.launch {
                    try {
                        val res = stremio.veraCallForViewer(who, "phone.veraMoodFavorite", m.id) as? JSONObject
                        if (stremio.viewer.value?.id != who) return@launch
                        if (res == null || !res.optBoolean("ok")) snackbar?.showSnackbar("Couldn't update favorite")
                        else res.optJSONObject("state")?.let { updateMoodsState(who, it) }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        snackbar?.showSnackbar("Couldn't update favorite")
                    }
                }
            },
            if (!m.pinned) {
                VeraHoldAction("Add to Home", VeraUiIcons.HomeOff) {
                    heldMood = null
                    if (activePinCount >= 4) scope.launch { snackbar?.showSnackbar("You can pin up to 4 moods on Home") }
                    else pinMood = m
                }
            } else {
                VeraHoldAction("Home row options", VeraUiIcons.Tune) { heldMood = null; pinMood = m }
            },
            if (!m.pinned) null else VeraHoldAction("Remove from Home", VeraUiIcons.HomeOn) {
                heldMood = null
                scope.launch {
                    try {
                        val res = stremio.veraCallForViewer(who, "phone.veraMoodPin", m.id) as? JSONObject
                        if (stremio.viewer.value?.id != who) return@launch
                        res?.optJSONObject("state")?.let { updateMoodsState(who, it) }
                        if (res?.optBoolean("ok") == true) {
                            stremio.veraRefreshLayoutQuiet()
                            stremio.refreshMoodRows()
                            snackbar?.showSnackbar("${m.name} removed from Home")
                        } else {
                            snackbar?.showSnackbar("Couldn't update Home row")
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        snackbar?.showSnackbar("Couldn't update Home row")
                    }
                }
            },
            if (!m.custom) null else VeraHoldAction("Delete mood", VeraUiIcons.Trash) {
                heldMood = null
                scope.launch {
                    try {
                        val res = stremio.veraCallForViewer(who, "phone.veraMoodDelete", m.id) as? JSONObject
                        if (stremio.viewer.value?.id != who) return@launch
                        if (res?.optBoolean("ok") == true) {
                            res.optJSONObject("state")?.let { updateMoodsState(who, it) }
                            val undo = res.optJSONObject("undo")
                            if (m.pinned) stremio.veraRefreshLayoutQuiet()
                            stremio.refreshMoodRows()
                            if (undo != null && snackbar != null) {
                                snackbar.currentSnackbarData?.dismiss()
                                if (snackbar.showSnackbar("${m.name} deleted", "Undo", duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed &&
                                    stremio.viewer.value?.id == who
                                ) {
                                    val restored = stremio.veraCallForViewer(who, "phone.veraMoodRestore", undo) as? JSONObject
                                    if (stremio.viewer.value?.id == who && restored?.optBoolean("ok") == true) {
                                        restored.optJSONObject("state")?.let { updateMoodsState(who, it) }
                                        if (m.pinned) stremio.veraRefreshLayoutQuiet()
                                        stremio.refreshMoodRows()
                                    }
                                }
                            }
                        } else {
                            snackbar?.showSnackbar("Couldn't delete mood")
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        snackbar?.showSnackbar("Couldn't delete mood")
                    }
                }
            },
        )
    }
    if (!moodsAsked) return
    VeraSearchFirst(
        tmdb, kids, genres, chosen, spots,
        onSpot, onPreset, onAllGenres,
        recent, onRecent, onClearRecent,
        moodList = orderedMoods,
        onNewMood = { createError = null; editingMood = null; createOpen = true },
        onHoldMood = { m -> heldMood = m },
        moodActions = { m -> moodActions(m) },
        type = type,
        onAllMoods = { allMoodsOpen = true },
    )
    if (allMoodsOpen) {
        ModalBottomSheet(
            onDismissRequest = { allMoodsOpen = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = Dx.Surface,
            dragHandle = { SearchSheetHandle() },
        ) {
            BackHandler { allMoodsOpen = false }
            SearchContextSheet(
                currentTitle = "",
                tmdb = tmdb,
                kids = kids,
                moods = orderedMoods,
                moodsOnly = true,
                onPopular = {},
                onSpot = {},
                onMood = { m -> allMoodsOpen = false; onPreset(m.apply) },
            )
        }
    }
    val moodEditorOpen = createOpen || editingMood != null
    LaunchedEffect(viewerId, moodEditorOpen) {
        if (!moodEditorOpen) return@LaunchedEffect
        val v = viewerId ?: return@LaunchedEffect
        if (!stremio.ready.value) stremio.ready.first { it }
        if (stremio.viewer.value?.id != v) return@LaunchedEffect
        val fresh = try {
            stremio.veraCallForViewer(v, "phone.veraMoodsState") as? JSONObject
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        if (stremio.viewer.value?.id == v && fresh != null) updateMoodsState(v, fresh)
    }
    if (moodEditorOpen) {
        val suggestionPairs = remember(moodsState) {
            moodsState?.optJSONArray("suggestions").objects().mapNotNull { o ->
                val l = o.optString("label")
                val p = o.optString("prompt")
                if (l.isNotEmpty() && p.isNotEmpty()) l to p else null
            }
        }
        VeraCreateMoodSheet(
            kids = kids,
            aiEnabled = moodsState?.optBoolean("aiEnabled") == true,
            creating = creating,
            error = createError,
            editing = editingMood,
            suggestions = suggestionPairs,
            onSearchSeeds = { q ->
                val who = viewerId ?: return@VeraCreateMoodSheet emptyList()
                val res = try {
                    stremio.veraCallForViewer(who, "phone.veraMoodSeeds", q, kids) as? JSONObject
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                res?.optJSONArray("items").objects()
            },
            descriptionSearch = moodsState?.optJSONObject("descriptionSearch")?.takeIf { it.optBoolean("available") }?.optBoolean("on"),
            onDescriptionSearch = { on ->
                val who = viewerId
                if (who != null) scope.launch {
                    val failed = "Couldn't change Search by description. Try again."
                    try {
                        val state = stremio.veraCallForViewer(who, "phone.veraMoodSearchConsent", on) as? JSONObject
                        if (stremio.viewer.value?.id != who) return@launch
                        if (state != null) updateMoodsState(who, state)
                        SearchGridKept.clear()
                        createError = if (state?.optJSONObject("descriptionSearch")?.optBoolean("on") == on) null else failed
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        createError = failed
                    }
                }
            },
            adultContent = moodsState?.optJSONObject("adultContent")?.takeIf { it.optBoolean("available") }?.optBoolean("on"),
            onDismiss = { createOpen = false; editingMood = null; createError = null },
            onCreate = { prompt, name, pickedType, opts ->
                val who = viewerId ?: return@VeraCreateMoodSheet
                creating = true
                createError = null
                scope.launch {
                    try {
                        val res = stremio.veraCallForViewer(who, "phone.veraMoodCreate", prompt, name, pickedType, kids, opts) as? JSONObject
                        if (stremio.viewer.value?.id != who) return@launch
                        if (res?.optBoolean("ok") == true) {
                            res.optJSONObject("state")?.let { updateMoodsState(who, it) }
                            val created = res.optJSONObject("mood")
                            createOpen = false
                            if (created != null) onPreset(veraCustomMood(created).apply)
                        } else {
                            createError = res?.optString("reason")?.ifEmpty { null } ?: "Couldn't create mood. Try again."
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        createError = e.message ?: "Couldn't create mood. Try again."
                    } finally {
                        creating = false
                    }
                }
            },
            onSaveEdit = { editId, patch ->
                val who = viewerId ?: return@VeraCreateMoodSheet
                creating = true
                createError = null
                scope.launch {
                    try {
                        val res = stremio.veraCallForViewer(who, "phone.veraMoodUpdate", editId, patch) as? JSONObject
                        if (stremio.viewer.value?.id != who) return@launch
                        if (res?.optBoolean("ok") == true) {
                            res.optJSONObject("state")?.let { updateMoodsState(who, it) }
                            SearchGridKept.clear()
                            stremio.refreshMoodRows()
                            val updated = res.optJSONObject("mood")
                            editingMood = null
                            createOpen = false
                            snackbar?.showSnackbar("${updated?.optString("name").orEmpty().ifEmpty { "Mood" }} updated")
                        } else {
                            createError = when (res?.optString("reason")) {
                                "conflict" -> "This mood changed on another device — close and reopen to edit."
                                "restricted" -> "This mood can't be edited on a kids profile."
                                "not found" -> "This mood was deleted on another device."
                                else -> res?.optString("reason")?.ifEmpty { null } ?: "Couldn't save mood. Try again."
                            }
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        createError = e.message ?: "Couldn't save mood. Try again."
                    } finally {
                        creating = false
                    }
                }
            },
        )
    }
    pinMood?.let { pm ->
        VeraPinMoodSheet(
            mood = pm,
            aiEnabled = moodsState?.optBoolean("aiEnabled") == true,
            saving = pinSaving,
            onDismiss = { pinMood = null },
            onConfirm = { pickedType, pickedSort ->
                val who = viewerId ?: return@VeraPinMoodSheet
                pinSaving = true
                scope.launch {
                    try {
                        val opts = JSONObject().put("type", pickedType).put("sort", pickedSort)
                        val res = stremio.veraCallForViewer(who, "phone.veraMoodPin", pm.id, opts) as? JSONObject
                        if (stremio.viewer.value?.id != who) return@launch
                        res?.optJSONObject("state")?.let { updateMoodsState(who, it) }
                        pinMood = null
                        if (res?.optBoolean("ok") == true) {
                            stremio.veraRefreshLayoutQuiet()
                            stremio.refreshMoodRows()
                            val msg = if (res.optBoolean("updated")) "${pm.name} Home row updated" else "${pm.name} added to Home"
                            snackbar?.showSnackbar(msg)
                        } else if (res?.optString("reason") == "limit") {
                            snackbar?.showSnackbar("You can pin up to ${res.optInt("max", 4)} moods on Home")
                        } else {
                            snackbar?.showSnackbar("Couldn't update Home row")
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        pinMood = null
                        snackbar?.showSnackbar("Couldn't update Home row")
                    } finally {
                        pinSaving = false
                    }
                }
            },
        )
    }
    heldMood?.let { m ->
        val target = remember(m.id) { VeraHold.take() }
        val statusBits = listOfNotNull(
            if (m.custom) "Custom mood" else "Built-in mood",
            if (m.favorited) "Favorited" else null,
            if (m.pinned) "On Home" else null,
        ).joinToString(" · ")
        val actions = moodActions(m)
        VeraHoldMenu(target, m.name, statusBits, actions, onDismiss = { heldMood = null })
    }
}

@Composable
fun VeraSearchRecent(recent: List<VeraRecent.Entry>, onQuery: (String) -> Unit, onClear: () -> Unit) {
    LazyColumn(contentPadding = PaddingValues(bottom = VeraSpace.xxl + LocalBarSpace.current)) {
        item(key = "head") {
            Row(Modifier.fillMaxWidth().padding(start = VeraSpace.gutter, end = VeraSpace.actionEnd, top = VeraSpace.sm), verticalAlignment = Alignment.CenterVertically) {
                Text("Recent", color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                if (recent.isNotEmpty()) {
                    Box(Modifier.heightIn(min = 48.dp).veraPress(0.95f).clip(RoundedCornerShape(VeraRadius.Control)).clickable { onClear() }.padding(horizontal = VeraSpace.sm), contentAlignment = Alignment.Center) {
                        Text("Clear", color = VeraTokens.TextSecondary, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
        if (recent.isEmpty()) {
            item(key = "none") { Text("Searches you make show here.", color = Dx.Faint, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal, modifier = Modifier.padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.lg)) }
        }
        items(recent, key = { it.query }) { r ->
            Row(Modifier.fillMaxWidth().veraPress(0.982f).clickable { onQuery(r.query) }.padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.sm), verticalAlignment = Alignment.CenterVertically) {
                Icon(VeraUiIcons.History, null, tint = Dx.Faint, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(VeraSpace.lg))
                Text(r.query, color = Dx.Text, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}
