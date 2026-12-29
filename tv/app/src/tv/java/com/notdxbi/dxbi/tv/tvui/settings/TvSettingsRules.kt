package com.notdxbi.dxbi.tv.tvui.settings

import com.notdxbi.dxbi.tv.phone.Addon
import com.notdxbi.dxbi.tv.phone.Setting
import com.notdxbi.dxbi.tv.phone.ui.settings.COMMON_LANGUAGES
import com.notdxbi.dxbi.tv.phone.ui.settings.KEY_USES
import com.notdxbi.dxbi.tv.phone.ui.settings.NOT_ON_PHONE
import com.notdxbi.dxbi.tv.phone.ui.settings.SECRET
import com.notdxbi.dxbi.tv.phone.ui.settings.SHORT
import com.notdxbi.dxbi.tv.phone.ui.settings.summary

/*
 * Pure rules for TV Settings, Home rows, Languages, Addons, and Guest filtering.
 * Mirrors vera/proofs/TvSettingsSpec.lean.
 */

// ---- 1. Home rows state machine ----

internal data class TvHomeRowItem(
    val key: String,
    val name: String,
    val subtitle: String,
    val isVera: Boolean,
    val catalogIndex: Int = 0,
)

internal enum class TvHomeRowsMoveDir { UP, DOWN }

internal data class TvHomeRowsState(
    val rows: List<TvHomeRowItem>,
    val hidden: Set<String>,
    val lifted: String? = null,
    val pendingSync: Pair<List<TvHomeRowItem>, Set<String>>? = null,
)

internal sealed interface TvHomeRowsEvent {
    data class Ok(val key: String) : TvHomeRowsEvent
    data class Hold(val key: String) : TvHomeRowsEvent
    data class Move(val dir: TvHomeRowsMoveDir) : TvHomeRowsEvent
    data object Back : TvHomeRowsEvent
    data class Sync(val rows: List<TvHomeRowItem>, val hidden: Set<String>) : TvHomeRowsEvent
}

internal sealed interface TvHomeRowsOutcome {
    val state: TvHomeRowsState
    val changedLayout: Boolean

    data class Stay(override val state: TvHomeRowsState, override val changedLayout: Boolean = false) : TvHomeRowsOutcome
    data class Close(override val state: TvHomeRowsState) : TvHomeRowsOutcome {
        override val changedLayout: Boolean get() = false
    }
}

private fun dropLifted(state: TvHomeRowsState): TvHomeRowsState {
    val pending = state.pendingSync
    return if (pending != null) TvHomeRowsState(pending.first, pending.second, lifted = null, pendingSync = null)
    else state.copy(lifted = null)
}

/** Pure reducer for the Home rows drawer (vera/proofs/TvSettingsSpec.lean, `stepRows`). */
internal fun tvStepHomeRows(state: TvHomeRowsState, event: TvHomeRowsEvent): TvHomeRowsOutcome = when (event) {
    is TvHomeRowsEvent.Ok -> {
        if (state.lifted != null) {
            TvHomeRowsOutcome.Stay(dropLifted(state))
        } else {
            val nextHidden = if (event.key in state.hidden) state.hidden - event.key else state.hidden + event.key
            TvHomeRowsOutcome.Stay(state.copy(hidden = nextHidden), changedLayout = true)
        }
    }
    is TvHomeRowsEvent.Hold -> {
        if (state.lifted != null) {
            TvHomeRowsOutcome.Stay(dropLifted(state))
        } else if (state.rows.any { it.key == event.key }) {
            TvHomeRowsOutcome.Stay(state.copy(lifted = event.key))
        } else {
            TvHomeRowsOutcome.Stay(state)
        }
    }
    is TvHomeRowsEvent.Move -> {
        val lifted = state.lifted
        val idx = if (lifted == null) -1 else state.rows.indexOfFirst { it.key == lifted }
        if (idx < 0) {
            TvHomeRowsOutcome.Stay(state)
        } else {
            val swapIdx = when (event.dir) {
                TvHomeRowsMoveDir.UP -> if (idx > 0) idx - 1 else -1
                TvHomeRowsMoveDir.DOWN -> if (idx + 1 < state.rows.size) idx else -1
            }
            if (swapIdx < 0) {
                TvHomeRowsOutcome.Stay(state)
            } else {
                val next = state.rows.toMutableList()
                val tmp = next[swapIdx]
                next[swapIdx] = next[swapIdx + 1]
                next[swapIdx + 1] = tmp
                TvHomeRowsOutcome.Stay(state.copy(rows = next, pendingSync = null), changedLayout = true)
            }
        }
    }
    TvHomeRowsEvent.Back -> {
        if (state.lifted != null) TvHomeRowsOutcome.Stay(dropLifted(state))
        else TvHomeRowsOutcome.Close(state)
    }
    is TvHomeRowsEvent.Sync -> {
        // (vera/proofs/TvSettingsSpec.lean, sync_does_not_move_rows_while_lifted + drop_applies_pending_sync_via_ok/back)
        if (state.lifted != null) TvHomeRowsOutcome.Stay(state.copy(pendingSync = event.rows to event.hidden))
        else TvHomeRowsOutcome.Stay(TvHomeRowsState(event.rows, event.hidden, lifted = null, pendingSync = null))
    }
}

