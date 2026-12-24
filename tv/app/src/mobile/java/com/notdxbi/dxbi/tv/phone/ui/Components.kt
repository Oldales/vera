package com.notdxbi.dxbi.tv.phone.ui

import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.heading
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPrefetchOnScreen
import com.notdxbi.dxbi.tv.phone.ui.detail.veraPrefetchPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldBox
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterWidth
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/** Phone page margin; same as [VeraSpace.gutter] */
val Gutter = VeraSpace.gutter

/** A placeholder that gently pulses while something loads */
@Composable
fun Modifier.shimmer(): Modifier {
    // (under reduced motion it holds still, halfway)
    if (VeraCalm.current()) return this.drawBehind { drawRect(VeraTokens.Surface3) }
    val pulse = rememberInfiniteTransition(label = "shimmer").animateFloat(
        initialValue = VeraTokens.Surface2.alpha,
        targetValue = VeraTokens.FillStrong.alpha,
        animationSpec = infiniteRepeatable(tween(900), RepeatMode.Reverse),
        label = "shimmer",
    )
    // Read animated alpha in the draw phase so callers don't recompose every frame.
    return this.drawBehind { drawRect(VeraTokens.FillStrong.copy(alpha = pulse.value)) }
}

private val PosterShape = RoundedCornerShape(VeraRadius.Poster)

/** A title's art, or its name on a dark card while there's none (or it hasn't loaded) */
@Composable
fun Art(
    url: String?,
    name: String,
    modifier: Modifier,
    shape: RoundedCornerShape = PosterShape,
    fallback: String? = null,
    onFailed: (() -> Unit)? = null,
) {
    // (a picture that won't load: [fallback] instead, once it's known; [onFailed] says so, to go and find one)
    var failed by remember(url) { mutableStateOf(false) }
    val shown = if (failed) fallback?.takeUnless { it == url } else url
    val raised = Dx.Raised
    val surface = Dx.Surface
    val placeholderBrush = remember(raised, surface) { Brush.verticalGradient(listOf(raised, surface)) }
    // (no artwork: the name on a soft card, set like a title rather than a missing image)
    Box(modifier.clip(shape).background(placeholderBrush), contentAlignment = Alignment.Center) {
        Text(
            name,
            color = Dx.Muted,
            style = MaterialTheme.typography.titleSmall,
            textAlign = TextAlign.Center,
            maxLines = 4,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(VeraSpace.md),
        )
        if (shown != null) AsyncImage(
            model = shown,
            contentDescription = name,
            contentScale = ContentScale.Crop,
            onError = {
                if (shown == url && !failed) {
                    failed = true
                    onFailed?.invoke()
                }
            },
            modifier = Modifier.fillMaxSize(),
        )
    }
}

/**
 * Optional title + year caption shown under posters when Settings → Look & sound → Poster titles & years is on.
 * [label] takes the year's line when set (series merge, REV 205: "Season 7" on a merged show Search shows through a
 * split series), so the caption keeps its height.
 */
