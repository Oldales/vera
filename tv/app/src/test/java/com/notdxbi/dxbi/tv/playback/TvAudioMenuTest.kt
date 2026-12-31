package com.notdxbi.dxbi.tv.playback

import com.notdxbi.dxbi.tv.TvAudioMenu
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Verifies PR #181 TV Audio menu model (`PlayerControls` + `TvAudioMenu`) for borrowed sound rows, status text, and focus stability. */
class TvAudioMenuTest {

    private fun track(id: String, lang: String, selected: Boolean = false, supported: Boolean = true) = AudioTrackOption(
        id = id,
        groupIndex = 0,
        trackIndex = 0,
        lang = lang,
        label = lang,
        channels = 6,
        mimeType = "audio/eac3",
        bitrate = 640_000,
        isCommentary = false,
        isSelected = selected,
        detail = "5.1 · E-AC-3",
        isSupported = supported,
    )

    @Test
    fun includesElsewhereAndHidesStaleBorrowedSlot() {
        val english = track("0:1", "eng", selected = true)
        val staleBorrowed = track(BorrowTrack.ID, "spa", selected = false)
        val spanish = BorrowLanguage("Spanish", "spa")

        val hidden = TvAudioMenu.build(listOf(english, staleBorrowed), hasBorrowed = false, others = listOf(spanish), wanted = listOf("eng"))
        val spaHidden = hidden.first { it.key == "spa" }
        assertEquals(1, spaHidden.versions.size)
        assertTrue(spaHidden.versions[0].of is AudioVersion.Elsewhere)

        val activeBorrowed = track(BorrowTrack.ID, "spa", selected = true)
        val shown = TvAudioMenu.build(listOf(english, activeBorrowed), hasBorrowed = true, others = emptyList(), wanted = listOf("eng"))
        val spaShown = shown.first { it.key == "spa" }
        assertEquals(1, spaShown.versions.size)
        assertTrue(spaShown.versions[0].of is AudioVersion.Track)
        assertTrue((spaShown.versions[0].of as AudioVersion.Track).borrowed)
    }

    @Test
    fun statusTextMatchesPhoneMenuWording() {
        val spa = BorrowLanguage("Spanish", "spa")
        val fra = BorrowLanguage("French", "fra")
        val vSpa = AudioVersion.Elsewhere(spa)
        val vFra = AudioVersion.Elsewhere(fra)
        val vOwn = AudioVersion.Track(track("0:1", "eng", selected = true), borrowed = false)

        assertEquals("Getting it…", TvAudioMenu.statusText(vSpa, getting = spa, failed = emptySet(), has = null))
        assertEquals("Couldn't get it", TvAudioMenu.statusText(vFra, getting = spa, failed = setOf(fra), has = null))
        assertEquals("", TvAudioMenu.statusText(vFra, getting = spa, failed = emptySet(), has = null))
        assertEquals("", TvAudioMenu.statusText(vOwn, getting = spa, failed = setOf(spa), has = null))

        // (the borrowed one picked again, while the video's own goes on)
        val vAgain = AudioVersion.Track(track(BorrowTrack.ID, "spa"), borrowed = true)
        assertEquals("Getting it…", TvAudioMenu.statusText(vAgain, getting = spa, failed = emptySet(), has = spa))
        assertEquals("", TvAudioMenu.statusText(vAgain, getting = null, failed = emptySet(), has = spa))
        assertEquals("", TvAudioMenu.statusText(vOwn, getting = spa, failed = emptySet(), has = spa))
        assertEquals("In another stream · pick again to switch", TvAudioMenu.statusText(vSpa, getting = null, failed = emptySet(), has = null, offer = spa))
        assertEquals("", TvAudioMenu.statusText(vFra, getting = null, failed = emptySet(), has = null, offer = spa))

        assertEquals("Getting it…", TvAudioMenu.rowStatus(listOf("", "Getting it…"), on = false))
        assertEquals("Getting it…", TvAudioMenu.rowStatus(listOf("Couldn't get it", "Getting it…"), on = true))
        assertEquals("Couldn't get it", TvAudioMenu.rowStatus(listOf("Couldn't get it"), on = false))
        assertEquals("", TvAudioMenu.rowStatus(listOf("Couldn't get it"), on = true))
        assertEquals("Looking for more languages…", TvAudioMenu.LOOKING)
        assertEquals("No other audio", TvAudioMenu.EMPTY)
    }

