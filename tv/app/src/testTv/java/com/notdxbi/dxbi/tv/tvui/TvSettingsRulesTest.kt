package com.notdxbi.dxbi.tv.tvui

import com.notdxbi.dxbi.tv.phone.Addon
import com.notdxbi.dxbi.tv.phone.Setting
import com.notdxbi.dxbi.tv.phone.ui.settings.COMMON_LANGUAGES
import com.notdxbi.dxbi.tv.phone.ui.settings.LANGUAGES
import com.notdxbi.dxbi.tv.tvui.settings.TV_ACCOUNT_ONLY_KEYS
import com.notdxbi.dxbi.tv.tvui.settings.TV_SETTINGS_LEAVE_OUT
import com.notdxbi.dxbi.tv.tvui.settings.TV_SETTINGS_SECTIONS
import com.notdxbi.dxbi.tv.tvui.settings.TvHomeRowItem
import com.notdxbi.dxbi.tv.tvui.settings.TvHomeRowsEvent
import com.notdxbi.dxbi.tv.tvui.settings.TvHomeRowsMoveDir
import com.notdxbi.dxbi.tv.tvui.settings.TvHomeRowsOutcome
import com.notdxbi.dxbi.tv.tvui.settings.TvHomeRowsState
import com.notdxbi.dxbi.tv.tvui.settings.TvSettingsLockDecision
import com.notdxbi.dxbi.tv.tvui.settings.tvAdaptText
import com.notdxbi.dxbi.tv.tvui.settings.tvAddonSubtitle
import com.notdxbi.dxbi.tv.tvui.settings.tvCanUninstallAddon
import com.notdxbi.dxbi.tv.tvui.settings.tvNeedsPhoneInput
import com.notdxbi.dxbi.tv.tvui.settings.tvOrderLanguageOptions
import com.notdxbi.dxbi.tv.tvui.settings.tvResolveSettingsLock
import com.notdxbi.dxbi.tv.tvui.settings.tvSettingSubtitle
import com.notdxbi.dxbi.tv.tvui.settings.tvSettingValue
import com.notdxbi.dxbi.tv.tvui.settings.tvSettingsSectionIndex
import com.notdxbi.dxbi.tv.tvui.settings.tvSettingsSectionsWith
import com.notdxbi.dxbi.tv.tvui.settings.tvShowAccountRow
import com.notdxbi.dxbi.tv.tvui.settings.tvStepHomeRows
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure Settings and Home rows rules (vera/proofs/TvSettingsSpec.lean). */
class TvSettingsRulesTest {

    private val sampleRows = listOf(
        TvHomeRowItem("vera:forYou:movie", "Films for you", "Films · Vera", isVera = true),
        TvHomeRowItem("vera:forYou:series", "Series for you", "Series · Vera", isVera = true),
        TvHomeRowItem("cinemeta:movie:top", "Popular", "Films · Cinemeta", isVera = false, catalogIndex = 0),
        TvHomeRowItem("cinemeta:series:top", "Popular", "Series · Cinemeta", isVera = false, catalogIndex = 1),
    )

    @Test
    fun `ok toggles visibility when nothing is lifted`() {
        val s0 = TvHomeRowsState(sampleRows, hidden = emptySet(), lifted = null)
        val o1 = tvStepHomeRows(s0, TvHomeRowsEvent.Ok("vera:forYou:movie"))
        assertTrue(o1 is TvHomeRowsOutcome.Stay && o1.changedLayout)
        assertEquals(setOf("vera:forYou:movie"), o1.state.hidden)

        val o2 = tvStepHomeRows(o1.state, TvHomeRowsEvent.Ok("vera:forYou:movie"))
        assertTrue(o2 is TvHomeRowsOutcome.Stay && o2.changedLayout)
        assertTrue(o2.state.hidden.isEmpty())
    }

