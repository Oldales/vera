package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Dp
import com.notdxbi.dxbi.tv.phone.Continue
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.library.VeraLibraryCategories
import com.notdxbi.dxbi.tv.phone.ui.library.veraCanCategorise
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTitleMarks
import com.notdxbi.dxbi.tv.phone.ui.shared.veraEpisode
import com.notdxbi.dxbi.tv.phone.ui.shared.veraHideTitle
import com.notdxbi.dxbi.tv.phone.ui.shared.veraHoldShowsWatched
import com.notdxbi.dxbi.tv.phone.ui.shared.veraKeepInList
import com.notdxbi.dxbi.tv.phone.ui.shared.veraMarkWatched
import com.notdxbi.dxbi.tv.phone.ui.shared.veraTitleMarks
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvPlay
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvBox
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.px
import com.notdxbi.dxbi.tv.tvui.title.TvStreams
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

/** A card OK was held on, as it's seen: [picture] is lifted off the page while its menu is open. [logo]: with its name over it. */
internal class TvHeld(val title: Title, val id: String, val width: Dp, val height: Dp, val corner: Dp, val picture: String?, val logo: Boolean)

/**
 * What can be done with a title, beside its card. [at]: where the card is. [who]: whose it was as OK was held.
 * [going]: what it's going on with, from Continue watching. [here]: opened on the title's own page.
 */
internal class TvHoldMenu(val held: TvHeld, val at: TvBox?, val who: String?, val going: Continue? = null, val here: Boolean = false) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = Hold(key, leaving, this)
}

