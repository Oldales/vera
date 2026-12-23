package com.notdxbi.dxbi.tv.tvui.kids

import androidx.compose.runtime.Composable
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvMessage

/**
 * Home when no addon answered: Home draws it inside its own TvPlace, starting on `retry`. [again]: asks them once more.
 * Not finished: the kids lane tells the cases apart (offline, one addon, several) and adds See addons.
 */
@Composable
internal fun TvNoConnection(again: () -> Unit) {
    val host = LocalTvHost.current
    TvMessage("err", LumiMood.Error, "Couldn't reach your addons", "Your Library still opens.", size = 220) {
        TvButton("retry", "Try again", again, primary = true)
        TvButton("err-lib", "Open Library", { host.update(host.nav.tab(TvRoute(TvScreen.LIBRARY))) })
    }
}