    @Test
    fun `hold lifts, move swaps preserving rows and lifted key, ok drops without hiding`() {
        val s0 = TvHomeRowsState(sampleRows, hidden = emptySet(), lifted = null)
        val lifted = tvStepHomeRows(s0, TvHomeRowsEvent.Hold("vera:forYou:movie"))
        assertEquals("vera:forYou:movie", lifted.state.lifted)
        assertFalse(lifted.changedLayout)

        // Up at index 0 is a no-op
        val upAtTop = tvStepHomeRows(lifted.state, TvHomeRowsEvent.Move(TvHomeRowsMoveDir.UP))
        assertEquals(sampleRows.map { it.key }, upAtTop.state.rows.map { it.key })
        assertEquals("vera:forYou:movie", upAtTop.state.lifted)
        assertFalse(upAtTop.changedLayout)

        // Down swaps index 0 and 1
        val movedDown = tvStepHomeRows(lifted.state, TvHomeRowsEvent.Move(TvHomeRowsMoveDir.DOWN))
        assertTrue(movedDown.changedLayout)
        assertEquals(
            listOf("vera:forYou:series", "vera:forYou:movie", "cinemeta:movie:top", "cinemeta:series:top"),
            movedDown.state.rows.map { it.key },
        )
        assertEquals("vera:forYou:movie", movedDown.state.lifted)
        assertEquals(sampleRows.size, movedDown.state.rows.size)
        assertEquals(sampleRows.map { it.key }.toSet(), movedDown.state.rows.map { it.key }.toSet())

        // Down again swaps index 1 and 2
        val movedDown2 = tvStepHomeRows(movedDown.state, TvHomeRowsEvent.Move(TvHomeRowsMoveDir.DOWN))
        assertEquals(
            listOf("vera:forYou:series", "cinemeta:movie:top", "vera:forYou:movie", "cinemeta:series:top"),
            movedDown2.state.rows.map { it.key },
        )

        // Up swaps back to index 1
        val movedUp = tvStepHomeRows(movedDown2.state, TvHomeRowsEvent.Move(TvHomeRowsMoveDir.UP))
        assertEquals(
            listOf("vera:forYou:series", "vera:forYou:movie", "cinemeta:movie:top", "cinemeta:series:top"),
            movedUp.state.rows.map { it.key },
        )

        // OK while lifted drops without toggling hidden
        val dropped = tvStepHomeRows(movedUp.state, TvHomeRowsEvent.Ok("vera:forYou:movie"))
        assertTrue(dropped is TvHomeRowsOutcome.Stay)
        assertFalse(dropped.changedLayout)
        assertNull(dropped.state.lifted)
        assertTrue(dropped.state.hidden.isEmpty())
    }

    @Test
    fun `move is no-op when not lifted`() {
        val s0 = TvHomeRowsState(sampleRows, hidden = emptySet(), lifted = null)
        val out = tvStepHomeRows(s0, TvHomeRowsEvent.Move(TvHomeRowsMoveDir.DOWN))
        assertEquals(s0, out.state)
        assertFalse(out.changedLayout)
    }

    @Test
    fun `back drops lifted row first and closes on second back`() {
        val lifted = TvHomeRowsState(sampleRows, hidden = emptySet(), lifted = "cinemeta:movie:top")
        val firstBack = tvStepHomeRows(lifted, TvHomeRowsEvent.Back)
        assertTrue(firstBack is TvHomeRowsOutcome.Stay)
        assertNull(firstBack.state.lifted)

        val secondBack = tvStepHomeRows(firstBack.state, TvHomeRowsEvent.Back)
        assertTrue(secondBack is TvHomeRowsOutcome.Close)
    }

