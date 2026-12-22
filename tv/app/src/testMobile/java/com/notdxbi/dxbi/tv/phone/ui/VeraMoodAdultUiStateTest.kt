package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.search.moodAdultUiState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraMoodAdultUiStateTest {
    @Test
    fun hiddenOnKidsOrUnavailableAndNeverOvercountsFineTune() {
        val kidsState = moodAdultUiState(
            kids = true,
            moodKidsSafe = false,
            isEdit = true,
            adultContent = true,
            initialMoodAdultOnly = true,
            moodAdultOnly = true,
            moodAdultOnlyTouched = true,
            creating = false,
        )
        assertFalse(kidsState.visible)
        assertFalse(kidsState.countsAsActive)
        assertNull(kidsState.includeAdultForSave)

        val kidsSafeMoodState = moodAdultUiState(
            kids = false,
            moodKidsSafe = true,
            isEdit = true,
            adultContent = true,
            initialMoodAdultOnly = true,
            moodAdultOnly = true,
            moodAdultOnlyTouched = true,
            creating = false,
        )
        assertFalse(kidsSafeMoodState.visible)
        assertFalse(kidsSafeMoodState.enabled)
        assertFalse(kidsSafeMoodState.countsAsActive)
        assertNull(kidsSafeMoodState.includeAdultForSave)

        val unavailableState = moodAdultUiState(
            kids = false,
            moodKidsSafe = false,
            isEdit = true,
            adultContent = null,
            initialMoodAdultOnly = true,
            moodAdultOnly = true,
            moodAdultOnlyTouched = false,
            creating = false,
        )
        assertFalse(unavailableState.visible)
        assertFalse(unavailableState.enabled)
        assertFalse(unavailableState.countsAsActive)
        assertNull(unavailableState.includeAdultForSave)
    }

    @Test
    fun asyncAdultFlipOffDoesNotOvercountOrPersistUnsavedToggle() {
        val flippedOff = moodAdultUiState(
            kids = false,
            moodKidsSafe = false,
            isEdit = true,
            adultContent = false,
            initialMoodAdultOnly = false,
            moodAdultOnly = true,
            moodAdultOnlyTouched = true,
            creating = false,
        )
        assertTrue(flippedOff.visible)
        assertFalse(flippedOff.checked)
        assertFalse(flippedOff.enabled)
        assertFalse(flippedOff.countsAsActive)
        assertNull(flippedOff.includeAdultForSave)
        assertTrue(flippedOff.caption.contains("for this viewer first"))
        assertFalse(flippedOff.caption.contains("profile"))
    }

    @Test
    fun pausedSavedFlagCanBeViewedClearedAndUndoneBeforeSave() {
        val paused = moodAdultUiState(
            kids = false,
            moodKidsSafe = false,
            isEdit = true,
            adultContent = false,
            initialMoodAdultOnly = true,
            moodAdultOnly = true,
            moodAdultOnlyTouched = false,
            creating = false,
        )
        assertTrue(paused.visible)
        assertTrue(paused.checked)
        assertTrue(paused.enabled)
        assertTrue(paused.countsAsActive)
        assertNull(paused.includeAdultForSave)
        assertTrue(paused.caption.contains("paused while Include adult (18+) is off in Settings → Profile"))

        val cleared = moodAdultUiState(
            kids = false,
            moodKidsSafe = false,
            isEdit = true,
            adultContent = false,
            initialMoodAdultOnly = true,
            moodAdultOnly = false,
            moodAdultOnlyTouched = true,
            creating = false,
        )
        assertTrue(cleared.visible)
        assertFalse(cleared.checked)
        assertTrue(cleared.enabled)
        assertFalse(cleared.countsAsActive)
        assertEquals(false, cleared.includeAdultForSave)
        assertTrue(cleared.caption.contains("Cleared for this mood"))

        val undone = moodAdultUiState(
            kids = false,
            moodKidsSafe = false,
            isEdit = true,
            adultContent = false,
            initialMoodAdultOnly = true,
            moodAdultOnly = true,
            moodAdultOnlyTouched = true,
            creating = false,
        )
        assertTrue(undone.checked)
        assertTrue(undone.countsAsActive)
        assertNull(undone.includeAdultForSave)
    }

    @Test
    fun adultAllowedCreateAndEditUseConsistentSettingsPath() {
        val createOn = moodAdultUiState(
            kids = false,
            moodKidsSafe = false,
            isEdit = false,
            adultContent = true,
            initialMoodAdultOnly = false,
            moodAdultOnly = true,
            moodAdultOnlyTouched = true,
            creating = false,
        )
        assertTrue(createOn.visible)
        assertTrue(createOn.checked)
        assertTrue(createOn.enabled)
        assertTrue(createOn.countsAsActive)
        assertEquals(true, createOn.includeAdultForSave)
        assertTrue(createOn.caption.contains("Settings → Profile"))

        val createOff = moodAdultUiState(
            kids = false,
            moodKidsSafe = false,
            isEdit = false,
            adultContent = false,
            initialMoodAdultOnly = false,
            moodAdultOnly = true,
            moodAdultOnlyTouched = true,
            creating = false,
        )
        assertTrue(createOff.visible)
        assertFalse(createOff.checked)
        assertFalse(createOff.enabled)
        assertFalse(createOff.countsAsActive)
        assertNull(createOff.includeAdultForSave)
        assertTrue(createOff.caption.contains("Turn on Include adult (18+) in Settings → Profile for this viewer first."))

        val whileCreating = moodAdultUiState(
            kids = false,
            moodKidsSafe = false,
            isEdit = false,
            adultContent = true,
            initialMoodAdultOnly = false,
            moodAdultOnly = true,
            moodAdultOnlyTouched = true,
            creating = true,
        )
        assertTrue(whileCreating.visible)
        assertFalse(whileCreating.enabled)
    }
}
