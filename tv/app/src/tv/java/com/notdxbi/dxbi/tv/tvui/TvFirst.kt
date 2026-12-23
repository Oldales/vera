package com.notdxbi.dxbi.tv.tvui

import com.notdxbi.dxbi.tv.phone.ui.settings.veraStartupCanOpenCached
import com.notdxbi.dxbi.tv.phone.ui.settings.veraStartupFreshOpens
import com.notdxbi.dxbi.tv.phone.ui.settings.veraStartupWantsPicker
import org.json.JSONObject

/** What Vera opens with. */
enum class TvFirst { LOADING, SIGN_IN, WHO, PROBLEM, BROWSE }

/**
 * The first screen, from what is known so far. [picked]: a viewer was chosen since Vera opened. [profiles]: the saved
 * ones or, once [fresh], the engine's own. [unreachable]: Stremio's page didn't load. Nothing opens without an account (or the choice to go on without one), nor
 * past a viewer who has to be picked (vera/proofs/TvNavSpec.lean, `firstScreen`).
 */
internal fun tvFirst(
    ready: Boolean,
    signedIn: Boolean?,
    guest: Boolean,
    picked: Boolean,
    profiles: JSONObject?,
    fresh: Boolean,
    problem: Boolean,
    unreachable: Boolean,
): TvFirst = when {
    !ready && unreachable -> TvFirst.PROBLEM
    !ready || signedIn == null && !guest -> TvFirst.LOADING
    signedIn != true && !guest -> TvFirst.SIGN_IN
    picked -> TvFirst.BROWSE
    profiles != null && (if (fresh) veraStartupFreshOpens(profiles) else veraStartupCanOpenCached(profiles)) -> TvFirst.BROWSE
    problem -> TvFirst.PROBLEM
    profiles != null && veraStartupWantsPicker(profiles) -> TvFirst.WHO
    else -> TvFirst.LOADING
}