    @Test
    fun focusKeyStaysStableFromElsewhereToBorrowedTrack() {
        val english = track("0:1", "eng", selected = true)
        val spanish = BorrowLanguage("Spanish", "spa")
        val before = TvAudioMenu.build(listOf(english), hasBorrowed = false, others = listOf(spanish), wanted = listOf("eng"))
        val after = TvAudioMenu.build(
            listOf(english.copy(isSelected = false), track(BorrowTrack.ID, "spa", selected = true)),
            hasBorrowed = true,
            others = emptyList(),
            wanted = listOf("eng"),
        )
        val beforeKey = TvAudioMenu.languageKey(before.first { it.versions.any { v -> v.of is AudioVersion.Elsewhere } }.key)
        val afterKey = TvAudioMenu.languageKey(after.first { it.versions.any { v -> v.of is AudioVersion.Track && v.of.borrowed } }.key)
        assertEquals(beforeKey, afterKey)
    }

    @Test
    fun signatureAvoidsRedundantRedrawAndChangesOnRealUpdates() {
        val english = track("0:1", "eng", selected = true)
        val spanish = BorrowLanguage("Spanish", "spa")
        val menu = TvAudioMenu.build(listOf(english), hasBorrowed = false, others = listOf(spanish), wanted = listOf("eng"))

        val idle1 = TvAudioMenu.signature("AUDIO", menu, openLanguage = null, looking = false, getting = null, failed = emptySet())
        val idle2 = TvAudioMenu.signature("AUDIO", menu, openLanguage = null, looking = false, getting = null, failed = emptySet())
        val looking = TvAudioMenu.signature("AUDIO", menu, openLanguage = null, looking = true, getting = null, failed = emptySet())
        val getting = TvAudioMenu.signature("AUDIO", menu, openLanguage = null, looking = false, getting = spanish, failed = emptySet())
        val failed = TvAudioMenu.signature("AUDIO", menu, openLanguage = null, looking = false, getting = null, failed = setOf(spanish))
        val opened = TvAudioMenu.signature("AUDIO", menu, openLanguage = "eng", looking = false, getting = null, failed = emptySet())

        assertEquals(idle1, idle2)
        // (picked again: the row is the borrowed track's then, not one of "elsewhere")
        val again = TvAudioMenu.build(listOf(english, track(BorrowTrack.ID, "spa")), hasBorrowed = true, others = emptyList(), wanted = listOf("eng"))
        assertNotEquals(
            TvAudioMenu.signature("AUDIO", again, null, false, getting = null, failed = emptySet(), has = spanish),
            TvAudioMenu.signature("AUDIO", again, null, false, getting = spanish, failed = emptySet(), has = spanish),
        )
        assertNotEquals(idle1, looking)
        assertNotEquals(idle1, getting)
        assertNotEquals(getting, failed)
        assertNotEquals(idle1, opened)
    }

    /** With a language's versions open the remote is on one of them: the one it picked stays the same row while it's got, plays and is lost */
    @Test
    fun aPickedVersionKeepsItsRow() {
        val spanish = BorrowLanguage("Spanish", "spa")
        val before = TvAudioMenu.versionId(AudioVersion.Elsewhere(spanish), has = null)
        val plays = AudioVersion.Track(track(BorrowTrack.ID, "spa", selected = true), borrowed = true)
        assertEquals(before, TvAudioMenu.versionId(plays, has = spanish))
        // (another one's row is another one's)
        assertNotEquals(before, TvAudioMenu.versionId(AudioVersion.Elsewhere(BorrowLanguage("French", "fra")), has = spanish))
        assertEquals("0:1", TvAudioMenu.versionId(AudioVersion.Track(track("0:1", "spa"), borrowed = false), has = spanish))
    }
}