    @Test
    fun `sync defers while lifted and catches up on drop without clobbering a later local move`() {
        val lifted = TvHomeRowsState(sampleRows, hidden = emptySet(), lifted = "vera:forYou:movie")
        val incoming = sampleRows.reversed()
        val incomingHidden = setOf("cinemeta:movie:top")

        // Sync while lifted does not move rows or toggle hidden, but records pendingSync
        val deferred = tvStepHomeRows(lifted, TvHomeRowsEvent.Sync(incoming, incomingHidden))
        assertEquals(sampleRows, deferred.state.rows)
        assertTrue(deferred.state.hidden.isEmpty())
        assertEquals("vera:forYou:movie", deferred.state.lifted)
        assertEquals(incoming to incomingHidden, deferred.state.pendingSync)

        // Dropping via OK applies pendingSync cleanly
        val caughtUpOk = tvStepHomeRows(deferred.state, TvHomeRowsEvent.Ok("vera:forYou:movie"))
        assertTrue(caughtUpOk is TvHomeRowsOutcome.Stay)
        assertNull(caughtUpOk.state.lifted)
        assertNull(caughtUpOk.state.pendingSync)
        assertEquals(incoming, caughtUpOk.state.rows)
        assertEquals(incomingHidden, caughtUpOk.state.hidden)

        // Dropping via Back also applies pendingSync cleanly
        val caughtUpBack = tvStepHomeRows(deferred.state, TvHomeRowsEvent.Back)
        assertTrue(caughtUpBack is TvHomeRowsOutcome.Stay)
        assertNull(caughtUpBack.state.lifted)
        assertNull(caughtUpBack.state.pendingSync)
        assertEquals(incoming, caughtUpBack.state.rows)
        assertEquals(incomingHidden, caughtUpBack.state.hidden)

        // A deliberate local move after a deferred sync supersedes pendingSync so dropping keeps the local order
        val movedLocally = tvStepHomeRows(deferred.state, TvHomeRowsEvent.Move(TvHomeRowsMoveDir.DOWN))
        assertNull(movedLocally.state.pendingSync)
        val droppedLocal = tvStepHomeRows(movedLocally.state, TvHomeRowsEvent.Ok("vera:forYou:movie"))
        assertEquals(
            listOf("vera:forYou:series", "vera:forYou:movie", "cinemeta:movie:top", "cinemeta:series:top"),
            droppedLocal.state.rows.map { it.key },
        )
        assertTrue(droppedLocal.state.hidden.isEmpty())
    }

    @Test
    fun `settings lock gate fails closed on null and enforces parental pin when locked`() {
        assertEquals(TvSettingsLockDecision.FAIL_CLOSED_BACK, tvResolveSettingsLock(locked = null, autoUnlocked = false))
        assertEquals(TvSettingsLockDecision.FAIL_CLOSED_BACK, tvResolveSettingsLock(locked = null, autoUnlocked = true))
        assertEquals(TvSettingsLockDecision.PROMPT_PIN, tvResolveSettingsLock(locked = true, autoUnlocked = false))
        assertEquals(TvSettingsLockDecision.ALLOW, tvResolveSettingsLock(locked = true, autoUnlocked = true))
        assertEquals(TvSettingsLockDecision.ALLOW, tvResolveSettingsLock(locked = false, autoUnlocked = false))
        assertEquals(TvSettingsLockDecision.ALLOW, tvResolveSettingsLock(locked = false, autoUnlocked = true))
    }

    @Test
    fun `protected addons cannot be uninstalled`() {
        assertFalse(tvCanUninstallAddon(installed = true, isProtected = true))
        assertFalse(tvCanUninstallAddon(installed = false, isProtected = true))
        assertFalse(tvCanUninstallAddon(installed = false, isProtected = false))
        assertTrue(tvCanUninstallAddon(installed = true, isProtected = false))
    }

    @Test
    fun `guest hides account rows`() {
        assertFalse(tvShowAccountRow(guest = true))
        assertTrue(tvShowAccountRow(guest = false))
        assertTrue("about.signout" in TV_ACCOUNT_ONLY_KEYS)
        assertTrue("profileSync" in TV_ACCOUNT_ONLY_KEYS)
        assertTrue("go.syncVault" in TV_ACCOUNT_ONLY_KEYS)
        assertTrue("go.syncServer" in TV_ACCOUNT_ONLY_KEYS)
    }

    @Test
    fun `common languages appear first without losing any option`() {
        val withNone: List<Pair<Any?, String>> = listOf<Pair<Any?, String>>(null to "None") + LANGUAGES
        val ordered = tvOrderLanguageOptions(withNone)
        assertEquals(withNone.size, ordered.size)
        assertEquals(withNone.toSet(), ordered.toSet())
        assertNull(ordered.first().first)
        assertEquals("eng", ordered[1].first)
        val firstCommon = ordered.drop(1).takeWhile { (it.first as? String) in COMMON_LANGUAGES }
        assertTrue(firstCommon.size >= 10)
    }

