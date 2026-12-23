package com.notdxbi.dxbi.tv.tvui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvDialog
import com.notdxbi.dxbi.tv.tvui.px

/** Signing out from Who's watching, with nobody chosen yet */
internal data object TvSignOut : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = SignOut(key, leaving)
}

@Composable
private fun SignOut(key: Int, leaving: Boolean) {
    val stremio = LocalTvShell.current.stremio
    val host = LocalTvHost.current
    TvPlace(key, start = "out-no") {
        TvDialog(leaving, host::close) {
            TvText("Sign out?", TvType.heading(42), Modifier.padding(bottom = 10.px))
            TvText("You'll need to sign in to Stremio again. Signing in again opens the main profile.", TvType.Body, TvColour.Text2, Modifier.padding(bottom = 26.px))
            TvCluster("out", TvAxis.X) {
                Row(horizontalArrangement = Arrangement.spacedBy(20.px)) {
                    TvButton("out-no", "Stay signed in", host::close, primary = true)
                    TvButton("out-yes", "Sign out", { host.close(); stremio.signOut() })
                }
            }
        }
    }
}
