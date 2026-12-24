package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastComing
import com.notdxbi.dxbi.tv.playback.CastComing.Need
import com.notdxbi.dxbi.tv.playback.CastSubtitleList
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** calledOffClosesOnce (CastSessionSpec.lean) */
class CastComingTest {
    private val log = ArrayList<String>()
    private fun coming() = CastComing("a", JSONObject()) { log += "closed" }.also { it.onEnd { log += "look ended" } }
    private fun take() = log.toList().also { log.clear() }

    /** Stop while the file is looked into: up to 15 s in which nothing used to happen */
    @Test
    fun calledOffEndsTheLookAndClosesOnce() {
        val coming = coming()
        assertTrue(coming.calledOff())
        assertEquals(listOf("look ended", "closed"), take())
        assertFalse(coming.calledOff())
        assertFalse(coming.sent())
        assertFalse(coming.replaced())
        assertEquals(emptyList<String>(), take())
    }

    @Test
    fun theTvOrTheNextPlaybackHasItSoNothingIsClosed() {
        for (end in listOf(CastComing::sent, CastComing::replaced)) {
            val coming = coming()
            assertTrue(end(coming))
            assertEquals(listOf("look ended"), take())
            assertFalse(coming.calledOff())
            assertEquals(emptyList<String>(), take())
        }
    }

    /** theVideoBeforeIsLetGoOf: also for one that's added when it's over already */
    @Test
    fun whatGoesOnOnlyWithASentVideoEndsWithoutIt() {
        for (end in listOf(CastComing::calledOff, CastComing::replaced)) {
            val coming = coming()
            coming.unlessSent { log += "tv stopped" }
            end(coming)
            assertEquals(1, log.count { it == "tv stopped" })
            coming.unlessSent { log += "late" }
            assertEquals(1, log.count { it == "late" })
            log.clear()
        }
        val sent = coming()
        sent.unlessSent { log += "tv stopped" }
        sent.sent()
        sent.unlessSent { log += "late" }
        sent.calledOff(); sent.replaced(); sent.sent()
        assertEquals(listOf("look ended"), take())
    }

    /** startedOutlivesItsScreen */
    @Test
    fun itNeedsTheScreenOnlyWhileTheViewerChooses() {
        val screen = Any()
        val coming = coming()
        assertNull(coming.askedOn)
        coming.askOn(screen)
        assertTrue(coming.waitsFor(Need.SUBTITLES))
        coming.waitFor(Need.CONNECTION)
        coming.got(Need.CONNECTION)
        assertSame(screen, coming.askedOn)
        coming.got(Need.SUBTITLES)
        assertNull("Start was pressed", coming.askedOn)
        assertFalse(coming.over)

        val over = coming()
        over.askOn(screen)
        over.calledOff()
        assertNull(over.askedOn)
        over.askOn(screen)
        assertNull("too late", over.askedOn)
    }

    @Test
    fun whatStartsTooLateIsEndedAtOnce() {
        val coming = coming()
        coming.calledOff()
        take()
        coming.onEnd { log += "relay stopped" }
        assertEquals(listOf("relay stopped"), take())
    }

    /** sentOnlyWithNothingToWaitFor: the file is found, the viewer chooses, and the TV is back, in any order */
    @Test
    fun itsSentOnceEverythingItWaitsForIsThere() {
        val steps = mapOf<String, (CastComing) -> Unit>(
            "ready" to { it.whenReady { log += "sent" } },
            "chosen" to { it.got(Need.SUBTITLES) },
            "back" to { it.got(Need.CONNECTION) },
        )
        for (order in listOf("ready chosen back", "ready back chosen", "chosen ready back", "back ready chosen", "chosen back ready", "back chosen ready")) {
            val coming = coming()
            coming.waitFor(Need.SUBTITLES)
            coming.waitFor(Need.CONNECTION)
            val names = order.split(" ")
            names.dropLast(1).forEach { steps.getValue(it)(coming) }
            assertEquals(order, emptyList<String>(), take())
            steps.getValue(names.last())(coming)
            assertEquals(order, listOf("sent"), take())
            coming.got(Need.SUBTITLES)
            coming.got(Need.CONNECTION)
            assertEquals(order, emptyList<String>(), take())
        }
    }

    @Test
    fun oneNothingIsAskedForIsSentAtOnce() {
        coming().whenReady { log += "sent" }
        assertEquals(listOf("sent"), take())
    }

    /** What was made for it (a relay, a server) is told that it's over, or it would go on for nobody */
    @Test
    fun whatIsReadyHearsThatItsOver() {
        val coming = coming()
        coming.waitFor(Need.SUBTITLES)
        coming.whenReady { log += "over ${coming.over}" }
        coming.calledOff()
        assertEquals(listOf("look ended", "over true", "closed"), take())
        coming.got(Need.SUBTITLES)
        assertEquals(emptyList<String>(), take())
    }

    /** An addon that answers while the viewer chooses, and the next episode */
    @Test
    fun whatThePageFindsOutMeanwhileGoesAlong() {
        val coming = coming()
        val late = JSONObject("""{"cmd":"subtitles","playbackId":"a","list":[{"url":"https://subs.example/en.srt","lang":"eng"}]}""")
        assertTrue(coming.heard(late))
        assertFalse("nothing new", coming.heard(late))
        assertEquals(1, CastSubtitleList.of(coming.stream).size)
        assertFalse(coming.heard(JSONObject("""{"cmd":"next","playbackId":"a","next":{"title":"S1 · E4 · The Fourth"}}""")))
        assertEquals("The Fourth", coming.extras.next?.title)
        assertEquals("S1 · E4 · The Fourth", coming.stream.getJSONObject("next").getString("title"))
    }

    /** The same video cast again asks for its subtitles anew */
    @Test
    fun eachCastIsOneOfItsOwn() {
        assertTrue(coming().number != coming().number)
    }

    /** What the page says of the party by the time the TV gets it counts, not how it was when Play was tapped */
    @Test
    fun aPartyThatBeganMeanwhileCounts() {
        val coming = coming()
        coming.heard(JSONObject().put("cmd", "party").put("on", true).put("host", true))
        assertEquals(listOf(true, true), listOf(coming.stream.optBoolean("party"), coming.stream.optBoolean("partyHost")))
        coming.heard(JSONObject().put("cmd", "party").put("on", false).put("host", true))
        assertEquals(listOf(false, false), listOf(coming.stream.optBoolean("party"), coming.stream.optBoolean("partyHost")))
    }

    /** sentOnlyWithNothingToWaitFor: nobody is asked, but a subtitle the viewer would want gets a moment */
    @Test
    fun aSlowSubtitleHoldsItUntilItComesOrTheTimeIsUp() {
        val coming = coming()
        coming.waitFor(Need.SLOW_SUBTITLE)
        coming.whenReady { log += "sent" }
        assertEquals(emptyList<String>(), take())
        coming.got(Need.SLOW_SUBTITLE)
        coming.got(Need.SLOW_SUBTITLE)
        assertEquals(listOf("sent"), take())
        assertNull("no screen has to stay for it", coming.askedOn)
    }
}
