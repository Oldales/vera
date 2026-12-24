package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.graphicsLayer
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
import kotlinx.coroutines.delay

/**
 * Which quality goes to the TV, asked by each Play while one is connected (`CastSessionSpec.lean`, `Chooser`). Vera picks the
 * stream in it, once it's sure of the best one; the list is there for who wants a certain file. It ends once, whatever ends it.
 */
@Stable
internal class CastChooser {
    var open by mutableStateOf(false)
        private set
    /** The quality tapped, while its stream is waited for */
    var picked by mutableStateOf<Int?>(null)
        private set
    /** Which Play asks: each has its own time to wait */
    var number by mutableStateOf(0)
        private set

    fun ask() {
        number++
        picked = null
        open = true
    }

    fun pick(quality: Int) { if (open) picked = quality }

    /** Nothing came in the quality tapped: the question is back */
    fun again() { picked = null }

    /** False: it was over already */
    fun end(): Boolean = open.also { open = false; picked = null }

    enum class Turn { WAIT, CAST, AGAIN }

    /** One row: a quality, and what Vera would play in it once that's sure. [best]: Vera's own pick is in it. */
    data class Quality(val res: Int, val name: String, val detail: String, val best: Boolean, val busy: Boolean, val can: Boolean)

    companion object {
        /** An addon that is slower than this isn't waited for, as with Just press Play */
        const val LATE_MS = 4_000L
        /** With nothing in the quality tapped by then, its row says so */
        const val TOO_LONG_MS = 15_000L

        /** Always there, so nothing moves under a finger as streams come in */
        private val QUALITIES = listOf(2160, 1080, 720)

        /**
         * What Vera does with what is known of the streams. [all]: every addon answered; [pick]: there's one for the TV in the
         * quality tapped; [sure]: nothing still to come can beat it.
         */
        fun turn(picked: Boolean, all: Boolean, late: Boolean, tooLong: Boolean, pick: Boolean, sure: Boolean = false): Turn = when {
            !picked -> Turn.WAIT
            pick && (all || late || sure) -> Turn.CAST
            !pick && (all || tooLong) -> Turn.AGAIN
            else -> Turn.WAIT
        }

        /** The best stream for the TV in [quality] */
        fun best(choices: StreamChoices?, quality: Int): StreamOption? {
            if (choices == null) return null
            return choices.castPicked?.takeIf { it.res == quality } ?: choices.castQualities.mapNotNull { choices.items.getOrNull(it) }.firstOrNull { it.res == quality }
        }

        /** Vera's own pick, when nothing still to come can beat it (Just press Play's early start). Says nothing of the other qualities. */
        fun surePick(choices: StreamChoices?): StreamOption? = choices?.castPicked?.takeIf { choices.settled && choices.pick == choices.castPick }

        /** The rows. Vera's own pick has one too when it's in none of the usual qualities (an old film in SD). */
        fun qualities(choices: StreamChoices?, picked: Int?, all: Boolean, late: Boolean, tooLong: Boolean): List<Quality> {
            val sure = surePick(choices)
            val top = if (all || late) choices?.castPicked else sure
            val more = listOfNotNull(top?.res?.takeIf { it !in QUALITIES })
            return (QUALITIES + more).sortedDescending().map { res ->
                val pick = best(choices, res)
                val busy = picked == res
                val over = pick == null && (all || tooLong)
                val name = when (res) { 2160 -> "4K"; 0 -> "Unknown quality"; in 1..719 -> "SD"; else -> "${res}p" }
                Quality(res, name, words(choices, res, pick.takeIf { all || late || it === sure }, over, busy), best = top?.res == res, busy = busy, can = !over)
            }
        }

        private fun words(choices: StreamChoices?, res: Int, pick: StreamOption?, over: Boolean, busy: Boolean): String {
            val there = choices?.items.orEmpty().filter { it.res == res }
            return when {
                pick != null -> listOfNotNull(if (pick.dv) "Dolby Vision" else if (pick.hdr) "HDR" else null, pick.sizeText).joinToString(" · ").ifEmpty { "Ready to play" }
                !over -> if (busy) "Finding the best stream…" else "Looking…"
                there.isEmpty() -> "None found"
                there.none { it.castable && !it.torrent } -> "None that play on a TV"
                else -> "None that Vera would pick"
            }
        }
    }
}

/** What the sheet shows of a [CastChooser], and what its rows do */
@Immutable
internal class CastChooserView(
    val under: String, val tv: String, val qualities: List<CastChooser.Quality>,
    val onQuality: (Int) -> Unit, val onList: () -> Unit, val onClose: () -> Unit,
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
    val all = choices?.allIn == true
    val picked = ask.picked
    val pick = picked?.let { CastChooser.best(choices, it) }
    val turn = CastChooser.turn(picked != null, all, late, tooLong, pick != null, sure = pick != null && pick === CastChooser.surePick(choices))
    LaunchedEffect(turn, picked, pick) {
        when (turn) {
            CastChooser.Turn.WAIT -> {}
            CastChooser.Turn.CAST -> if (pick != null && ask.end()) cast(pick)
            CastChooser.Turn.AGAIN -> ask.again()
        }
    }
    // (the TV went away while it was asked: nothing plays on the phone instead)
    LaunchedEffect(connected, ask.open) { if (!connected && ask.end()) close() }
    val mine = remember { arrayOfNulls<CastChooserView>(1) }
    SideEffect {
        val view = if (!ask.open) null else CastChooserView(
            under, tv, CastChooser.qualities(choices, picked, all, late, tooLong),
            onQuality = ask::pick, onList = { if (ask.end()) list() }, onClose = { if (ask.end()) close() },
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
        // (the way to the list stays in sight when the qualities scroll)
        Box(Modifier.weight(1f, fill = false)) {
            CastList { v.qualities.forEach { q -> key(q.res) { CastQualityRow(q) { v.onQuality(q.res) } } } }
        }
        CastTextButton("Choose a stream", Modifier.align(Alignment.CenterHorizontally), onClick = v.onList)
    }
}

@Composable
private fun CastQualityRow(q: CastChooser.Quality, onClick: () -> Unit) {
    val touch = rememberCastTouch()
    Row(
        Modifier.fillMaxWidth().heightIn(min = 60.dp).castTap(touch, null, q.can && !q.busy, scale = 1f, onClick = onClick)
            .castRing(touch, VeraRadius.Control, within = true)
            .drawBehind { drawRect(VeraTokens.Surface2, alpha = touch.pressed.value) }
            .graphicsLayer { alpha = if (q.can) 1f else .5f }
            .padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                Text(q.name, Modifier.alignByBaseline().weight(1f, fill = false), color = touch.mix(VeraTokens.TextPrimary, VeraTokens.Ivory), style = castStyle(16f, FontWeight.SemiBold))
                if (q.best) Text("Best match", Modifier.alignByBaseline(), color = VeraTokens.BrandAmber, style = castStyle(11f, FontWeight.SemiBold), maxLines = 1)
            }
            Text(
                q.detail, Modifier.padding(top = 2.dp).then(if (q.busy) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier),
                color = VeraTokens.TextSecondary, style = castStyle(12.5f, line = 1.35f, digits = true), maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
        }
        Box(Modifier.size(VeraSize.icon), Alignment.Center) { if (q.busy) VeraCinemaArc(size = 20.dp) }
    }
}
