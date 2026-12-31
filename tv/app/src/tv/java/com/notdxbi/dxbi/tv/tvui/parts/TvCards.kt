package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.GraphicsLayerScope
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.util.lerp
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvArea
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvColumnScope
import com.notdxbi.dxbi.tv.tvui.focus.TvLand
import com.notdxbi.dxbi.tv.tvui.focus.TvRow
import com.notdxbi.dxbi.tv.tvui.focus.TvRowOf
import com.notdxbi.dxbi.tv.tvui.focus.TvRowOpen
import com.notdxbi.dxbi.tv.tvui.focus.TvTarget
import com.notdxbi.dxbi.tv.tvui.focus.TvTouch
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** "2024 · 2h 46m · IMDb 8.5": what's known of a title, under its poster */
internal fun tvMeta(title: Title): String = listOfNotNull(title.veraLabel ?: title.year, title.runtime, title.imdb?.let { "IMDb $it" }).joinToString(" · ")

/** A row in its part of the page: the heading, and the row under it. */
@Composable
internal fun TvSection(name: String, sub: String? = null, under: Dp = 34.px, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(top = 8.px, bottom = under)) {
        TvHeading(name, sub, Modifier.padding(start = 72.px, end = 72.px, bottom = 18.px))
        content()
    }
}

/** The heading of a row or a list: [name], and a few quieter words after it */
@Composable
internal fun TvHeading(name: String, sub: String? = null, modifier: Modifier = Modifier, size: Int = 32) {
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(18.px)) {
        TvText(name, TvType.heading(size, -.01f).copy(fontWeight = FontWeight.SemiBold), Modifier.alignByBaseline(), maxLines = 1)
        if (!sub.isNullOrEmpty()) TvText(sub, TvType.ui(21), TvColour.Text3, Modifier.alignByBaseline(), maxLines = 1)
    }
}

/**
 * A title's poster. [line]: under its name while the ring is on it. [progress]: how far it was watched, 0 to 1.
 * [caption]: its name and [line] under it. [open]: the row whose posters open wide. [number]: its place in a list, on it.
 * [kept]: its words stay when the ring has gone, no wider than the poster.
 */
@Composable
internal fun TvPoster(
    id: String,
    title: Title,
    press: () -> Unit,
    hold: ((TvHeld) -> Unit)? = null,
    watched: Boolean = title.watched,
    progress: Float? = null,
    line: String = tvMeta(title),
    width: Dp = 232.px,
    height: Dp = 348.px,
    caption: Boolean = true,
    open: TvRowOpen? = null,
    number: Int? = null,
    kept: Boolean = false,
    landed: (() -> Unit)? = null,
) {
    val art = tvPosterArt(title, width)
    val held: (() -> Unit)? = hold?.let {
        {
            // (what's lifted off the page is what's seen on it: the wide picture, once it's open)
            val opened = open != null && open.id == id && open.ringed
            it(TvHeld(title, id, if (opened) WIDE else width, height, 10.px, if (opened) tvWide(title) else art, logo = opened))
        }
    }
    TvTarget(id, press, hold = held, landed = landed, align = Alignment.TopStart, label = listOf(title.name, line, if (watched) "Watched" else "").filter { it.isNotEmpty() }.joinToString(", ")) { touch ->
        val wide by remember(open, id) { derivedStateOf { open != null && open.id == id } }
        val scale = animateFloatAsState(
            if (touch.down.value) .96f else if (touch.on.value && !wide) 1.06f else 1f,
            tween(if (VeraCalm.current()) 0 else if (wide) TvRowOpen.MS else 200, easing = VeraMotion.EaseOut), label = "tvPoster",
        )
        Column(Modifier.graphicsLayer { origin(scale.value) }) {
            Box(Modifier.size(width, height)) {
                // (while it's open the ring is the wide picture's)
                val ring = remember(touch, open, id) { derivedStateOf { touch.on.value && !(open != null && open.id == id) } }
                Box(Modifier.fillMaxSize().tvRing(ring, corner = 10.px).clip(RoundedCornerShape(10.px)).background(Blank)) {
                    TvText(title.name, TvType.ui(24, FontWeight.SemiBold), TvColour.Text2, Modifier.align(Alignment.Center).padding(20.px), align = TextAlign.Center, maxLines = 5)
                    TvPicture(art)
                    if (watched) Watched()
                    else if (progress != null && progress > 0f) TvProgress(progress)
                    if (number != null) TvPlaceNumber(number)
                }
                if (wide) Wide(title, open!!, touch, height)
            }
            if (kept) TvWords(title.name, line, Modifier.size(width, 80.px))
            else if (caption) TvCaption(title.name, line, touch, if (wide) 619.px else 380.px, width)
        }
    }
}

