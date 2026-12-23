package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastLoad
import com.notdxbi.dxbi.tv.playback.CastLoad.Event
import com.notdxbi.dxbi.tv.playback.CastLoad.Step
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same rules as `CastLoadSpec.lean` */
class CastLoadTest {

    private fun steps(subtitles: Boolean, vararg events: Event) = CastLoad(subtitles).let { load -> events.map(load::on) }

    @Test
    fun aVideoTheDeviceCantStartWithSubtitlesIsTriedOnceWithout() {
        assertEquals(listOf(Step.WITHOUT_SUBTITLES), steps(true, Event.REFUSED))
        assertEquals(listOf(Step.NONE, Step.WITHOUT_SUBTITLES), steps(true, Event.ACCEPTED, Event.ERROR))
        assertEquals(listOf(Step.FAILED), steps(false, Event.REFUSED))
        assertEquals(listOf(Step.NONE, Step.FAILED), steps(false, Event.ACCEPTED, Event.ERROR))
    }

    /** One the phone converts goes from its own link next, with its subtitles, and is left alone once it plays */
    @Test
    fun aConvertedVideoThatDoesntStartIsTriedAsItIs() {
        fun converted(vararg events: Event) = CastLoad(subtitles = true, converted = true).let { load -> events.map(load::on) }
        assertEquals(listOf(Step.DIRECT), converted(Event.REFUSED))
        assertEquals(listOf(Step.NONE, Step.DIRECT), converted(Event.ACCEPTED, Event.ERROR))
        assertEquals(listOf(Step.DIRECT, Step.NONE), converted(Event.UNASKED, Event.ERROR))
        // (half-way: the phone lost the Wi-Fi)
        assertEquals(listOf(Step.NONE, Step.NONE, Step.NONE, Step.DIRECT), converted(Event.ACCEPTED, Event.PLAYING, Event.UNASKED, Event.ERROR))
        assertEquals(listOf(Step.NONE, Step.NONE, Step.ENDED), converted(Event.ACCEPTED, Event.PLAYING, Event.FINISHED))
        assertEquals(listOf(Step.NONE), steps(true, Event.UNASKED))
    }

    @Test
    fun aVideoThatPlayedIsNotStartedAgain() {
        assertEquals(Step.FAILED, steps(true, Event.ACCEPTED, Event.PLAYING, Event.ERROR).last())
    }

    @Test
    fun whatIsSaidAboutTheLoadBeforeDoesNotEndThisOne() {
        val load = CastLoad(subtitles = false)
        for (stale in listOf(Event.ERROR, Event.FINISHED, Event.CANCELED, Event.INTERRUPTED)) assertEquals(Step.NONE, load.on(stale))
        // The same video cast again while it plays: the one before is interrupted
        assertEquals(Step.NONE, load.on(Event.PLAYING))
        assertFalse(load.played)
        assertEquals(Step.NONE, load.on(Event.INTERRUPTED))
        load.on(Event.ACCEPTED)
        load.on(Event.PLAYING)
        assertTrue(load.played)
        assertEquals(Step.ENDED, load.on(Event.FINISHED))
    }

    /** The SDK reports the status that carries an answer just before the answer: Cast reads it again after */
    @Test
    fun theStatusThatCarriedTheAnswerCountsOnceAccepted() {
        assertEquals(listOf(Step.NONE, Step.NONE, Step.WITHOUT_SUBTITLES), steps(true, Event.ERROR, Event.ACCEPTED, Event.ERROR))
        assertEquals(listOf(Step.NONE, Step.NONE, Step.STOPPED), steps(true, Event.CANCELED, Event.ACCEPTED, Event.CANCELED))
        assertEquals(Step.FAILED, steps(true, Event.PLAYING, Event.ACCEPTED, Event.PLAYING, Event.ERROR).last())
    }

    @Test
    fun aLoadCalledOffBeforeItStartedIsOver() {
        assertEquals(listOf(Step.NONE, Step.STOPPED), steps(true, Event.CANCELED, Event.CALLED_OFF))
    }

    @Test
    fun aLoadSeenOnTheDeviceCanEndBeforeItsAnswer() {
        assertEquals(Step.ENDED, steps(false, Event.ACTIVE, Event.FINISHED).last())
        assertEquals(Step.STOPPED, steps(false, Event.ACTIVE, Event.CANCELED).last())
    }

    @Test
    fun aLoadEndsOnlyOnce() {
        for (first in listOf(Event.REFUSED, Event.ERROR, Event.FINISHED, Event.CANCELED, Event.INTERRUPTED)) {
            val load = CastLoad(subtitles = true).apply { on(Event.ACCEPTED) }
            assertTrue(load.on(first) != Step.NONE)
            for (next in Event.entries) assertEquals(Step.NONE, load.on(next))
        }
    }
}