// ---- 2. Settings lock gate (vera/proofs/TvSettingsSpec.lean, `resolveSettingsLock`) ----

internal enum class TvSettingsLockDecision { ALLOW, PROMPT_PIN, FAIL_CLOSED_BACK }

/** Fails closed when `veraLocked()` returns `null` (engine not ready), matching `VeraSettings.kt`. */
internal fun tvResolveSettingsLock(locked: Boolean?, autoUnlocked: Boolean): TvSettingsLockDecision = when (locked) {
    false -> TvSettingsLockDecision.ALLOW
    true -> if (autoUnlocked) TvSettingsLockDecision.ALLOW else TvSettingsLockDecision.PROMPT_PIN
    null -> TvSettingsLockDecision.FAIL_CLOSED_BACK
}

// ---- 2. Settings visibility, guest & addon rules ----

/** Web-TV-only or unimplemented settings excluded from native TV Settings. */
internal val TV_SETTINGS_LEAVE_OUT: Set<String> = NOT_ON_PHONE + setOf(
    // Native TV is gated by BuildConfig.NATIVE_TV, never the web-TV toggle
    "veraTvScreens",
    // Native Android TV plays no intro or UI sounds yet
    "soundVolume",
)

/** Settings excluded on this TV's Android version: Android 12+ has its own "Match content frame rate" setting. */
internal fun tvSettingsLeaveOut(sdk: Int): Set<String> =
    if (sdk >= 31) TV_SETTINGS_LEAVE_OUT + "veraMatchRate" else TV_SETTINGS_LEAVE_OUT

/** Settings that require a signed-in Stremio account and are omitted for guests. */
internal val TV_ACCOUNT_ONLY_KEYS: Set<String> = setOf(
    "profileSync",
    "go.syncServer",
    "go.syncVault",
    "go.reportProblem",
    "about.signout",
)

internal fun tvShowAccountRow(guest: Boolean): Boolean = !guest

internal fun tvCanUninstallAddon(installed: Boolean, isProtected: Boolean): Boolean = installed && !isProtected

internal val LANGUAGE_SETTING_KEYS = setOf(
    "st.audioLanguage",
    "st.secondaryAudioLanguage",
    "st.subtitlesLanguage",
    "st.secondarySubtitlesLanguage",
)

/** Puts None (if present) then COMMON_LANGUAGES first, followed by the rest, preserving every option. */
internal fun tvOrderLanguageOptions(options: List<Pair<Any?, String>>): List<Pair<Any?, String>> {
    val none = options.filter { it.first == null }
    val nonNull = options.filter { it.first != null }
    val commonRank = COMMON_LANGUAGES.withIndex().associate { (i, code) -> code to i }
    val first = nonNull.filter { (it.first as? String) in commonRank }
        .sortedBy { commonRank[it.first as? String] ?: Int.MAX_VALUE }
    val rest = nonNull.filter { (it.first as? String) !in commonRank }
    return none + first + rest
}

internal fun tvPickOptions(s: Setting): List<Pair<Any?, String>> =
    if (s.key in LANGUAGE_SETTING_KEYS) tvOrderLanguageOptions(s.options) else s.options

/** Whether a setting requires typing and delegates to the phone via QR on TV. */
internal fun tvNeedsPhoneInput(s: Setting): Boolean =
    s.type == "input" || s.key in setOf("go.lumiCustomise", "go.syncVault", "go.syncServer", "go.server")

