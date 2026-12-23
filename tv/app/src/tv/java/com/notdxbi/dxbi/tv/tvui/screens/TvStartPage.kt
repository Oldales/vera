package com.notdxbi.dxbi.tv.tvui.screens

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import com.notdxbi.dxbi.tv.phone.ui.Logo
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLaunchIntro
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvLumi
import com.notdxbi.dxbi.tv.tvui.px
import com.notdxbi.dxbi.tv.tvui.tx
import kotlinx.coroutines.delay

/** While Vera starts, and when something doesn't load ([problem]). A quick start shows no arc. */
@Composable
internal fun TvStartPage(route: TvRoute, problem: String?, again: () -> Unit) {
    var waited by remember { mutableIntStateOf(0) }
    // (from when it's seen: the launch film plays over it)
    val seen = !VeraLaunchIntro.holdsHome
    LaunchedEffect(seen) {
        if (!seen) return@LaunchedEffect
        delay(ARC_MS)
        waited = 1
        delay(SLOW_MS - ARC_MS)
        waited = 2
    }
    TvPlace(route, start = "st-again") {
        Column(Modifier.fillMaxSize().padding(top = 250.px), horizontalAlignment = Alignment.CenterHorizontally) {
            TvLumi(if (problem != null) LumiMood.Error else LumiMood.Loading, 256.px)
            Logo(84.tx, Modifier.padding(top = 24.px))
            Box(Modifier.padding(top = 40.px).height(48.px), contentAlignment = Alignment.Center) {
                if (problem != null) TvText(problem, TvType.Body, TvColour.Text2)
                else if (waited >= 1) VeraCinemaArc(size = 48.px, strokeWidth = 4.px, color = TvColour.Amber)
            }
            Box(Modifier.padding(top = 30.px).height(68.px), contentAlignment = Alignment.Center) {
                if (problem != null) TvCluster("start", TvAxis.X) { TvButton("st-again", "Try again", again, primary = true) }
                else if (waited >= 2) TvText("This is taking longer than usual. Check the TV's internet connection.", TvType.ui(22), TvColour.Text3)
            }
        }
    }
}

private const val ARC_MS = 400L
private const val SLOW_MS = 8_000L
