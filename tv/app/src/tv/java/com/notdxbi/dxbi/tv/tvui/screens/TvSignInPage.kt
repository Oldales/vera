package com.notdxbi.dxbi.tv.tvui.screens

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.em
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.withStarted
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraQrCode
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvLink
import com.notdxbi.dxbi.tv.tvui.TvLinkApi
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvBack
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvHere
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvLumi
import com.notdxbi.dxbi.tv.tvui.parts.tvLumiRoom
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Signing in: with a phone's camera, or typed here (which Back leaves). The code goes on being asked about
 * while the form is open, so a phone that's halfway through still signs this TV in, and Back finds the same code.
 */
@Composable
internal fun TvSignInPage(route: TvRoute) {
    val stremio = LocalTvShell.current.stremio
    var typing by remember { mutableStateOf(false) }
    var typed by remember { mutableStateOf(false) }
    var link by remember { mutableStateOf<TvLink>(TvLink.Asking(1)) }
    var problem by remember { mutableStateOf<String?>(null) }
    fun tell(told: TvLink.Told) {
        link = link.next(told)
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(link) {
        when (val now = link) {
            is TvLink.Asking -> tell(TvLinkApi.create()?.let { TvLink.Told.Code(now.gen, it) } ?: TvLink.Told.NoCode(now.gen))
            is TvLink.Showing -> {
                val until = SystemClock.elapsedRealtime() + TvLinkApi.LIFE_MS
                // (nothing is asked while another app is in front; a code that ran out meanwhile is replaced on the way back)
                lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                    withTimeoutOrNull((until - SystemClock.elapsedRealtime()).coerceAtLeast(0)) {
                        while (true) {
                            delay(TvLinkApi.POLL_MS)
                            tell(TvLinkApi.read(now.gen, now.code))
                        }
                    }
                    tell(TvLink.Told.Expired(now.gen))
                }
            }
            is TvLink.Entering -> stremio.signInWithToken(now.key)?.let {
                problem = it
                tell(TvLink.Told.Refused(now.gen))
            }
            is TvLink.Failed -> {
                delay(AGAIN_MS)
                lifecycle.withStarted { tell(TvLink.Told.Fresh) }
            }
        }
    }
    if (typing) {
        TvSignInForm(stremio, route, TvBack({ TvHere(typing = true) }) { typing = false })
        LaunchedEffect(Unit) { typed = true }
    } else {
        WithPhone(link, problem, route, start = if (typed) "si-rem" else "si-new", another = { problem = null; tell(TvLink.Told.Fresh) }) { typing = true }
    }
}

@Composable
internal fun TvTwoSides(left: @Composable ColumnScope.() -> Unit, right: @Composable ColumnScope.() -> Unit) {
    Row(Modifier.fillMaxSize().padding(horizontal = 190.px), horizontalArrangement = Arrangement.spacedBy(120.px), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f), content = left)
        Column(Modifier.width(620.px), horizontalAlignment = Alignment.CenterHorizontally, content = right)
    }
}

/** What went wrong, under the buttons. It takes no room of its own, so nothing moves when it comes. */
@Composable
internal fun TvProblem(text: String?) {
    Box(Modifier.height(0.px).wrapContentHeight(Alignment.Top, unbounded = true).padding(top = 24.px)) {
        if (text != null) TvText(text, TvType.Body, TvColour.Bad, maxLines = 2)
    }
}

@Composable
private fun WithPhone(now: TvLink, problem: String?, route: TvRoute, start: String, another: () -> Unit, typeHere: () -> Unit) {
    TvPlace(route, start) {
        TvTwoSides(
            left = {
                TvLumi(LumiMood.Idle, 190.px, Modifier.tvLumiRoom())
                TvText("Welcome to Vera", TvType.heading(68), Modifier.padding(top = 28.px, bottom = 20.px))
                TvText(
                    "Point your phone's camera at the code and sign in there. This TV carries on by itself.",
                    TvType.ui(27, line = 1.5), TvColour.Text2, Modifier.widthIn(max = 720.px).padding(bottom = 30.px),
                )
                TvCluster("si", TvAxis.X) {
                    Row(horizontalArrangement = Arrangement.spacedBy(20.px)) {
                        TvButton("si-new", "New code", another, primary = true)
                        TvButton("si-rem", "Type it here instead", typeHere)
                    }
                }
                TvProblem(if (now is TvLink.Failed) "Couldn't get a code. Check your connection." else problem)
            },
            right = {
                val code = (now as? TvLink.Showing)?.code
                Box(
                    Modifier.size(420.px).background(if (code != null) TvColour.Ivory else TvColour.Surface, RoundedCornerShape(24.px)).padding(36.px),
                    contentAlignment = Alignment.Center,
                ) {
                    if (code != null) VeraQrCode(code.link, Modifier.fillMaxSize())
                    else if (now !is TvLink.Failed) VeraCinemaArc(size = 64.px, strokeWidth = 5.px, color = TvColour.Amber)
                }
                TvText(code?.code ?: " ", TvType.heading(68, .06f).copy(lineHeight = 1.4.em), TvColour.Ivory, Modifier.padding(top = 26.px), maxLines = 1)
                TvText(
                    when (now) {
                        is TvLink.Showing -> "Works for the next 5 minutes"
                        is TvLink.Entering -> "Signing in…"
                        else -> " "
                    },
                    TvType.ui(27, line = 1.5), TvColour.Text2, Modifier.padding(top = 6.px, bottom = 30.px),
                )
            },
        )
    }
}

private const val AGAIN_MS = 15_000L
