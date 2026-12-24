package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.offset
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

// The corners of both signs' left and right halves in the 24 dp icon: each of a sign's slides to the other's
private val PAUSE = listOf(
    floatArrayOf(6.5f, 5.2f, 10.2f, 5.2f, 10.2f, 18.8f, 6.5f, 18.8f), floatArrayOf(13.8f, 5.2f, 17.5f, 5.2f, 17.5f, 18.8f, 13.8f, 18.8f),
)
private val PLAY = listOf(
    floatArrayOf(8.2f, 5.2f, 13.8f, 8.6f, 13.8f, 15.4f, 8.2f, 18.8f), floatArrayOf(13.8f, 8.6f, 19.4f, 12f, 19.4f, 12f, 13.8f, 15.4f),
)

/** Pause turning into play and back */
@Composable
internal fun CastPlaySign(paused: Boolean, size: Dp, color: () -> Color) {
    val calm = VeraCalm.current()
    val turned = animateFloatAsState(if (paused) 1f else 0f, if (calm) snap() else tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut), label = "play sign")
    Spacer(
        Modifier.size(size).drawWithCache {
            val path = Path()
            onDrawBehind {
                val t = turned.value
                val unit = this.size.width / 24f
                path.rewind()
                PAUSE.zip(PLAY).forEach { (a, b) ->
                    for (i in a.indices step 2) {
                        val x = (a[i] + (b[i] - a[i]) * t) * unit
                        val y = (a[i + 1] + (b[i + 1] - a[i + 1]) * t) * unit
                        if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                    }
                    path.close()
                }
                drawPath(path, color())
            }
        },
    )
}

@Composable
internal fun CastTransport(paused: Boolean, sizes: CastSizes, enabled: Boolean, onPlay: (Boolean) -> Unit, onJump: (Long) -> Unit) {
    Row(
        Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(sizes.jumpGap, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically,
    ) {
        CastIconButton(VeraUiIcons.Replay10, "Back 10 seconds", tint = VeraTokens.TextSecondary, size = 24.dp, enabled = enabled) { onJump(-CastRules.JUMP_MS) }
        val touch = rememberCastTouch()
        Box(
            Modifier.size(sizes.play).castTap(touch, if (paused) "Play" else "Pause", enabled, scale = .94f) { onPlay(paused) }
                .castRing(touch).castFill(touch, VeraTokens.Ivory, CastIvoryDown),
            Alignment.Center,
        ) { CastPlaySign(paused, 28.dp) { touch.mix(VeraTokens.OnLight, CastInkDown) } }
        CastIconButton(VeraUiIcons.Forward10, "Forward 10 seconds", tint = VeraTokens.TextSecondary, size = 24.dp, enabled = enabled) { onJump(CastRules.JUMP_MS) }
    }
}

/** The four that open the sheet, each on its page. [subtitles]: some are on, marked by the line under the icon. */
@Composable
internal fun CastActionButtons(subtitles: Boolean, roomy: Boolean, enabled: Boolean, onOpen: (CastPage) -> Unit) {
    val one = @Composable { icon: ImageVector, label: String, page: CastPage, on: Boolean, m: Modifier ->
        CastActionButton(icon, label, on, roomy, enabled, m) { onOpen(page) }
    }
    if (roomy) Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
        Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
            one(VeraUiIcons.Subtitles, "Subtitles", CastPage.SUBTITLES, subtitles, Modifier.weight(1f))
            one(VeraUiIcons.AudioTrack, "Audio", CastPage.AUDIO, false, Modifier.weight(1f))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
            one(VeraUiIcons.Streams, "Streams", CastPage.STREAMS, false, Modifier.weight(1f))
            one(VeraUiIcons.MoreVert, "More", CastPage.MORE, false, Modifier.weight(1f))
        }
    }
    else Row(Modifier.fillMaxWidth().heightIn(min = 72.dp), horizontalArrangement = Arrangement.SpaceBetween) {
        one(VeraUiIcons.Subtitles, "Subtitles", CastPage.SUBTITLES, subtitles, Modifier.width(VeraSize.touch))
        one(VeraUiIcons.AudioTrack, "Audio", CastPage.AUDIO, false, Modifier.width(VeraSize.touch))
        one(VeraUiIcons.Streams, "Streams", CastPage.STREAMS, false, Modifier.width(VeraSize.touch))
        one(VeraUiIcons.MoreVert, "More", CastPage.MORE, false, Modifier.width(VeraSize.touch))
    }
}

