package com.notdxbi.dxbi.tv.tvui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.parts.TvLumi
import com.notdxbi.dxbi.tv.tvui.parts.tvBarId
import com.notdxbi.dxbi.tv.tvui.px

/** A page of the top bar that has no native screen yet. */
@Composable
internal fun TvEmptyPage(route: TvRoute) {
    val name = when (route.screen) {
        TvScreen.HOME -> "Home"
        TvScreen.SEARCH -> "Search"
        TvScreen.DISCOVER -> "Discover"
        TvScreen.LIBRARY -> "Library"
        TvScreen.PARTY -> "Watch party"
        TvScreen.SETTINGS -> "Settings"
        else -> ""
    }
    TvPlace(route, start = tvBarId(route.screen)) {
        Column(Modifier.fillMaxSize().padding(top = 300.px), horizontalAlignment = Alignment.CenterHorizontally) {
            TvLumi(if (route.screen == TvScreen.PARTY) LumiMood.Party else LumiMood.Empty, 230.px)
            TvText(name, TvType.heading(46), Modifier.padding(top = 28.px))
            TvText("This page isn't in the new TV app yet.", TvType.Body, TvColour.Text2, Modifier.padding(top = 14.px))
        }
    }
}
