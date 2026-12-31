package com.notdxbi.dxbi.tv.tvui.me

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.notdxbi.dxbi.tv.MainActivity
import com.notdxbi.dxbi.tv.Updates
import com.notdxbi.dxbi.tv.phone.ui.StatsAnswers
import com.notdxbi.dxbi.tv.phone.ui.StatsDate
import com.notdxbi.dxbi.tv.phone.ui.settings.Profile
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt
import com.notdxbi.dxbi.tv.phone.ui.stats.rememberStatsClock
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
import com.notdxbi.dxbi.tv.tvui.parts.TvOnPhone
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.CancellationException
import org.json.JSONObject

/** The menu of the viewer's picture in the top bar */
internal data object TvMeMenu : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = Me(key, leaving)
}

/** Keeps the last 30-day subtitle for the active viewer so reopening the menu doesn't flicker. */
private object TvMeStatsCache {
    var viewerId: String? = null
    var subtitle: String? = null
}

@Composable
private fun Me(key: Int, leaving: Boolean) {
    val shell = LocalTvShell.current
    val stremio = shell.stremio
    val people = shell.people
    val host = LocalTvHost.current
    val context = LocalContext.current
    val list = people.data?.list.orEmpty()
    val now = people.now
    val clock = rememberStatsClock()
    val stremioViewer by stremio.viewer.collectAsState()
    val viewerId = now?.id ?: stremioViewer?.id
    val availableUpdate by VeraUpdatePrompt.availableVersion.collectAsState()
    var at by remember(now?.id) { mutableStateOf(now) }
    var statsSub by remember(viewerId) {
        mutableStateOf(if (TvMeStatsCache.viewerId == viewerId) TvMeStatsCache.subtitle else null)
    }

    LaunchedEffect(viewerId, people.inKids) {
        if (people.inKids || viewerId == null) {
            statsSub = null
            return@LaunchedEffect
        }
        val fetched = try {
            // (with a year: a menu is no reason to ask the server)
            val year = StatsDate.of(clock.today)?.year
            StatsAnswers.page(stremio.veraStatsV3(JSONObject().put("v", 3).put("year", year).toString(), viewerId), 0)
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            null
        }
        if (fetched != null && stremio.viewer.value?.id == viewerId) {
            val line = tvMeStatsSub(fetched)
            TvMeStatsCache.viewerId = viewerId
            TvMeStatsCache.subtitle = line
            statsSub = line
        }
    }

    val entries = remember(people.inKids, people.guest) { tvMeEntries(people.inKids, people.guest) }
    val fallbackStart = if (people.inKids) "me-who" else "me-st"
    val initialStart = now?.let(::faceId)?.takeIf { id -> list.any { faceId(it) == id } } ?: fallbackStart

    TvPlace(key, start = initialStart) {
        TvMenu(leaving, host::close, place = { Modifier.align(Alignment.TopEnd).padding(top = 108.px, end = 72.px).width(500.px) }) {
            if (list.isNotEmpty()) {
                TvCluster("mf", TvAxis.X, remembers = true) {
                    Row(
                        Modifier.horizontalScroll(rememberScrollState()).padding(start = 14.px, end = 14.px, top = 14.px, bottom = 18.px),
                        horizontalArrangement = Arrangement.spacedBy(16.px),
                    ) {
                        for (who in list) TvFace(
                            faceId(who), who.name, who.colour, who.icon, who.image, 56,
                            press = { if (who.id == now?.id && !people.mustChoose) host.close() else people.choose(who) },
                            selected = who.id == now?.id, landed = { at = who },
                        )
                    }
                }
                TvText(
                    tvMeViewerNote(at, now?.id),
                    TvType.ui(22),
                    TvColour.Text2,
                    Modifier.padding(start = 18.px, end = 18.px, bottom = 12.px),
                    maxLines = 1,
                )
                TvHairline(Modifier.padding(start = 22.px, end = 22.px, bottom = 10.px))
            }
            TvCluster("ml", TvAxis.Y) {
                val openWho = {
                    // (what was said of a switch from this menu is over)
                    people.problem = null
                    host.update(host.nav.go(TvRoute(TvScreen.WHO)))
                }
                for (entry in entries) when (entry) {
                    TvMeEntry.STATS -> TvLine(
                        "me-st", "Your stats",
                        { host.update(host.nav.go(TvRoute(TvScreen.STATS))) },
                        icon = TvIcons.Stats,
                        sub = statsSub,
                        place = TvLineIn.MENU,
                    )
                    TvMeEntry.PARTY -> TvLine(
                        "me-pty", "Watch party",
                        { host.update(host.nav.go(TvRoute(TvScreen.PARTY))) },
                        icon = TvIcons.Party,
                        place = TvLineIn.MENU,
                    )
                    TvMeEntry.SHARE -> TvLine(
                        "me-sh", "Share your setup",
                        {
                            host.open(
                                TvOnPhone(
                                    "Finish on your phone",
                                    "In Vera on your phone, open Profile, then Share your setup. Changes show up here as soon as you're done.",
                                ),
                            )
                        },
                        icon = TvIcons.Share,
                        place = TvLineIn.MENU,
                    )
                    TvMeEntry.UPDATES -> TvLine(
                        "me-up", "Check for updates",
                        {
                            host.close()
                            val activity = context as? MainActivity
                            if (activity != null) Updates.checkApp(activity, veraAsked = true)
                            else shell.say("Couldn't check for updates right now.")
                        },
                        icon = TvIcons.Update,
                        sub = tvMeUpdateSub(availableUpdate),
                        place = TvLineIn.MENU,
                    )
                    TvMeEntry.SETTINGS -> TvLine(
                        "me-set", "Settings",
                        { host.update(host.nav.go(TvRoute(TvScreen.SETTINGS))) },
                        icon = TvIcons.Settings,
                        place = TvLineIn.MENU,
                    )
                    TvMeEntry.WHO -> TvLine(
                        "me-who", "Who's watching",
                        openWho,
                        icon = TvIcons.Person,
                        place = TvLineIn.MENU,
                    )
                    TvMeEntry.LEAVE_KIDS -> TvLine(
                        "me-who", "Leave Kids",
                        openWho,
                        icon = TvIcons.Person,
                        sub = if (people.data?.pinSet == true) "Needs the parental PIN" else null,
                        place = TvLineIn.MENU,
                    )
                    // (what the guest has is only cleared once a sign-in works)
                    TvMeEntry.SIGN_IN -> TvLine(
                        "me-in", "Sign in",
                        { host.update(host.nav.enterViewer()); stremio.guestSignIn() },
                        icon = TvIcons.SignIn,
                        place = TvLineIn.MENU,
                    )
                }
            }
        }
    }
}

private fun faceId(who: Profile) = "mf-${who.id}"
