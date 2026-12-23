package com.notdxbi.dxbi.tv.tvui.party

import androidx.compose.runtime.Composable
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.screens.TvEmptyPage

@Composable
internal fun TvPartyPage(route: TvRoute) = TvEmptyPage(route, "Watch party", LumiMood.Party)
