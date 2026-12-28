package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastStart
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same rules as `CastStartSpec.lean` */
class CastStartTest {

    @Test
    fun onlyOneStartIsSentUntilItsAnswer() {
        val start = CastStart()
        assertTrue(start.wanted())
        assertFalse("one is on its way", start.wanted())
        assertFalse(start.ready)
        start.found()
        assertTrue(start.ready)
        assertFalse("Cast is there", start.wanted())
    }

    @Test
    fun aFailedStartIsAskedAgainByTheNextPage() {
        val start = CastStart()
        start.wanted()
        start.failed()
        assertFalse(start.ready)
        assertTrue(start.wanted())
        start.found()
        assertTrue(start.ready)
    }

    /** Play or the player can get Cast while a page's start is on its way: its late answer takes nothing back */
    @Test
    fun castFoundByPlayStays() {
        val start = CastStart()
        start.wanted()
        start.found()
        start.failed()
        assertTrue(start.ready)
        assertFalse(start.wanted())
        assertTrue(start.ready)
    }

    /** A player asks to be told, and only sends the start once its video loads */
    @Test
    fun whoeverWaitsIsToldOnceInTurn() {
        val start = CastStart()
        val told = ArrayList<Int>()
        start.whenReady { told += 1 }
        start.whenReady { told += 2; start.found() } // (getting Cast says again that it's there)
        start.whenReady { told += 3 }
        assertTrue("asking sent no start", start.wanted())
        start.failed()
        assertEquals(emptyList<Int>(), told)
        start.found()
        assertEquals(listOf(1, 2, 3), told)
        start.found()
        assertEquals(listOf(1, 2, 3), told)
        start.whenReady { told += 4 }
        assertEquals("it's there already", listOf(1, 2, 3, 4), told)
    }

    @Test
    fun aPlayerThatClosedIsNotTold() {
        val start = CastStart()
        val told = ArrayList<Int>()
        val callOff = start.whenReady { told += 1 }
        start.whenReady { told += 2 }
        callOff()
        start.found()
        callOff()
        assertEquals(listOf(2), told)
    }
}
