package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastStart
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
}
