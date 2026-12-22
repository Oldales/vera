package com.notdxbi.dxbi.tv.tvui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.Engine
import com.notdxbi.dxbi.tv.phone.PhoneUiSessionAdapter
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.DxTheme
import com.notdxbi.dxbi.tv.phone.ui.Logo
import com.notdxbi.dxbi.tv.phone.ui.VeraUi
import kotlinx.coroutines.Dispatchers

private val Ground = Color(0xFF09090B)
private val TextMain = Color(0xFFF4F4F6)
private val Amber = Color(0xFFE5A93C)

/** The TV's native screens over Stremio's page ([Engine]). One test screen so far: the shared code runs and signs in. */
@Composable
fun TvApp(engine: Engine) {
    val context = LocalContext.current
    // (Stremio's state is read and turned into screens' data off the main thread, as on the phone)
    val scope = rememberCoroutineScope { Dispatchers.Default }
    val stremio = remember {
        val app = context.applicationContext
        Stremio(app, engine, scope) { registry -> PhoneUiSessionAdapter.register(app, scope, registry) }
    }
    val ready by stremio.ready.collectAsState()
    val account by stremio.account.collectAsState()
    DxTheme {
        Column(
            Modifier.fillMaxSize().background(Ground),
            verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Logo(size = 56.sp)
            val signedIn = account?.signedIn
            if (!ready || signedIn == null) CircularProgressIndicator(Modifier.size(28.dp), color = Amber)
            Text(
                when {
                    !ready || signedIn == null -> "Starting Vera TV…"
                    signedIn -> "Vera TV ready"
                    else -> "Sign in required"
                },
                color = TextMain,
                fontFamily = VeraUi,
                fontSize = 16.sp,
            )
        }
    }
}
