package com.notdxbi.dxbi.tv.phone.ui

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.settings.veraStartupCanOpenCached
import com.notdxbi.dxbi.tv.phone.ui.settings.veraStartupFreshOpens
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
}
