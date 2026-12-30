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

    /** Play Next from the close to the first picture; the page says it took [pageMs] of the [handed] ms to the hand-over */
    private fun nextEpisode(handed: Long, json: String): VeraPlayTiming.Timed {
        VeraPlayTiming.nextClosed()
        now += handed
        VeraPlayTiming.handedOver(json)
        now += 120
        VeraPlayTiming.opened()
        now += 700
        return VeraPlayTiming.finish(310, "wifi")!!
    }

    @Test
    fun theNextEpisodeIsTimedFromTheCloseBeforeIt() {
        val usual = nextEpisode(2_400, """{"startMs":0,"veraNextMs":2360}""")
        assertEquals("play from=next net=wifi page=40 payload=2360 open=120 ttfb=310 frame=700 total=3220", usual.line)
        val prepared = nextEpisode(190, """{"startMs":0,"veraNextMs":150,"veraNextPrepared":true}""")
        assertEquals("play from=next-prepared net=wifi page=40 payload=150 open=120 ttfb=310 frame=700 total=1010", prepared.line)
        assertEquals("source= tap=0 pick=0 link=0 page=0 open=0", state())
    }

    @Test
    fun theDayGetsOnlyTheStepsEveryPlayHas() {
        val timed = nextEpisode(190, """{"veraNextMs":150,"veraNextPrepared":true}""")
        assertEquals(mapOf("open" to 120L, "ttfb" to 310L, "frame" to 700L), timed.daily)
        assertEquals(false, timed.fromTap)
    }

    @Test
    fun aClockAheadOnThePageNeverMakesAStepNegative() {
        val timed = nextEpisode(100, """{"veraNextMs":130}""")
        assertTrue(timed.line, timed.line.contains(" page=0 payload=100 "))
    }

    @Test
    fun anotherPlayAfterACalledOffNextEpisodeIsNotIt() {
        VeraPlayTiming.nextClosed()
        now += 3_000
        VeraPlayTiming.handedOver("{}") // (backed out of, then something else played)
        VeraPlayTiming.opened()
        now += 500
        val timed = VeraPlayTiming.finish(null, null)!!
        assertEquals("play from=auto net=? open=0 frame=500", timed.line)
    }

    @Test
    fun aTapAfterACalledOffNextEpisodeStartsItsOwnTimes() {
        VeraPlayTiming.nextClosed()
        now += 3_000
        VeraPlayTiming.tapIfIdle("title")
        assertTrue(state(), state().startsWith("source=title tap=$now "))
        VeraPlayTiming.handedOver("""{"veraNextMs":5}""")
        assertTrue(state(), state().startsWith("source=title "))
    }

    @Test
    fun aNextEpisodeThatTookTooLongIsNotTimed() {
        VeraPlayTiming.nextClosed()
        now += 91_000
        VeraPlayTiming.handedOver("""{"veraNextMs":90900}""")
        assertTrue(state(), state().startsWith("source=auto "))
    }

    @Test
    fun thePlayerBeforeLettingGoKeepsTheNextEpisodesTimes() {
        VeraPlayTiming.handedOver("{}")
        val before = VeraPlayTiming.opened()
        VeraPlayTiming.finish(null, null)
        now += 1_000
        VeraPlayTiming.nextClosed()
        VeraPlayTiming.ended(before) // (the closed player is released right after)
        now += 200
        VeraPlayTiming.handedOver("""{"veraNextMs":180}""")
        assertTrue(state(), state().startsWith("source=next "))
    }

    @Test
    fun theNextEpisodesSpareStreamIsStillItsWait() {
        VeraPlayTiming.nextClosed()
        now += 200
        VeraPlayTiming.handedOver("""{"veraNextMs":180,"veraNextPrepared":true}""")
        val first = VeraPlayTiming.opened()
        VeraPlayTiming.failingOver()
        VeraPlayTiming.ended(first)
        now += 1_800
        VeraPlayTiming.handedOver("{}")
        VeraPlayTiming.opened()
        now += 500
        assertEquals("play from=next net=? page=2000 open=0 frame=500 total=2500", VeraPlayTiming.finish(null, null)!!.line)
    }
}
