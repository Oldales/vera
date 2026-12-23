package com.notdxbi.dxbi.tv.tvui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.settings.Profile
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiDepth
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraQrCode
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvOpen
import com.notdxbi.dxbi.tv.tvui.TvPeople
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.close
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvLayer
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.focus.TvTyped
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvDialog
import com.notdxbi.dxbi.tv.tvui.parts.TvFace
import com.notdxbi.dxbi.tv.tvui.parts.TvHairline
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvKey
import com.notdxbi.dxbi.tv.tvui.parts.TvLine
import com.notdxbi.dxbi.tv.tvui.parts.TvLumi
import com.notdxbi.dxbi.tv.tvui.parts.TvMenu
import com.notdxbi.dxbi.tv.tvui.parts.tvLumiRoom
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.delay

/** What's open over the page. [leaving]: it was closed, and is fading. */
@Composable
internal fun TvOpenLayer(layer: TvLayer<TvOver>, leaving: Boolean, stremio: Stremio, people: TvPeople) {
    when (val what = layer.what as TvOpen) {
        TvOpen.Me -> Me(layer.key, leaving, stremio, people)
        is TvOpen.Pin -> Pin(layer.key, leaving, what, people)
        is TvOpen.OnPhone -> OnPhone(layer.key, leaving, what, stremio, people)
        TvOpen.SignOut -> SignOut(layer.key, leaving, stremio)
    }
}