    @Test
    fun `stored api keys are never exposed in value or subtitle`() {
        val secret = "sk-live-super-secret-value-12345"
        val added = Setting("tmdbKey", "input", "TMDB key", "Desc", "Keys", emptyList(), secret)
        val value = tvSettingValue(added).orEmpty()
        val sub = tvSettingSubtitle(added, blocked = null).orEmpty()
        assertEquals("Added", value)
        assertFalse(value.contains(secret))
        assertFalse(sub.contains(secret))
        assertTrue(tvNeedsPhoneInput(added))

        val shared = Setting("tmdbKey", "input", "TMDB key", "Desc", "Keys", emptyList(), "", sharedBy = "Alex")
        assertEquals("Shared", tvSettingValue(shared))
        assertTrue(tvSettingSubtitle(shared, blocked = null).orEmpty().contains("Shared by Alex"))

        val missing = Setting("tmdbKey", "input", "TMDB key", "Desc", "Keys", emptyList(), "")
        assertEquals("Not added", tvSettingValue(missing))

        // Select and non-secret input formatting delegates to shared summary()
        val select = Setting("quickPlayQuality", "select", "Quality", "", "", listOf("1080p" to "1080p HD"), "1080p")
        assertEquals("1080p HD", tvSettingValue(select))
        val aiModel = Setting("veraAiModel", "input", "AI model", "", "", emptyList(), "")
        assertEquals("Default", tvSettingValue(aiModel))
        val streamHide = Setting("veraStreamHide", "input", "Hide", "", "", emptyList(), "")
        assertEquals("None", tvSettingValue(streamHide))
        val genericInput = Setting("customInput", "input", "Custom", "", "", emptyList(), "")
        assertEquals("Not set", tvSettingValue(genericInput))
    }

    @Test
    fun `blocked setting explains why and adapts phone copy for tv`() {
        val s = Setting("veraAiBillboard", "toggle", "AI billboard", "Desc", "AI", emptyList(), true)
        val sub = tvSettingSubtitle(s, blocked = "Needs an OpenRouter key")
        assertEquals("Needs an OpenRouter key", sub)
        assertEquals("Play again on this TV and this TV's storage, see Your stats", tvAdaptText("Play again on this phone and this phone's storage, see Profile → Your stats"))
        val customise = Setting("go.customise", "link", "Order and hide rows", "", "", emptyList(), null)
        assertEquals("Hold OK to pick a row up, then move it", tvSettingSubtitle(customise, blocked = null))
    }

    @Test
    fun `sections have 14 default entries, map args, and exclude omitted web-tv keys`() {
        assertEquals(14, TV_SETTINGS_SECTIONS.size)
        assertEquals(10, tvSettingsSectionIndex("addons"))
        assertEquals(0, tvSettingsSectionIndex(""))
        assertEquals(13, tvSettingsSectionIndex("about"))

        val omitted = Setting("veraTvScreens", "toggle", "New TV screens", "", "", emptyList(), true)
        assertTrue("veraTvScreens" in TV_SETTINGS_LEAVE_OUT)
        assertEquals(14, tvSettingsSectionsWith(listOf(omitted)).size)

        val unknown = Setting("brandNewSetting", "toggle", "New thing", "", "", emptyList(), false)
        val expanded = tvSettingsSectionsWith(listOf(unknown))
        assertEquals(15, expanded.size)
        assertEquals("More", expanded.last().name)
    }

    @Test
    fun `frame rate switch is in player section and hidden from Android 12 on`() {
        assertTrue("veraMatchRate" in TV_SETTINGS_SECTIONS[tvSettingsSectionIndex("player")].keys)
        assertFalse("veraMatchRate" in com.notdxbi.dxbi.tv.tvui.settings.tvSettingsLeaveOut(30))
        assertTrue("veraMatchRate" in com.notdxbi.dxbi.tv.tvui.settings.tvSettingsLeaveOut(31))
    }

    @Test
    fun `addon subtitle formats types and version`() {
        val addon = Addon(
            transportUrl = "https://example.com/manifest.json",
            id = "com.example.test",
            name = "TestAddon",
            version = "1.2.3",
            description = "",
            logo = null,
            types = listOf("movie", "series", "anime.movie"),
            official = false,
            protected = false,
            configurable = true,
            configurationRequired = false,
            installed = true,
        )
        assertEquals("Films, Series, Anime films · v1.2.3", tvAddonSubtitle(addon))
        assertNotNull(addon.safeConfigureUrl)
    }
}
