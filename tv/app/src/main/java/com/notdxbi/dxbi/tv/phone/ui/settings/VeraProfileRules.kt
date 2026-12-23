package com.notdxbi.dxbi.tv.phone.ui.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.notdxbi.dxbi.tv.phone.Stremio
import kotlinx.coroutines.launch
import org.json.JSONObject

// What the phone's and the TV's start and Who's watching decide the same way.

/**
 * Stremio's library and account pulled again once a profile is chosen, and each time the app comes back to the
 * front (REV 44: nothing asked Stremio to sync a library that wasn't empty, so what other devices watched came
 * late). Stremio's own apps do it at start and on every focus; the plugin asks at most every 30 s
 * (vera/search.js, freshen).
 */
@Composable
internal fun VeraFreshen(stremio: Stremio) {
    val owner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    DisposableEffect(owner) {
        val watch = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_START) scope.launch { runCatching { stremio.veraCall("phone.veraFreshen") } }
            else if (event == Lifecycle.Event.ON_STOP) stremio.veraFlushSignals()
        }
        owner.lifecycle.addObserver(watch)
        onDispose { owner.lifecycle.removeObserver(watch) }
    }
}

/**
 * Fail-closed check for opening cached Home before fresh engine profiles arrive:
 * requires an explicit [instantHomeSafe] snapshot proving a single unlocked non-kids profile
 * with no parental PIN or Stremio profile PIN (independent of Stremio's lock timeout).
 */
internal fun veraStartupCanOpenCached(profiles: JSONObject?): Boolean {
    if (profiles == null) return false
    if (profiles.optBoolean("show", true)) return false
    // (REV 195: the profile in use still locked never opens Home, whatever else the snapshot says)
    if (profiles.optBoolean("mustChoose", false)) return false
    if (!profiles.optBoolean("instantHomeSafe", false)) return false
    if (profiles.optBoolean("pinSet", true)) return false
    val list = profiles.optJSONArray("list") ?: return false
    if (list.length() != 1) return false
    val only = list.optJSONObject(0) ?: return false
    if (only.optBoolean("pinToOpen", false) || only.optBoolean("stremioPin", false)) return false
    if (only.optInt("kids", 0) > 0) return false
    return true
}

/** The engine's own answer opens Home without the picker only when it isn't asked for and the profile in use isn't locked. */
internal fun veraStartupFreshOpens(profiles: JSONObject): Boolean =
    !profiles.optBoolean("show") && !profiles.optBoolean("mustChoose", false)

/** The picker is asked for, or the profile in use is locked (a snapshot saying one without the other still shows it). */
internal fun veraStartupWantsPicker(profiles: JSONObject): Boolean =
    profiles.optBoolean("show") || profiles.optBoolean("mustChoose", false)

/** Pure policy: editing profiles (and entering Edit mode) is disallowed while the active profile is locked (`mustChoose`). */
internal fun veraCanEditProfiles(mustChoose: Boolean): Boolean = !mustChoose

/** Pure policy: Add profile is hidden while locked (`mustChoose`) or on a kids profile unless PIN-verified. */
internal fun veraCanShowAddProfile(
    mustChoose: Boolean,
    isKids: Boolean,
    canAdd: Boolean,
    canManage: Boolean,
    pinVerified: Boolean,
): Boolean = !mustChoose && canAdd && canManage && (!isKids || pinVerified)

/** Formats a clear lockout wait message when a PIN verification response reports lockout (`locked: true`). */
internal fun veraPinLockoutMessage(response: JSONObject?): String? {
    if (response == null || !response.optBoolean("locked", false)) return null
    val ms = response.optLong("retryAfterMs", 0L)
    val secs = ((if (ms > 0L) ms else 30_000L) + 999L) / 1000L
    return "Too many tries. Wait ${secs}s."
}
