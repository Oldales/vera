package com.notdxbi.dxbi.tv.phone.ui.shared

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.BuildConfig
import com.notdxbi.dxbi.tv.diagnostics.VeraExit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Vera Beta only: what closed the app the last time, to be copied and sent. It leaves the phone no other way. */
@Composable
fun VeraCrashNote() {
    if (!BuildConfig.IS_BETA) return
    val context = LocalContext.current
    var news by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { news = withContext(Dispatchers.IO) { VeraExit.news(context.applicationContext) } }
    val text = news ?: return
    VeraDialog(
        title = "Vera closed because of an error",
        onDismiss = { news = null },
        confirmLabel = "Copy details",
        onConfirm = {
            context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Vera error", text))
            news = null
        },
        dismissLabel = "Close",
    ) {
        Text(text, Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState()), fontSize = 12.sp)
    }
}
