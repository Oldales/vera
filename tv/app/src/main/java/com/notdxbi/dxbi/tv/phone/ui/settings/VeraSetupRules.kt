package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.Account
import com.notdxbi.dxbi.tv.phone.net.AddonDescriptor
import org.json.JSONObject

/**
 * Pure first-time Setup Wizard state machine and rules, proved in `vera/proofs/SetupWizardSpec.lean`.
 * Kept in `main/` with no Android UI dependencies so Android phone, iOS, TV and Desktop share the same logic.
 */
enum class SetupWizardStep {
    RETURNING,
    ADDONS,
    PROFILE,
    API_KEYS,
    LUMI,
}

enum class SetupEntryMode {
    NONE,
    RETURNING,
    FULL,
}

/**
 * Vera-specific signals indicating this account already has an existing Vera setup on another device.
 * Purely Stremio-side state (Stremio addons, Stremio watch history, Stremio Premium profiles/PINs)
 * is intentionally excluded so existing Stremio users trying Vera for the first time still get the
 * full Vera setup wizard.
 */
data class SetupAccountSignals(
    val veraMultiViewer: Boolean,
    val veraParentPin: Boolean,
    val hasDbKey: Boolean,
    val hasShareLink: Boolean,
)

data class SetupEntryContext(
    val ready: Boolean,
    val signedIn: Boolean,
    val guest: Boolean,
    val mustChoose: Boolean,
    val isKids: Boolean,
    val kidsUnlocked: Boolean = false,
    val justEntered: Boolean,
    val pending: Boolean,
    val completed: Boolean,
    val explicitReopen: Boolean,
    val signals: SetupAccountSignals,
)

data class SetupDbKeyInfo(
    val key: String,
    val name: String,
    val summary: String,
    val signupUrl: String,
    val signupLabel: String,
)

/** The three optional media-database API keys highlighted in first-time setup. */
val SETUP_DB_KEYS: List<SetupDbKeyInfo> = listOf(
    SetupDbKeyInfo(
        key = "tmdbKey",
        name = "TMDB",
        summary = "Recommendations, Browse, cast pages and reviews",
        signupUrl = "https://www.themoviedb.org/settings/api",
        signupLabel = "Get a free TMDB key",
    ),
    SetupDbKeyInfo(
        key = "tvdbKey",
        name = "TVDB",
        summary = "Artwork, cast photos and episode names",
        signupUrl = "https://www.thetvdb.com/api-information",
        signupLabel = "Get a free TVDB key",
    ),
    SetupDbKeyInfo(
        key = "mdblistKey",
        name = "MDBList",
        summary = "Letterboxd, Trakt and audience scores",
        signupUrl = "https://mdblist.com/preferences/",
        signupLabel = "Get a free MDBList key",
    ),
)

/** Mirrors `SetupWizard.isReturningAccount` in `vera/proofs/SetupWizardSpec.lean`. */
fun isReturningSetupAccount(signedIn: Boolean, sig: SetupAccountSignals): Boolean =
    signedIn && (sig.veraMultiViewer || sig.veraParentPin || sig.hasDbKey || sig.hasShareLink)

/** Mirrors `SetupWizard.decideEntry` in `vera/proofs/SetupWizardSpec.lean`. */
fun decideSetupEntry(c: SetupEntryContext): SetupEntryMode = when {
    !c.ready -> SetupEntryMode.NONE
    !c.signedIn && !c.guest -> SetupEntryMode.NONE
    c.mustChoose -> SetupEntryMode.NONE
    c.explicitReopen -> if (c.isKids && !c.kidsUnlocked) SetupEntryMode.NONE else SetupEntryMode.FULL
    c.isKids -> SetupEntryMode.NONE
    c.completed -> SetupEntryMode.NONE
    !c.justEntered && !c.pending -> SetupEntryMode.NONE
    c.pending -> SetupEntryMode.FULL
    isReturningSetupAccount(c.signedIn, c.signals) -> SetupEntryMode.RETURNING
    else -> SetupEntryMode.FULL
}

/** Mirrors `SetupWizard.initialStep`. */
fun setupInitialStep(mode: SetupEntryMode): SetupWizardStep? = when (mode) {
    SetupEntryMode.NONE -> null
    SetupEntryMode.RETURNING -> SetupWizardStep.RETURNING
    SetupEntryMode.FULL -> SetupWizardStep.ADDONS
}

/** Mirrors `SetupWizard.canUseShareCode`. */
fun setupCanUseShareCode(signedIn: Boolean, isKids: Boolean, kidsUnlocked: Boolean = false): Boolean =
    signedIn && (!isKids || kidsUnlocked)

/** Mirrors `SetupWizard.includesProfileStep`. */
fun setupIncludesProfileStep(signedIn: Boolean, canManage: Boolean): Boolean = signedIn && canManage