/** The menu of the viewer's picture */
@Composable
private fun Me(key: Int, leaving: Boolean, stremio: Stremio, people: TvPeople) {
    val host = LocalTvHost.current
    val list = people.data?.list.orEmpty()
    val now = people.now
    var at by remember { mutableStateOf(now) }
    TvPlace(key, start = now?.let(::faceId) ?: "me-who") {
        TvMenu(leaving, host::close, place = { Modifier.align(Alignment.TopEnd).padding(top = 118.px, end = 72.px).width(500.px) }) {
            TvCluster("mf", TvAxis.X, remembers = true) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(start = 14.px, end = 14.px, top = 6.px, bottom = 18.px), horizontalArrangement = Arrangement.spacedBy(16.px)) {
                    for (who in list) TvFace(
                        faceId(who), who.name, who.colour, who.icon, who.image, 52,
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
            TvHairline(Modifier.padding(bottom = 8.px))
            TvCluster("ml", TvAxis.Y) {
                val who = {
                    // (what was said of a switch from this menu is over)
                    people.problem = null
                    host.update(host.nav.go(TvRoute(TvScreen.WHO)))
                }
                if (people.inKids) TvLine("me-who", "Leave Kids", who, icon = TvIcons.Person, sub = if (people.data?.pinSet == true) "Needs the parental PIN" else null, menu = true)
                else TvLine("me-who", "Who's watching", who, icon = TvIcons.Person, menu = true)
                // (what the guest has is only cleared once a sign-in works)
                if (people.guest && !people.inKids) TvLine("me-in", "Sign in", { host.update(host.nav.enterViewer()); stremio.guestSignIn() }, icon = TvIcons.SignIn, menu = true)
            }
        }
    }
}

private fun faceId(who: Profile) = "mf-${who.id}"

/** A viewer's own PIN opens at its fourth number; the parental one has four to eight, and a key for when it's done. */
@Composable
private fun Pin(key: Int, leaving: Boolean, what: TvOpen.Pin, people: TvPeople) {
    val host = LocalTvHost.current
    var typed by remember { mutableStateOf("") }
    val most = if (what.stremio) SHORT else LONG
    fun add(digit: Char) {
        if (people.opening != null || typed.length >= most) return
        people.problem = null
        typed += digit
    }
    fun delete() {
        if (people.opening == null) typed = typed.dropLast(1)
    }
    fun done() {
        if (typed.length >= SHORT) people.choose(what.who, typed) else people.problem = "A PIN has 4 to 8 numbers."
    }
    // (backed out right after the fourth number: nobody is opened)
    LaunchedEffect(typed, leaving) {
        if (leaving || !what.stremio || typed.length < SHORT) return@LaunchedEffect
        // (the last dot is seen filling)
        delay(220)
        people.choose(what.who, typed)
    }
    LaunchedEffect(people.problem) { if (people.problem != null) typed = "" }
    TvPlace(key, start = "n-1", typed = { on ->
        when (on) {
            is TvTyped.Letter -> if (on.char in '0'..'9') add(on.char)
            TvTyped.Delete -> delete()
        }
    }) {
        TvDialog(leaving, { people.problem = null; host.close() }, width = 560.px, top = 200.px) {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                TvText(if (what.stremio) "${what.who.name}'s PIN" else "Parental PIN", TvType.heading(42), align = TextAlign.Center)
                Box(Modifier.padding(top = 10.px, bottom = 14.px).heightIn(min = 34.px), contentAlignment = Alignment.Center) {
                    val problem = people.problem
                    if (problem != null) TvText(problem, TvType.Body, TvColour.Bad, align = TextAlign.Center)
                    else if (what.why.isNotEmpty()) TvText(what.why, TvType.Body, TvColour.Text2, align = TextAlign.Center)
                }
                Row(
                    Modifier.padding(top = 12.px, bottom = 30.px).semantics { contentDescription = "${typed.length} numbers typed" },
                    horizontalArrangement = Arrangement.spacedBy(18.px),
                ) {
                    repeat(maxOf(SHORT, typed.length)) { i ->
                        Box(Modifier.size(26.px).then(if (i < typed.length) Modifier.background(TvColour.Ivory, CircleShape) else Modifier.border(3.px, TvColour.Strong, CircleShape)))
                    }
                }
                TvCluster("pin", TvAxis.GRID) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.px)) {
                        for (row in listOf("123", "456", "789")) Row(horizontalArrangement = Arrangement.spacedBy(6.px)) {
                            for (digit in row) Digit(digit, Modifier.weight(1f)) { add(digit) }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(6.px)) {
                            if (what.stremio) Spacer(Modifier.weight(1f))
                            else TvKey("n-ok", ::done, Modifier.weight(1f), text = "Done", wide = true, fill = TvColour.Raised)
                            Digit('0', Modifier.weight(1f)) { add('0') }
                            TvKey("n-d", ::delete, Modifier.weight(1f), icon = TvIcons.Backspace, label = "Delete")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Digit(digit: Char, modifier: Modifier, press: () -> Unit) = TvKey("n-$digit", press, modifier, text = digit.toString(), fill = TvColour.Raised)

/** Something to do on a phone. What was done there is looked for while this is open. */
@Composable
private fun OnPhone(key: Int, leaving: Boolean, what: TvOpen.OnPhone, stremio: Stremio, people: TvPeople) {
    val host = LocalTvHost.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(Unit) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            delay(FIRST_LOOK_MS)
            while (true) {
                stremio.veraCall("phone.veraFreshen")
                people.reload()
                delay(LOOK_MS)
            }
        }
    }
    TvPlace(key, start = "ph-x") {
        TvDialog(leaving, host::close) {
            Row(horizontalArrangement = Arrangement.spacedBy(48.px), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    TvLumi(LumiMood.Idle, 120.px, Modifier.tvLumiRoom(), depth = LumiDepth.Over, leaving = leaving)
                    TvText(what.title, TvType.heading(42), Modifier.padding(top = 20.px))
                    TvText(what.text, TvType.Body, TvColour.Text2, Modifier.padding(top = 12.px, bottom = 28.px))
                    TvCluster("ph", TvAxis.X) { TvButton("ph-x", "Done", host::close, primary = true) }
                }
                Box(Modifier.size(320.px).background(TvColour.Ivory, RoundedCornerShape(24.px)).padding(28.px)) { VeraQrCode(PHONE_HELP, Modifier.fillMaxSize()) }
            }
        }
    }
}

@Composable
private fun SignOut(key: Int, leaving: Boolean, stremio: Stremio) {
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

private const val SHORT = 4
private const val LONG = 8
private const val FIRST_LOOK_MS = 5_000L
private const val LOOK_MS = 16_000L

/** What the code of "do it on your phone" opens: the steps, and where to get Vera for the phone */
private const val PHONE_HELP = "https://github.com/Oldales/vera#profiles-on-your-phone"