/** Adapts phone copy in shared catalogs for the TV screen. */
internal fun tvAdaptText(raw: String): String = raw
    .replace("this phone's", "this TV's")
    .replace("this phone", "this TV")
    .replace("Profile → Your stats", "Your stats")

/** Right-hand value text shown on a TV setting row (reuses shared `summary`, keeping TV short overrides for secrets/vault). */
internal fun tvSettingValue(s: Setting, status: String? = null): String? {
    if (status != null) return status
    val typed = (s.value as? String)?.trim().orEmpty()
    return when {
        s.key in SECRET -> when {
            typed.isNotEmpty() -> "Added"
            s.sharedBy.isNotBlank() -> "Shared"
            else -> "Not added"
        }
        s.key == "go.syncVault" -> if (s.value == true) "On" else "Off"
        s.type == "select" || s.type == "input" -> summary(s).ifEmpty { null }
        else -> null
    }
}

/** Subtitle line under a TV setting name (blocked reason wins; never exposes secret keys). */
internal fun tvSettingSubtitle(s: Setting, blocked: String?, extraNote: String? = null): String? {
    if (!blocked.isNullOrBlank()) return tvAdaptText(blocked)
    val typed = (s.value as? String)?.trim().orEmpty()
    val base = when {
        s.key in SECRET -> {
            val prefix = when {
                typed.isNotEmpty() -> null
                s.sharedBy.isNotBlank() -> "Shared by ${s.sharedBy}"
                else -> null
            }
            val uses = KEY_USES[s.key]
            listOfNotNull(prefix, uses?.replaceFirstChar { it.uppercase() }).joinToString(" · ").ifEmpty { null }
        }
        s.key == "go.syncVault" -> if (s.value == true) "Same API keys on all your devices" else "Off: each device keeps its own keys"
        s.key == "go.customise" -> "Hold OK to pick a row up, then move it"
        s.key == "go.libraryCategories" && typed.isNotEmpty() -> typed
        s.key == "veraAiModel" -> "Type a model id on your phone"
        s.key == "veraStreamHide" -> "Hide streams containing words you pick on your phone"
        s.key == "veraStreamPrefer" -> "Put streams with words you pick on your phone first"
        else -> (SHORT[s.key] ?: s.description.takeIf { it.isNotBlank() && s.type != "select" })?.let(::tvAdaptText)
    }
    return listOfNotNull(base, extraNote?.takeIf { it.isNotBlank() }?.let(::tvAdaptText))
        .joinToString(" · ")
        .ifEmpty { null }
}

/** Formats an addon's types and version for its row subtitle. */
internal fun tvAddonSubtitle(addon: Addon): String {
    val types = addon.types.map { tvAddonTypeName(it) }.distinct().joinToString(", ")
    val version = addon.version.takeIf { it.isNotBlank() }?.let { "v$it" }
    return listOfNotNull(types.ifEmpty { null }, version).joinToString(" · ").ifEmpty { "Addon" }
}

internal fun tvAddonTypeName(type: String): String = when (type) {
    "movie" -> "Films"
    "series" -> "Series"
    "tv" -> "TV"
    "channel" -> "Channels"
    else -> type.split('.', '_')
        .filter { it.isNotBlank() }
        .joinToString(" ") {
            when (it.lowercase()) {
                "movie", "movies" -> "films"
                "series" -> "series"
                else -> it
            }
        }
        .replaceFirstChar { it.uppercase() }
}

/** Maps a Settings route arg (e.g. "addons" from No connection) to its rail index. */
internal fun tvSettingsSectionIndex(arg: String): Int = when (arg.trim().lowercase()) {
    "look" -> 0
    "home" -> 1
    "library" -> 2
    "streams" -> 3
    "player" -> 4
    "episodes" -> 5
    "subtitles", "audio" -> 6
    "party" -> 7
    "reviews" -> 8
    "profile" -> 9
    "addons" -> 10
    "ai", "keys" -> 11
    "privacy", "sync" -> 12
    "about" -> 13
    else -> 0
}

/** Stable lowercase control id safe for test tags and walk.py. */
internal fun tvControlId(prefix: String, raw: String): String {
    val clean = raw.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-')
    return if (clean.isEmpty()) "$prefix-0" else "$prefix-$clean"
}
