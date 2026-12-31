package com.notdxbi.dxbi.tv.phone.ui.stats

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.text.format.DateFormat
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import com.notdxbi.dxbi.tv.diagnostics.VeraLab
import com.notdxbi.dxbi.tv.phone.ui.StatsClock
import java.util.Calendar
import java.util.Locale

/** Today, the device's own way to write a time, and its clock */
@Composable
internal fun rememberStatsClock(): StatsClock {
    val context = LocalContext.current
    val now = Calendar.getInstance().apply { timeInMillis = VeraLab.now() }
    val today = "%04d-%02d-%02d".format(Locale.ROOT, now.get(Calendar.YEAR), now.get(Calendar.MONTH) + 1, now.get(Calendar.DAY_OF_MONTH))
    val hours24 = DateFormat.is24HourFormat(context)
    return remember(today, hours24) {
        val calendar = Calendar.getInstance()
        StatsClock(today, hours24) { ms ->
            calendar.timeInMillis = ms
            calendar.get(Calendar.HOUR_OF_DAY) * 60 + calendar.get(Calendar.MINUTE)
        }
    }
}

internal fun statsOnline(context: Context): Boolean = runCatching {
    val network = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    network.getNetworkCapabilities(network.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
}.getOrDefault(true)