@Composable
fun VeraPosterCaption(name: String, year: String?, modifier: Modifier = Modifier, label: String? = null) {
    Column(modifier.fillMaxWidth().padding(top = VeraSpace.xs, start = VeraSpace.nudge, end = VeraSpace.nudge)) {
        Text(
            name,
            color = Dx.Text,
            style = MaterialTheme.typography.bodySmall,
            maxLines = veraCaptionLines(androidx.compose.ui.platform.LocalDensity.current.fontScale),
            overflow = TextOverflow.Ellipsis,
        )
        val yr = label ?: year?.take(4)?.takeIf { it.length == 4 && it.all(Char::isDigit) }
        if (yr != null) {
            Text(
                yr,
                color = Dx.Muted,
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.Normal,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/**
 * How many lines a poster's title gets under it. One at normal sizes, as the mockups draw it; large text wraps
 * instead, since one line at 2x cut two films to "Godzilla …" with only their years apart (public-gate audit,
 * large text)
 */
internal fun veraCaptionLines(fontScale: Float): Int = when {
    fontScale <= 1.15f -> 1
    fontScale <= 1.5f -> 2
    else -> 3
}

internal class SearchArt(val url: String?, val looking: Boolean, val onError: () -> Unit) {
    fun preview(title: Title): Title = if (url != null && url != title.background) title.copy(poster = url) else title
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun PosterCard(title: Title, width: Dp = veraPosterWidth(), onLongClick: (() -> Unit)? = null, onClick: () -> Unit) {
    val showLabels by VeraLook.posterLabels
    val cardArt = veraGridPoster(title.art)
    VeraPrefetchOnScreen(title)
    // Vera: a poster that can be held is the shared hold menu's (VeraHoldMenu.kt): it lifts where it sits
    if (onLongClick != null) {
        Column(Modifier.width(width).veraPrefetchPress(title)) {
            VeraHoldBox(Modifier.fillMaxWidth().aspectRatio(2f / 3f), PosterShape, onOpen = onClick, onHold = onLongClick, page = title) { Art(cardArt, title.name, Modifier.fillMaxSize()) }
            if (showLabels) VeraPosterCaption(title.name, title.year)
        }
        return
    }
    Column(Modifier.width(width).veraPrefetchPress(title)) {
        Art(
            cardArt,
            title.name,
            Modifier
                .fillMaxWidth()
                .aspectRatio(2f / 3f)
                .veraPress(0.96f)
                .clickable(onClick = onClick),
        )
        if (showLabels) VeraPosterCaption(title.name, title.year)
    }
}

@Composable
fun PosterPlaceholder(width: Dp = veraPosterWidth()) {
    Box(Modifier.width(width).aspectRatio(2f / 3f).clip(PosterShape).shimmer())
}

/** A thin progress line, the way streaming apps show how far into something you are */
@Composable
fun ProgressLine(progress: Float, modifier: Modifier = Modifier) {
    Box(modifier.height(3.dp).background(VeraTokens.FillStrong)) {
        // (Vera, REV 140: nothing begun draws no sliver, as the next episode Continue Watching moved on to)
        if (progress > 0f) Box(Modifier.fillMaxHeight().fillMaxWidth(progress.coerceIn(0.02f, 1f)).background(Dx.Accent))
    }
}

/** A Home row's heading, with See All when there's more; with [options], 48 dp tall: the chevron right after the title and the row's ⋮ at the right edge (main quest phase 1) */
@Composable
fun RowHeader(title: String, onMore: (() -> Unit)? = null, options: com.notdxbi.dxbi.tv.phone.ui.home.VeraRowOptions? = null) {
    if (options != null) {
        Row(
            // (the ⋮'s 22 dp icon ends on the gutter: its 48 dp target 8 dp from the edge; no gap under: the title's line box gives the ~13 dp)
            Modifier.fillMaxWidth().height(VeraSize.touch).padding(start = VeraSpace.gutter, end = VeraSpace.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                Modifier.weight(1f).fillMaxHeight().then(if (onMore != null) Modifier.combinedClickableCompat(onMore) else Modifier),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(title, style = MaterialTheme.typography.titleMedium, color = Dx.Text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false).semantics { heading() })
                if (onMore != null) Icon(VeraUiIcons.ChevronRight, contentDescription = "See all", tint = Dx.Muted, modifier = Modifier.padding(start = VeraSpace.hair).size(VeraSize.iconSmall))
            }
            com.notdxbi.dxbi.tv.phone.ui.home.VeraRowMore(options)
        }
        return
    }
    Row(
        // (the chevron's stroke ends 8 dp inside its 24 dp box: on the gutter)
        Modifier.fillMaxWidth().padding(start = VeraSpace.gutter, end = VeraSpace.actionEnd, bottom = VeraSpace.rowHeadBottom).then(
            if (onMore != null) Modifier.combinedClickableCompat(onMore) else Modifier,
        ),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // (a heading for TalkBack's heading-by-heading reading, UX audit #11)
        Text(title, style = MaterialTheme.typography.titleMedium, color = Dx.Text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).semantics { heading() })
        if (onMore != null) Icon(VeraUiIcons.ChevronRight, contentDescription = "See all", tint = Dx.Muted)
    }
}

@OptIn(ExperimentalFoundationApi::class)
private fun Modifier.combinedClickableCompat(onClick: () -> Unit) = this.combinedClickable(onClick = onClick)

/** Optional callback for rows that track settled poster impressions (Films/Series/New for you) */
internal val LocalVeraOnSeen = androidx.compose.runtime.compositionLocalOf<((List<Title>) -> Unit)?> { null }

/** A titled row of posters, or placeholders while it loads */
@Composable
fun PosterRow(title: String, items: List<Title>, loading: Boolean = false, onMore: (() -> Unit)? = null, onLongClick: ((Title) -> Unit)? = null, options: com.notdxbi.dxbi.tv.phone.ui.home.VeraRowOptions? = null, onOpen: (Title) -> Unit) {
    val rowState = androidx.compose.foundation.lazy.rememberLazyListState()
    val onSeen = LocalVeraOnSeen.current
    val currentOnSeen by androidx.compose.runtime.rememberUpdatedState(onSeen)
    if (onSeen != null && items.isNotEmpty()) {
        androidx.compose.runtime.LaunchedEffect(rowState, items) {
            androidx.compose.runtime.snapshotFlow {
                val info = rowState.layoutInfo
                val start = info.viewportStartOffset
                val end = info.viewportEndOffset
                info.visibleItemsInfo.mapNotNull { item ->
                    val shown = minOf(item.offset + item.size, end) - maxOf(item.offset, start)
                    if (item.size > 0 && shown * 2 >= item.size) items.getOrNull(item.index) else null
                }
            }
                .distinctUntilChanged()
                .collectLatest { visible ->
                    if (visible.isNotEmpty()) {
                        kotlinx.coroutines.delay(1000)
                        currentOnSeen?.invoke(visible)
                    }
                }
        }
    }
    val itemKeys = remember(items) {
        veraUniqueKeys(items) { if (it.type.isBlank() || it.id.isBlank()) "" else "${it.type}:${it.id}" }
    }
    Column(Modifier.padding(bottom = VeraSpace.rowBottom)) {
        RowHeader(title, onMore, options)
        LazyRow(state = rowState, contentPadding = PaddingValues(horizontal = VeraSpace.gutter), horizontalArrangement = Arrangement.spacedBy(VeraSpace.posterGap)) {
            if (items.isEmpty() && loading) items(5, contentType = { "placeholder" }) { PosterPlaceholder() }
            itemsIndexed(items, key = { i, _ -> itemKeys[i] }, contentType = { _, _ -> "poster" }) { _, t ->
                val card = t.copy(poster = veraGridPoster(t.poster))
                PosterCard(card, onLongClick = onLongClick?.let { { it(t) } }) { onOpen(card) }
            }
        }
    }
}

private fun buildBottomScrim(strength: Float): Brush {
    val s = strength.coerceIn(0f, 1f)
    val ink = VeraTokens.ObsidianGround
    return Brush.verticalGradient(
        0.30f to Color.Transparent,
        0.52f to ink.copy(alpha = s * 0.18f),
        0.72f to ink.copy(alpha = s * 0.50f),
        0.88f to ink.copy(alpha = s * 0.82f),
        1f to ink.copy(alpha = s),
    )
}

private val DefaultBottomScrim: Brush = buildBottomScrim(0.92f)

/** Smooth 5-stop eased cinema scrim so text reads over artwork without OLED banding */
fun bottomScrim(strength: Float = 0.92f): Brush =
    if (strength == 0.92f) DefaultBottomScrim else buildBottomScrim(strength)

/** Whether Google Cast is there. The first screen that asks is drawn first, then Cast starts in the background. */
@Composable
private fun rememberCastReady(): Boolean {
    val context = androidx.compose.ui.platform.LocalContext.current
    androidx.compose.runtime.LaunchedEffect(context) {
        androidx.compose.runtime.withFrameNanos {}
        com.notdxbi.dxbi.tv.Cast.start(context)
    }
    return com.notdxbi.dxbi.tv.Cast.ready
}

/** Whether a Chromecast is connected, as it comes and goes */
@Composable
fun rememberCasting(): Boolean {
    val context = androidx.compose.ui.platform.LocalContext.current
    val ready = rememberCastReady()
    var casting by androidx.compose.runtime.remember {
        androidx.compose.runtime.mutableStateOf(ready && com.notdxbi.dxbi.tv.Cast.connected(context))
    }
    androidx.compose.runtime.DisposableEffect(context, ready) {
        if (ready) casting = com.notdxbi.dxbi.tv.Cast.connected(context)
        val stop = if (ready) com.notdxbi.dxbi.tv.Cast.watch(context) { casting = it } else null
        onDispose { stop?.invoke() }
    }
    return casting
}

/** The cast button (Google's own: it opens the device list, and shows when one is connected; Vera's cast screen while something plays there) */
@Composable
fun CastButton(modifier: Modifier = Modifier) {
    val ready = rememberCastReady()
    // (on the first page Cast comes a moment later, and the button fades in; on the pages after it's simply there)
    val shown = animateFloatAsState(
        if (ready) 1f else 0f, tween(if (VeraCalm.current()) VeraMotion.Dur.Calm else VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut), label = "castButton",
    )
    // (no button without Google Play services: nothing to cast with)
    if (!ready) return
    androidx.compose.ui.viewinterop.AndroidView(
        factory = { ctx ->
            // (while the TV plays something, the button opens Vera's own cast screen instead of Google's dialog)
            object : androidx.mediarouter.app.MediaRouteButton(android.view.ContextThemeWrapper(ctx, androidx.mediarouter.R.style.Theme_MediaRouter)) {
                override fun performClick(): Boolean = com.notdxbi.dxbi.tv.phone.ui.cast.CastScreens.openIfCast() || super.performClick()
            }.also {
                com.google.android.gms.cast.framework.CastButtonFactory.setUpMediaRouteButton(ctx, it)
            }
        },
        modifier = Modifier.graphicsLayer { alpha = shown.value }.then(modifier).size(48.dp).veraPress(0.92f),
    )
}
