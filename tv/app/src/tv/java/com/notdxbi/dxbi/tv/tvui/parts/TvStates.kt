package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.px
import com.notdxbi.dxbi.tv.tvui.tvWeak

/** A page or a part of one with nothing to show: Lumi, what it is, and what there is to do ([buttons], in group [id]). */
@Composable
internal fun TvMessage(id: String, mood: LumiMood, title: String, text: String, modifier: Modifier = Modifier.fillMaxSize(), size: Int = 210, down: Dp = 0.px, buttons: (@Composable () -> Unit)? = null) {
    Column(modifier.offset(y = down), Arrangement.Center, Alignment.CenterHorizontally) {
        TvLumi(mood, size.px, Modifier.tvLumiRoom())
        TvText(title, TvType.heading(60), Modifier.padding(top = 34.px), align = TextAlign.Center)
        TvText(text, TvType.ui(26), TvColour.Text2, Modifier.padding(top = 14.px, bottom = 34.px).widthIn(max = 760.px), align = TextAlign.Center)
        if (buttons != null) TvCluster(id, TvAxis.X) { Row(horizontalArrangement = Arrangement.spacedBy(20.px)) { buttons() } }
    }
}

/** Where cards will be, while they're on their way: [count] of them, slowly breathing. Nothing the ring can be on. */
@Composable
internal fun TvComing(count: Int = 7, width: Dp = 232.px, height: Dp = 348.px, gap: Dp = 24.px, corner: Dp = 10.px, modifier: Modifier = Modifier) {
    val breath = tvBreath()
    Row(modifier.wrapContentWidth(Alignment.Start, unbounded = true).graphicsLayer { alpha = breath() }, horizontalArrangement = Arrangement.spacedBy(gap)) {
        repeat(count) { Box(Modifier.size(width, height).background(TvColour.Soft, RoundedCornerShape(corner))) }
    }
}

/** Slowly in and out, for what's still on its way. Still when motion is off, and on a weak TV. */
@Composable
internal fun tvBreath(): () -> Float {
    if (VeraCalm.current() || tvWeak(LocalContext.current)) return { 1f }
    val much = rememberInfiniteTransition(label = "tvComing").animateFloat(1f, .55f, infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "tvBreath")
    return { much.value }
}
