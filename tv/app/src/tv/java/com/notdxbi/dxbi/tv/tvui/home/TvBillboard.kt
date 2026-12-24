package com.notdxbi.dxbi.tv.tvui.home

import android.content.Context
import android.os.SystemClock
import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.home.BillboardRotation
import com.notdxbi.dxbi.tv.phone.ui.home.billboardKey
import com.notdxbi.dxbi.tv.phone.ui.home.billboardPick
import com.notdxbi.dxbi.tv.phone.ui.home.billboardStep
import com.notdxbi.dxbi.tv.phone.ui.home.billboardTurnWait
import com.notdxbi.dxbi.tv.phone.ui.home.billboardTurns
import com.notdxbi.dxbi.tv.phone.ui.home.freshBillboardStart
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.home.VeraLogoPick
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvPlay
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvGroup
import com.notdxbi.dxbi.tv.tvui.focus.TvItem
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvCircle
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvPicture
import com.notdxbi.dxbi.tv.tvui.parts.TvReadableLogo
import com.notdxbi.dxbi.tv.tvui.parts.tvReady
import com.notdxbi.dxbi.tv.tvui.parts.tvWide
import com.notdxbi.dxbi.tv.tvui.px
import com.notdxbi.dxbi.tv.tvui.title.TvStreams
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** The billboard's buttons, for the page's list of what the ring can reach */
internal val TvBillboardGroup = TvGroup("bb", TvAxis.X, listOf("bb-play", "bb-info", "bb-next").map { TvItem(it) }, remembers = true)

/** The billboard's height on the page: its picture and shade go on further, under the first row's heading */
internal val TvBillboardHigh = 668.px

/**
 * The billboard at the top of Home: one title at a time, from [slides], starting where the phone's does (the first
 * that isn't in Continue watching, [going]). It turns by itself every [seconds] (Settings, Home), never while
 * something is open over Home ([covered]), while it's off the screen ([shown]) or within that long of a key ([touched]:
 * when the last one was); nor with animations off or a screen reader on, as on the phone. Proved in
 * vera/proofs/TvHomeSpec.lean (`due`).
 */
@Composable
internal fun TvBillboard(slides: List<Title>, going: Set<String>, seconds: Int, covered: () -> Boolean, shown: () -> Boolean, touched: () -> Long, touch: () -> Unit) {
    val shell = LocalTvShell.current
    val context = LocalContext.current
    val calm = VeraCalm.current()
    // (kept by the title, not its place: the list is replaced several times as Home loads, VeraBillboard.kt)
    val start = freshBillboardStart(slides, going)
    var shownKey by rememberSaveable { mutableStateOf(slides.getOrNull(start)?.let(::billboardKey)) }
    var anchor by rememberSaveable { mutableIntStateOf(start) }
    var moved by rememberSaveable { mutableStateOf(false) }
    val seen = remember { HashMap<String, Title>() }
    val pick = billboardPick(slides, shownKey, anchor, seen)
    val title = pick.shown
    seen[billboardKey(title)] = title
    if (seen.size > 64) seen.keys.retainAll(slides.mapTo(HashSet(), ::billboardKey) + billboardKey(title))
    LaunchedEffect(slides) { if (pick.at >= 0 && pick.at != anchor) anchor = pick.at }
    // (Continue watching came after the billboard: its first title moves on only while nobody has seen or moved it)
    val since = remember { SystemClock.elapsedRealtime() }
    LaunchedEffect(slides, going) {
        if (!moved && SystemClock.elapsedRealtime() - since < FIRST_MS && going.isNotEmpty() && title.id in going) {
            val fresh = freshBillboardStart(slides, going)
            shownKey = billboardKey(slides[fresh])
            anchor = fresh
        }
    }
    // (a turn waits for the next title's picture and logo, so its words and its picture change together)
    val list by rememberUpdatedState(slides)
    var aim by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    var pressed by remember { mutableStateOf<Job?>(null) }
    fun next(): Title? {
        val from = aim?.let { k -> list.indexOfFirst { billboardKey(it) == k } }?.takeIf { it >= 0 }
            ?: billboardPick(list, shownKey, anchor, seen).at
        return list.getOrNull(billboardStep(list.size, from, anchor, 1))
    }
    fun show(t: Title) {
        val at = list.indexOfFirst { billboardKey(it) == billboardKey(t) }
        if (at < 0) return
        shownKey = billboardKey(t)
        anchor = at
    }

    // ---- turning by itself ----
    val reader = remember { context.getSystemService(AccessibilityManager::class.java)?.isTouchExplorationEnabled == true }
    val wait = billboardTurnWait(billboardTurns(BillboardRotation.Auto, reader, focused = false, covered = false, calm = calm), slides.size, seconds, false, 0)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var turned by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(wait, lifecycle) {
        val ms = (wait ?: return@LaunchedEffect) * 1000L
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            // (back on the screen: a whole wait first)
            turned = SystemClock.elapsedRealtime()
            while (true) {
                snapshotFlow { !covered() && shown() }.first { it }
                val now = SystemClock.elapsedRealtime()
                if (tvBillboardDue(now, touched(), turned, ms, covered(), shown())) {
                    val to = next()
                    if (to == null) {
                        delay(ms)
                        continue
                    }
                    val key = touched()
                    tvBillboardReady(context, to)
                    // (not when a key came, or something opened, while it loaded)
                    if (touched() == key && !covered() && shown()) show(to)
                    turned = SystemClock.elapsedRealtime()
                } else delay((maxOf(touched(), turned) + ms - now).coerceIn(50L, ms))
            }
        }
    }
    // (the next title's picture and logo, ready before it shows)
    val coming = slides.getOrNull(billboardStep(slides.size, pick.at, anchor, 1))
    LaunchedEffect(coming?.let(::billboardKey)) { coming?.let { tvBillboardReady(context, it) } }

    Box(Modifier.fillMaxWidth().height(TvBillboardHigh)) {
        // (its picture to the right, under two shades: they go on below the billboard, under the first row)
        val picture = tvWide(title)
        Box(Modifier.align(Alignment.TopEnd).wrapContentSize(Alignment.TopEnd, unbounded = true).requiredSize(ART_W.px, ART_H.px)) {
            Crossfade(picture, Modifier.fillMaxSize(), tween(if (calm) 0 else FADE_MS, easing = VeraMotion.EaseOut), label = "tvBillboard") { url ->
                TvPicture(url, Modifier.fillMaxSize(), align = Top20, width = ART_W, height = ART_H)
            }
        }
        Box(Modifier.align(Alignment.TopStart).wrapContentSize(Alignment.TopStart, unbounded = true).requiredSize(1920.px, SHADE_H.px).drawBehind {
            drawRect(Across)
            drawRect(Brush.verticalGradient(0f to Clear, .54f to Clear, .8f to Ground80, .89f to TvColour.Ground, 1f to TvColour.Ground, startY = 0f, endY = size.height))
        })
        Column(Modifier.align(Alignment.BottomStart).padding(start = 72.px, bottom = 52.px).width(760.px)) {
            TvReadableLogo(title, picture, 76, Modifier.padding(bottom = 26.px).size(560.px, 190.px))
            Facts(title)
            val words = title.description?.trim().orEmpty()
            TvText(words, TvType.ui(25, line = 1.45), TvColour.Text, Modifier.padding(top = 16.px, bottom = 30.px).widthIn(max = 720.px), maxLines = 2)
            TvCluster("bb", TvAxis.X, remembers = true) {
                Row(horizontalArrangement = Arrangement.spacedBy(20.px), verticalAlignment = Alignment.CenterVertically) {
                    val play = { touch(); shell.play(TvPlay(title)) }
                    TvButton("bb-play", "Play", play, icon = TvIcons.Play, primary = true, hold = { touch(); shell.host.open(TvStreams(TvPlay(title))) })
                    TvButton("bb-info", "More info", { touch(); shell.openTitle(title) })
                    TvCircle("bb-next", TvIcons.Chevron, "Next pick", {
                        touch()
                        moved = true
                        val to = next()
                        if (to != null) {
                            aim = billboardKey(to)
                            pressed?.cancel()
                            pressed = scope.launch {
                                tvBillboardReady(context, to)
                                show(to)
                                if (aim == billboardKey(to)) aim = null
                            }
                        }
                    }, named = false)
                    if (slides.size > 1) Dots(slides.size, pick.at)
                }
            }
        }
    }
}

