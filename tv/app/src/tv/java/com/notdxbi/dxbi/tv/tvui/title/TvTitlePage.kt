package com.notdxbi.dxbi.tv.tvui.title

import androidx.compose.runtime.Composable
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvShell
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.screens.TvEmptyPage

/** A film's or a series' page ([TvShell.openTitle] opens it) */
@Composable
internal fun TvTitlePage(route: TvRoute) = TvEmptyPage(route, LocalTvShell.current.titleOf(route)?.name ?: "Title")
