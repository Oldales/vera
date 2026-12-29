package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastLoad
import com.notdxbi.dxbi.tv.playback.CastLoad.About
import com.notdxbi.dxbi.tv.playback.CastLoad.Event
import com.notdxbi.dxbi.tv.playback.CastLoad.Own
import com.notdxbi.dxbi.tv.playback.CastLoad.Status
import com.notdxbi.dxbi.tv.playback.CastLoad.Step
import com.notdxbi.dxbi.tv.playback.CastLoad.Tag
import com.notdxbi.dxbi.tv.playback.CastLoad.Working
import com.notdxbi.dxbi.tv.playback.CastLoadNumbers
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same rules as `CastLoadSpec.lean` */
class CastLoadTest {

    private fun steps(subtitles: Boolean, vararg events: Event) = CastLoad(subtitles).let { load -> events.map(load::on) }
    private fun CastLoad.after(vararg events: Event) = apply { events.forEach(::on) }
    private fun playing(subtitles: Boolean = false, converted: Boolean = false) =
        CastLoad(subtitles, converted).after(Event.ACCEPTED, Event.PLAYING)

    /** Every load there can be before anything is heard of it, a reload with everything it can go back to included */
    private fun loads(): List<CastLoad> {
        val both = listOf(false, true)
        val backs = listOf(null) + both.flatMap { s -> both.flatMap { c -> Own.entries.map { Working(s, c, it) } } }
        return both.flatMap { s -> both.flatMap { c -> Own.entries.flatMap { w ->
            backs.flatMap { b -> both.map { CastLoad(s, c, w, played = b != null, back = b, lost = it) } }
        } } }
    }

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

    /** thePhoneBeforeGivingUp, neverBackToALinkThatDied, otherwiseIsNoNewTry */
    @Test
    fun aLinkThatDiesBeforeItsFirstPictureIsTriedThroughThePhoneOnce() {
        fun untried(vararg events: Event) = CastLoad(subtitles = true, own = Own.UNTRIED).after(*events)
        for (failed in listOf(untried(), untried(Event.ACCEPTED))) {
            assertEquals(Step.THROUGH_PHONE, failed.on(if (failed.begun) Event.ERROR else Event.REFUSED))
            val phone = failed.again(Step.THROUGH_PHONE)!!
            assertEquals(listOf(true, true, Own.FAILED), listOf(phone.converted, phone.subtitles, phone.own))
            assertEquals("not back to the link that died", Step.WITHOUT_SUBTITLES, phone.on(Event.REFUSED))
            val last = phone.again(Step.WITHOUT_SUBTITLES)!!
            assertEquals(listOf(false, false, Own.KNOWN), listOf(last.converted, last.subtitles, last.own))
            assertEquals(Step.FAILED, last.on(Event.REFUSED))
        }
        val cant = untried(Event.ACCEPTED, Event.ERROR)
        assertEquals("the phone can't: as before", Step.WITHOUT_SUBTITLES, cant.otherwise())
        assertEquals(Own.KNOWN, cant.again(Step.WITHOUT_SUBTITLES)!!.own)
        // (half-way through the phone, the link that died before isn't a way out either)
        assertEquals(Step.FAILED, CastLoad(true, converted = true, own = Own.FAILED).after(Event.ACCEPTED, Event.PLAYING).on(Event.ERROR))
    }

    /** barredLinkIsNeverSent */
    @Test
    fun aLinkTheTvMayNotGetIsNeverAWayOut() {
        val phone = CastLoad(subtitles = true, converted = true)
        assertEquals(Step.FAILED, phone.withoutLink(phone.on(Event.REFUSED), relay = true))
        val worked = CastLoad(subtitles = true, converted = true).after(Event.ACCEPTED, Event.PLAYING)
        fun refused() = worked.reload(Working(subtitles = true, converted = true))!!.let { it to it.on(Event.REFUSED) }
        refused().let { (load, step) -> assertEquals(Step.GO_BACK, load.withoutLink(step, relay = true)) }
        refused().let { (load, step) -> assertEquals("its relay is gone", Step.FAILED, load.withoutLink(step, relay = false)) }
        for (step in listOf(Step.DIRECT, Step.WITHOUT_SUBTITLES)) assertEquals("the link itself", Step.FAILED, phone.withoutLink(step, relay = true))
        assertEquals("nothing went through the phone before", Step.FAILED, phone.withoutLink(Step.GO_BACK, relay = true))
        for (step in listOf(Step.NONE, Step.SAME_AGAIN, Step.ENDED, Step.STOPPED, Step.FAILED)) assertEquals(step, phone.withoutLink(step, relay = true))
    }