/** What a card grows around: the middle of its picture, a little above */
private fun GraphicsLayerScope.origin(scale: Float) {
    transformOrigin = TransformOrigin(.5f, .42f)
    scaleX = scale
    scaleY = scale
}

/** The poster opened into its wide picture: it uncovers to the right while the posters after it move over. */
@Composable
private fun Wide(title: Title, open: TvRowOpen, touch: TvTouch, height: Dp) {
    val ring = remember(open, touch) { derivedStateOf { touch.on.value && open.ringed } }
    val path = remember { Path() }
    Box(Modifier.wrapContentSize(Alignment.TopStart, unbounded = true).requiredSize(WIDE, height).tvRing(ring, corner = 10.px)) {
        Box(
            Modifier.fillMaxSize().graphicsLayer { alpha = (open.shown * 2).coerceAtMost(1f) }.drawWithContent {
                path.rewind()
                path.addRoundRect(RoundRect(0f, 0f, lerp(232.px.toPx(), size.width, open.shown), size.height, CornerRadius(10.px.toPx())))
                clipPath(path) { this@drawWithContent.drawContent() }
            }.background(Blank),
        ) {
            TvPicture(tvWide(title), width = 619, height = 348)
            TvNamed(title)
        }
    }
}

/** The name on a wide picture, with the dark it needs under it */
@Composable
internal fun BoxScope.TvNamed(title: Title) {
    Box(Modifier.fillMaxSize().background(Under))
    TvReadableLogo(title, tvWide(title), 38, Modifier.align(Alignment.BottomStart).padding(start = 26.px, bottom = 24.px).size(330.px, 104.px))
}

@Composable
private fun TvCaption(name: String, line: String, touch: TvTouch, room: Dp, width: Dp) {
    val shown = animateFloatAsState(if (touch.on.value) 1f else 0f, tween(if (VeraCalm.current()) 0 else 160, easing = VeraMotion.EaseOut), label = "tvCaption")
    // (wider than its poster, and taking no more room for it)
    TvWords(name, line, Modifier.size(width, 66.px).wrapContentWidth(Alignment.Start, unbounded = true).width(room).graphicsLayer { alpha = shown.value })
}

@Composable
private fun TvWords(name: String, line: String, modifier: Modifier) {
    Column(modifier.padding(top = 14.px)) {
        TvText(name, TvType.ui(23, FontWeight.SemiBold, 1.25), maxLines = 1)
        if (line.isNotEmpty()) TvText(line, TvType.ui(20, line = 1.35), TvColour.Text2, maxLines = 1)
    }
}

/** Which one of a list it is, in the poster's corner */
@Composable
private fun BoxScope.TvPlaceNumber(number: Int) {
    Box(
        Modifier.align(Alignment.BottomStart).height(58.px).widthIn(min = 58.px).background(Corner, RoundedCornerShape(topEnd = 14.px)).padding(horizontal = 14.px),
        contentAlignment = Alignment.Center,
    ) { TvText("$number", TvType.heading(32), maxLines = 1) }
}

