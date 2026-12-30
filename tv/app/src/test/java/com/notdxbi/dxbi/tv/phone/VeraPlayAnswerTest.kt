package com.notdxbi.dxbi.tv.phone

import com.notdxbi.dxbi.tv.phone.VeraPlayAnswer.Saved
import com.notdxbi.dxbi.tv.phone.VeraPlayAnswer.Stored
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** P0-A #7, #8: the native side of vera/proofs/AdultSafetySpec.lean (nativeLink, savedOutcome, foundStored, reclassify) */
class VeraPlayAnswerTest {
    @Test fun downloadsFollowCurrentOptIn() {
        val item = JSONObject().put("veraAdult", "adult")
        assertFalse(VeraPlayAnswer.showSaved(false, item))
        assertTrue(VeraPlayAnswer.showSaved(true, item))
        assertTrue(VeraPlayAnswer.showSaved(false, item.put("veraAdult", "clean")))
        assertTrue(VeraPlayAnswer.showSaved(false, JSONObject()))
    }
    private val option = "#/player/option"
    private fun denied(kind: String, message: String? = null) =
        JSONObject().put("veraDenied", kind).apply { if (message != null) put("message", message) }

    @Test
    fun readsTheThreeAnswersApart() {
        assertEquals(VeraPlayAnswer.Link("#/player/x"), VeraPlayAnswer.read("#/player/x"))
        assertEquals(VeraPlayAnswer.Denied(false, VeraPlayAnswer.DENIED_MESSAGE), VeraPlayAnswer.read(denied("deny", "That isn't available on this profile.")))
        assertEquals(VeraPlayAnswer.Denied(true, VeraPlayAnswer.UNAVAILABLE_MESSAGE), VeraPlayAnswer.read(denied("unavailable")))
        assertEquals(VeraPlayAnswer.Missing, VeraPlayAnswer.read(null))
        assertEquals(VeraPlayAnswer.Missing, VeraPlayAnswer.read(""))
        assertEquals(VeraPlayAnswer.Missing, VeraPlayAnswer.read(JSONObject().put("error", "x")))
        // (a saved download's answer is a player link or nothing)
        assertEquals(VeraPlayAnswer.Missing, VeraPlayAnswer.read("https://cdn/x.mkv", playerLinksOnly = true))
    }

    @Test
    fun launchKeepsBooleanCompatibilityAndUsesRefusalMessages() {
        val launch = VeraPlayAnswer.Companion::launch
        assertEquals(VeraPlayAnswer.Launch.Started, launch(true))
        assertEquals(VeraPlayAnswer.Launch.NotStarted, launch(false))
        assertEquals(VeraPlayAnswer.Launch.NotStarted, launch(null))
        assertEquals(VeraPlayAnswer.Launch.NotStarted, launch("true"))
        assertEquals(VeraPlayAnswer.Launch.Refused(false, "Try again."), launch(denied("deny", "Try again.")))
        assertEquals(VeraPlayAnswer.Launch.Refused(true, VeraPlayAnswer.UNAVAILABLE_MESSAGE), launch(denied("unavailable")))
        assertEquals(launch(denied("deny")), VeraPlayAnswer.refused("deny"))
        assertEquals(launch(denied("unavailable")), VeraPlayAnswer.refused("unavailable"))
    }

    @Test
    fun aDownloadWhoseTitleCouldNotBeCheckedAsItStartedFollowsItsOwnClass() {
        val unavailable = VeraPlayAnswer.refused("unavailable")
        val denied = VeraPlayAnswer.refused("deny")
        // (null: the file goes on by itself, as savedOutcome says for one that couldn't be checked)
        assertEquals(null, VeraPlayAnswer.savedEnds(unavailable, kids = false))
        assertEquals(VeraPlayAnswer.Saved.PlayOffline, VeraPlayAnswer.savedOutcome(false, Stored.CLEAN, VeraPlayAnswer.Missing))
        assertEquals(VeraPlayAnswer.Saved.Block(VeraPlayAnswer.DENIED_MESSAGE), VeraPlayAnswer.savedOutcome(false, Stored.ADULT, VeraPlayAnswer.Missing))
        assertEquals(VeraPlayAnswer.Saved.Verify, VeraPlayAnswer.savedOutcome(false, Stored.LEGACY, VeraPlayAnswer.Missing))
        assertEquals(VeraPlayAnswer.DENIED_MESSAGE, VeraPlayAnswer.savedEnds(denied, kids = false))
        assertEquals(VeraPlayAnswer.UNAVAILABLE_MESSAGE, VeraPlayAnswer.savedEnds(unavailable, kids = true))
    }

