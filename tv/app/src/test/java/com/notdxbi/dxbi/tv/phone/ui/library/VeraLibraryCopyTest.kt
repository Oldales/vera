package com.notdxbi.dxbi.tv.phone.ui.library

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraLibraryCopyTest {
    @Test
    fun searchCountSaysWhatFiltersHide() {
        assertEquals("In your library · No matches", librarySearchCount(0, 0))
        assertEquals("In your library · 12 hidden by filters", librarySearchCount(0, 12))
        assertEquals("In your library · 3 of 12", librarySearchCount(3, 12))
        assertEquals("In your library · 12", librarySearchCount(12, 12))
    }

    @Test
    fun onlyUnsetEmptyFilterRowsDim() {
        assertTrue(libraryFilterDim(0, 0))
        assertFalse(libraryFilterDim(0, 4))
        // (a row the viewer set stays bright even when nothing matches it, so it can be undone)
        assertFalse(libraryFilterDim(1, 0))
        assertFalse(libraryFilterDim(-1, 0))
    }

    @Test
    fun filterStateWords() {
        assertEquals("Showing only these", libraryFilterState(1))
        assertEquals("Hiding these", libraryFilterState(-1))
        assertEquals("Not filtered", libraryFilterState(0))
    }

    @Test
    fun sortSpokenReadsDashAsTo() {
        assertEquals("A to Z", sortSpoken("name", false))
        assertEquals("Z to A", sortSpoken("name", true))
        assertEquals("Newest first", sortSpoken("added", true))
        assertEquals("Least first", sortSpoken("times", false))
    }
}
