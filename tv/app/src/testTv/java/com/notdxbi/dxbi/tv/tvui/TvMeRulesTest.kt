package com.notdxbi.dxbi.tv.tvui

import com.notdxbi.dxbi.tv.phone.ui.settings.Profile
import com.notdxbi.dxbi.tv.tvui.me.TvMeEntry
import com.notdxbi.dxbi.tv.tvui.me.tvMeEntries
import com.notdxbi.dxbi.tv.tvui.me.tvMeStatsSub
import com.notdxbi.dxbi.tv.tvui.me.tvMeUpdateSub
import com.notdxbi.dxbi.tv.tvui.me.tvMeViewerNote
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure Avatar menu rules (vera/proofs/TvSettingsSpec.lean). */
class TvMeRulesTest {

    @Test
    fun `kids avatar menu only shows Leave Kids`() {
        assertEquals(listOf(TvMeEntry.LEAVE_KIDS), tvMeEntries(inKids = true, guest = false))
        assertEquals(listOf(TvMeEntry.LEAVE_KIDS), tvMeEntries(inKids = true, guest = true))
        assertFalse(TvMeEntry.SETTINGS in tvMeEntries(inKids = true, guest = false))
        assertFalse(TvMeEntry.SIGN_IN in tvMeEntries(inKids = true, guest = true))
    }

    @Test
    fun `signed-in adult menu has all six mockup entries and no Sign in`() {
        val entries = tvMeEntries(inKids = false, guest = false)
        assertEquals(
            listOf(
                TvMeEntry.STATS,
                TvMeEntry.PARTY,
                TvMeEntry.SHARE,
                TvMeEntry.UPDATES,
                TvMeEntry.SETTINGS,
                TvMeEntry.WHO,
            ),
            entries,
        )
    }

    @Test
    fun `guest menu omits Share your setup and includes Sign in`() {
        val entries = tvMeEntries(inKids = false, guest = true)
        assertFalse(TvMeEntry.SHARE in entries)
        assertTrue(TvMeEntry.SIGN_IN in entries)
        assertEquals(TvMeEntry.SIGN_IN, entries.last())
        assertTrue(TvMeEntry.SETTINGS in entries)
    }

    @Test
    fun `viewer status line shows watching now, needs a PIN, or plain name`() {
        val current = Profile(id = "v1", name = "Oldales", colour = "#E5A93C", icon = null, image = null, kids = 0, pinToOpen = false, autoplay = false)
        val locked = Profile(id = "v2", name = "Keester", colour = "#32B874", icon = null, image = null, kids = 0, pinToOpen = true, autoplay = false)
        val plain = Profile(id = "v3", name = "Jae", colour = "#4B8FE6", icon = null, image = null, kids = 0, pinToOpen = false, autoplay = false)

        assertEquals("Oldales · watching now", tvMeViewerNote(current, "v1"))
        assertEquals("Keester · needs a PIN", tvMeViewerNote(locked, "v1"))
        assertEquals("Jae", tvMeViewerNote(plain, "v1"))
        assertEquals(" ", tvMeViewerNote(null, "v1"))
    }

    @Test
    fun `update subtitle formats available version`() {
        assertEquals("Vera 2.38.700 is ready", tvMeUpdateSub("2.38.700"))
        assertNull(tvMeUpdateSub(null))
        assertNull(tvMeUpdateSub("   "))
    }

    @Test
    fun `stats subtitle formats last 30 days and hides off or zero`() {
        assertNull(tvMeStatsSub(null))
        assertNull(tvMeStatsSub(JSONObject().put("off", true)))
        assertNull(tvMeStatsSub(JSONObject().put("days", JSONArray().put(JSONObject().put("day", "2026-12-23").put("sec", 0)))))

        val json = JSONObject().put(
            "days",
            JSONArray()
                .put(JSONObject().put("day", "2026-12-22").put("sec", 3600 * 20))
                .put(JSONObject().put("day", "2026-12-23").put("sec", 3600 * 6 + 60 * 14)),
        )
        assertEquals("26h 14m in the last 30 days", tvMeStatsSub(json))
    }
}
