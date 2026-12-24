package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastRelays
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The same rules as `CastSessionSpec.lean`, "The phone in between" */
class CastRelaysTest {
    private val stopped = ArrayList<String>()
    private val relays = CastRelays<String> { stopped += it }

    /** relayStaysToGoBackTo */
    @Test
    fun nothingStopsWhenALoadIsSent() {
        relays.sent("0")
        assertEquals("before the first picture: of the first load", "0", relays.before)
        relays.playing()
        relays.sent("1")
        relays.sent(relays.before)
        relays.sent("2")
        relays.sent(null)
        assertEquals("0", relays.before)
        assertEquals(emptyList<String>(), stopped)
    }

    /** oldRelayStopsOnce: the example in the proof */
    @Test
    fun theOthersStopOnceTheNewestPlays() {
        relays.sent("0"); relays.playing()
        relays.sent("1")
        relays.sent("2"); relays.playing()
        assertEquals(listOf("0", "1"), stopped)
        relays.sent(relays.before); relays.playing()
        assertEquals("a change of subtitles keeps its relay", listOf("0", "1"), stopped)
        relays.sent(null); relays.playing()
        assertEquals(listOf("0", "1", "2"), stopped)
        assertNull(relays.before)
    }

    /** subtitlesKeepTheSoundChosen */
    @Test
    fun theNewestIsWhatSubtitlesKeep() {
        relays.sent("0"); relays.playing()
        relays.sent("1")
        assertEquals("1", relays.newest)
        relays.sent(relays.newest)
        assertEquals("0", relays.before)
        relays.sent(relays.before)
        assertEquals("0", relays.newest)
        assertEquals(emptyList<String>(), stopped)
    }

    @Test
    fun goingBackStopsTheOneThatFailed() {
        relays.sent("0"); relays.playing()
        relays.sent("1")
        relays.sent(relays.before); relays.playing()
        assertEquals(listOf("1"), stopped)
        assertEquals("0", relays.before)
    }

    /** heldRelayStopsWithTheCast */
    @Test
    fun oneFoundWhileReconnectingStopsWithTheCastOrIsSent() {
        relays.sent(null)
        relays.found("0")
        assertNull("the TV can't be reading it", relays.newest)
        relays.ended()
        assertEquals(listOf("0"), stopped)

        stopped.clear()
        relays.sent(null)
        relays.found("1")
        relays.sent("1"); relays.playing()
        assertEquals(emptyList<String>(), stopped)
        relays.ended()
        assertEquals("once", listOf("1"), stopped)
    }

    /** noRelayLeftAtTheEnd */
    @Test
    fun allStopAtTheEndAndOnlyOnce() {
        relays.sent("0"); relays.playing()
        relays.sent("1")
        relays.ended()
        relays.ended()
        assertEquals(listOf("0", "1"), stopped)
        assertNull(relays.before)
    }
}
