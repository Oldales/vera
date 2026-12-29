package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** `note` and `looks` in `vera/proofs/LanguageMenuSpec.lean` */
class BorrowNoteTest {
    @Test
    fun `the menu says what became of the look into other copies`() {
        assertEquals("", BorrowNote.of(possible = false, looking = false, found = null))
        assertEquals(BorrowNote.LOOKING, BorrowNote.of(possible = true, looking = true, found = null))
        assertEquals(BorrowNote.MISSED, BorrowNote.of(possible = true, looking = false, found = null))
        assertEquals(BorrowNote.NONE, BorrowNote.of(possible = true, looking = false, found = 0))
        assertEquals("a language of theirs is on the menu", "", BorrowNote.of(possible = true, looking = false, found = 2))
    }

    @Test
    fun `it looks again until something was found`() {
        assertTrue(BorrowNote.looks(looking = false, found = null))
        assertTrue(BorrowNote.looks(looking = false, found = 0))
        assertFalse(BorrowNote.looks(looking = true, found = 0))
        assertFalse(BorrowNote.looks(looking = false, found = 3))
    }
}
