package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.StreamChoices
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import kotlinx.coroutines.delay

/**
 * Whose choice the stream for the TV is, asked by each Play while one is connected (`CastSessionSpec.lean`, `Chooser`): Vera's,
 * which then waits until it's sure of its pick, or the viewer's, from the list. It ends once, whatever ends it.
 */
@Stable
internal class CastChooser {
    enum class Step { OFF, ASKING, VERA }

    var step by mutableStateOf(Step.OFF)
        private set
    /** Which Play asks: each has its own time to wait */
    var number by mutableStateOf(0)
        private set
    val open get() = step != Step.OFF

    fun ask() {
        number++
        step = Step.ASKING
    }

    fun letVera() { if (step == Step.ASKING) step = Step.VERA }

    /** False: it was over already */
    fun end(): Boolean = open.also { step = Step.OFF }

    enum class Turn { WAIT, CAST, LIST }

    companion object {
        /** An addon that is slower than this isn't waited for, as with Just press Play */
        const val LATE_MS = 4_000L
        /** With nothing for the TV by then the list opens, which says who is still answering */
        const val TOO_LONG_MS = 15_000L

        /** What Vera does with what is known of the streams. [all]: every addon answered; [pick]: there's one the TV can play. */
        fun turn(step: Step, all: Boolean, late: Boolean, tooLong: Boolean, pick: Boolean): Turn = when {
            step != Step.VERA -> Turn.WAIT
            pick && (all || late) -> Turn.CAST
            !pick && (all || tooLong) -> Turn.LIST
            else -> Turn.WAIT
        }

        /** What stands under "Let Vera decide". [pick]: the stream it is, once that's sure. */
        fun words(step: Step, all: Boolean, pick: StreamOption?): String = when {
            pick != null -> listOf(pick.label, pick.sizeText).filter { !it.isNullOrBlank() }.joinToString(" · ").ifEmpty { BEST }
            all -> "None of these streams play on a TV"
            step == Step.VERA -> "Finding the best stream…"
            else -> BEST
        }

        private const val BEST = "The best stream for your TV"
    }
}

/** What the sheet shows of a [CastChooser], and what its rows do */
@Immutable
internal class CastChooserView(
    val under: String, val tv: String, val vera: String, val busy: Boolean, val can: Boolean,
    val onVera: () -> Unit, val onList: () -> Unit, val onClose: () -> Unit,
)

/** The question on screen: a title page asks it, and [CastLayer] draws it over the bars and the tabs */
internal object CastChoosing {
    var now by mutableStateOf<CastChooserView?>(null)
}

/** A title page's own [ask]: shows it, and says what came of it. [choices]: the streams of what Play was pressed for, as far as they're in. */
@Composable
internal fun CastChooserHost(
    ask: CastChooser, connected: Boolean, choices: StreamChoices?, under: String, tv: String,
    onCast: (StreamOption) -> Unit, onList: () -> Unit, onClose: () -> Unit,
) {
    val cast by rememberUpdatedState(onCast)
    val list by rememberUpdatedState(onList)
    val close by rememberUpdatedState(onClose)
    var late by remember(ask.number) { mutableStateOf(false) }
    var tooLong by remember(ask.number) { mutableStateOf(false) }
    LaunchedEffect(ask.number, ask.open) {
        if (!ask.open) return@LaunchedEffect
        delay(CastChooser.LATE_MS)
        late = true
        delay(CastChooser.TOO_LONG_MS - CastChooser.LATE_MS)
        tooLong = true
    }
    val all = choices?.settled == true
    val pick = choices?.castPicked
    val turn = CastChooser.turn(ask.step, all, late, tooLong, pick != null)
    LaunchedEffect(turn, pick) {
        when (turn) {
            CastChooser.Turn.WAIT -> {}
            CastChooser.Turn.CAST -> if (pick != null && ask.end()) cast(pick)
            CastChooser.Turn.LIST -> if (ask.end()) list()
        }
    }
    // (the TV went away while it was asked: nothing plays on the phone instead)
    LaunchedEffect(connected, ask.open) { if (!connected && ask.end()) close() }
    val mine = remember { arrayOfNulls<CastChooserView>(1) }
    SideEffect {
        val view = if (!ask.open) null else CastChooserView(
            under, tv, CastChooser.words(ask.step, all, pick.takeIf { all || late }), busy = ask.step == CastChooser.Step.VERA, can = pick != null || !all,
            onVera = ask::letVera, onList = { if (ask.end()) list() }, onClose = { if (ask.end()) close() },
        )
        if (view != null || CastChoosing.now === mine[0]) CastChoosing.now = view
        mine[0] = view
    }
    DisposableEffect(Unit) { onDispose { if (CastChoosing.now === mine[0]) CastChoosing.now = null } }
}

@Composable
internal fun CastChooserSheet(view: CastChooserView?) {
    // (while it slides away it keeps what it asked)
    val last = remember { arrayOf(view) }
    SideEffect { if (view != null) last[0] = view }
    val v = view ?: last[0] ?: return
    val title = "Play on ${v.tv}"
    CastSheetFrame(view != null, title, v.onClose) {
        Column(Modifier.fillMaxWidth().padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = 6.dp, bottom = VeraSpace.xs)) {
            Text(title, Modifier.semantics { heading() }, color = VeraTokens.TextPrimary, style = castHeading(18f), maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (v.under.isNotEmpty()) Text(v.under, Modifier.padding(top = 2.dp), color = VeraTokens.TextSecondary, style = castStyle(13f), maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        CastList {
            CastChooserRow(VeraUiIcons.Play, "Let Vera decide", v.vera, busy = v.busy, enabled = v.can && !v.busy, onClick = v.onVera)
            CastChooserRow(VeraUiIcons.Streams, "Choose a stream", "Pick one from the list yourself", onward = true, onClick = v.onList)
        }
    }
}

@Composable
private fun CastChooserRow(icon: ImageVector, name: String, detail: String, busy: Boolean = false, enabled: Boolean = true, onward: Boolean = false, onClick: () -> Unit) {
    val touch = rememberCastTouch()
    val rests = !enabled && !busy
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp).castTap(touch, null, enabled, scale = 1f, onClick = onClick)
            .castRing(touch, VeraRadius.Control, within = true)
            .drawBehind { drawRect(VeraTokens.Surface2, alpha = touch.pressed.value) }
            .graphicsLayer { alpha = if (rests) .5f else 1f }
            .padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Box(Modifier.size(VeraSize.icon), Alignment.Center) {
            if (busy) VeraCinemaArc(size = 20.dp) else Icon(icon, null, Modifier.size(VeraSize.icon), tint = touch.mix(VeraTokens.TextSecondary, VeraTokens.Ivory))
        }
        Column(Modifier.weight(1f)) {
            Text(name, color = touch.mix(VeraTokens.TextPrimary, VeraTokens.Ivory), style = castStyle(15f, FontWeight.SemiBold))
            Text(
                detail, Modifier.padding(top = 2.dp).then(if (busy) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier),
                color = VeraTokens.TextSecondary, style = castStyle(12.5f, line = 1.35f), maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
        }
        if (onward) Icon(VeraUiIcons.ChevronRight, null, Modifier.size(VeraSize.iconSmall), tint = VeraTokens.TextTertiary)
    }
}
