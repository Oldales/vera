package com.notdxbi.dxbi.tv

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import com.notdxbi.dxbi.tv.playback.VeraPlayTiming

/** REV 104's play timing: which tap a play is timed from, and what a play that isn't timed leaves behind */
class VeraPlayTimingTest {
    private var now = 1_000_000L

    @Before
    fun setUp() {
        VeraPlayTiming.clock = { now }
        VeraPlayTiming.untimed()
    }

    @After
    fun tearDown() {
        VeraPlayTiming.untimed()
    }

    private fun state() = VeraPlayTiming.state()

    @Test
    fun directTapLastsPastASlowPageUntilItsPick() {
        VeraPlayTiming.tap("direct")
        val tapAt = now
        now += 12_000 // the title page took 12 s to load
        VeraPlayTiming.tapIfIdle("title")
        assertTrue(state(), state().startsWith("source=direct tap=$tapAt "))
        VeraPlayTiming.picked(false)
        // after its pick, another Play on the page is a new tap
        now += 3_000
        VeraPlayTiming.tapIfIdle("title")
        now += 3_000
        VeraPlayTiming.tapIfIdle("title")
        assertTrue(state(), state().startsWith("source=title tap=${now - 3_000} "))
    }

    @Test
    fun directTapGoesAfterTheFreshWindow() {
        VeraPlayTiming.tap("direct")
        now += 91_000
        VeraPlayTiming.tapIfIdle("title")
        assertTrue(state(), state().startsWith("source=title tap=$now "))
    }

    @Test
    fun aTitleTapIsStillReplacedAfterFiveSeconds() {
        VeraPlayTiming.tap("title")
        now += 6_000
        VeraPlayTiming.tapIfIdle("title")
        assertTrue(state(), state().startsWith("source=title tap=$now "))
    }

    @Test
    fun untimedPlayLeavesNothingForTheNext() {
        VeraPlayTiming.tap("title")
        VeraPlayTiming.picked(false)
        VeraPlayTiming.linked()
        VeraPlayTiming.handedOver("{}")
        VeraPlayTiming.untimed() // a torrent's player
        assertEquals("source= tap=0 pick=0 link=0 page=0 open=0", state())
    }

    @Test
    fun aPlayerClosedBeforeItsPictureClearsOnlyItsOwnTimes() {
        VeraPlayTiming.tap("title")
        VeraPlayTiming.handedOver("{}")
        val first = VeraPlayTiming.opened()
        assertTrue(first != 0)
        // a newer hand-over (a stream switch) before the first player closes: the first's close keeps it
        VeraPlayTiming.handedOver("{}")
        val second = VeraPlayTiming.opened()
        VeraPlayTiming.ended(first)
        assertTrue(state(), !state().contains("page=0"))
        // the viewer backs out of the second before its picture: its times go
        VeraPlayTiming.ended(second)
        assertEquals("source= tap=0 pick=0 link=0 page=0 open=0", state())
    }

    @Test
    fun aFailedPlayKeepsItsTapForThePageSpareStream() {
        VeraPlayTiming.tap("title")
        val tapAt = now
        VeraPlayTiming.handedOver("{}")
        val first = VeraPlayTiming.opened()
        VeraPlayTiming.failingOver()
        VeraPlayTiming.ended(first)
        now += 4_000
        VeraPlayTiming.handedOver("{}") // the spare stream
        assertTrue(state(), state().startsWith("source=title tap=$tapAt "))
    }
}
