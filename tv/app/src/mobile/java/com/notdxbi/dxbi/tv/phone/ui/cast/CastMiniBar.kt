package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.playback.CastActions
import com.notdxbi.dxbi.tv.playback.CastUiState
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.HazeStyle
import dev.chrisbanes.haze.HazeTint
import dev.chrisbanes.haze.hazeChild

internal object CastBarSize {
    val height: Dp = 56.dp
    val heightBeside: Dp = 58.dp
    /** From the tab bar's top to the bar's bottom */
    val gap: Dp = VeraSpace.sm
    /** Beside the tabs' rail: its width, and its place in the corner */
    val wide: Dp = 396.dp
    val endBeside: Dp = VeraSpace.xxl
    val bottomBeside: Dp = VeraSpace.gutter
    val picture: Dp = 40.dp
}

/** The tab bar's own glass (VeraBar.kt), in a shape of its own: blurred, darkened, as see-through as the viewer set it */
@Composable
private fun Modifier.castBarGlass(haze: HazeState?): Modifier {
    val opacity by VeraLook.barOpacity
    val tint = VeraLook.theme.value.pill
    val ground = Dx.Background
    val style = remember(tint, opacity, ground) {
        HazeStyle(
            backgroundColor = ground,
            tints = listOf(HazeTint(VeraTokens.OpticalDarken, blendMode = BlendMode.Darken), HazeTint(tint.copy(alpha = opacity))),
            blurRadius = 20.dp, noiseFactor = 0f, fallbackTint = HazeTint(tint.copy(alpha = maxOf(opacity, .88f))),
        )
    }
    return clip(VeraRadius.Pill).then(if (haze == null || opacity >= .999f) Modifier.background(tint) else Modifier.hazeChild(haze, style = style))
}

private val RIM = Modifier.drawWithCache {
    val brush = Brush.verticalGradient(0f to VeraTokens.BarRimTop, .35f to VeraTokens.BarRimMid, 1f to VeraTokens.BarRimBottom)
    val w = 1.dp.toPx()
    onDrawWithContent {
        drawContent()
        drawRoundRect(brush, Offset(w / 2, w / 2), Size(size.width - w, size.height - w), CornerRadius(size.height / 2 - w / 2), style = Stroke(w))
    }
}

/**
 * What the TV plays, over the tabs: a tap opens the cast screen. [artHidden]: its picture is on its way to or from there.
 * [onPicture]: where that picture is.
 */
@Composable
internal fun CastMiniBar(
    s: CastUiState, actions: CastActions, haze: HazeState?, beside: Boolean, modifier: Modifier = Modifier,
    artHidden: () -> Boolean = { false }, onPicture: (LayoutCoordinates) -> Unit = {}, onOpen: () -> Unit, onDevice: () -> Unit,
) {
    val position by rememberCastPosition(s)
    val stage = CastRules.stage(s)
    Row(
        modifier.fillMaxWidth().heightIn(min = if (beside) CastBarSize.heightBeside else CastBarSize.height)
            .semantics { paneTitle = "Now casting"; isTraversalGroup = true }
            .shadow(14.dp, VeraRadius.Pill).castBarGlass(haze).then(RIM)
            .castBarProgress { CastRules.fraction(position, s.durationMs) }
            .padding(start = VeraSpace.sm, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val touch = rememberCastTouch()
        Row(
            Modifier.weight(1f).heightIn(min = CastBarSize.height).castTap(touch, CastRules.opens(s), scale = .98f, onClick = onOpen)
                .semantics { stateDescription = CastRules.barLine(s, position) }.castRing(touch, within = true).padding(end = VeraSpace.xs),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(Modifier.size(CastBarSize.picture).onGloballyPositioned(onPicture).graphicsLayer { alpha = if (artHidden()) 0f else 1f }.clip(CircleShape)) {
                CastArt(s.title?.art, Modifier.size(CastBarSize.picture))
            }
            Column(Modifier.weight(1f).clearAndSetSemantics {}) {
                Text(CastRules.title(s), color = touch.mix(VeraTokens.TextPrimary, VeraTokens.TextSecondary), style = castStyle(13.5f, FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(CastRules.barLine(s, position), color = VeraTokens.TextSecondary, style = castStyle(11.5f, digits = true), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (stage == CastStage.NORMAL) {
            val paused = CastRules.paused(s)
            val play = rememberCastTouch()
            Box(Modifier.size(VeraSize.touch).castTap(play, if (paused) "Play" else "Pause", scale = .92f) { actions.setPlaying(paused) }, Alignment.Center) {
                Box(Modifier.size(40.dp).castRing(play).castFill(play, Color.Transparent, VeraTokens.Surface2), Alignment.Center) { CastPlaySign(paused, 20.dp) { VeraTokens.TextPrimary } }
            }
        }
        else if (stage != CastStage.FAILED) Box(Modifier.size(VeraSize.touch), Alignment.Center) { VeraCinemaArc(Modifier.semantics { contentDescription = "Waiting" }, size = 20.dp, trackColor = VeraTokens.BorderSubtle) }
        CastIconButton(VeraUiIcons.Casting, "Cast options", tint = VeraTokens.BrandAmber, tintDown = VeraTokens.BrandAmber, circle = 40.dp, onClick = onDevice)
    }
}

/** How far the video is, along the bottom, clear of the round ends */
private fun Modifier.castBarProgress(at: () -> Float): Modifier = drawWithCache {
    val side = 28.dp.toPx()
    val h = 2.dp.toPx()
    val r = CornerRadius(h / 2)
    val w = size.width - 2 * side
    val at0 = Offset(side, size.height - h)
    onDrawWithContent {
        drawContent()
        drawRoundRect(VeraTokens.Surface3, at0, Size(w, h), r)
        drawRoundRect(VeraTokens.BrandAmber, at0, Size(w * at(), h), r)
    }
}