/** Darker, with a tick */
@Composable
internal fun BoxScope.Watched() {
    Box(Modifier.fillMaxSize().background(Seen))
    Box(Modifier.align(Alignment.TopEnd).padding(12.px).size(38.px).background(TvColour.Ivory, CircleShape), contentAlignment = Alignment.Center) {
        TvIcon(TvIcons.Check, 22.px, { TvColour.Ink })
    }
}

/** How far it was watched, along the bottom of its picture */
@Composable
internal fun BoxScope.TvProgress(much: Float) {
    Box(
        Modifier.align(Alignment.BottomStart).fillMaxWidth().height(8.px).drawBehind {
            drawRect(Track)
            drawRect(TvColour.Amber, size = Size(size.width * much.coerceIn(.06f, 1f), size.height))
        },
    )
}

/**
 * A row of posters. Resting on one opens it into its wide picture, once that is decoded; what comes after it moves
 * over. [all]: what its last card does, "See all": given exactly when [of] has that card ([TvRowOf.all]).
 */
@Composable
internal fun TvPosterRow(
    of: TvRowOf<Title>,
    press: (Title) -> Unit,
    hold: ((TvHeld) -> Unit)? = null,
    opens: Boolean = true,
    all: (() -> Unit)? = null,
    poster: @Composable (title: Title, id: String, open: TvRowOpen?) -> Unit = { title, id, open -> TvPoster(id, title, { press(title) }, hold, open = open) },
) {
    val open = remember { TvRowOpen(WIDE - 232.px) }
    if (opens) Opens(of, open)
    TvRow(of, gap = 24.px, start = 72.px, end = 480.px, open = open.takeIf { opens }, last = all?.let { press -> { id -> TvAllCard(id, press) } }) { _, title, id -> poster(title, id, open.takeIf { opens }) }
}

/** Posters in lines, for Discover, Library and Search */
internal fun TvColumnScope.posters(
    of: TvRowOf<Title>,
    columns: Int,
    gap: Dp = 24.px,
    under: Dp = 28.px,
    start: Dp = 72.px,
    pane: String? = null,
    left: String? = null,
    right: String? = null,
    poster: @Composable (title: Title, id: String) -> Unit,
) = grid(of, columns, gap, under, start, pane, left, right, poster)

/** Where a grid's lines go: enough room above and under for the lifted poster, and the edge of the next line. */
internal val TvGridLand = TvLand.Within(80.px, 40.px)

@Composable
private fun Opens(of: TvRowOf<Title>, open: TvRowOpen) {
    val host = LocalTvHost.current
    val area = LocalTvArea.current
    val context = LocalContext.current
    val calm = VeraCalm.current()
    val names by rememberUpdatedState(of)
    val on by remember(host, area) { derivedStateOf { host.ringOn(area.key).takeIf { ring -> names.names.any { it.id == ring } } } }
    val scope = rememberCoroutineScope()
    LaunchedEffect(on) {
        if (open.id != null) scope.launch { open.close(calm) }
        val at = names.names.indexOfFirst { it.id == on }
        // (one without a wide picture of its own stays as it is: its poster cut wide isn't one)
        val picture = names.items.getOrNull(at)?.let(::tvWide) ?: return@LaunchedEffect
        // (not while something is open over the page, or the page is on its way out)
        snapshotFlow { host.nav.top == null && host.nav.page == area.key }.first { it }
        val ready = async { tvReady(context, picture, 619, 348) }
        delay(REST_MS)
        if (!ready.await()) return@LaunchedEffect
        // (it may have gone meanwhile)
        val still = on?.takeIf { id -> names.names.any { it.id == id } } ?: return@LaunchedEffect
        if (host.nav.top == null) scope.launch { open.open(still, calm) }
    }
}

