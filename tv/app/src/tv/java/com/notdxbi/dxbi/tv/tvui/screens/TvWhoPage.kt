package com.notdxbi.dxbi.tv.tvui.screens

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import com.notdxbi.dxbi.tv.phone.ui.settings.Avatar
import com.notdxbi.dxbi.tv.phone.ui.settings.Profile
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvPeople
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvTarget
import com.notdxbi.dxbi.tv.tvui.focus.TvTouch
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvIcon
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvLumi
import com.notdxbi.dxbi.tv.tvui.parts.tvColour
import com.notdxbi.dxbi.tv.tvui.parts.tvFill
import com.notdxbi.dxbi.tv.tvui.parts.tvLumiRoom
import com.notdxbi.dxbi.tv.tvui.parts.tvRing
import com.notdxbi.dxbi.tv.tvui.parts.tvScale
import com.notdxbi.dxbi.tv.tvui.parts.tvScaled
import com.notdxbi.dxbi.tv.tvui.px

/** Who's watching. [shown]: false while the launch film is still over it; then its parts rise in one after another. */
@Composable
internal fun TvWhoPage(people: TvPeople, route: TvRoute, shown: Boolean) {
    val host = LocalTvHost.current
    val all = people.data
    val list = all?.list.orEmpty()
    // (only when it opened under the film: from the menu it's simply there)
    val rises = remember { !shown }
    var hops by remember { mutableIntStateOf(0) }
    val at = list.indexOfFirst { it.id == all?.current }.coerceAtLeast(0)
    TvPlace(route, start = list.getOrNull(at)?.let { faceId(it, at) }) {
        Box(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().padding(top = 96.px), horizontalAlignment = Alignment.CenterHorizontally) {
                Rise(0, rises, shown) {
                    Box(Modifier.height(230.px), contentAlignment = Alignment.BottomCenter) { TvLumi(LumiMood.Idle, 210.px, Modifier.tvLumiRoom(), greet = hops) }
                }
                Rise(1, rises, shown) { TvText("Who's watching?", TvType.heading(60), Modifier.padding(top = 28.px, bottom = 14.px)) }
                Rise(2, rises, shown) {
                    TvCluster("who", TvAxis.X, remembers = true) {
                        Row(
                            // (room above and below for a face that has grown, with its ring)
                            Modifier.padding(top = 28.px).horizontalScroll(rememberScrollState()).widthIn(min = 1920.px).padding(horizontal = 72.px, vertical = 24.px),
                            horizontalArrangement = Arrangement.spacedBy(44.px, Alignment.CenterHorizontally),
                        ) {
                            list.forEachIndexed { i, who ->
                                Face(
                                    faceId(who, i), who, dimmed = people.opening != null && people.opening != who.id,
                                    press = { people.choose(who) }, hold = { people.edit(who) }, landed = { hops++ },
                                )
                            }
                            if (people.canAdd) Add(dimmed = people.opening != null, landed = { hops++ }, press = people::add)
                        }
                    }
                }
                if (people.mustChoose) Rise(3, rises, shown) {
                    TvCluster("who-out", TvAxis.X) { TvButton("who-out", "Sign out", { host.open(TvSignOut) }, Modifier.padding(top = 26.px), small = true) }
                }
            }
            Column(Modifier.align(Alignment.BottomCenter).padding(bottom = 60.px), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.px)) {
                // (a wrong PIN is told on the PIN)
                val covered by remember { derivedStateOf { host.nav.top != null } }
                val why = people.problem?.takeIf { !covered }
                if (why != null) TvText(why, TvType.Body, TvColour.Bad)
                Rise(3, rises, shown) {
                    if (people.opening != null) VeraCinemaArc(size = 40.px, strokeWidth = 4.px, color = TvColour.Amber)
                    else if (all != null && (people.mustChoose || !people.guest)) TvText(if (people.mustChoose) "Choose a profile to continue." else "Hold OK to edit a profile", TvType.ui(22), TvColour.Text3)
                }
            }
        }
    }
}

private fun faceId(who: Profile, at: Int) = "w-${who.id.ifEmpty { "$at" }}"

@Composable
private fun Face(id: String, who: Profile, dimmed: Boolean, press: () -> Unit, hold: () -> Unit, landed: () -> Unit) {
    val name = if (who.pinToOpen || who.stremioPin) "${who.name}, needs a PIN" else who.name
    TvTarget(id, press, hold = hold, label = name, landed = landed) { touch ->
        Card(touch, dimmed, who.name, locked = who.pinToOpen || who.stremioPin) {
            Avatar(who.name, who.colour, who.icon, who.image, 216.px, RoundedCornerShape(52.px), TvType.heading(96, 0f))
        }
    }
}

@Composable
private fun Add(dimmed: Boolean, press: () -> Unit, landed: () -> Unit) {
    TvTarget("w-add", press, label = "Add profile", landed = landed) { touch ->
        val fill = remember { mutableStateOf(TvColour.Surface) }
        Card(touch, dimmed, "Add profile", locked = false) {
            Box(Modifier.size(216.px).tvFill(fill, 52.px), contentAlignment = Alignment.Center) { TvIcon(TvIcons.Add, 64.px, { TvColour.Text2 }) }
        }
    }
}

@Composable
private fun Card(touch: TvTouch, dimmed: Boolean, name: String, locked: Boolean, face: @Composable () -> Unit) {
    val scale = tvScale(touch, on = 1.08f)
    val ink = tvColour(if (touch.on.value) TvColour.Text else TvColour.Text2)
    val strength = animateFloatAsState(if (dimmed) .32f else 1f, tween(if (VeraCalm.current()) 0 else 160), label = "tvFaceDim")
    Column(Modifier.width(216.px).graphicsLayer { alpha = strength.value }.tvScaled(scale), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.tvRing(touch.on, corner = 52.px, width = 5.px, gap = 6.px)) { face() }
        Row(Modifier.padding(top = 20.px), horizontalArrangement = Arrangement.spacedBy(8.px), verticalAlignment = Alignment.CenterVertically) {
            TvText(name, TvType.ui(26, FontWeight.SemiBold), Modifier.weight(1f, fill = false), { ink.value }, maxLines = 1)
            if (locked) TvIcon(TvIcons.Lock, 22.px, { ink.value })
        }
    }
}

/** One part rising in once the launch film is off it ([turn]: its place in the order); there at once otherwise */
@Composable
private fun Rise(turn: Int, rises: Boolean, go: Boolean, content: @Composable () -> Unit) {
    if (!rises || VeraCalm.current()) return content()
    val up = remember { Animatable(0f) }
    LaunchedEffect(go) { if (go) up.animateTo(1f, tween(110, delayMillis = turn * 20, easing = Out)) }
    Box(Modifier.graphicsLayer {
        alpha = up.value
        translationY = (1 - up.value) * 20.px.toPx()
        // (a ring is outside what it's around)
        clip = false
    }) { content() }
}

private val Out = CubicBezierEasing(1f / 3f, 2f / 3f, 2f / 3f, 1f)