    @Test
    fun phonePlayNeverFallsBackToTheOptionOnARefusalOrAFailedCheck() {
        for (on in listOf(true, false)) {
            assertNull(VeraPlayAnswer.nativeLink(on, option, VeraPlayAnswer.read(denied("deny"))))
            assertNull(VeraPlayAnswer.nativeLink(on, option, VeraPlayAnswer.read(denied("unavailable"))))
            assertEquals("#/player/page", VeraPlayAnswer.nativeLink(on, option, VeraPlayAnswer.Link("#/player/page")))
        }
        // (no answer: the option's link only for a viewer with 18+ on now)
        assertEquals(option, VeraPlayAnswer.nativeLink(true, option, VeraPlayAnswer.Missing))
        assertNull(VeraPlayAnswer.nativeLink(false, option, VeraPlayAnswer.Missing))
        assertEquals(VeraPlayAnswer.UNAVAILABLE_MESSAGE, VeraPlayAnswer.messageOf(VeraPlayAnswer.Missing))
        assertEquals(VeraPlayAnswer.DENIED_MESSAGE, VeraPlayAnswer.messageOf(VeraPlayAnswer.read(denied("deny"))))
    }

    @Test
    fun storedClassIsOnlyWhatTheDownloadWasSavedAs() {
        assertEquals(Stored.CLEAN, VeraPlayAnswer.storedOf(JSONObject().put("veraAdult", "clean")))
        assertEquals(Stored.ADULT, VeraPlayAnswer.storedOf(JSONObject().put("veraAdult", "adult")))
        assertEquals(Stored.LEGACY, VeraPlayAnswer.storedOf(JSONObject().put("veraAdult", "legacy")))
        assertEquals(Stored.LEGACY, VeraPlayAnswer.storedOf(JSONObject().put("url", "file:///x")))
        assertEquals(Stored.LEGACY, VeraPlayAnswer.storedOf(null))
    }

    @Test
    fun savedDownloadsFollowTheSpec() {
        val link = VeraPlayAnswer.Link("#/player/saved")
        val deny = VeraPlayAnswer.Denied(false, VeraPlayAnswer.DENIED_MESSAGE)
        val unavailable = VeraPlayAnswer.Denied(true, VeraPlayAnswer.UNAVAILABLE_MESSAGE)
        for (on in listOf(true, false)) for (s in Stored.entries) {
            val allowed = if (!on && s == Stored.ADULT) Saved.Block(VeraPlayAnswer.DENIED_MESSAGE) else Saved.PlayOnline("#/player/saved")
            assertEquals(allowed, VeraPlayAnswer.savedOutcome(on, s, link))
            assertEquals(Saved.Block(VeraPlayAnswer.DENIED_MESSAGE), VeraPlayAnswer.savedOutcome(on, s, deny))
        }
        for (failed in listOf(unavailable, VeraPlayAnswer.Missing)) {
            // (18+ off: only a download stored clean plays; a pre-P0 one asks to connect once)
            assertEquals(Saved.PlayOffline, VeraPlayAnswer.savedOutcome(false, Stored.CLEAN, failed))
            assertEquals(Saved.Block(VeraPlayAnswer.DENIED_MESSAGE), VeraPlayAnswer.savedOutcome(false, Stored.ADULT, failed))
            assertEquals(Saved.Verify, VeraPlayAnswer.savedOutcome(false, Stored.LEGACY, failed))
            // (18+ on now: plays on its own)
            for (s in Stored.entries) assertEquals(Saved.PlayOffline, VeraPlayAnswer.savedOutcome(true, s, failed))
        }
        assertEquals("Connect once to verify this download", VeraPlayAnswer.VERIFY_MESSAGE)
    }

