package com.notdxbi.dxbi.tv.phone.ui

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.settings.veraStartupCanOpenCached
import com.notdxbi.dxbi.tv.phone.ui.settings.veraStartupFreshOpens
import com.notdxbi.dxbi.tv.phone.ui.settings.veraStartupOpens
import com.notdxbi.dxbi.tv.phone.ui.settings.veraStartupWantsPicker

class VeraStartupPolicyTest {

    private fun profileObj(
        id: String = "v1",
        kids: Int = 0,
        pinToOpen: Boolean = false,
        stremioPin: Boolean = false,
    ) = JSONObject()
        .put("id", id)
        .put("kids", kids)
        .put("pinToOpen", pinToOpen)
        .put("stremioPin", stremioPin)

    private fun snapshot(
        show: Boolean = false,
        instantHomeSafe: Boolean? = true,
        pinSet: Boolean = false,
        list: List<JSONObject> = listOf(profileObj()),
    ) = JSONObject().apply {
        put("show", show)
        if (instantHomeSafe != null) put("instantHomeSafe", instantHomeSafe)
        put("pinSet", pinSet)
        put("list", JSONArray(list))
    }

    @Test
    fun singleUnlockedAdultProfileWithInstantHomeSafeOpensCachedHome() {
        assertTrue(veraStartupCanOpenCached(snapshot()))
    }

    @Test
    fun pinCapableOrKidsOrMultiOrLegacySnapshotsWaitForFreshProfiles() {
        assertFalse("null snapshot waits", veraStartupCanOpenCached(null))
        assertFalse("show=true waits", veraStartupCanOpenCached(snapshot(show = true)))
        assertFalse("legacy snapshot without instantHomeSafe fails closed", veraStartupCanOpenCached(snapshot(instantHomeSafe = null)))
        assertFalse("instantHomeSafe=false waits", veraStartupCanOpenCached(snapshot(instantHomeSafe = false)))
        assertFalse("show=false with Stremio PIN waits even if unlocked when saved", veraStartupCanOpenCached(snapshot(list = listOf(profileObj(stremioPin = true)))))
        assertFalse("show=false with Vera pinToOpen waits", veraStartupCanOpenCached(snapshot(list = listOf(profileObj(pinToOpen = true)))))
        assertFalse("show=false with parental pinSet waits", veraStartupCanOpenCached(snapshot(pinSet = true)))
        assertFalse("show=false with kids profile waits", veraStartupCanOpenCached(snapshot(list = listOf(profileObj(kids = 12)))))
        assertFalse("show=false with 2 profiles waits", veraStartupCanOpenCached(snapshot(list = listOf(profileObj("v1"), profileObj("v2")))))
        assertFalse("show=false with empty list waits", veraStartupCanOpenCached(snapshot(list = emptyList())))
    }

    @Test
    fun lockedProfileInUseNeverOpensHomeAndAlwaysShowsThePicker() {
        // REV 195: a snapshot saying the profile in use is still locked (mustChoose) never opens cached Home,
        // even when every other field would (a stale or inconsistent snapshot fails closed)
        val stale = snapshot().put("mustChoose", true)
        assertFalse("mustChoose blocks cached Home", veraStartupCanOpenCached(stale))
        assertFalse("mustChoose blocks the engine's own answer", veraStartupFreshOpens(stale))
        assertTrue("mustChoose shows the picker even with show=false", veraStartupWantsPicker(stale))
        assertFalse("mustChoose with show=true opens nothing either", veraStartupFreshOpens(snapshot(show = true).put("mustChoose", true)))
        // negative controls: without mustChoose the usual answers stand
        assertTrue("fresh show=false opens Home", veraStartupFreshOpens(snapshot()))
        assertFalse("fresh show=false does not want the picker", veraStartupWantsPicker(snapshot()))
        assertTrue("mustChoose=false is the same as none", veraStartupCanOpenCached(snapshot().put("mustChoose", false)))
        assertFalse("fresh show=true waits for a choice", veraStartupFreshOpens(snapshot(show = true)))
        assertTrue("fresh show=true wants the picker", veraStartupWantsPicker(snapshot(show = true)))
    }

    private fun opens(profiles: JSONObject, fresh: Boolean, wasOpen: Boolean = true, notedPin: Boolean = false) =
        veraStartupOpens(profiles, fresh, wasOpen, notedPin)

    @Test
    fun closedByAndroidItAsksAgainForAProfileWithAPin() {
        // (ViewerSafetySpec.lean, `opensAgain`: both kinds of PIN, by the saved profiles and by the engine's own)
        for (pinned in listOf(profileObj(pinToOpen = true), profileObj(stremioPin = true))) {
            val two = snapshot(show = true, instantHomeSafe = false, pinSet = true, list = listOf(pinned, profileObj("v2"))).put("current", "v1")
            assertFalse("saved profiles", opens(two, fresh = false))
            assertFalse("the engine's own", opens(two, fresh = true))
        }
        assertFalse("locked, whatever the list says", opens(snapshot().put("mustChoose", true), fresh = true))
        assertFalse("no list says nothing", opens(JSONObject().put("show", true), fresh = false))
    }

    @Test
    fun aPinSetAfterTheProfilesWereSavedCountsBeforeTheEngineAnswers() {
        val saved = snapshot(show = true, instantHomeSafe = false, list = listOf(profileObj(), profileObj("v2"))).put("current", "v1")
        assertFalse(opens(saved, fresh = false, notedPin = true))
        assertTrue("the engine's own answer is newer than the note", opens(saved, fresh = true, notedPin = true))
        // a single profile saved as safe, its PIN set later: a cold start waits too
        assertFalse(opens(snapshot(), fresh = false, notedPin = true))
        assertFalse(opens(snapshot(), fresh = false, wasOpen = false, notedPin = true))
    }

    @Test
    fun closedByAndroidItComesBackWithoutAPin() {
        // another profile's PIN doesn't matter: the one in use has none
        val two = snapshot(show = true, instantHomeSafe = false, pinSet = true, list = listOf(profileObj(), profileObj("v2", pinToOpen = true))).put("current", "v1")
        assertTrue(opens(two, fresh = false))
        assertTrue(opens(two, fresh = true))
        assertFalse("a cold start still asks who is watching", opens(two, fresh = false, wasOpen = false))
        assertFalse("a cold start still asks who is watching", opens(two, fresh = true, wasOpen = false))
    }
}
