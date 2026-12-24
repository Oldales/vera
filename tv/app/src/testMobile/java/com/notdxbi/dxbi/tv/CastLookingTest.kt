package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastComing
import com.notdxbi.dxbi.tv.playback.CastLooking
import com.notdxbi.dxbi.tv.playback.CastSessionState
import com.notdxbi.dxbi.tv.playback.CastTitle
import com.notdxbi.dxbi.tv.playback.CastTransition
import com.notdxbi.dxbi.tv.playback.CastTransition.Step
import com.notdxbi.dxbi.tv.playback.CastExtras
import com.notdxbi.dxbi.tv.playback.CastUiState
import com.notdxbi.dxbi.tv.playback.VeraQuality
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** From one video on the TV to the next: `CastSessionSpec.lean`, "Looking for the next episode or another quality" */
class CastLookingTest {
    private class Host : CastLooking.Host {
        val log = ArrayList<String>()
        var asked = true
        var limit: (() -> Unit)? = null
        override fun later(ms: Long, what: () -> Unit): () -> Unit {
            assertEquals(25_000L, ms)
            limit = what
            return { limit = null }
        }
        override fun stillAsked(token: Int) = asked
        override fun cancel(token: Int) { log += "cancel $token"; asked = false }
        override fun stopTv() { log += "stop" }
        override fun changed() { log += "changed" }
        fun take() = log.toList().also { log.clear() }
    }

    private val host = Host()
    private fun look(kind: CastTransition.Kind = CastTransition.Kind.NEXT) = CastLooking(
        kind, CastSessionState(CastTitle("A show", "S1 E1", null), placeMs = 1), CastLooking.Ask(JSONObject(), 0, 0, null), host,
    ).also { it.asked(7) }

    /** waitsUntilTheLimit: after 10 s the page looks on, whether the coordinator says so by "seamless" or by still having it */
    @Test
    fun afterTenSecondsItStillLooks() {
        for (seamless in listOf(true, false)) {
            val look = look()
            assertEquals(Step.LOOKING, look.step)
            look.dismissTransition(seamless)
            assertEquals(Step.STILL_LOOKING, look.step)
            assertNull(look.shown.error)
            assertTrue(look.active)
            assertTrue(look.arrived())
            assertNull("nothing waits any more", host.limit)
        }
        assertEquals(listOf("changed", "changed"), host.take())
    }

    /** givenUpOnEitherSide */
    @Test
    fun aFailedLookLetsTheTvGoAndSaysWhy() {
        for (late in listOf(false, true)) {
            host.asked = true
            val look = look()
            if (late) look.dismissTransition(true)
            host.take()
            host.asked = false
            look.dismissTransition(false)
            assertEquals(Step.FAILED, look.step)
            assertEquals("Couldn't find a stream for the next episode", look.shown.error)
            assertFalse(look.active)
            assertEquals("the page ended it itself", listOf("stop", "changed"), host.take())
            assertNull(host.limit)
            look.calledOff()
            assertEquals(emptyList<String>(), host.take())
        }
    }

    /** cancelReachesItOnce, lateStreamNeverStarts */
    @Test
    fun afterTwentyFiveSecondsItsGivenUpOnce() {
        val look = look(CastTransition.Kind.STREAM)
        look.dismissTransition(true)
        host.take()
        host.limit!!()
        assertEquals(listOf("stop", "changed", "cancel 7"), host.take())
        look.dismissTransition(false)
        assertFalse("a stream that comes now never starts", look.arrived())
        look.calledOff()
        assertEquals(emptyList<String>(), host.take())
    }

    @Test
    fun calledOffItEndsOnce() {
        val look = look()
        look.calledOff()
        look.calledOff()
        look.dismissTransition(false)
        assertFalse(look.arrived())
        assertEquals(listOf("cancel 7", "stop"), host.take())
        assertNull(host.limit)
    }

    /** theVideoBeforeIsLetGoOf: the stream came, and its file is looked into, for up to 15 s */
    @Test
    fun theVideoBeforeGoesWhenTheNextOneIsNeverSent() {
        // (called off by the viewer or refused, which is the same to it; and replaced by another playback)
        for (end in listOf(CastComing::calledOff, CastComing::replaced)) {
            val look = look()
            val coming = CastComing("b", JSONObject())
            assertTrue(look.arrived())
            look.followedBy(coming)
            assertEquals("it's still awaited", emptyList<String>(), host.take())
            end(coming)
            look.calledOff()
            coming.calledOff()
            assertEquals(listOf("stop"), host.take())
        }
    }