    @Test
    fun offWithNoLinkNeverPlaysAnythingButACleanDownload() {
        // (AdultSafetySpec off_offline_only_clean, every answer)
        val answers = listOf(VeraPlayAnswer.Denied(false, "d"), VeraPlayAnswer.Denied(true, "u"), VeraPlayAnswer.Missing)
        for (a in answers) for (s in Stored.entries) {
            val out = VeraPlayAnswer.savedOutcome(false, s, a)
            if (out == Saved.PlayOffline) assertEquals(Stored.CLEAN, s)
            assertFalse(out is Saved.PlayOnline)
        }
    }

    @Test
    fun adultOnNeedsTheViewersOwnRulesAndNoKidsProfile() {
        assertTrue(VeraPlayAnswer.adultOn("a", "a", true, 0, false))
        assertFalse(VeraPlayAnswer.adultOn("a", "a", false, 0, false))
        assertFalse(VeraPlayAnswer.adultOn("a", "b", true, 0, false), "another viewer's rules")
        assertFalse(VeraPlayAnswer.adultOn("a", null, null, null, false), "rules not known yet")
        assertFalse(VeraPlayAnswer.adultOn("k", "k", true, 0, true), "kids profile")
        assertFalse(VeraPlayAnswer.adultOn("a", "a", true, 12, false), "age cap")
        assertFalse(VeraPlayAnswer.adultOn(null, null, true, 0, false))
    }

    // P0-A HIGH 1: a download saved before P0-A takes the class phone.veraSavedLink found for its title online
    // (AdultSafetySpec foundStored, reclassify)
    private fun found(veraAdult: String?, link: String? = null, denied: String? = null) = JSONObject().apply {
        if (veraAdult != null) put("veraAdult", veraAdult)
        if (link != null) put("link", link)
        if (denied != null) put("veraDenied", denied)
    }

    @Test
    fun readsALinkThatCarriesTheTitlesClass() {
        assertEquals(VeraPlayAnswer.Link("#/player/x"), VeraPlayAnswer.read(found("clean", link = "#/player/x"), playerLinksOnly = true))
        assertEquals(VeraPlayAnswer.Missing, VeraPlayAnswer.read(found("clean", link = "https://cdn/x.mkv"), playerLinksOnly = true))
        assertEquals(VeraPlayAnswer.Missing, VeraPlayAnswer.read(found("clean")))
        assertEquals(VeraPlayAnswer.Denied(false, VeraPlayAnswer.DENIED_MESSAGE), VeraPlayAnswer.read(found("adult", denied = "deny")))
    }

    @Test
    fun legacyDownloadBecomesClean() {
        val res = found("clean", link = "#/player/x")
        val f = VeraPlayAnswer.foundOf(res)
        assertEquals(Stored.CLEAN, f)
        assertEquals(Stored.CLEAN, VeraPlayAnswer.reclassify(Stored.LEGACY, f))
        // (offline later it plays on its own, as one saved clean would, even with 18+ off)
        assertEquals(Saved.PlayOffline, VeraPlayAnswer.savedOutcome(false, VeraPlayAnswer.reclassify(Stored.LEGACY, f), VeraPlayAnswer.Missing))
        val stream = VeraPlayAnswer.withReclassified(JSONObject().put("title", "A"), "clean")
        assertEquals("clean", stream.optString("veraAdult"))
        assertEquals(Stored.CLEAN, VeraPlayAnswer.storedOf(stream))
    }

    @Test
    fun legacyDownloadBecomesAdult() {
        val f = VeraPlayAnswer.foundOf(found("adult", denied = "deny"))
        assertEquals(Stored.ADULT, f)
        assertEquals(Stored.ADULT, VeraPlayAnswer.reclassify(Stored.LEGACY, f))
        // (offline later, with 18+ off, it's refused at once instead of asking to connect again)
        assertEquals(Saved.Block(VeraPlayAnswer.DENIED_MESSAGE), VeraPlayAnswer.savedOutcome(false, VeraPlayAnswer.reclassify(Stored.LEGACY, f), VeraPlayAnswer.Missing))
        assertEquals(Saved.Verify, VeraPlayAnswer.savedOutcome(false, Stored.LEGACY, VeraPlayAnswer.Missing))
        assertEquals("adult", VeraPlayAnswer.withReclassified(JSONObject(), "adult").optString("veraAdult"))
    }