    /** throughPhoneOnlyWhenItNeverPlayed, noAnswerIsARefusal */
    @Test
    fun thePhoneIsNoAnswerToAnythingElse() {
        val untried = { CastLoad(subtitles = false, own = Own.UNTRIED) }
        assertEquals(Step.FAILED, untried().after(Event.ACCEPTED, Event.PLAYING).on(Event.ERROR))
        assertEquals("25 s of silence say nothing about its sound", Step.FAILED, untried().on(Event.UNANSWERED))
        assertEquals(Step.STOPPED, untried().after(Event.ACCEPTED).on(Event.CANCELED))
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

    /** endsOnce */
    @Test
    fun aLoadEndsOnlyOnce() {
        for (n in loads().indices) for (first in Event.entries) {
            val load = loads()[n].after(Event.ACCEPTED)
            if (load.on(first) == Step.NONE) continue
            for (next in Event.entries) assertEquals(Step.NONE, load.on(next))
        }
    }

    /** triesRunOut and boundedForEachAction: whatever the device says, a play is sent three times at most, a change four,
     *  and once more each when the connection took one with it */
    @Test
    fun aCastIsSentOnlySoOften() {
        // (many ways lead to the same few loads: each is worked out once, or this takes minutes)
        val known = HashMap<List<Any?>, Int>()
        fun CastLoad.all() = listOf(subtitles, converted, own, played, back, answered, begun, over)
        fun most(load: () -> CastLoad): Int {
            // (whether one was lost already only shows in what a lost connection does)
            val same = load().all() + load().on(Event.LOST)
            return known[same] ?: Event.entries.flatMap { a -> Event.entries.map { b -> listOf(a, b) } }.maxOf { events ->
                val l = load()
                val step = events.map(l::on).firstOrNull { it != Step.NONE } ?: return@maxOf 0
                if (l.again(step) == null) 0 else 1 + most { load().after(*events.toTypedArray()).again(step)!! }
            }.also { known[same] = it }
        }
        assertEquals(3, most { CastLoad(subtitles = true, converted = true) })
        assertEquals(3, most { CastLoad(subtitles = true, own = Own.UNTRIED) })
        assertEquals(4, most { playing(subtitles = true, converted = true).reload(Working(subtitles = true, converted = true))!! })
    }

    // --- reloads ---

    /** reloadNeedsAWorkingLoad */
    @Test
    fun aChangeOfSubtitlesWaitsForTheFirstPicture() {
        val next = Working(subtitles = true, converted = false)
        assertNull(CastLoad(false).reload(next))
        assertNull(CastLoad(false).after(Event.ACCEPTED, Event.ACTIVE).reload(next))
        assertNotNull(playing().reload(next))
        assertNull(playing().after(Event.FINISHED).reload(next))
    }

    /** reloadFailsBack, goesBackOnce, goneBackKeepsItsSubtitles */
    @Test
    fun aReloadThatFailsGoesBackToTheLoadThatWorkedOnce() {
        for (converted in listOf(false, true)) for (events in listOf(
            listOf(Event.REFUSED), listOf(Event.UNANSWERED), listOf(Event.ACCEPTED, Event.ERROR),
            listOf(Event.ACCEPTED, Event.ACTIVE, Event.UNASKED),
        )) {
            if (Event.UNASKED in events && !converted) continue
            val reload = playing(subtitles = true, converted = converted).reload(Working(subtitles = true, converted = converted))!!
            assertTrue("the video played", reload.played)
            assertEquals(Step.GO_BACK, events.map(reload::on).last())
            val back = reload.again(Step.GO_BACK)!!
            assertEquals(listOf(true, converted, true), listOf(back.subtitles, back.converted, back.played))
            assertNull("it isn't a reload", back.back)
            assertEquals(if (converted) Step.DIRECT else Step.FAILED, back.on(Event.REFUSED))
        }
    }

    /** reloadNeverEndsTheCast */
    @Test
    fun aReloadNeverEndsTheCastByItself() {
        for (n in loads().indices) for (event in Event.entries) for (accepted in listOf(false, true)) {
            val load = loads()[n]
            if (load.back == null) continue
            if (accepted) load.on(Event.ACCEPTED)
            val step = load.on(event)
            assertFalse(step in listOf(Step.FAILED, Step.DIRECT, Step.THROUGH_PHONE, Step.WITHOUT_SUBTITLES))
            if (step == Step.ENDED || step == Step.STOPPED) {
                assertTrue("$event", event in listOf(Event.FINISHED, Event.CANCELED, Event.INTERRUPTED, Event.CALLED_OFF, Event.TAKEN_OVER))
            }
        }
    }

    /** playingMakesItTheWorkingLoad, quickChangesGoBackToWhatWorked */
    @Test
    fun theNextChangeGoesBackToWhatWasSeenPlayingLast() {
        val first = playing(subtitles = false)
        val second = first.reload(Working(subtitles = true, converted = false))!!
        // (accepted, and even PLAYING by the device's own word: not seen playing)
        second.after(Event.ACCEPTED, Event.ACTIVE)
        assertEquals(Working(subtitles = false, converted = false), second.reload(Working(subtitles = true, converted = false))!!.back)
        second.on(Event.PLAYING)
        assertNull(second.back)
        assertEquals(Working(subtitles = true, converted = false), second.reload(Working(subtitles = true, converted = false))!!.back)
    }

    /** unaskedGoesDirect, and for a reload it goes back */
    @Test
    fun aDeviceThatNeverAsksThePhoneIsHeardUntilItPlays() {
        val reload = CastLoad(true, converted = true, played = true, back = Working(false, true))
        assertEquals(Step.GO_BACK, reload.on(Event.UNASKED))
        val seen = CastLoad(true, converted = true, played = true, back = Working(false, true)).after(Event.ACCEPTED, Event.PLAYING)
        assertEquals(Step.NONE, seen.on(Event.UNASKED))
    }

    /** noAnswerIsARefusal */
    @Test
    fun noAnswerAtAllIsARefusal() {
        assertEquals(listOf(Step.WITHOUT_SUBTITLES), steps(true, Event.UNANSWERED))
        assertEquals("a slow video isn't a failed one", listOf(Step.NONE, Step.NONE), steps(true, Event.ACTIVE, Event.UNANSWERED))
        assertEquals(listOf(Step.NONE, Step.NONE), steps(true, Event.ACCEPTED, Event.UNANSWERED))
    }

    /** failureCountsOnce */
    @Test
    fun aFailureToldTwiceCountsOnce() {
        for (n in loads().indices) {
            val refusedFirst = loads()[n]
            assertTrue(refusedFirst.on(Event.REFUSED) != Step.NONE)
            assertEquals(Step.NONE, refusedFirst.on(Event.ERROR))
            val errorFirst = loads()[n].after(Event.ACTIVE)
            assertTrue(errorFirst.on(Event.ERROR) != Step.NONE)
            assertEquals(Step.NONE, errorFirst.on(Event.REFUSED))
        }
    }

    // --- which load a status is about ---

    private val now = Tag("a", 2)
    private val idles = listOf(null, Event.ERROR, Event.FINISHED, Event.CANCELED, Event.INTERRUPTED).map { Status.Idle(it) }
    private val statuses = idles + listOf(Status.Active(false), Status.Active(true))

    /** olderLoadIgnored, lateErrorSparesTheNextLoad */
    @Test
    fun aStatusAboutAnotherLoadChangesNothing() {
        for (tag in listOf(Tag("a", 1), Tag("a", 3), Tag("b", 2))) for (status in statuses) {
            val load = CastLoad(true).after(Event.ACCEPTED)
            assertEquals(Step.NONE, load.hear(now, About.Vera(tag), status))
            assertFalse(load.played)
        }
    }

    /** thisLoadIsHeard */
    @Test
    fun aStatusAboutThisLoadCounts() {
        val load = CastLoad(true).after(Event.ACCEPTED)
        assertEquals(Step.NONE, load.hear(now, About.Vera(now), Status.Active(playing = false)))
        assertFalse(load.played)
        load.hear(now, About.Vera(now), Status.Active(playing = true))
        assertTrue(load.played)
        assertEquals("no reason is no end", Step.NONE, load.hear(now, About.Vera(now), Status.Idle(null)))
        assertEquals(Step.ENDED, load.hear(now, About.Vera(now), Status.Idle(Event.FINISHED)))
    }

    /** nothingIgnoredWhilePending, nothingLeftEndsIt */
    @Test
    fun anEmptyDeviceEndsTheCastOnlyOnceTheLoadHasBegun() {
        for (status in statuses) assertEquals(Step.NONE, CastLoad(true).hear(now, About.Nothing, status))
        val begun = { CastLoad(true).after(Event.ACCEPTED) }
        assertEquals("never the video's end: that marks it as watched", Step.STOPPED, begun().hear(now, About.Nothing, Status.Idle(null)))
        assertEquals(Step.ENDED, begun().hear(now, About.Nothing, Status.Idle(Event.FINISHED)))
        assertEquals(Step.NONE, begun().hear(now, About.Nothing, Status.Active(false)))
    }

    /** otherAppEndsTheCast, playedBeforeUsIgnored, otherAppNeverAnError */
    @Test
    fun anotherAppsVideoEndsTheCastWhereItWas() {
        assertEquals("it played before us", Step.NONE, CastLoad(true).hear(now, About.OtherApp, Status.Active(true)))
        assertEquals(Step.STOPPED, CastLoad(true).after(Event.ACCEPTED).hear(now, About.OtherApp, Status.Active(true)))
        assertEquals(Step.STOPPED, playing().reload(Working(true, false))!!.hear(now, About.OtherApp, Status.Active(false)))
        for (idle in idles) assertEquals(Step.NONE, playing().hear(now, About.OtherApp, idle))
    }

    /** settledAfterReconnect */
    @Test
    fun anAnswerLostWithTheConnectionIsSettledByWhatTheDeviceNames() {
        assertEquals(Event.ACCEPTED, CastLoad(true).afterReconnect(named = true))
        assertEquals(Event.LOST, CastLoad(true).afterReconnect(named = false))
        assertNull(CastLoad(true).after(Event.ACCEPTED).afterReconnect(named = false))
    }

    /** lostIsSentAgainOnce */
    @Test
    fun aLostLoadIsSentAgainAsItWasOnce() {
        val worked = Working(subtitles = false, converted = true)
        val load = CastLoad(true, converted = true, own = Own.FAILED, played = true, back = worked)
        assertEquals(Step.SAME_AGAIN, load.on(Event.LOST))
        val again = load.again(Step.SAME_AGAIN)!!
        assertEquals(
            listOf(true, true, Own.FAILED, true, worked, false, false),
            listOf(again.subtitles, again.converted, again.own, again.played, again.back, again.answered, again.over),
        )
        assertEquals("lost again", Step.GO_BACK, again.on(Event.LOST))
        assertEquals("nothing says it's the sound", Step.WITHOUT_SUBTITLES, CastLoad(true, own = Own.UNTRIED).again(Step.SAME_AGAIN)!!.on(Event.LOST))
        assertEquals("an answered one isn't lost", Step.NONE, CastLoad(true).after(Event.ACCEPTED).on(Event.LOST))
    }

    // --- labels and numbers ---

    @Test
    fun theLabelComesBackAsItWent() {
        assertEquals(now, Tag.of(JSONObject(now.json().toString())))
        assertNull(Tag.of(null))
        assertNull(Tag.of(JSONObject("""{"playbackId": "a", "loadNo": 2}""")))
        assertNull(Tag.of(JSONObject("""{"vera": true, "playbackId": "a"}""")))
    }

    /** What outlives the app: the kept number. A new [CastLoadNumbers] is the app opened again. */
    private class Phone { var kept: Tag? = null; val log = ArrayList<String>(); fun open() = CastLoadNumbers({ kept }, { kept = it; log += "kept ${it.load}" }) }

    /** numbersOnlyGoUp, statusFromBeforeIgnored, aboveTheTvsOwn */
    @Test
    fun loadNumbersOnlyGoUp() {
        val phone = Phone()
        var numbers = phone.open()
        assertEquals(1, numbers.next("a", player = 0, tv = 0).load)
        assertEquals(2, numbers.next("a", player = 0, tv = 1).load)
        numbers = phone.open()
        assertEquals("after a restart", 3, numbers.next("a", player = 0, tv = 1).load)
        phone.kept = null
        numbers = phone.open()
        assertEquals("back from the phone's player", 4, numbers.next("a", player = 3, tv = 0).load)
        phone.kept = null
        assertEquals("only the TV knows", 8, phone.open().next("a", player = 0, tv = 7).load)
        assertEquals("another playback has its own", Tag("b", 1), numbers.next("b", player = 0, tv = 0))
    }

    /** Kept before it's handed out to be sent: the app can close right after */
    @Test
    fun theNumberIsKeptBeforeItIsUsed() {
        val phone = Phone()
        phone.open().next("a", 0, 0)
        assertEquals(listOf("kept 1"), phone.log)
        assertEquals(Tag("a", 1), phone.kept)
    }

    /** retryKnowsTheSwitch */
    @Test
    fun aRetryGoesByTheSubtitleThatIsOnByThen() {
        for (on in listOf(true, false)) {
            val load = CastLoad(subtitles = !on, converted = true).after(Event.ACCEPTED).apply { switched(on) }
            assertEquals(Step.DIRECT, load.on(Event.ERROR))
            assertEquals(if (on) Step.WITHOUT_SUBTITLES else Step.FAILED, load.again(Step.DIRECT)!!.on(Event.REFUSED))
            val worked = playing(subtitles = !on, converted = true).apply { switched(on) }
            assertEquals(Working(on, true), worked.reload(Working(true, true))!!.back)
        }
    }
}
