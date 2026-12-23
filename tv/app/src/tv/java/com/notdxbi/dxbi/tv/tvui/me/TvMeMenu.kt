package com.notdxbi.dxbi.tv.tvui.me

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import com.notdxbi.dxbi.tv.phone.ui.settings.Profile
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.parts.TvFace
import com.notdxbi.dxbi.tv.tvui.parts.TvHairline
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvLine
import com.notdxbi.dxbi.tv.tvui.parts.TvLineIn
import com.notdxbi.dxbi.tv.tvui.parts.TvMenu
import com.notdxbi.dxbi.tv.tvui.px

/** The menu of the viewer's picture in the top bar */
internal data object TvMeMenu : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = Me(key, leaving)
}

@Composable
private fun Me(key: Int, leaving: Boolean) {
    val stremio = LocalTvShell.current.stremio
    val people = LocalTvShell.current.people
    val host = LocalTvHost.current
    val list = people.data?.list.orEmpty()
    val now = people.now
    var at by remember { mutableStateOf(now) }
    TvPlace(key, start = now?.let(::faceId) ?: "me-who") {
        TvMenu(leaving, host::close, place = { Modifier.align(Alignment.TopEnd).padding(top = 108.px, end = 72.px).width(500.px) }) {
            TvCluster("mf", TvAxis.X, remembers = true) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(start = 14.px, end = 14.px, top = 14.px, bottom = 18.px), horizontalArrangement = Arrangement.spacedBy(16.px)) {
                    for (who in list) TvFace(
                        faceId(who), who.name, who.colour, who.icon, who.image, 56,
                        press = { if (who.id == now?.id && !people.mustChoose) host.close() else people.choose(who) },
                        selected = who.id == now?.id, landed = { at = who },
                    )
                }
            }
            val note = at?.let {
                when {
                    it.id == now?.id -> "${it.name} · watching now"
                    it.pinToOpen || it.stremioPin -> "${it.name} · needs a PIN"
                    else -> it.name
                }
            }
            TvText(note ?: " ", TvType.ui(22), TvColour.Text2, Modifier.padding(start = 18.px, end = 18.px, bottom = 12.px), maxLines = 1)
            TvHairline(Modifier.padding(start = 22.px, end = 22.px, bottom = 10.px))
            TvCluster("ml", TvAxis.Y) {
                val who = {
                    // (what was said of a switch from this menu is over)
                    people.problem = null
                    host.update(host.nav.go(TvRoute(TvScreen.WHO)))
                }
                if (people.inKids) TvLine("me-who", "Leave Kids", who, icon = TvIcons.Person, sub = if (people.data?.pinSet == true) "Needs the parental PIN" else null, place = TvLineIn.MENU)
                else TvLine("me-who", "Who's watching", who, icon = TvIcons.Person, place = TvLineIn.MENU)
                // (what the guest has is only cleared once a sign-in works)
                if (people.guest && !people.inKids) TvLine("me-in", "Sign in", { host.update(host.nav.enterViewer()); stremio.guestSignIn() }, icon = TvIcons.SignIn, place = TvLineIn.MENU)
            }
        }
    }
}

private fun faceId(who: Profile) = "mf-${who.id}"