    @Test
    fun aVideoThatWasSentIsNeverStopped() {
        val look = look()
        val coming = CastComing("b", JSONObject())
        look.arrived()
        look.followedBy(coming)
        assertTrue(coming.sent())
        coming.calledOff(); coming.replaced(); look.calledOff()
        look.followedBy(coming)
        assertEquals(emptyList<String>(), host.take())
    }

    /** One that came too late: the look let the TV go already */
    @Test
    fun aLookThatIsOverStopsTheTvOnce() {
        val look = look()
        look.calledOff()
        assertFalse(look.arrived())
        val coming = CastComing("b", JSONObject())
        look.followedBy(coming)
        coming.calledOff()
        assertEquals(listOf("cancel 7", "stop"), host.take())
    }

    /** The TV keeps the video before until the next one is loaded in its place */
    @Test
    fun onceTheStreamIsThereNothingIsStopped() {
        val look = look()
        assertTrue(look.arrived())
        look.calledOff()
        look.dismissTransition(false)
        assertEquals(emptyList<String>(), host.take())
    }

    private val video = JSONObject().put("hash", "#/player/one")
    private fun withStreams(kind: CastTransition.Kind) = CastLooking(
        kind,
        CastSessionState(
            CastTitle("A show", "S1 E1", null), placeMs = 60_000,
            extras = CastExtras(streams = listOf(VeraQuality("#/player/one", "4K", "", true), VeraQuality("#/player/two", "1080p", "", false))),
        ),
        CastLooking.Ask(video, 60_000, 100_000, "#/player/one"), host,
    ).also { it.asked(7) }
    private fun CastLooking.fails() = also { host.asked = false; it.dismissTransition(false); host.take() }

    /** chosenAfterAFailure: "Switch stream" used to do nothing at all, since there's no cast any more */
    @Test
    fun anotherStreamCanBeChosenAfterAFailure() {
        for (kind in listOf(CastTransition.Kind.SPARE, CastTransition.Kind.STREAM)) for (link in listOf("#/player/two", "#/player/one")) {
            val look = withStreams(kind)
            assertNull("it still looks", look.again(link))
            look.fails()
            assertNull("not one that was offered", look.again("#/player/three"))
            val next = look.again(link)!!
            assertEquals(listOf(CastTransition.Kind.STREAM, Step.LOOKING, true), listOf(next.kind, next.step, next.reopens))
            assertEquals(listOf(link, 60_000L, 100_000L), listOf(next.ask.link, next.ask.placeMs, next.ask.durationMs))
            assertEquals(video, next.ask.stream)
            // (one end, as any other: askedAgainIsALookOfItsOwn)
            next.asked(8)
            assertTrue(next.arrived())
            assertFalse("a stream for the one that failed comes too late", look.arrived())
        }
    }

    /** The streams there are belong to the episode that is over */
    @Test
    fun aNextEpisodeThatWasntFoundIsOnlyTriedAgain() {
        val look = withStreams(CastTransition.Kind.NEXT)
        assertNull(look.again())
        look.fails()
        assertNull(look.again("#/player/two"))
        val next = look.again()!!
        assertEquals(listOf(CastTransition.Kind.NEXT, "#/player/one", true), listOf(next.kind, next.ask.link, next.reopens))
        look.calledOff()
        assertNull("it was closed", look.again())
    }

    /** Nothing can be asked again before the TV is back, so the screen says that it reconnects */
    @Test
    fun aFailedLookWaitsForTheConnection() {
        val look = withStreams(CastTransition.Kind.SPARE)
        fun shown(down: Boolean) = look.seen(down).ui("TV").connection
        assertEquals("the page looks on meanwhile", CastUiState.Connection.CONNECTED, shown(down = true))
        look.fails()
        assertEquals(CastUiState.Connection.RECONNECTING, shown(down = true))
        assertEquals(CastUiState.Connection.CONNECTED, shown(down = false))
    }
}
