package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvHost
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.delay

/** How far something open over the page has come in: 0 to 1, and back to 0 as it's [leaving]. */
@Composable
internal fun tvShown(leaving: Boolean, ms: Int): Animatable<Float, AnimationVector1D> {
    val calm = VeraCalm.current()
    val shown = remember { Animatable(if (calm) 1f else 0f) }
    LaunchedEffect(leaving) {
        shown.animateTo(if (leaving) 0f else 1f, tween(if (calm) 0 else if (leaving) TvHost.CLOSE_MS.toInt() else ms, easing = VeraMotion.EaseOut))
    }
    return shown
}

/** What's behind something open: nothing to see (no [dim]) or dark, and a tap on it closes what's open, once. */
@Composable
internal fun TvBehind(dim: Color?, leaving: Boolean, out: () -> Unit) {
    Box(Modifier.fillMaxSize().then(if (dim != null) Modifier.background(dim) else Modifier).pointerInput(leaving, out) { detectTapGestures { if (!leaving) out() } })
}

/** (a tap on the card itself isn't one outside it) */
private fun Modifier.card(corner: Dp) = this
    .shadow(24.dp, RoundedCornerShape(corner))
    .background(TvColour.Surface, RoundedCornerShape(corner))
    .border(1.px, TvColour.Line, RoundedCornerShape(corner))
    .pointerInput(Unit) { detectTapGestures { } }

/** A dialog. [top]: from the top of the screen, as the mockup places them. */
@Composable
internal fun TvDialog(leaving: Boolean, out: () -> Unit, width: Dp = 940.px, top: Dp = 210.px, content: @Composable ColumnScope.() -> Unit) {
    val shown = tvShown(leaving, 160)
    Box(Modifier.fillMaxSize().graphicsLayer { alpha = shown.value }) {
        TvBehind(TvColour.Dim, leaving, out)
        Column(Modifier.align(Alignment.TopCenter).padding(top = top).width(width).card(18.dp).padding(48.px), content = content)
    }
}

/** A small menu, at its place on the page */
@Composable
internal fun TvMenu(leaving: Boolean, out: () -> Unit, place: BoxScope.() -> Modifier, content: @Composable ColumnScope.() -> Unit) {
    val shown = tvShown(leaving, 140)
    Box(Modifier.fillMaxSize().graphicsLayer { alpha = shown.value }) {
        TvBehind(null, leaving, out)
        Column(place().card(15.dp).padding(start = 12.px, end = 12.px, top = 20.px, bottom = 12.px), content = content)
    }
}

/** The panel that slides in from the right. [long]: its [content] is a [TvColumn][com.notdxbi.dxbi.tv.tvui.focus.TvColumn], which scrolls by itself. */
@Composable
internal fun TvDrawer(
    leaving: Boolean,
    out: () -> Unit,
    title: String,
    sub: String? = null,
    wide: Boolean = false,
    long: Boolean = false,
    footer: (@Composable RowScope.() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shown = tvShown(leaving, 160)
    val slid = tvShown(leaving = false, 240)
    Box(Modifier.fillMaxSize().graphicsLayer { alpha = shown.value }) {
        TvBehind(TvColour.Dim, leaving, out)
        Column(
            Modifier.align(Alignment.CenterEnd).padding(28.px).graphicsLayer { translationX = (1 - slid.value) * 80.px.toPx() }
                .width(if (wide) 820.px else 640.px).fillMaxHeight().card(18.dp).padding(top = 44.px),
        ) {
            Column(Modifier.padding(start = 48.px, end = 48.px, bottom = 24.px), verticalArrangement = Arrangement.spacedBy(8.px)) {
                TvText(title, TvType.heading(40))
                if (sub != null) TvText(sub, TvType.ui(22), TvColour.Text2)
            }
            Column(Modifier.weight(1f).then(if (long) Modifier else Modifier.verticalScroll(rememberScrollState()).padding(start = 48.px, end = 48.px, top = 6.px, bottom = 60.px)), content = content)
            if (footer != null) {
                TvHairline()
                Row(Modifier.padding(start = 48.px, end = 48.px, top = 22.px, bottom = 32.px), horizontalArrangement = Arrangement.spacedBy(16.px), content = footer)
            }
        }
    }
}

@Composable
internal fun TvHairline(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().height(1.px).background(TvColour.Hairline))
}

/** A few words at the bottom of the screen that go by themselves. One at a time: the newest. */
@Stable
internal class TvToast {
    class Said(val text: String, val ms: Long)

    var said by mutableStateOf<Said?>(null)
        private set

    fun say(text: String, ms: Long = SHOWN_MS) {
        said = Said(text, ms)
    }

    fun gone(what: Said) {
        if (said === what) said = null
    }

    companion object {
        const val SHOWN_MS = 2200L
    }
}

@Composable
internal fun BoxScope.TvToastPlace(toast: TvToast) {
    val calm = VeraCalm.current()
    val shown = remember { Animatable(0f) }
    // (the words stay while they fade)
    var last by remember { mutableStateOf("") }
    val said = toast.said
    LaunchedEffect(said) {
        val fade = tween<Float>(if (calm) 0 else 180, easing = VeraMotion.EaseOut)
        if (said == null) {
            shown.animateTo(0f, fade)
            last = ""
        } else {
            last = said.text
            shown.animateTo(1f, fade)
            delay(said.ms)
            toast.gone(said)
        }
    }
    if (last.isEmpty()) return
    Box(
        Modifier.align(Alignment.BottomCenter).padding(bottom = 64.px)
            .graphicsLayer {
                alpha = shown.value
                translationY = (1 - shown.value) * 20.px.toPx()
            }
            .background(TvColour.Ivory, RoundedCornerShape(50)).padding(horizontal = 34.px, vertical = 18.px)
            .semantics { liveRegion = LiveRegionMode.Polite },
    ) { TvText(last, TvType.ui(24, FontWeight.SemiBold), TvColour.Ink, maxLines = 1) }
}