    @Test
    fun unavailableNeverReclassifies() {
        // (the title wasn't found: whatever class the answer names, nothing changes)
        assertNull(VeraPlayAnswer.foundOf(found("clean", denied = "unavailable")))
        assertNull(VeraPlayAnswer.foundOf(found("adult", denied = "unavailable")))
        assertNull(VeraPlayAnswer.foundOf(denied("unavailable")))
        assertNull(VeraPlayAnswer.foundOf(null))
        assertNull(VeraPlayAnswer.foundOf("#/player/x"))
        assertNull(VeraPlayAnswer.foundOf(found("legacy")))
        assertNull(VeraPlayAnswer.foundOf(found(null, link = "#/player/x")))
        for (s in Stored.entries) assertEquals(s, VeraPlayAnswer.reclassify(s, null))
        assertEquals(Stored.LEGACY, VeraPlayAnswer.reclassify(Stored.LEGACY, VeraPlayAnswer.foundOf(found("clean", denied = "unavailable"))))
        assertEquals(Stored.LEGACY, VeraPlayAnswer.storedOf(VeraPlayAnswer.withReclassified(JSONObject(), null)))
        assertEquals(Stored.LEGACY, VeraPlayAnswer.storedOf(VeraPlayAnswer.withReclassified(JSONObject(), "legacy")))
    }

    @Test
    fun cleanDownloadFoundAdultOnlineBecomesAdult() {
        val f = VeraPlayAnswer.foundOf(found("adult", denied = "deny"))
        assertEquals(Stored.ADULT, f)
        assertEquals(Stored.ADULT, VeraPlayAnswer.reclassify(Stored.CLEAN, f))
        // (offline later, with 18+ off, it's refused instead of playing as clean)
        assertEquals(Saved.Block(VeraPlayAnswer.DENIED_MESSAGE), VeraPlayAnswer.savedOutcome(false, VeraPlayAnswer.reclassify(Stored.CLEAN, f), VeraPlayAnswer.Missing))
        val clean = JSONObject().put("veraAdult", "clean")
        assertEquals("adult", VeraPlayAnswer.withReclassified(clean, "adult").optString("veraAdult"))
        // (failed/unavailable lookup leaves a clean download clean)
        assertEquals(Stored.CLEAN, VeraPlayAnswer.reclassify(Stored.CLEAN, VeraPlayAnswer.foundOf(found("adult", denied = "unavailable"))))
        assertEquals("clean", VeraPlayAnswer.withReclassified(JSONObject().put("veraAdult", "clean"), null).optString("veraAdult"))
    }

    @Test
    fun reclassifyTransitionsFollowTheSpec() {
        for (s in Stored.entries) for (f in listOf(null, Stored.CLEAN, Stored.ADULT, Stored.LEGACY)) {
            val next = VeraPlayAnswer.reclassify(s, f)
            val want = when {
                s == Stored.LEGACY && (f == Stored.CLEAN || f == Stored.ADULT) -> f
                s == Stored.CLEAN && f == Stored.ADULT -> Stored.ADULT
                else -> s
            }
            assertEquals(want, next)
        }
        // (an adult download never becomes clean by itself; a clean download upgrades to adult when found adult)
        val adult = JSONObject().put("veraAdult", "adult")
        assertEquals("adult", VeraPlayAnswer.withReclassified(adult, "clean").optString("veraAdult"))
        val clean = JSONObject().put("veraAdult", "clean")
        assertEquals("adult", VeraPlayAnswer.withReclassified(clean, "adult").optString("veraAdult"))
        assertEquals("clean", VeraPlayAnswer.withReclassified(JSONObject().put("veraAdult", "clean"), "clean").optString("veraAdult"))
    }

    private fun assertFalse(v: Boolean, why: String) = org.junit.Assert.assertFalse(why, v)
}
