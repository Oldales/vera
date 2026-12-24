package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Icon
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.StreamChoices
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import kotlinx.coroutines.delay

/**
 * Which quality goes to the TV, asked by each Play while one is connected (`CastSessionSpec.lean`, `Chooser`). Vera picks the
 * stream in it, once it's sure of the best one. With [own] a tap opens the list in that quality instead. It ends once, whatever ends it.
 */
@Stable
internal class CastChooser {
    var open by mutableStateOf(false)
        private set
    /** The quality tapped, while its stream is waited for */
    var picked by mutableStateOf<Int?>(null)
        private set
    /** "Choose the stream myself" is ticked. Each Play asks without it. */
    var own by mutableStateOf(false)
        private set
    /** Which Play asks: each has its own time to wait */
    var number by mutableStateOf(0)
        private set

    fun ask() {
        number++
        picked = null
        own = false
        open = true
    }

    /** A quality for Vera to find a stream in. With [own] the list has it instead ([CastChooserHost]). */
    fun pick(quality: Int) { if (open && !own) picked = quality }

    /** The tick. A stream Vera was looking for is called off. */
    fun choose(own: Boolean) {
        if (!open) return
        this.own = own
        picked = null
    }

    /** Nothing came in the quality tapped: the question is back */
    fun again() { picked = null }

    /** False: it was over already */
    fun end(): Boolean = open.also { open = false; picked = null }

    enum class Turn { WAIT, CAST, AGAIN }

    /** One row: a quality, and what Vera would play in it once that's sure, or how many streams there are to choose from. [best]: Vera's own pick is in it. */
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
        fun best(choices: StreamChoices?, quality: Int): StreamOption? = choices?.castBest { it.res == quality }

        /** Vera's own pick, when nothing still to come can beat it (Just press Play's early start). Says nothing of the other qualities. */
        fun surePick(choices: StreamChoices?): StreamOption? = choices?.castPicked?.takeIf { choices.settled && choices.pick == choices.castPick }

        /**
         * The rows. Vera's own pick has one too when it's in none of the usual qualities (an old film in SD), and so has whatever
         * there is when the usual ones are all empty. The tick ([own]) never adds a row or takes one away.
         */
        fun qualities(choices: StreamChoices?, picked: Int?, all: Boolean, late: Boolean, tooLong: Boolean, own: Boolean = false): List<Quality> {
            val sure = surePick(choices)
            val top = if (all || late) choices?.castPicked else sure
            val items = choices?.items.orEmpty()
            val others = if ((all || tooLong) && items.none { it.res in QUALITIES }) items.map { it.res }.sortedDescending() else emptyList()
            val more = (listOfNotNull(top?.res) + others).filter { it !in QUALITIES }.distinctBy { StreamOption.qualityOf(it) }
            return (QUALITIES + more).sortedDescending().map { res ->
                val quality = StreamOption.qualityOf(res)
                val there = items.filter { it.quality == quality }
                val pick = best(choices, res)
                val busy = picked == res
                val over = (if (own) there.isEmpty() else pick == null) && (all || tooLong)
                val detail = if (own) count(there, over) else words(there, pick.takeIf { all || late || it === sure }, over, busy)
                Quality(res, if (res == 0) "Unknown quality" else quality, detail, best = top?.res == res, busy = busy, can = !over)
            }
        }

        private fun count(there: List<StreamOption>, over: Boolean) = when {
            there.isNotEmpty() -> (if (there.size == 1) "1 stream" else "${there.size} streams") + if (there.none { it.forTv }) " · phone only" else ""
            over -> "None found"
            else -> "Looking…"
        }

        private fun words(there: List<StreamOption>, pick: StreamOption?, over: Boolean, busy: Boolean): String {
            return when {
                pick != null -> listOfNotNull(if (pick.dv) "Dolby Vision" else if (pick.hdr) "HDR" else null, pick.sizeText).joinToString(" · ").ifEmpty { "Ready to play" }
                !over -> if (busy) "Finding the best stream…" else "Looking…"
                there.isEmpty() -> "None found"
                there.none { it.forTv } -> "None that play on a TV"
                else -> "None that Vera would pick"
            }
        }
    }
}

