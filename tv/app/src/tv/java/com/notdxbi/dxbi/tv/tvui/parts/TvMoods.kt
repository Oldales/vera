package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import com.notdxbi.dxbi.tv.phone.ui.search.VeraMoodSpec
import com.notdxbi.dxbi.tv.phone.ui.search.veraIconShape
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvTarget
import com.notdxbi.dxbi.tv.tvui.px

/** A mood in its row: the phone's disc, its name, and what it's about while the ring is on it. */
@Composable
internal fun TvMoodCard(id: String, mood: VeraMoodSpec, press: () -> Unit, hold: (() -> Unit)? = null) {
    TvTarget(id, press, hold = hold, align = Alignment.TopCenter, label = "${mood.name}, ${mood.line}") { touch ->
        val shown = animateFloatAsState(if (touch.on.value) 1f else 0f, tween(if (VeraCalm.current()) 0 else 180, easing = VeraMotion.EaseOut), label = "tvMood")
        Column(Modifier.tvScaled(tvScale(touch)).width(236.px), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.padding(bottom = 18.px).tvRing(touch.on, gap = 5.px)) { TvMoodDisc(mood, 156.px) { shown.value } }
            TvText(mood.name, TvType.heading(27, -.01f).copy(fontWeight = FontWeight.SemiBold), align = TextAlign.Center, maxLines = 1)
            TvText(mood.line, TvType.ui(20, line = 1.35), TvColour.Text2, Modifier.graphicsLayer { alpha = shown.value }.padding(top = 6.px).height(54.px), align = TextAlign.Center, maxLines = 2)
        }
    }
}

/** [lit]: 0 to 1, how far the ring's light has come onto it */
@Composable
internal fun TvMoodDisc(mood: VeraMoodSpec, size: Dp, lit: () -> Float = { 0f }) {
    val light = Color(mood.lightArgb)
    val ground = Color(mood.groundArgb)
    Box(
        Modifier.size(size).drawWithCache {
            val tint = Brush.radialGradient(listOf(lerp(ground, light, .1f), ground), Offset(this.size.width / 2, 0f), this.size.height)
            onDrawBehind {
                drawCircle(tint)
                drawCircle(light.copy(alpha = .16f * lit()))
            }
        }.border(2.px, light.copy(alpha = .16f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        TvVeraIcon(
            mood.icon,
            { light },
            Modifier.size(size * .46f).graphicsLayer {
                val much = lit()
                scaleX = 1 + .14f * much
                scaleY = scaleX
                rotationZ = -5 * much
            },
        )
    }
}

/** Draws one icon from `SearchIconArtwork` (`veraIconShape`) in [colour]. */
@Composable
internal fun TvVeraIcon(iconName: String, colour: () -> Color, modifier: Modifier = Modifier) {
    val shape = veraIconShape(iconName, compact = false) ?: return
    val lines = remember(shape) {
        fun path(line: String) = PathParser().parsePathString(line).toPath()
        // (Together cuts the smaller Lumi's eyes out of a single solid shape)
        Triple(shape.fill.map(::path), shape.line.map(::path), shape.solid.map { path(it).apply { fillType = PathFillType.EvenOdd } })
    }
    Box(
        modifier.drawBehind {
            val c = colour()
            scale(this.size.minDimension / 24f, pivot = Offset.Zero) {
                lines.first.forEach { drawPath(it, c.copy(alpha = c.alpha * .2f)) }
                lines.second.forEach { drawPath(it, c, style = Stroke(shape.stroke, cap = StrokeCap.Round, join = StrokeJoin.Round)) }
                lines.third.forEach { drawPath(it, c) }
            }
        },
    )
}
