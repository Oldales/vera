package com.notdxbi.dxbi.tv.phone.ui.stats

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.text.format.DateFormat
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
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

/** Whether there is internet. [back]: it was gone and is there again, so what the other devices have can be asked for */
@Composable
internal fun rememberStatsOnline(back: () -> Unit): Boolean {
    val network = LocalContext.current.getSystemService(ConnectivityManager::class.java) ?: return true
    fun there(it: NetworkCapabilities?) = it?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    var online by remember(network) { mutableStateOf(runCatching { there(network.getNetworkCapabilities(network.activeNetwork)) }.getOrDefault(true)) }
    DisposableEffect(network) {
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(on: Network, can: NetworkCapabilities) { online = there(can) }
            override fun onLost(on: Network) { online = false }
            override fun onBlockedStatusChanged(on: Network, blocked: Boolean) { online = !blocked }
        }
        val registered = runCatching { network.registerDefaultNetworkCallback(callback) }.isSuccess
        onDispose { if (registered) runCatching { network.unregisterNetworkCallback(callback) } }
    }
    var was by remember(network) { mutableStateOf(online) }
    LaunchedEffect(online) {
        if (online && !was) back()
        was = online
    }
    return online
}