/** What the sheet shows of a [CastChooser], and what its rows do */
@Immutable
internal class CastChooserView(
    val under: String, val tv: String, val qualities: List<CastChooser.Quality>, val own: Boolean,
    val onQuality: (Int) -> Unit, val onOwn: (Boolean) -> Unit, val onClose: () -> Unit,
)

/** The question on screen: a title page asks it, and [CastLayer] draws it over the bars and the tabs */
internal object CastChoosing {
    var now by mutableStateOf<CastChooserView?>(null)
}

/**
 * A title page's own [ask]: shows it, and says what came of it. [choices]: the streams of what Play was pressed for, as far as
 * they're in. [onList]: the list is to open, in this quality (`StreamOption.quality`).
 */
@Composable
internal fun CastChooserHost(
    ask: CastChooser, connected: Boolean, choices: StreamChoices?, under: String, tv: String,
    onCast: (StreamOption) -> Unit, onList: (String) -> Unit, onClose: () -> Unit,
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
    // (read here: in the SideEffect alone a tick wouldn't draw anything)
    val own = ask.own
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
            under, tv, CastChooser.qualities(choices, picked, all, late, tooLong, own), own,
            onQuality = { if (!ask.own) ask.pick(it) else if (ask.end()) list(StreamOption.qualityOf(it)) },
            onOwn = ask::choose, onClose = { if (ask.end()) close() },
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
        // (the tick stays in sight when the qualities scroll)
        Box(Modifier.weight(1f, fill = false)) {
            CastList { v.qualities.forEach { q -> key(q.res) { CastQualityRow(q, v.own) { v.onQuality(q.res) } } } }
        }
        CastOwnRow(v.own, v.onOwn)
    }
}

/** "Choose the stream myself": what a tap on a quality does, so it's under them and smaller */
@Composable
private fun CastOwnRow(on: Boolean, onChange: (Boolean) -> Unit) {
    val touch = rememberCastTouch()
    val view = LocalView.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = VeraSize.touch)
            .toggleable(on, interactionSource = touch.source, indication = null, role = Role.Checkbox) {
                VeraHaptics.tick(view)
                onChange(it)
            }
            .castRing(touch, VeraRadius.Control, within = true)
            .drawBehind {
                drawRect(VeraTokens.Surface2, alpha = touch.pressed.value)
                val side = VeraSpace.gutter.toPx()
                drawRect(VeraTokens.Hairline, Offset(side, 0f), Size(size.width - 2 * side, 1.dp.toPx()))
            }
            .padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
    ) {
        Checkbox(
            on, null,
            colors = CheckboxDefaults.colors(checkedColor = VeraTokens.BrandAmber, checkmarkColor = VeraTokens.OnAccent, uncheckedColor = VeraTokens.TextSecondary),
        )
        Text("Choose the stream myself", Modifier.weight(1f), color = VeraTokens.TextPrimary, style = castStyle(14f, FontWeight.Medium))
    }
}

@Composable
private fun CastQualityRow(q: CastChooser.Quality, own: Boolean, onClick: () -> Unit) {
    val touch = rememberCastTouch()
    Row(
        Modifier.fillMaxWidth().heightIn(min = 60.dp).castTap(touch, null, q.can && !q.busy, scale = 1f, does = if (own) "show its streams" else "play", onClick = onClick)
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
        // (what a tap does: it plays, or goes on to the list)
        Box(Modifier.size(VeraSize.icon), Alignment.Center) {
            if (q.busy) VeraCinemaArc(size = 20.dp)
            else if (q.can) Icon(if (own) VeraUiIcons.ChevronRight else VeraUiIcons.Play, null, Modifier.size(VeraSize.iconSmall), tint = touch.mix(VeraTokens.TextSecondary, VeraTokens.Ivory))
        }
    }
}
