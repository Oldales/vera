package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.Account
import com.notdxbi.dxbi.tv.phone.net.AddonDescriptor
import com.notdxbi.dxbi.tv.phone.net.AddonResource
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraSetupRulesTest {

    private fun emptySignals() = SetupAccountSignals(
        veraMultiViewer = false,
        veraParentPin = false,
        hasDbKey = false,
        hasShareLink = false,
    )

    private fun freshCtx(
        ready: Boolean = true,
        signedIn: Boolean = true,
        guest: Boolean = false,
        mustChoose: Boolean = false,
        isKids: Boolean = false,
        kidsUnlocked: Boolean = false,
        justEntered: Boolean = true,
        pending: Boolean = false,
        completed: Boolean = false,
        explicitReopen: Boolean = false,
        signals: SetupAccountSignals = emptySignals(),
    ) = SetupEntryContext(
        ready = ready,
        signedIn = signedIn,
        guest = guest,
        mustChoose = mustChoose,
        isKids = isKids,
        kidsUnlocked = kidsUnlocked,
        justEntered = justEntered,
        pending = pending,
        completed = completed,
        explicitReopen = explicitReopen,
        signals = signals,
    )

    @Test
    fun pinLockAndKidsSafetyInvariants() {
        // mustChoose never opens, even on explicit reopen or pending
        assertEquals(SetupEntryMode.NONE, decideSetupEntry(freshCtx(mustChoose = true)))
        assertEquals(SetupEntryMode.NONE, decideSetupEntry(freshCtx(mustChoose = true, explicitReopen = true, kidsUnlocked = true)))
        assertEquals(SetupEntryMode.NONE, decideSetupEntry(freshCtx(mustChoose = true, pending = true)))

        // Kids never auto-opens (even if unlocked)
        assertEquals(SetupEntryMode.NONE, decideSetupEntry(freshCtx(isKids = true)))
        assertEquals(SetupEntryMode.NONE, decideSetupEntry(freshCtx(isKids = true, kidsUnlocked = true)))

        // Kids explicit reopen requires parental PIN unlock
        assertEquals(SetupEntryMode.NONE, decideSetupEntry(freshCtx(isKids = true, explicitReopen = true, kidsUnlocked = false)))
        assertEquals(SetupEntryMode.FULL, decideSetupEntry(freshCtx(isKids = true, explicitReopen = true, kidsUnlocked = true)))
    }

    @Test
    fun signedOutAndUnreadyStayNone() {
        assertEquals(SetupEntryMode.NONE, decideSetupEntry(freshCtx(ready = false)))
        assertEquals(SetupEntryMode.NONE, decideSetupEntry(freshCtx(signedIn = false, guest = false)))
    }

    @Test
    fun existingInstallIsNeverAmbushed() {
        assertEquals(
            SetupEntryMode.NONE,
            decideSetupEntry(freshCtx(justEntered = false, pending = false, explicitReopen = false)),
        )
    }

    @Test
    fun completedAccountStaysQuietUnlessReopened() {
        assertEquals(SetupEntryMode.NONE, decideSetupEntry(freshCtx(completed = true, justEntered = true)))
        assertEquals(SetupEntryMode.FULL, decideSetupEntry(freshCtx(completed = true, explicitReopen = true)))
    }

    @Test
    fun freshAccountGetsFullWizard() {
        val mode = decideSetupEntry(freshCtx())
        assertEquals(SetupEntryMode.FULL, mode)
        assertEquals(SetupWizardStep.ADDONS, setupInitialStep(mode))
    }

    @Test
    fun returningVeraAccountGetsSingleStepSummary() {
        val cases = listOf(
            emptySignals().copy(veraMultiViewer = true),
            emptySignals().copy(veraParentPin = true),
            emptySignals().copy(hasDbKey = true),
            emptySignals().copy(hasShareLink = true),
        )
        for (sig in cases) {
            val mode = decideSetupEntry(freshCtx(signals = sig))
            assertEquals("Expected RETURNING for $sig", SetupEntryMode.RETURNING, mode)
            assertEquals(SetupWizardStep.RETURNING, setupInitialStep(mode))
        }
    }

    @Test
    fun existingStremioUserNewToVeraStillGetsFullWizard() {
        // Stremio-managed profiles, Stremio PINs, and Stremio watch history (backdrop) do NOT mark
        // the account as a returning Vera user when no Vera-specific setup exists.
        val stremioProfiles = JSONObject()
            .put("stremio", true)
            .put("pinSet", false)
            .put("backdrop", "https://images.metahub.space/background/medium/tt0133093/img")
            .put(
                "list",
                JSONArray()
                    .put(JSONObject().put("id", "main").put("name", "Alex").put("stremioPin", true))
                    .put(JSONObject().put("id", "other").put("name", "Sam")),
            )
        val sig = buildSetupAccountSignals(
            profiles = stremioProfiles,
            hasDbKey = false,
            hasShareLink = false,
        )
        assertFalse(sig.veraMultiViewer)
        assertFalse(sig.veraParentPin)
        assertFalse(isReturningSetupAccount(signedIn = true, sig = sig))
        assertEquals(SetupEntryMode.FULL, decideSetupEntry(freshCtx(signals = sig)))
    }

    @Test
    fun veraManagedProfilesAndParentPinMarkReturningAccount() {
        val veraProfiles = JSONObject()
            .put("stremio", false)
            .put("pinSet", true)
            .put(
                "list",
                JSONArray()
                    .put(JSONObject().put("id", "main").put("name", "Alex"))
                    .put(JSONObject().put("id", "kids").put("name", "Kid").put("kids", 7)),
            )
        val sig = buildSetupAccountSignals(
            profiles = veraProfiles,
            hasDbKey = false,
            hasShareLink = false,
        )
        assertTrue(sig.veraMultiViewer)
        assertTrue(sig.veraParentPin)
        assertTrue(isReturningSetupAccount(signedIn = true, sig = sig))
        assertEquals(SetupEntryMode.RETURNING, decideSetupEntry(freshCtx(signals = sig)))
    }

    @Test
    fun pendingWizardResumesFullEvenIfAccountSignalsNowLookConfigured() {
        val mode = decideSetupEntry(
            freshCtx(
                justEntered = false,
                pending = true,
                signals = emptySignals().copy(hasDbKey = true, veraMultiViewer = true),
            ),
        )
        assertEquals(SetupEntryMode.FULL, mode)
    }

    @Test
    fun guestModeRules() {
        assertFalse(isReturningSetupAccount(signedIn = false, sig = emptySignals().copy(veraMultiViewer = true, hasDbKey = true)))
        assertFalse(setupCanUseShareCode(signedIn = false, isKids = false, kidsUnlocked = false))
        assertTrue(setupCanUseShareCode(signedIn = true, isKids = false, kidsUnlocked = false))
        assertFalse(setupCanUseShareCode(signedIn = true, isKids = true, kidsUnlocked = false))
        assertTrue(setupCanUseShareCode(signedIn = true, isKids = true, kidsUnlocked = true))

        val guestSteps = setupStepsFor(signedIn = false, canManage = true)
        assertEquals(listOf(SetupWizardStep.ADDONS, SetupWizardStep.API_KEYS, SetupWizardStep.LUMI), guestSteps)
    }

    @Test
    fun stepNavigationRoundTripsForAllCombinations() {
        for (signedIn in listOf(false, true)) {
            for (canManage in listOf(false, true)) {
                val steps = setupStepsFor(signedIn, canManage)
                assertEquals(SetupWizardStep.ADDONS, steps.first())
                assertEquals(SetupWizardStep.LUMI, steps.last())
                assertNull(setupPrevStep(steps.first(), signedIn, canManage))
                assertNull(setupNextStep(steps.last(), signedIn, canManage))
                for (i in 0 until steps.size - 1) {
                    val cur = steps[i]
                    val next = steps[i + 1]
                    assertTrue(setupIsActiveFullStep(cur, signedIn, canManage))
                    assertEquals(next, setupNextStep(cur, signedIn, canManage))
                    assertEquals(cur, setupPrevStep(next, signedIn, canManage))
                }
            }
        }
        assertNull(setupNextStep(SetupWizardStep.RETURNING, signedIn = true, canManage = true))
        assertNull(setupPrevStep(SetupWizardStep.RETURNING, signedIn = true, canManage = true))
    }

    @Test
    fun streamAddonDetectionExcludesCatalogLocalAndCollectionAddons() {
        val cinemeta = AddonDescriptor(
            transportUrl = "https://v3-cinemeta.strem.io/manifest.json",
            id = "com.linvo.cinemeta",
            name = "Cinemeta",
            types = listOf("movie", "series"),
            idPrefixes = listOf("tt"),
            resources = listOf(AddonResource("catalog", null, null), AddonResource("meta", null, null)),
            catalogs = emptyList(),
        )
        val localFiles = AddonDescriptor(
            transportUrl = "http://127.0.0.1:11470/local-addon/manifest.json",
            id = "org.stremio.local",
            name = "Local Files",
            types = listOf("movie", "series"),
            idPrefixes = listOf("local"),
            resources = listOf(AddonResource("stream", listOf("movie", "series"), listOf("local"))),
            catalogs = emptyList(),
        )
        val watchHub = AddonDescriptor(
            transportUrl = "https://watchhub.strem.io/manifest.json",
            id = "org.stremio.watchhub",
            name = "WatchHub",
            types = listOf("movie", "series"),
            idPrefixes = listOf("tt"),
            resources = listOf(AddonResource("stream", listOf("movie", "series"), listOf("tt"))),
            catalogs = emptyList(),
        )
        val tmdbCollections = AddonDescriptor(
            transportUrl = "https://61ab9c85a149-tmdb-collections.baby-beamup.club/%7B%22enableCollectionFromMovie%22%3Atrue%7D/manifest.json",
            id = "org.stremio.tmdbcollections",
            name = "TMDB Collections",
            types = listOf("movie", "collections"),
            idPrefixes = listOf("tt", "tmdb_col"),
            resources = listOf(AddonResource("stream", listOf("movie"), listOf("tt"))),
            catalogs = emptyList(),
        )
        val torrentio = AddonDescriptor(
            transportUrl = "https://example.invalid/manifest.json",
            id = "stream.addon",
            name = "Stream Addon",
            types = listOf("movie", "series"),
            idPrefixes = listOf("tt"),
            resources = listOf(AddonResource("stream", listOf("movie", "series"), listOf("tt"))),
            catalogs = emptyList(),
        )
        assertEquals(emptyList<AddonDescriptor>(), streamAddonsOf(listOf(cinemeta, localFiles, watchHub, tmdbCollections)))
        assertEquals(listOf(torrentio), streamAddonsOf(listOf(cinemeta, localFiles, watchHub, tmdbCollections, torrentio)))
    }

    @Test
    fun accountStorageKeySeparatesAccountsAndGuest() {
        val a1 = Account(signedIn = true, email = "a@example.com", avatar = null, addons = emptyList(), accountId = "id-1")
        val a2 = Account(signedIn = true, email = "b@example.com", avatar = null, addons = emptyList(), accountId = "id-2")
        assertEquals("acc:id-1", setupAccountStorageKey(a1, guest = false))
        assertEquals("acc:id-2", setupAccountStorageKey(a2, guest = false))
        assertEquals("guest", setupAccountStorageKey(null, guest = true))
        assertNull(setupAccountStorageKey(null, guest = false))
    }

    @Test
    fun setupDbKeysCoverTheThreeDatabases() {
        assertEquals(listOf("tmdbKey", "tvdbKey", "mdblistKey"), SETUP_DB_KEYS.map { it.key })
        assertTrue(SETUP_DB_KEYS.all { it.signupUrl.startsWith("https://") && it.summary.isNotBlank() })
    }
}
