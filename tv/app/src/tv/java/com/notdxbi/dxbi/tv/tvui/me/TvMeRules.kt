package com.notdxbi.dxbi.tv.tvui.me

import com.notdxbi.dxbi.tv.phone.ui.settings.Profile
import com.notdxbi.dxbi.tv.phone.ui.statsDays
import com.notdxbi.dxbi.tv.phone.ui.statsHours
import org.json.JSONObject

/** Pure Avatar menu rules (proved in vera/proofs/TvSettingsSpec.lean). */
internal enum class TvMeEntry {
    STATS,
    PARTY,
    SHARE,
    UPDATES,
    SETTINGS,
    WHO,
    LEAVE_KIDS,
    SIGN_IN,
}

/** Which rows appear in the Avatar menu for the active viewer and account state. */
internal fun tvMeEntries(inKids: Boolean, guest: Boolean): List<TvMeEntry> {
    if (inKids) return listOf(TvMeEntry.LEAVE_KIDS)
    return buildList {
        add(TvMeEntry.STATS)
        add(TvMeEntry.PARTY)
        if (!guest) add(TvMeEntry.SHARE)
        add(TvMeEntry.UPDATES)
        add(TvMeEntry.SETTINGS)
        add(TvMeEntry.WHO)
        if (guest) add(TvMeEntry.SIGN_IN)
    }
}

/** The status line under the viewer faces row (`#mname`). */
internal fun tvMeViewerNote(focused: Profile?, currentId: String?): String = when {
    focused == null -> " "
    focused.id == currentId -> "${focused.name} · watching now"
    focused.pinToOpen || focused.stremioPin -> "${focused.name} · needs a PIN"
    else -> focused.name
}

/** Subtitle under Check for updates when an update is ready. */
internal fun tvMeUpdateSub(availableVersion: String?): String? =
    availableVersion?.takeIf { it.isNotBlank() }?.let { "Vera $it is ready" }

/** Subtitle under Your stats ("26h 14m in the last 30 days"), or null when off / zero / unavailable. */
internal fun tvMeStatsSub(stats: JSONObject?): String? {
    if (stats == null || stats.optBoolean("off")) return null
    val total = statsDays(stats).days.sum()
    if (total <= 0.0) return null
    return "${statsHours(total)} in the last 30 days"
}