@Composable
private fun Hold(key: Int, leaving: Boolean, menu: TvHoldMenu) {
    val shell = LocalTvShell.current
    val host = shell.host
    val stremio = shell.stremio
    val title = menu.held.title
    var marks by remember { mutableStateOf<VeraTitleMarks?>(null) }
    // (no guess at what's saved while the library is coming: asked again until it's there)
    var asked by remember { mutableIntStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(asked) {
        failed = false
        while (marks == null) {
            try {
                marks = stremio.veraTitleMarks(menu.who, title)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                failed = true
                return@LaunchedEffect
            }
            if (marks == null) delay(AGAIN_MS)
        }
    }
    TvReadCategories(menu.who)
    val categories by VeraLibraryCategories.state.collectAsState()
    val inCategories = categories.takeIf { it.viewer == menu.who }?.list.orEmpty().filter { title.id in it.ids }.joinToString(", ") { it.name }
    // (one thing at a time: a second OK on a line waits for the first one's answer)
    var busy by remember { mutableStateOf(false) }
    fun act(failed: String, what: suspend () -> Boolean) {
        if (busy) return
        busy = true
        shell.finish {
            try {
                if (!what() && stremio.viewer.value?.id == menu.who) shell.say(failed)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (stremio.viewer.value?.id == menu.who) shell.say(failed)
            } finally {
                busy = false
            }
        }
    }
    fun marked(act: (VeraTitleMarks) -> Unit) {
        marks?.let { return act(it) }
        shell.say(if (failed) "Couldn't load your library. Try again." else "Your library is still loading. Try again in a moment.")
        if (failed) asked++
    }
    // (marked by this menu: taking it back is an undo, which is also right before the library has the title)
    var seen by remember { mutableStateOf(false) }
    val removed = title.id in shell.removed
    val hidden = "${title.type}:${title.id}" in shell.gone
    // (taken out for real once the menu is gone: until then Undo only has to say so)
    DisposableEffect(Unit) { onDispose { shell.settleRemoved(menu.who, title) } }

    val watched = marks?.watched ?: title.watched
    val inList = marks?.inList ?: title.inLibrary
    val play = TvPlay(title, menu.going?.videoId.takeIf { !removed })
    val resume = menu.going?.takeIf { !removed }?.let { going -> going.veraEpisode()?.let { (season, episode) -> "Resume S$season · E$episode" } ?: "Resume" }
    TvPlace(key, start = "h-play") {
        HoldCard(leaving, host::close, menu.held, menu.at, line = listOfNotNull(tvMeta(title).ifEmpty { null }, "Watched".takeIf { watched }).joinToString(" · ")) {
            TvCluster("hm", TvAxis.Y) {
                TvLine("h-play", resume ?: "Play", { shell.play(play) }, icon = TvIcons.Play, place = TvLineIn.HOLD)
                if (!menu.here) TvLine("h-open", "More info", { shell.openTitle(title) }, icon = TvIcons.Info, place = TvLineIn.HOLD)
                TvLine("h-str", "Choose a stream", { host.update(host.nav.close().open(TvStreams(play))) }, icon = TvIcons.Streams, place = TvLineIn.HOLD)
                TvHairline(Modifier.padding(horizontal = 26.px, vertical = 8.px))
                TvLine("h-list", if (inList) "In My List" else "Add to My List", {
                    marked { now ->
                        act("Couldn't change My List. Try again.") {
                            stremio.veraKeepInList(menu.who, title, !now.inList).also { if (it) marks = marks?.copy(inList = !now.inList) }
                        }
                    }
                }, icon = if (inList) TvIcons.Check else TvIcons.Add, place = TvLineIn.HOLD)
                if (veraHoldShowsWatched(title.veraOpenVideoId)) TvLine("h-seen", if (watched) "Mark as not watched" else "Mark as watched", {
                    marked { now ->
                        act("Couldn't change watched status. Try again.") {
                            // (marked where it is; on the title's own page only when it can't be)
                            val undo = now.watched && seen
                            val done = stremio.veraMarkWatched(menu.who, title, !now.watched, undo)
                            val open = !done && !undo && stremio.viewer.value?.id == menu.who && host.nav.top?.key == key
                            if (done) {
                                marks = marks?.copy(watched = !now.watched)
                                seen = !now.watched
                            }
                            if (open) shell.openTitle(title)
                            done || open
                        }
                    }
                }, icon = if (watched) TvIcons.Undo else TvIcons.Seen, place = TvLineIn.HOLD)
                if (veraCanCategorise(title, menu.who)) TvLine("h-cat", "Add to a category", {
                    marked { host.open(TvCategories(title, menu.who, inList = { marks?.inList == true }, joined = { marks = marks?.copy(inList = true) })) }
                }, icon = TvIcons.Category, sub = inCategories.ifEmpty { null }, place = TvLineIn.HOLD)
                if (menu.going != null || !menu.here) TvHairline(Modifier.padding(horizontal = 26.px, vertical = 8.px))
                if (menu.going != null) TvLine("h-cw", if (removed) "Undo" else "Remove from Continue watching", {
                    if (removed) shell.removed -= title.id else shell.removed += title.id
                }, icon = if (removed) TvIcons.Undo else TvIcons.Close, place = TvLineIn.HOLD)
                if (!menu.here) TvLine("h-hide", if (hidden) "Undo" else "Don't suggest this", {
                    val key = "${title.type}:${title.id}"
                    act(if (hidden) "Couldn't undo. Try again in a moment." else "Couldn't hide the title. Try again.") {
                        stremio.veraHideTitle(menu.who, title, !hidden).also {
                            if (it && stremio.viewer.value?.id == menu.who) {
                                if (hidden) shell.gone -= key else shell.gone += key
                                stremio.refreshExtras()
                            }
                        }
                    }
                }, icon = if (hidden) TvIcons.Undo else TvIcons.Hide, place = TvLineIn.HOLD)
            }
        }
    }
}

/** The card, lifted, and beside it the menu: to its right, or its left when there's no room. */
@Composable
internal fun HoldCard(leaving: Boolean, out: () -> Unit, held: TvHeld, at: TvBox?, line: String, lines: @Composable () -> Unit) {
    val shown = tvShown(leaving, 160)
    val lift = tvShown(leaving = false, 200)
    val wide = held.width.px
    val high = held.height.px
    val left = at?.left?.roundToInt() ?: 710
    val top = (at?.top?.roundToInt() ?: 300).coerceIn(56, 1080 - 56 - high)
    val right = left + wide + SIDE + WIDTH <= 1872
    Box(Modifier.fillMaxSize().graphicsLayer { alpha = shown.value }) {
        TvBehind(SoftDim, leaving, out)
        if (at != null) Box(
            Modifier.offset(left.px, top.px).graphicsLayer {
                scaleX = 1 + .045f * lift.value
                scaleY = scaleX
            }.size(held.width, held.height).shadow(40.px, RoundedCornerShape(held.corner)).clip(RoundedCornerShape(held.corner)).background(Blank),
        ) {
            TvPicture(held.picture, width = held.width.px, height = held.height.px)
            if (held.logo) TvNamed(held.title)
        }
        Column(
            Modifier.layout { measurable, constraints ->
                val card = measurable.measure(constraints.copy(minWidth = 0, minHeight = 0))
                val x = if (right) left + wide + SIDE else (left - SIDE - WIDTH).coerceAtLeast(48)
                val last = 1040.px.roundToPx() - card.height
                val y = (top - 8).px.roundToPx().coerceAtMost(last).coerceAtLeast(40.px.roundToPx())
                layout(constraints.maxWidth, constraints.maxHeight) { card.place(x.px.roundToPx(), y) }
            }.graphicsLayer {
                transformOrigin = TransformOrigin(if (right) 0f else 1f, .2f)
                scaleX = .9f + .1f * lift.value
                scaleY = scaleX
            }.width(WIDTH.px).shadow(36.px, RoundedCornerShape(32.px)).background(TvColour.Surface, RoundedCornerShape(32.px))
                .border(2.px, Edge, RoundedCornerShape(32.px)).pointerInput(Unit) { detectTapGestures { } }.padding(12.px),
        ) {
            Column(Modifier.padding(start = 26.px, end = 26.px, top = 20.px, bottom = 18.px)) {
                TvText(held.title.name, TvType.heading(32).copy(lineHeight = TvType.ui(32, line = 1.2).lineHeight), maxLines = 1)
                TvText(line, TvType.ui(21), TvColour.Text2, Modifier.padding(top = 4.px), maxLines = 1)
            }
            TvHairline(Modifier.padding(start = 26.px, end = 26.px, bottom = 8.px))
            lines()
        }
    }
}

/** Back to the mockup's pixels */
private val Dp.px: Int get() = (value * 2).roundToInt()

private const val AGAIN_MS = 1000L
private const val WIDTH = 560
private const val SIDE = 34
private val SoftDim = Color(0x9409090B)
private val Edge = Color(0x1AFFFFFF)
