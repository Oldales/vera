package com.notdxbi.dxbi.tv.tvui.parts

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiDepth
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraQrCode
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.delay

/**
 * "Do this on your phone": what, how, and a code. What was done there is looked for while this is open. [link]: what the
 * code opens; else the steps, and where to get Vera for the phone.
 */
internal data class TvOnPhone(val title: String, val text: String, val link: String = PHONE_HELP) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = OnPhone(key, leaving, this)
}

@Composable
private fun OnPhone(key: Int, leaving: Boolean, what: TvOnPhone) {
    val stremio = LocalTvShell.current.stremio
    val people = LocalTvShell.current.people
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
                Box(Modifier.size(320.px).background(TvColour.Ivory, RoundedCornerShape(24.px)).padding(28.px)) { VeraQrCode(what.link, Modifier.fillMaxSize()) }
            }
        }
    }
}

private const val FIRST_LOOK_MS = 5_000L
private const val LOOK_MS = 16_000L
private const val PHONE_HELP = "https://github.com/Oldales/vera#profiles-on-your-phone"
