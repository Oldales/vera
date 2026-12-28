package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastStart
import com.notdxbi.dxbi.tv.playback.CastWithPicture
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

    /** A Handler, with its clock in the test's hands */
    private class Later {
        val waiting = ArrayList<Pair<Runnable, Long>>()
        fun over() = waiting.toList().forEach { waiting -= it; it.first.run() }
    }

    @Test
    fun aPlayerSendsTheStartOnceItsFirstPictureShows() {
        val later = Later()
        var sent = 0
        val cast = CastWithPicture({ what, ms -> later.waiting += what to ms }, { what -> later.waiting.removeAll { it.first === what } }) { sent++ }
        assertEquals("not while it loads", 0, sent)
        assertEquals(listOf(CastWithPicture.LATE_MS), later.waiting.map { it.second })
        cast.picture()
        assertEquals("not while the loading screen fades over it", 0, sent)
        assertEquals("only that is waited for", listOf(CastWithPicture.SHOWN_MS), later.waiting.map { it.second })
        cast.picture()
        assertEquals("once", 1, later.waiting.size)
        later.over()
        assertEquals(1, sent)
        assertTrue("nothing waits any more", later.waiting.isEmpty())
        cast.picture() // (another one comes after each jump)
        assertEquals(1, sent)
    }

    @Test
    fun orAfterAWhileWithoutOne() {
        val later = Later()
        var sent = 0
        val cast = CastWithPicture({ what, ms -> later.waiting += what to ms }, { what -> later.waiting.removeAll { it.first === what } }) { sent++ }
        later.over()
        assertEquals(1, sent)
        cast.picture()
        assertEquals("the picture came late", 1, sent)
        assertTrue(later.waiting.isEmpty())
    }

    @Test
    fun theWhileEndingRightAfterThePictureDoesNotSendItEarly() {
        val later = Later()
        var sent = 0
        val cast = CastWithPicture({ what, ms -> later.waiting += what to ms }, { what -> later.waiting.removeAll { it.first === what } }) { sent++ }
        val late = later.waiting.single().first
        cast.picture()
        late.run() // (it was already on its way)
        assertEquals(0, sent)
        later.over()
        assertEquals(1, sent)
    }

    @Test
    fun aPlayerThatClosedRightAfterItsFirstPictureSendsNone() {
        val later = Later()
        var sent = 0
        val cast = CastWithPicture({ what, ms -> later.waiting += what to ms }, { what -> later.waiting.removeAll { it.first === what } }) { sent++ }
        cast.picture()
        val shown = later.waiting.single().first
        cast.close()
        assertTrue(later.waiting.isEmpty())
        shown.run() // (it was already on its way)
        assertEquals(0, sent)
    }

    @Test
    fun aPlayerThatClosedBeforeItsFirstPictureSendsNone() {
        val later = Later()
        var sent = 0
        val cast = CastWithPicture({ what, ms -> later.waiting += what to ms }, { what -> later.waiting.removeAll { it.first === what } }) { sent++ }
        val late = later.waiting.single().first
        cast.close()
        assertTrue(later.waiting.isEmpty())
        late.run() // (it was already on its way)
        cast.picture()
        assertEquals(0, sent)
    }

    /** A player asks to be told, and only sends the start once its first picture shows */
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
