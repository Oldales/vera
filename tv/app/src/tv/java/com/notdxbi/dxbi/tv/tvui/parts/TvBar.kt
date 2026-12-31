package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import com.notdxbi.dxbi.tv.phone.Viewer
import com.notdxbi.dxbi.tv.phone.ui.settings.Avatar
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiDepth
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.focus.TvTarget
import com.notdxbi.dxbi.tv.tvui.px

private class Tab(val screen: TvScreen, val name: String) {
    val id get() = "tab-$name"
}

private val Tabs = listOf(Tab(TvScreen.HOME, "Home"), Tab(TvScreen.SEARCH, "Search"), Tab(TvScreen.DISCOVER, "Discover"), Tab(TvScreen.LIBRARY, "Library"))

/** The control of the bar that stands for the page [screen] */
internal fun tvBarId(screen: TvScreen): String? = when (screen) {
    TvScreen.PARTY -> "nav-party"
    TvScreen.SETTINGS -> "nav-set"
    else -> Tabs.firstOrNull { it.screen == screen }?.id
}

/** The pages under the top bar: all but the first screens, a title's own and finding a stream */
internal fun tvHasBar(screen: TvScreen): Boolean = tvBarId(screen) != null || screen == TvScreen.STATS

/** The top bar. [clear]: the page under it shows through, with only a fade between them. */
@Composable
internal fun TvBar(on: TvScreen, viewer: Viewer?, clear: Boolean, me: () -> Unit) {
    val host = LocalTvHost.current
    val kids = viewer?.kids == true
    val back = if (clear) Modifier.background(Fade) else Modifier.background(TvColour.Ground)
    TvPlace(TvHost.BAR, start = null) {
        TvCluster("nav", TvAxis.X, nav = true) {
            Row(
                Modifier.fillMaxWidth().height(120.px).then(back).padding(start = 72.px, end = 72.px, top = 32.px),
                horizontalArrangement = Arrangement.spacedBy(8.px),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Word(Modifier.padding(end = 36.px))
                if (kids) {
                    Row(Modifier.padding(end = 16.px), horizontalArrangement = Arrangement.spacedBy(10.px), verticalAlignment = Alignment.CenterVertically) {
                        TvLumi(LumiMood.Idle, 46.px, depth = LumiDepth.Frame)
                        TvText("Kids", TvType.ui(24, FontWeight.SemiBold), TvColour.Text2)
                    }
                }
                for (tab in Tabs) if (!kids || tab.screen != TvScreen.DISCOVER) {
                    TabButton(tab, selected = tab.screen == on) { host.update(host.nav.tab(TvRoute(tab.screen))) }
                }
                Spacer(Modifier.weight(1f))
                if (!kids) {
                    BarIcon("nav-party", "Watch party", TvIcons.Party, on == TvScreen.PARTY) { host.update(host.nav.go(TvRoute(TvScreen.PARTY))) }
                    BarIcon("nav-set", "Settings", TvIcons.Settings, on == TvScreen.SETTINGS) { host.update(host.nav.go(TvRoute(TvScreen.SETTINGS))) }
                }
                TvFace("nav-me", viewer?.name.orEmpty(), viewer?.colour, viewer?.icon, viewer?.image, 52, me, selected = on == TvScreen.STATS)
            }
        }
    }
}

/** Vera's name with its star's dot, drawn as the design has it here: a round dot of its own size, not a full stop */
@Composable
private fun Word(modifier: Modifier) {
    Row(modifier) {
        TvText("Vera", TvType.heading(42, -.03f), TvColour.Ivory, Modifier.alignByBaseline(), maxLines = 1)
        Box(Modifier.alignBy { it.measuredHeight }.padding(start = 5.px).size(9.px).background(TvColour.Amber, CircleShape))
    }
}

private val Fade = Brush.verticalGradient(listOf(Color(0xF209090B), Color(0x0009090B)))

@Composable
private fun TabButton(tab: Tab, selected: Boolean, press: () -> Unit) {
    TvTarget(tab.id, press, selected = selected, label = tab.name) { touch ->
        val on by touch.on
        val scale = tvScale(touch)
        val back = tvColour(if (selected) TvColour.Raised2 else if (on) TvColour.Lift else TvColour.Raised2.copy(alpha = 0f))
        val ink = tvColour(if (selected || on) TvColour.Ivory else TvColour.Text2)
        Box(Modifier.tvScaled(scale).tvRing(touch.on).tvFill(back).height(60.px).padding(horizontal = 26.px), contentAlignment = Alignment.Center) {
            TvText(tab.name, TvType.ui(25, if (selected) FontWeight.SemiBold else FontWeight.Medium), colour = { ink.value }, maxLines = 1)
        }
    }
}

@Composable
private fun BarIcon(id: String, name: String, icon: ImageVector, selected: Boolean, press: () -> Unit) {
    TvTarget(id, press, selected = selected, label = name) { touch ->
        val on by touch.on
        val scale = tvScale(touch)
        val back = tvColour(if (on) TvColour.Lift else if (selected) TvColour.Raised2 else TvColour.Raised2.copy(alpha = 0f))
        val ink = tvColour(if (on || selected) TvColour.Ivory else TvColour.Text)
        Box(Modifier.tvScaled(scale).tvRing(touch.on).tvFill(back).size(60.px), contentAlignment = Alignment.Center) {
            TvIcon(icon, 30.px, { ink.value }, Modifier.tvIconLift(on))
        }
    }
}

/** A viewer's round picture: the bar's own, and the avatar menu's */
@Composable
internal fun TvFace(
    id: String,
    name: String,
    colour: String?,
    icon: String?,
    image: String?,
    size: Int,
    press: () -> Unit,
    hold: (() -> Unit)? = null,
    selected: Boolean = false,
    landed: (() -> Unit)? = null,
) {
    TvTarget(id, press, hold = hold, selected = selected, label = name.ifEmpty { "Profile" }, landed = landed) { touch ->
        val on by touch.on
        val scale = tvScale(touch)
        val back = tvColour(if (on) TvColour.Lift else TvColour.Lift.copy(alpha = 0f))
        Box(Modifier.tvScaled(scale).tvRing(touch.on).tvFill(back).size(60.px), contentAlignment = Alignment.Center) {
            Avatar(name, colour, icon, image, size.px, CircleShape, TvType.heading(25, 0f))
        }
    }
}
