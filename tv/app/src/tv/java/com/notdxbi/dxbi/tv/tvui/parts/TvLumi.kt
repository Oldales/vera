package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiDepth
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMark
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.tvui.tvWeak
import kotlin.math.roundToInt

/** Lumi on the TV: nothing to tap, and still where the TV is a weak one. [greet]: it hops each time this changes. [leaving]: what it's on closes. */
@Composable
internal fun TvLumi(mood: LumiMood, size: Dp, modifier: Modifier = Modifier, depth: LumiDepth = LumiDepth.Page, greet: Int = 0, leaving: Boolean = false) {
    LumiMark(
        size = size,
        glintTint = if (mood == LumiMood.Error) VeraTokens.LumiErrorAmber else Dx.Accent,
        mood = mood,
        interactive = false,
        modifier = modifier,
        still = tvWeak(LocalContext.current),
        depth = depth,
        greet = greet,
        leaving = leaving,
        lively = false,
    )
}

/** The room the design leaves around Lumi on a page or a dialog: its picture is 224 x 190 where the mark is 180 x 180, 22 in and 14.5 down */
internal fun Modifier.tvLumiRoom() = layout { measurable, constraints ->
    val lumi = measurable.measure(constraints.copy(minWidth = 0, minHeight = 0))
    val one = lumi.width / 180f
    layout((224 * one).roundToInt(), (190 * one).roundToInt()) { lumi.place((22 * one).roundToInt(), (14.5f * one).roundToInt()) }
}