@Composable
private fun Facts(title: Title) {
    val facts = tvFacts(title)
    if (facts.isEmpty()) return
    Row(horizontalArrangement = Arrangement.spacedBy(26.px)) {
        for ((fact, strong) in facts) {
            TvText(fact, TvType.ui(23, if (strong) FontWeight.SemiBold else FontWeight.Medium), if (strong) TvColour.Text else TvColour.Text2, maxLines = 1)
        }
    }
}

/** Which title of how many: [at] -1, one the list has since dropped, lights none */
@Composable
private fun Dots(count: Int, at: Int) {
    Row(Modifier.padding(start = 16.px), horizontalArrangement = Arrangement.spacedBy(10.px)) {
        repeat(count) { i -> Box(Modifier.size(9.px).background(if (i == at) TvColour.Ivory else Dot, CircleShape)) }
    }
}

/** A place for the billboard while it's on its way */
@Composable
internal fun TvBillboardComing() {
    Box(Modifier.fillMaxWidth().height(TvBillboardHigh))
}

private const val ART_W = 1500
private const val ART_H = 720
private const val SHADE_H = 850
private const val FADE_MS = 400
/** How long after Home opens Continue watching may still move the first title on */
private const val FIRST_MS = 3_000L
private val Top20 = BiasAlignment(0f, -.6f)
private val Clear = Color(0x0009090B)
private val Ground80 = Color(0xCC09090B)
private val Dot = Color(0x59FFFFFF)
private val Across = Brush.horizontalGradient(
    0f to TvColour.Ground, .22f to TvColour.Ground, .38f to Color(0xD909090B), .58f to Color(0x6609090B), .78f to Clear, 1f to Clear,
    startX = 0f, endX = Float.POSITIVE_INFINITY,
)

/** Loads [title]'s picture, chooses its logo and loads that, up to READY_MS: what a turn waits for */
private suspend fun tvBillboardReady(context: Context, title: Title) {
    val picture = tvWide(title)
    withTimeoutOrNull(READY_MS) {
        coroutineScope {
            if (picture != null) launch { tvReady(context, picture, ART_W, ART_H) }
            if (title.logo != null) launch {
                // (none: its name is shown)
                val logo = VeraLogoPick.choose(context, title, picture, TvColour.Ground, wide = true).logo ?: return@launch
                SingletonImageLoader.get(context).execute(ImageRequest.Builder(context).data(logo).build())
            }
        }
    }
}

private const val READY_MS = 1_500L