/** The last card of a row: the whole list. */
@Composable
internal fun TvAllCard(id: String, press: () -> Unit, height: Dp = 348.px) {
    TvTarget(id, press, label = "See all", align = Alignment.TopStart) { touch ->
        val scale = tvScale(touch)
        Box(
            Modifier.graphicsLayer { origin(scale.value) }.size(232.px, height).tvRing(touch.on, corner = 10.px).background(TvColour.Surface, RoundedCornerShape(10.px)),
            contentAlignment = Alignment.Center,
        ) { TvText("See all", TvType.ui(24, FontWeight.SemiBold), TvColour.Text2) }
    }
}

/**
 * A wide card: something to go on with, an episode, a trailer. [name] and [line] stay under it. [badge]: in its corner
 * ("Tomorrow"). [icon]: what OK does, over the picture while the ring is on it; null: only the ring.
 */
@Composable
internal fun TvWideCard(
    id: String,
    picture: String?,
    name: String,
    line: String,
    press: () -> Unit,
    hold: ((TvHeld) -> Unit)? = null,
    // (whose card it is, for its hold menu)
    title: Title? = null,
    icon: ImageVector? = TvIcons.Play,
    progress: Float? = null,
    watched: Boolean = false,
    badge: String? = null,
    blank: String = name,
    width: Dp = 420.px,
    height: Dp = 236.px,
    first: Boolean = false,
    landed: (() -> Unit)? = null,
) {
    val held: (() -> Unit)? = if (hold == null || title == null) null else ({ hold(TvHeld(title, id, width, height, 16.px, picture, logo = false)) })
    TvTarget(id, press, hold = held, first = first, landed = landed, align = Alignment.TopStart, label = listOfNotNull(name, line, badge, if (watched) "Watched" else null).filter { it.isNotEmpty() }.joinToString(", ")) { touch ->
        val scale = tvScale(touch)
        val go = animateFloatAsState(if (touch.on.value) 1f else 0f, tween(if (VeraCalm.current()) 0 else 200, easing = VeraMotion.EaseOut), label = "tvGo")
        val ink = tvColour(if (touch.on.value) TvColour.Text else TvColour.Text2)
        Column(Modifier.graphicsLayer { origin(scale.value) }.width(width)) {
            Box(Modifier.size(width, height).tvRing(touch.on, corner = 16.px).clip(RoundedCornerShape(16.px)).background(Blank)) {
                TvText(blank, TvType.ui(26, FontWeight.SemiBold), TvColour.Text2, Modifier.align(Alignment.Center).padding(20.px), align = TextAlign.Center, maxLines = 3)
                TvPicture(picture)
                if (watched) Watched()
                if (badge != null) Box(Modifier.padding(12.px).background(Badge, CircleShape).padding(horizontal = 16.px, vertical = 4.px)) { TvText(badge, TvType.ui(20, FontWeight.SemiBold), TvColour.Text, maxLines = 1) }
                if (icon != null) Box(
                    Modifier.align(Alignment.BottomStart).padding(start = 18.px, bottom = 22.px).graphicsLayer { alpha = go.value; scaleX = .9f + .1f * go.value; scaleY = scaleX }
                        .size(64.px).background(TvColour.Ivory, CircleShape),
                    contentAlignment = Alignment.Center,
                ) { TvIcon(icon, 28.px, { TvColour.Ink }) }
                if (progress != null && progress > 0f) TvProgress(progress)
            }
            TvText(name, TvType.ui(23, FontWeight.SemiBold, 1.25), Modifier.padding(top = 16.px), maxLines = 1)
            TvText(line, TvType.ui(20, line = 1.35), colour = { ink.value }, maxLines = 1)
        }
    }
}

private val WIDE = 619.px
private const val REST_MS = 450L

/** Behind a picture that isn't there (yet) */
internal val Blank = Color(0xFF16161B)
private val Seen = Color(0x73000000)
private val Track = Color(0x99000000)
private val Badge = Color(0xE609090B)
private val Corner = Color(0xE009090B)
private val Under = Brush.verticalGradient(.38f to Color(0x0009090B), 1f to Color(0xD909090B))