/** Ordered list of active full-wizard steps for the given session. */
fun setupStepsFor(signedIn: Boolean, canManage: Boolean): List<SetupWizardStep> = buildList {
    add(SetupWizardStep.ADDONS)
    if (setupIncludesProfileStep(signedIn, canManage)) add(SetupWizardStep.PROFILE)
    add(SetupWizardStep.API_KEYS)
    add(SetupWizardStep.LUMI)
}

/** Mirrors `SetupWizard.isActiveFullStep`. */
fun setupIsActiveFullStep(step: SetupWizardStep, signedIn: Boolean, canManage: Boolean): Boolean = when (step) {
    SetupWizardStep.RETURNING -> false
    SetupWizardStep.ADDONS -> true
    SetupWizardStep.PROFILE -> setupIncludesProfileStep(signedIn, canManage)
    SetupWizardStep.API_KEYS -> true
    SetupWizardStep.LUMI -> true
}

/** Mirrors `SetupWizard.nextStep`. */
fun setupNextStep(step: SetupWizardStep, signedIn: Boolean, canManage: Boolean): SetupWizardStep? = when (step) {
    SetupWizardStep.RETURNING -> null
    SetupWizardStep.ADDONS -> if (setupIncludesProfileStep(signedIn, canManage)) SetupWizardStep.PROFILE else SetupWizardStep.API_KEYS
    SetupWizardStep.PROFILE -> SetupWizardStep.API_KEYS
    SetupWizardStep.API_KEYS -> SetupWizardStep.LUMI
    SetupWizardStep.LUMI -> null
}

/** Mirrors `SetupWizard.prevStep`. */
fun setupPrevStep(step: SetupWizardStep, signedIn: Boolean, canManage: Boolean): SetupWizardStep? = when (step) {
    SetupWizardStep.RETURNING -> null
    SetupWizardStep.ADDONS -> null
    SetupWizardStep.PROFILE -> SetupWizardStep.ADDONS
    SetupWizardStep.API_KEYS -> if (setupIncludesProfileStep(signedIn, canManage)) SetupWizardStep.PROFILE else SetupWizardStep.ADDONS
    SetupWizardStep.LUMI -> SetupWizardStep.API_KEYS
}

/** Stable per-account identity string (`"acc:<key>"` or `"guest"`), or null when signed out. Hash before storing on disk. */
fun setupAccountStorageKey(account: Account?, guest: Boolean): String? = when {
    account?.signedIn == true && account.accountKey.isNotEmpty() -> "acc:${account.accountKey}"
    guest -> "guest"
    else -> null
}

private val NON_STREAM_ADDON_IDS = setOf(
    "org.stremio.local",
    "org.stremio.watchhub",
    "com.stremio.watchhub",
    "org.stremio.youtube",
    "com.linvo.cinemeta",
    "org.stremio.opensubtitlesv3",
    "org.stremio.tmdbcollections",
    "tmdb-collections",
)

private val NON_STREAM_HOST_FRAGMENTS = listOf(
    "://watchhub.strem.io/",
    "tmdb-collections.baby-beamup.club/",
)

private val PLAYABLE_STREAM_TYPES = setOf("movie", "series", "anime")

/**
 * True when [addon] declares a playable `stream` resource for films, series or anime —
 * excluding Stremio's built-in local-file, rent-redirect (WatchHub) and collection-link addons
 * (such as TMDB Collections) so first-time users are not falsely told they already have stream sources.
 */
fun isStreamAddon(addon: AddonDescriptor): Boolean {
    val id = addon.id.trim().lowercase()
    if (id in NON_STREAM_ADDON_IDS || id.contains("tmdb-collections") || id.contains("tmdbcollections")) return false
    val url = addon.transportUrl.trim().lowercase()
    if (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost") || url.startsWith("http://[::1]")) return false
    if (NON_STREAM_HOST_FRAGMENTS.any { it in url }) return false
    return addon.resources.any { r ->
        if (!r.name.equals("stream", ignoreCase = true)) return@any false
        val types = r.types ?: addon.types
        types.isEmpty() || types.any { it.lowercase() in PLAYABLE_STREAM_TYPES }
    }
}

/** Installed addons that provide playable streams. */
fun streamAddonsOf(addons: List<AddonDescriptor>): List<AddonDescriptor> =
    addons.filter(::isStreamAddon)

/**
 * Builds Vera-only [SetupAccountSignals] from startup profiles, DB key state, and Share state.
 * Stremio-side profiles (`profiles.stremio == true`) and Stremio profile PINs do not count as an
 * existing Vera setup.
 */
fun buildSetupAccountSignals(
    profiles: JSONObject?,
    hasDbKey: Boolean,
    hasShareLink: Boolean,
): SetupAccountSignals {
    val stremioManaged = profiles?.optBoolean("stremio", false) == true
    val viewerCount = profiles?.optJSONArray("list")?.length() ?: 0
    val veraParentPin = profiles?.optBoolean("pinSet", false) == true
    return SetupAccountSignals(
        veraMultiViewer = !stremioManaged && viewerCount > 1,
        veraParentPin = veraParentPin,
        hasDbKey = hasDbKey,
        hasShareLink = hasShareLink,
    )
}
