package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.coerceAtMost
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.max
import androidx.compose.ui.unit.min
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.playback.CastActions
import com.notdxbi.dxbi.tv.playback.CastUiState

/**
 * What the TV plays: its picture, where it is, and everything to do about it. Drawn from [s] and [actions] alone.
 * [onStill]: where the picture is, for its way to the bar over the tabs; [artHidden]: it is on that way.
 */
@Composable
internal fun CastScreen(
    s: CastUiState, actions: CastActions, onBack: () -> Unit, onOpen: (CastPage) -> Unit,
    modifier: Modifier = Modifier, artHidden: () -> Boolean = { false }, onStill: (LayoutCoordinates) -> Unit = {},
) {
    val position by rememberCastPosition(s)
    BoxWithConstraints(modifier.fillMaxSize().semantics { isTraversalGroup = true }) {
        val text = LocalDensity.current.fontScale
        val sizes = remember(maxWidth, maxHeight, text) { CastSizes.of(maxWidth, maxHeight, text) }
        val free = WindowInsets.safeDrawing.asPaddingValues()
        val side = LocalLayoutDirection.current
        val tall = maxHeight
        val onAsk: (CastAsk) -> Unit = {
            when (it) {
                CastAsk.CANCEL_START -> actions.stop()
                CastAsk.CANCEL_LOOKING -> actions.cancelTransition()
                CastAsk.RETRY -> actions.retry()
                CastAsk.SWITCH_STREAM -> onOpen(CastPage.STREAMS)
            }
        }
        val onOffer: (CastSkipOffer) -> Unit = {
            when (it) {
                is CastSkipOffer.Past -> actions.seek(it.toMs)
                CastSkipOffer.Next -> actions.next()
            }
        }
        val still = @Composable { m: Modifier ->
            CastStill(s, sizes, CastRules.offer(s, position), m.onGloballyPositioned(onStill), artHidden, onAsk, onOffer, actions::retrySubtitles)
        }
        val controls = @Composable { CastControlsColumn(s, sizes, position, actions, onOpen) }
        val bottom = max(sizes.bottom, free.calculateBottomPadding() + VeraSpace.sm)
        Column(Modifier.fillMaxSize().padding(start = free.calculateStartPadding(side), end = free.calculateEndPadding(side))) {
            Spacer(Modifier.height(max(sizes.top, free.calculateTopPadding())))
            CastTopBar(CastRules.tv(s.deviceName), sizes, onBack) { onOpen(CastPage.DEVICE) }
            if (sizes.beside) CastBeside(sizes, bottom, still, controls)
            else CastUnder(sizes, bottom, tall, still, controls)
        }
    }
}

@Composable
private fun CastTopBar(tv: String, sizes: CastSizes, onBack: () -> Unit, onDevice: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = sizes.bar).padding(horizontal = sizes.barPad), verticalAlignment = Alignment.CenterVertically) {
        CastIconButton(VeraUiIcons.ArrowBack, "Back. The TV plays on.", tintDown = VeraTokens.TextSecondary, circle = 40.dp, rest = VeraTokens.Surface2, down = VeraTokens.Surface3, onClick = onBack)
        Text(
            "Casting to $tv", Modifier.weight(1f).padding(horizontal = VeraSpace.sm), color = VeraTokens.TextSecondary,
            style = castStyle(sizes.dest, FontWeight.Medium, line = if (sizes.roomy) 1.15f else 0f), textAlign = TextAlign.Center,
            maxLines = if (sizes.roomy) 2 else 1, overflow = TextOverflow.Ellipsis,
        )
        CastIconButton(VeraUiIcons.Casting, "Cast options", tint = VeraTokens.BrandAmber, tintDown = VeraTokens.BrandAmber, circle = 40.dp, rest = VeraTokens.Surface2, down = VeraTokens.Surface3, onClick = onDevice)
    }
}

/**
 * The picture over the controls. It takes the height they leave, and where that is less than it needs the screen scrolls:
 * a very small phone, or very large text.
 */
@Composable
private fun CastUnder(sizes: CastSizes, bottom: Dp, tall: Dp, still: @Composable (Modifier) -> Unit, controls: @Composable () -> Unit) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val room = min(maxHeight, tall)
        // (upright on a tablet the column stays as narrow as a phone's, in the middle)
        val across = min(maxWidth - sizes.pad * 2, sizes.controlsMax)
        Layout(
            { still(Modifier); Box { controls() } },
            Modifier.align(Alignment.TopCenter).fillMaxWidth().castScroll(rememberScrollState()).padding(top = sizes.stillTop, bottom = bottom),
        ) { parts, c ->
            val w = across.roundToPx()
            val under = parts[1].measure(Constraints.fixedWidth(w))
            val left = (room - sizes.stillTop - bottom).roundToPx() - under.height
            val most = if (sizes.stillMax == Dp.Infinity) Int.MAX_VALUE else sizes.stillMax.roundToPx()
            val h = left.coerceAtMost(most).coerceAtLeast(sizes.stillMin.roundToPx())
            val over = parts[0].measure(Constraints.fixed(w, h))
            layout(c.maxWidth, h + under.height) {
                over.place((c.maxWidth - w) / 2, 0)
                under.place((c.maxWidth - w) / 2, h)
            }
        }
    }
}

/** On its side: the picture at the left, the controls at the right, each in the middle of the height */
@Composable
private fun CastBeside(sizes: CastSizes, bottom: Dp, still: @Composable (Modifier) -> Unit, controls: @Composable () -> Unit) {
    BoxWithConstraints(Modifier.fillMaxSize().padding(top = sizes.stillTop, bottom = bottom)) {
        val h = maxHeight.coerceAtMost(sizes.stillMax)
        // (never more than its share of a small tablet's width)
        val w = min(min(sizes.stillWidth, h * CastSizes.STILL_RATIO), maxWidth * .42f)
        val pad = min(sizes.pad, maxWidth * .06f)
        val between = min(sizes.between, maxWidth * .07f)
        Row(Modifier.fillMaxSize().padding(horizontal = pad), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = androidx.compose.foundation.layout.Arrangement.Center) {
            still(Modifier.size(w, min(h, w / CastSizes.STILL_RATIO)))
            Spacer(Modifier.width(between))
            Box(Modifier.weight(1f, fill = false).widthIn(max = sizes.controlsMax).castScroll(rememberScrollState())) { controls() }
        }
    }
}

private fun Modifier.castScroll(state: ScrollState): Modifier = verticalScroll(state)