@Composable
private fun CastActionButton(icon: ImageVector, label: String, on: Boolean, roomy: Boolean, enabled: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val touch = rememberCastTouch()
    Column(
        modifier.castTap(touch, label, enabled, scale = .94f, onClick = onClick)
            .then(if (label == "Subtitles") Modifier.semantics { stateDescription = if (on) "On" else "Off" } else Modifier),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(if (roomy) 6.dp else VeraSpace.sm),
    ) {
        Box(
            Modifier.size(VeraSize.touch).castRing(touch).castFill(touch, VeraTokens.Surface3, VeraTokens.FillStrong).drawBehind {
                if (!on) return@drawBehind
                val w = 14.dp.toPx()
                val h = 2.5.dp.toPx()
                drawRoundRect(VeraTokens.BrandAmber, Offset((size.width - w) / 2, size.height - 7.dp.toPx() - h), Size(w, h), CornerRadius(h / 2))
            },
            Alignment.Center,
        ) { Icon(icon, null, Modifier.size(VeraSize.icon), tint = touch.mix(VeraTokens.TextPrimary, VeraTokens.Ivory)) }
        Text(
            label, Modifier.clearAndSetSemantics {}.then(if (roomy) Modifier else Modifier.wrapContentWidth(unbounded = true)),
            color = touch.mix(VeraTokens.TextSecondary, VeraTokens.TextPrimary), style = castStyle(12f, FontWeight.Medium, line = 16f / 12f),
            softWrap = roomy, overflow = TextOverflow.Visible, textAlign = TextAlign.Center,
        )
    }
}

/** All the controls of the screen under (or beside) the picture. While something covers the picture they rest. */
@Composable
internal fun CastControlsColumn(
    s: com.notdxbi.dxbi.tv.playback.CastUiState, sizes: CastSizes, positionMs: Long, actions: com.notdxbi.dxbi.tv.playback.CastActions, onOpen: (CastPage) -> Unit,
) {
    val stage = CastRules.stage(s)
    val enabled = stage == CastStage.NORMAL
    val rest by rememberCastFade(!enabled)
    // (the layer is wider than the bar: a faded layer cuts what hangs over it, and that's the bar's thumb at 0:00 and at the end)
    Column(
        Modifier.fillMaxWidth().padding(top = sizes.seekGap).layout { measurable, constraints ->
            val over = VeraSpace.md.roundToPx()
            val p = measurable.measure(constraints.offset(horizontal = 2 * over))
            layout(p.width - 2 * over, p.height) { p.place(-over, 0) }
        }.graphicsLayer { alpha = 1f - .66f * rest }.padding(horizontal = VeraSpace.md),
    ) {
        CastSeek(s, sizes, positionMs, enabled, actions::seek)
        Spacer(Modifier.padding(top = sizes.playGap))
        CastTransport(CastRules.paused(s), sizes, enabled, actions::setPlaying) { actions.seek(CastRules.jump(positionMs, it, s.durationMs)) }
        Spacer(Modifier.padding(top = sizes.volumeGap))
        CastVolume(s, sizes.roomy, enabled, actions::setVolume, actions::setMuted)
        Spacer(Modifier.padding(top = sizes.actionsGap))
        if (s.controlsOnly) Box(Modifier.fillMaxWidth().heightIn(min = 72.dp), Alignment.Center) {
            CastTonalPill("Stop casting", icon = VeraUiIcons.Close, side = VeraSpace.xxl, onClick = actions::stop)
        }
        else CastActionButtons(s.choice.subtitle != null, sizes.roomy, enabled, onOpen)
    }
}
