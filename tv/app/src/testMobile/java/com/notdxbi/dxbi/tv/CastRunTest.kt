package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastAudio
import com.notdxbi.dxbi.tv.playback.CastAutoSync
import com.notdxbi.dxbi.tv.playback.CastChoice
import com.notdxbi.dxbi.tv.playback.CastCopies
import com.notdxbi.dxbi.tv.playback.CastFit
import com.notdxbi.dxbi.tv.playback.CastKept
import com.notdxbi.dxbi.tv.playback.CastLoad
import com.notdxbi.dxbi.tv.playback.CastLoad.Event
import com.notdxbi.dxbi.tv.playback.CastLoad.Tag
import com.notdxbi.dxbi.tv.playback.CastLoadNumbers
import com.notdxbi.dxbi.tv.playback.CastMade
import com.notdxbi.dxbi.tv.playback.CastNext
import com.notdxbi.dxbi.tv.playback.CastRun
import com.notdxbi.dxbi.tv.playback.CastRun.Fits
import com.notdxbi.dxbi.tv.playback.CastSessionState
import com.notdxbi.dxbi.tv.playback.CastSubtitle
import com.notdxbi.dxbi.tv.playback.CastSubtitleEntry
import com.notdxbi.dxbi.tv.playback.CastSubtitleSource
import com.notdxbi.dxbi.tv.playback.CastSubtitleLook
import com.notdxbi.dxbi.tv.playback.CastSubtitleStyle
import com.notdxbi.dxbi.tv.playback.CastThrough
import com.notdxbi.dxbi.tv.playback.CastTiming
import com.notdxbi.dxbi.tv.playback.CastTitle
import com.notdxbi.dxbi.tv.playback.CastTrack
import com.notdxbi.dxbi.tv.playback.CastTv
import com.notdxbi.dxbi.tv.playback.CastTv.Answer
import com.notdxbi.dxbi.tv.playback.CastTv.Says
import com.notdxbi.dxbi.tv.playback.CastUiState.Playback
import com.notdxbi.dxbi.tv.playback.SyncSays
import com.notdxbi.dxbi.tv.playback.SyncTiming
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A whole playback on a pretend TV: `CastSessionSpec.lean`, and `CastLoadSpec.lean` as CastRun.kt uses it */
class CastRunTest {
    private companion object {
        const val EN = "https://subs.example/en.srt"
        const val FR = "https://subs.example/fr.srt"
        /** One no TV can show */
        const val BROKEN = "content://file.srt"
        const val LINK = "https://cdn.example/film.mkv"
    }

    /** The clock and everything that waits on it */
    private inner class Around : CastRun.Host {
        override var nowMs = 1_000_000L
        private val waiting = ArrayList<Triple<Long, Int, () -> Unit>>()
        private var number = 0
        val log = ArrayList<String>()
        val ends = ArrayList<CastRun.End>()
        val shown = ArrayList<CastSessionState>()
        var gone = 0
        var creditsAt = 0.0

        override fun later(ms: Long, what: () -> Unit): () -> Unit {
            val entry = Triple(nowMs + ms, number++, what)
            waiting += entry
            return { waiting.remove(entry) }
        }

        fun pass(ms: Long, each: () -> Unit = {}) {
            val until = nowMs + ms
            while (true) {
                val next = waiting.filter { it.first <= until }.minWithOrNull(compareBy({ it.first }, { it.second })) ?: break
                waiting.remove(next)
                nowMs = maxOf(nowMs, next.first)
                each()
                next.third()
            }
            nowMs = until
            each()
        }

        val left get() = waiting.size
        override fun show(state: CastSessionState) { shown += state }
        override fun progress(placeMs: Long, durationMs: Long, paused: Boolean, seek: Boolean, creditsAtSec: Double) {
            creditsAt = creditsAtSec
            log += "place $placeMs" + (if (paused) " paused" else "") + if (seek) " seek" else ""
        }
        val words = ArrayList<String>()
        override fun say(message: String) { log += "said"; words += message }
        override fun failed(code: Int, error: String?, placeMs: Long, durationMs: Long) { log += "failed $code" }
        val looks = ArrayList<(CastThrough?) -> Unit>()
        /** The sound asked for with each of [looks] */
        val sounds = ArrayList<String?>()
        override fun tryThroughPhone(sound: String?, found: (CastThrough?) -> Unit) { looks += found; sounds += sound }
        val keeps = ArrayList<CastKept>()
        override fun keep(kept: CastKept) { keeps += kept }
        override fun openControls() { log += "controls" }
        override fun closeControls() { log += "controls closed" }
        override fun over(end: CastRun.End) { ends += end; log += "over" }
        override fun gone() { gone++ }
        fun take() = log.toList().also { log.clear() }
    }

    /** Answers when the test says so, and says of itself what the test sets */
    private inner class Tv : CastTv {
        override var connected = true
        override var told: CastTv.Told? = null
        override var placeMs = 0L
        override val durationMs = 7_200_000L
        var ear: CastTv.Ear? = null
        val loads = ArrayList<CastTv.Load>()
        val answers = ArrayList<(Answer) -> Unit>()
        val asked = ArrayList<String>()
        val waiting = ArrayList<(Boolean) -> Unit>()
        var asks = 0
        /** requestStatus gets through */
        var answersAsks = true

        override fun listen(ear: CastTv.Ear?) { this.ear = ear }
        override fun load(load: CastTv.Load, answer: (Answer) -> Unit) { loads += load; answers += answer }
        private fun ask(what: String, done: (Boolean) -> Unit) { asked += what; waiting += done }
        override fun setPlaying(on: Boolean, done: (Boolean) -> Unit) = ask(if (on) "play" else "pause", done)
        override fun seek(placeMs: Long, done: (Boolean) -> Unit) = ask("seek $placeMs", done)
        override fun setSpeed(speed: Double, done: (Boolean) -> Unit) = ask("speed $speed", done)
        override fun show(tracks: List<CastTrack>, done: (Boolean) -> Unit) = ask("show ${tracks.map { it.id }}", done)
        override fun setStyle(style: CastSubtitleStyle, done: (Boolean) -> Unit) = ask("style ${style.fontScale}", done)
        override fun ask(done: (Boolean) -> Unit) { asks++; if (answersAsks) done(true) else around.later(500) { done(false) } }
        override fun stop() { asked += "stop" }

        fun says(says: Says, placeMs: Long = this.placeMs, tag: Tag? = loads.last().tag, why: Event? = null, url: String? = loads.last().url) {
            this.placeMs = placeMs
            told = CastTv.Told(tag, url, says, why, placeMs, 1.0, speedSupported = true)
            ear?.status()
        }
        fun done(ok: Boolean = true) { val all = waiting.toList(); waiting.clear(); all.forEach { it(ok) } }
        fun done(what: String): List<String> = asked.toList().also { asked.clear() }.filter { it.startsWith(what) }

        /** Its yes comes in a status, which already names the load */
        fun accepts() {
            if (told?.tag != loads.last().tag) told = CastTv.Told(loads.last().tag, loads.last().url, Says.LOADING, null, loads.last().placeMs, 1.0, true)
            answers.last()(Answer.YES)
        }

        /** Takes the newest load, and plays it from where it was sent: the first picture, then two seconds more */
        fun plays() {
            says(Says.LOADING, loads.last().placeMs)
            accepts()
            says(Says.PLAYING)
            playsOn(2_000)
        }

        /** Time passes, and the video with it */
        fun playsOn(ms: Long) {
            val from = placeMs - around.nowMs
            around.pass(ms) { placeMs = from + around.nowMs; told = told!!.copy(placeMs = placeMs) }
            ear?.status()
        }
    }

    private class Relay(override val url: String = "http://phone/cast.m3u8", override val sound: String? = null) : CastThrough {
        override var asked = 0
        override val failed: String? = null
        var stops = 0
        override fun stop() { stops++ }
    }

    /** As a server on the phone would do it: each subtitle its own id, and a new address for each offset. With [copies] it lists those too. */
    private inner class Source : CastSubtitleSource {
        var stops = 0
        override var directLink = true
        override var fromPhone = false
        override fun tracks(made: CastMade): List<CastTrack> {
            val active = made.file
            val files = if (active == null && directLink) emptyList() else if (few) listOfNotNull(active) else listOf(EN, FR) + added
            return files.filter { active != BROKEN }.flatMap { from ->
                val file = when (from) { EN -> 1L; FR -> 2L; else -> 3L }
                fun track(id: Long, timing: CastTiming, on: Boolean) =
                    CastTrack(id, "$from?offset=${timing.laterMs}&line=${made.linePercent}", from, null, on, file, from, timing)
                if (from != active) listOf(track(if (copies) CastCopies.id(file) else file, CastTiming(laterMs = made.othersLaterMs), false))
                else if (!copies) listOf(track(file, made.timing, true))
                else CastCopies.STEPS.mapIndexed { i, step -> track(CastCopies.id(file, i), made.timing.later(step), i == 0) }
            }
        }
        var copies = false
        /** Lists only the chosen one */
        var few = false
        val forgotten = ArrayList<String>()
        val added = ArrayList<String>()
        override fun add(more: List<CastSubtitleEntry>) { more.mapTo(added) { it.url } }
        override fun forget(failed: String) { forgotten += failed }
        override fun stop() { stops++ }
    }

    private val around = Around()
    private val tv = Tv()
    private val source = Source()
    private val relay = Relay()
    private var kept: Tag? = null
    private var last: CastRun? = null

    private fun run(subtitle: String? = null, through: CastThrough? = null, playerNumber: Int = 0, own: CastLoad.Own = CastLoad.Own.KNOWN, only: Boolean = false): CastRun = CastRun(
        "a", LINK, "video/x-matroska",
        CastSessionState(CastTitle("A film", "", null), placeMs = 600_000, choice = CastChoice(subtitle)),
        source, { CastSubtitleStyle.from(null, it) }, CastLoadNumbers({ kept }, { kept = it }), playerNumber, tv, around, only,
    ).also { last = it; it.start(through, own) }

    private val Playback.isSteady get() = this == Playback.PLAYING
    private fun playbacks() = around.shown.map { it.ui("TV").playback }

    // --- starting ---

    @Test
    fun aCastStartsPlaysAndEnds() {
        run(EN)
        val load = tv.loads.single()
        assertEquals(Tag("a", 1), load.tag)
        assertEquals(kept, load.tag)
        assertEquals(listOf(600_000L, true, 1.0), listOf(load.placeMs, load.playing, load.speed))
        assertEquals(listOf(1L), load.tracks.filter { it.active }.map { it.id })
        tv.plays()
        assertEquals(1, around.take().count { it == "controls" })
        tv.ear!!.tick()
        assertEquals(listOf("place 602000"), around.take())
        tv.says(Says.IDLE, 0, why = Event.FINISHED)
        assertEquals(CastRun.End(7_200_000, 7_200_000, ended = true, error = null, played = true, logCode = null), around.ends.single())
        assertEquals("nothing is left waiting", 0, around.left)
        assertNull(tv.ear)
        assertEquals(1, source.stops)
    }

    /** With no subtitle on, none is listed: a listed one makes the TV ask for CORS headers */
    @Test
    fun nothingIsListedWhileSubtitlesAreOff() {
        run(null)
        assertEquals(emptyList<CastTrack>(), tv.loads.single().tracks)
    }

    /** What load 12 on the owner's TV did: PLAYING, and an error before any picture */
    @Test
    fun anErrorRightAfterPlayingIsAVideoThatNeverPlayed() {
        run(EN)
        tv.accepts()
        tv.says(Says.PLAYING, 600_000)
        around.pass(3_000)
        assertTrue("the TV is asked where it is", tv.asks >= 3)
        tv.says(Says.IDLE, 0, why = Event.ERROR)
        assertEquals("without subtitles", 2, tv.loads.size)
        assertEquals(emptyList<CastTrack>(), tv.loads.last().tracks)
        assertEquals(600_000, tv.loads.last().placeMs)
        tv.accepts()
        tv.says(Says.PLAYING, 600_000)
        tv.says(Says.IDLE, 0, why = Event.ERROR)
        assertEquals(CastRun.COULDNT_PLAY, around.ends.single().logCode)
        assertFalse(around.ends.single().played)
    }

    /** Test run 2.1 on the owner's TV: AAC of six channels ends the video 39 ms after PLAYING. thePhoneBeforeGivingUp */
    @Test
    fun aVideoThatDiesBeforeItsFirstPictureIsTriedThroughThePhone() {
        val run = run(EN, own = CastLoad.Own.UNTRIED)
        tv.accepts()
        tv.says(Says.PLAYING, 600_000)
        tv.says(Says.IDLE, 0, why = Event.ERROR)
        assertEquals("nothing is sent while the phone looks into the file", 1, tv.loads.size)
        assertEquals(listOf(Playback.STARTING, true), run.state.ui("TV").let { listOf(it.playback, it.throughPhone) })
        // (what's asked meanwhile waits for the TV to have something to do it with)
        run.setSpeed(1.5); run.seek(700_000); run.setPlaying(false); run.chooseSubtitle(FR)
        assertEquals(emptyList<String>(), tv.asked)
        around.looks.single()(relay)
        val load = tv.loads.last()
        assertEquals(listOf(relay.url, true, 700_000L, false, 1.5), listOf(load.url, load.throughPhone, load.placeMs, load.playing, load.speed))
        assertEquals(listOf(2L), load.tracks.filter { it.active }.map { it.id })
        // The phone's fails too: not the link that died, but for the last time without the subtitle
        tv.answers.last()(Answer.NO)
        assertEquals(listOf(LINK, emptyList<CastTrack>()), listOf(tv.loads.last().url, tv.loads.last().tracks))
        tv.answers.last()(Answer.NO)
        assertEquals(3, tv.loads.size)
        assertEquals(1, around.ends.size)
        assertEquals(1, around.looks.size)
    }

    /** barredLinkIsNeverSent: Dolby Vision this phone showed without, which the TV may not show at all */
    @Test
    fun aVideoOnlyThePhoneMaySendNeverGoesFromItsLink() {
        for (played in listOf(false, true)) {
            run(EN, relay, only = true)
            if (played) tv.plays() else tv.accepts()
            tv.says(Says.IDLE, 0, why = Event.ERROR)
            assertEquals(CastRun.COULDNT_PLAY, around.ends.last().logCode)
            assertEquals("the phone's own words for it", emptyList<String>(), around.words)
        }
        run(EN, relay, only = true)
        around.pass(CastRun.UNASKED_MS)
        assertEquals("the TV can't reach the phone", 3, around.ends.size)

        // other subtitles that the TV refuses: back to what worked, which the phone sends too
        source.few = true
        val run = run(EN, relay, only = true)
        tv.plays()
        run.chooseSubtitle(FR)
        around.pass(CastRun.CHANGE_MS)
        tv.answers.last()(Answer.NO)
        tv.plays()
        assertEquals(6, tv.loads.size)
        assertEquals(setOf(relay.url), tv.loads.map { it.url }.toSet())
        assertEquals(3, around.ends.size)
    }

    @Test
    fun aVideoThePhoneCantSendEitherGoesOnAsBefore() {
        run(EN, own = CastLoad.Own.UNTRIED)
        tv.answers.last()(Answer.NO)
        around.looks.single()(null)
        assertEquals(listOf(LINK, emptyList<CastTrack>()), listOf(tv.loads.last().url, tv.loads.last().tracks))
        tv.answers.last()(Answer.NO)
        assertEquals("asked once", 1, around.looks.size)
        assertEquals(CastRun.REFUSED, around.ends.single().logCode)
    }

    /** The look into the file comes back after the viewer stopped, and after the connection dropped */
    @Test
    fun whatThePhoneFindsTooLateIsLetGo() {
        val run = run(own = CastLoad.Own.UNTRIED)
        tv.answers.last()(Answer.NO)
        run.stop()
        around.looks.single()(relay)
        assertEquals(1, relay.stops)
        assertEquals(1, tv.loads.size)

        val other = Relay()
        val again = run(own = CastLoad.Own.UNTRIED)
        tv.answers.last()(Answer.NO)
        again.suspended()
        around.looks.last()(other)
        assertEquals("not while it's gone", 2, tv.loads.size)
        again.resumed(tv)
        assertEquals(other.url, tv.loads.last().url)
        assertEquals(0, other.stops)
    }

    /** heldRelayStopsWithTheCast: it runs from the moment it's found, with the phone kept awake for it */
    @Test
    fun whatThePhoneFoundWhileReconnectingStopsWithTheCast() {
        val ends = mapOf<String, (CastRun) -> Unit>(
            "not back in time" to { around.pass(CastRun.RECONNECT_MS) },
            "the session ends" to { it.sessionEnded() },
            "Stop" to { it.stop() },
            "another playback" to { it.makeRoom() },
        )
        for ((why, end) in ends) {
            val found = Relay()
            val run = run(own = CastLoad.Own.UNTRIED)
            tv.answers.last()(Answer.NO)
            run.suspended()
            around.looks.last()(found)
            assertEquals(why, 0, found.stops)
            val loads = tv.loads.size
            end(run)
            assertEquals(why, 1, found.stops)
            run.resumed(tv)
            assertEquals(why, listOf(loads, 1), listOf(tv.loads.size, found.stops))
        }
    }

    /** closedOnlyWithNothingInItsPlace, for a download on the phone: the page hears the place, then that it's over, and the TV stops */
    @Test
    fun savedAndStoppedItLeavesItsPlaceOnce() {
        val run = run()
        tv.plays()
        tv.playsOn(60_000)
        around.take()
        tv.asked.clear()
        run.save()
        run.stop()
        assertEquals(listOf("place 662000 paused", "controls closed", "over"), around.take())
        assertEquals(listOf(662_000L, false), around.ends.single().let { listOf(it.placeMs, it.ended) })
        assertEquals(listOf("stop"), tv.asked)
    }

    /** The SDK's own place runs on once the TV says PLAYING, picture or not */
    @Test
    fun thePlaceSavedIsTheTvsOwnUntilItPlays() {
        run()
        tv.accepts()
        tv.says(Says.PLAYING, 600_000)
        tv.placeMs = 605_000
        around.take()
        tv.ear!!.tick()
        assertEquals("nobody watched anything yet either", listOf("place 600000 paused"), around.take())
    }

    @Test
    fun aRefusalGoesDirectThenWithoutSubtitlesThenFails() {
        run(EN, relay)
        assertEquals(relay.url, tv.loads.last().url)
        tv.answers.last()(Answer.NO)
        assertEquals(listOf(LINK, true), listOf(tv.loads.last().url, tv.loads.last().tracks.isNotEmpty()))
        assertEquals("until it plays the TV can still be reading it", 0, relay.stops)
        tv.answers.last()(Answer.NO)
        assertTrue(tv.loads.last().tracks.isEmpty())
        tv.answers.last()(Answer.NO)
        assertEquals(CastRun.REFUSED, around.ends.single().logCode)
        assertEquals(listOf(1, 2, 3), tv.loads.map { it.tag.load })
        assertEquals(1, relay.stops)
        assertEquals("Google's screen never opened", 0, around.log.count { it == "controls" })
    }

    @Test
    fun aTvThatNeverAsksThePhoneGetsTheLink() {
        run(null, relay)
        tv.accepts()
        around.pass(CastRun.UNASKED_MS)
        assertEquals(listOf(relay.url, LINK), tv.loads.map { it.url })
    }

    @Test
    fun aTvThatAskedThePhoneIsWaitedFor() {
        run(null, relay)
        tv.accepts()
        relay.asked = 1
        around.pass(60_000)
        assertEquals(1, tv.loads.size)
    }

    @Test
    fun noAnswerForTwentyFiveSecondsIsARefusal() {
        run(EN)
        around.pass(CastRun.UNANSWERED_MS - 1)
        assertEquals(1, tv.loads.size)
        around.pass(1)
        assertEquals(2, tv.loads.size)
        // (one the TV names may take as long as it needs)
        tv.says(Says.BUFFERING, 600_000)
        around.pass(60_000)
        assertEquals(2, tv.loads.size)
    }

    @Test
    fun loadNumbersGoOnFromWhereverTheyAre() {
        kept = Tag("a", 3)
        run(playerNumber = 5)
        assertEquals(6, tv.loads.last().tag.load)
        tv.told = CastTv.Told(Tag("a", 9), LINK, Says.PLAYING, null, 0, 1.0, true)
        tv.answers.last()(Answer.NO)
        assertEquals(1, around.ends.size)
        run(playerNumber = 5)
        assertEquals(10, tv.loads.last().tag.load)
    }

    // --- statuses about something else ---

    @Test
    fun whatTheTvSaysAboutTheVideoBeforeChangesNothing() {
        run()
        tv.says(Says.PLAYING, 5_000, tag = Tag("before", 4), url = "https://cdn.example/other.mkv")
        tv.says(Says.IDLE, 0, tag = Tag("before", 4), why = Event.INTERRUPTED)
        tv.says(Says.IDLE, 0, tag = null, url = null)
        tv.says(Says.PLAYING, 5_000, tag = null, url = "https://other.app/video")
        tv.told = null
        tv.ear!!.status()
        assertEquals(0, around.ends.size)
        tv.plays()
        tv.says(Says.IDLE, 0, tag = Tag("a", 0), why = Event.FINISHED)
        assertEquals(0, around.ends.size)
    }

    @Test
    fun anotherAppEndsTheCastWhereItGotTo() {
        run()
        tv.plays()
        tv.says(Says.BUFFERING, 3_000, tag = null, url = "https://other.app/video")
        val end = around.ends.single()
        assertEquals(listOf(602_000L, false, null), listOf(end.placeMs, end.ended, end.error))
        assertEquals("the other app's video isn't stopped", emptyList<String>(), tv.done("stop"))
    }

    /** nothingLeftEndsIt: over, but not watched to the end */
    @Test
    fun anEmptyTvEndsTheCastWithoutMarkingItWatched() {
        run()
        tv.plays()
        tv.told = null
        tv.ear!!.status()
        assertFalse(around.ends.single().ended)
    }

    /** Times to skip that come while it plays: the page hears where the credits begin, now and with the end */
    @Test
    fun whatIsFoundOutLaterIsShownAndToldAlong() {
        val run = run()
        tv.plays()
        run.around { it.heard(JSONObject("""{"cmd":"skips","list":[{"type":"credits","start":7000,"end":null}]}""")) }
        assertEquals(7_000_000L, around.shown.last().ui("TV").creditsAtMs)
        tv.ear!!.tick()
        assertEquals(7_000.0, around.creditsAt, 0.0)
        run.stop()
        assertEquals(7_000.0, around.ends.single().creditsAtSec, 0.0)
        assertEquals(1, around.gone)
    }

    @Test
    fun aVideoOfOursWithoutItsLabelIsNoOtherApps() {
        run()
        tv.plays()
        tv.says(Says.PLAYING, 603_000, tag = null, url = LINK)
        assertEquals(0, around.ends.size)
    }

    // --- other subtitles ---

    /** reloadOnlyForWhatIsntThere */
    @Test
    fun aSubtitleTheTvHasIsSwitchedAtOnce() {
        val run = run(EN)
        tv.plays()
        run.chooseSubtitle(FR)
        assertEquals(listOf("show [2]"), tv.done("show"))
        run.chooseSubtitle(null)
        assertEquals(listOf("show []"), tv.done("show"))
        run.chooseSubtitle(null)
        assertEquals(emptyList<String>(), tv.done("show"))
        assertEquals(1, tv.loads.size)
    }

    @Test
    fun aSwitchTheTvRefusesIsTakenBack() {
        val run = run(EN)
        tv.plays()
        run.chooseSubtitle(FR)
        tv.done(ok = false)
        assertEquals(EN, run.state.choice.subtitle)
        run.chooseSubtitle(FR)
        assertEquals("it can be tried again", 2, tv.done("show").size)
    }

    /** reloadKeepsEverythingElse */
    @Test
    fun aReloadKeepsThePlaceTheSpeedAndPlayingOrPaused() {
        source.few = true
        for (paused in listOf(false, true)) {
            val run = run(EN)
            tv.plays()
            run.setSubtitleStyle(CastSubtitleLook(1.5f), null)
            run.setSpeed(1.25)
            if (paused) { run.setPlaying(false); tv.done(); tv.says(Says.PAUSED) }
            around.take(); around.shown.clear()
            tv.placeMs += 1_500 // (since its last word)
            val place = tv.placeMs
            run.chooseSubtitle(FR)
            val load = tv.loads.last()
            assertEquals(listOf(place, !paused, 1.25, 1.5f), listOf(load.placeMs, load.playing, load.speed, load.style.fontScale))
            assertEquals(listOf(2L), load.tracks.map { it.id })
            if (paused) { tv.says(Says.PAUSED); tv.accepts(); assertEquals(setOf(Playback.PAUSED), playbacks().toSet()) }
            else {
                tv.says(Says.LOADING); tv.accepts()
                for (says in listOf(Says.PLAYING, Says.BUFFERING, Says.PLAYING)) tv.says(says)
                tv.playsOn(2_000)
                assertTrue("no flicker", playbacks().all { it.isSteady })
            }
            assertEquals("no screen opens or closes", emptyList<String>(), around.take().filter { it.startsWith("controls") })
            assertEquals(0, around.ends.size)
            run.makeRoom()
        }
    }

    /** refusedReloadChangesNothing, goesBackOnce */
    @Test
    fun aRefusedReloadGoesBackToWhatWorked() {
        val run = run(EN)
        tv.plays()
        val before = tv.loads.last()
        run.shiftSubtitles(250)
        around.pass(CastRun.CHANGE_MS)
        val changed = tv.loads.last()
        assertEquals(2, tv.loads.size)
        assertTrue(changed.tracks.first().url.contains("offset=250"))
        tv.answers.last()(Answer.NO)
        val back = tv.loads.last()
        assertEquals(before.tracks, back.tracks)
        assertEquals(changed.placeMs, back.placeMs)
        assertEquals(CastChoice(EN), run.state.choice)
        assertEquals(3, back.tag.load)
        tv.plays()
        assertEquals("and that's that", 3, tv.loads.size)
        assertEquals(0, around.ends.size)
        // (failed while playing: like any other load)
        tv.says(Says.IDLE, why = Event.ERROR)
        assertEquals(CastRun.COULDNT_PLAY, around.ends.single().logCode)
    }

    /** What it goes back to is as it was made, not as it was asked for while subtitles were off */
    @Test
    fun aLineMovedWhileOffIsStillToBeSentAfterGoingBack() {
        source.directLink = false
        val run = run(EN, relay)
        tv.plays()
        run.chooseSubtitle(null)
        run.shiftSubtitles(250)
        around.pass(CastRun.CHANGE_MS)
        tv.done()
        assertEquals("nothing shows, so nothing to send", 1, tv.loads.size)
        run.chooseSubtitle(FR)
        tv.answers.last()(Answer.NO)
        assertEquals("gone back, to tracks without the 250", 3, tv.loads.size)
        assertTrue(tv.loads.last().tracks.all { it.url.contains("offset=0") })
        tv.plays()
        run.chooseSubtitle(EN)
        assertEquals(4, tv.loads.size)
        assertTrue(tv.loads.last().tracks.single { it.active }.url.contains("offset=250"))
    }

    /** quickChangesGoBackToWhatWorked */
    @Test
    fun twoQuickChangesGoBackPastTheFirst() {
        source.few = true
        val run = run(EN)
        tv.plays()
        run.chooseSubtitle(FR)
        run.shiftSubtitles(500)
        around.pass(CastRun.CHANGE_MS)
        assertEquals(3, tv.loads.size)
        assertTrue(tv.loads.last().tracks.single().let { it.id == 2L && it.url.contains("offset=500") })
        // (the answer of the one it replaced says nothing any more)
        tv.answers[1](Answer.NO)
        assertEquals(3, tv.loads.size)
        tv.answers.last()(Answer.NO)
        assertEquals(tv.loads.first().tracks, tv.loads.last().tracks)
        assertEquals(CastChoice(EN), run.state.choice)
    }

    @Test
    fun manyTapsAreOneReload() {
        val run = run(EN)
        tv.plays()
        repeat(6) { run.shiftSubtitles(250); around.pass(400) }
        assertEquals(1, tv.loads.size)
        assertEquals("the screen counts along", 1_500L, run.state.choice.offsetMs)
        around.pass(200)
        assertEquals(2, tv.loads.size)
        assertTrue(tv.loads.last().tracks.first().url.contains("offset=1500"))
        // (there and back again before the pause is over: nothing to send)
        tv.plays()
        run.shiftSubtitles(250); run.shiftSubtitles(-250)
        around.pass(5_000)
        assertEquals(2, tv.loads.size)
    }

    /** reloadNeedsAWorkingLoad: the choice waits for the first picture */
    @Test
    fun aChangeBeforeTheFirstPictureWaitsForIt() {
        source.few = true
        val run = run(EN)
        run.chooseSubtitle(FR)
        tv.says(Says.PLAYING, 600_000)
        tv.accepts()
        around.pass(900)
        assertEquals(1, tv.loads.size)
        assertEquals(FR, run.state.choice.subtitle)
        tv.playsOn(2_500)
        assertEquals(2, tv.loads.size)
        assertEquals(listOf(2L), tv.loads.last().tracks.map { it.id })
    }

    @Test
    fun theEndCallsAWaitingChangeOff() {
        val run = run(EN)
        tv.plays()
        run.shiftSubtitles(250)
        run.stop()
        around.pass(5_000)
        assertEquals(1, tv.loads.size)
        assertEquals(listOf("stop"), tv.done("stop"))
        assertEquals(1, around.ends.size)
    }

    // --- the same subtitle somewhere else: copies, and Vera's own changes ---

    /** A cast whose server lists copies, playing, with subtitles that sync themselves [on] */
    private fun synced(on: Boolean = true, through: CastThrough? = null): CastRun {
        source.copies = true
        source.directLink = through == null
        return CastRun(
            "a", LINK, "video/x-matroska", CastSessionState(CastTitle("A film", "", null), placeMs = 600_000, choice = CastChoice(EN), sync = CastAutoSync(on)),
            source, { CastSubtitleStyle.from(null, it) }, CastLoadNumbers({ kept }, { kept = it }), 0, tv, around,
        ).also { last = it; it.start(through, CastLoad.Own.KNOWN); tv.plays(); around.take() }
    }
    private fun at(shift: Double, file: String = EN, speed: Double = 1.0) = CastFit(file, SyncTiming(speed, shift))
    /** What the TV shows now */
    private fun shows(run: CastRun): CastTrack {
        val on = tv.asked.lastOrNull { it.startsWith("show") }?.removeSurrounding("show [", "]")?.toLong() ?: return tv.loads.last().tracks.single { it.active }
        return tv.loads.last().tracks.single { it.id == on }.also { assertEquals(run.state.choice.file, it.from) }
    }

    /** tapsAreAtOnce */
    @Test
    fun plusAndMinusAreAtOnceWhereTheTvHasACopy() {
        val run = synced(on = false)
        for (tap in 1..16) {
            run.shiftSubtitles(250)
            assertEquals(CastTiming(laterMs = 250L * tap), shows(run).timing)
            tv.done()
        }
        assertEquals(1, tv.loads.size)
        run.resetTiming()
        assertEquals(CastTiming(), shows(run).timing)
        // (half a step off is still near enough, further than the last copy isn't)
        run.shiftSubtitles(-10_000)
        assertEquals(1, tv.loads.size)
        tv.done(); tv.asked.clear()
        run.shiftSubtitles(-250)
        around.pass(CastRun.CHANGE_MS)
        assertEquals("from there it has them all again", CastTiming(laterMs = -10_250), shows(run).timing)
        assertEquals(2, tv.loads.size)
        tv.plays()
        run.shiftSubtitles(-250)
        assertEquals(2, tv.loads.size)
    }

    /** foundIsAtOnce, reloadOnlyForWhatIsntThere */
    @Test
    fun whatVeraFindsIsSwitchedToAtOnceWhereTheTvHasACopy() {
        val run = synced()
        assertEquals(Fits.SHOWS, run.fit(EN, at(-3.3), certain = false))
        assertEquals("a quarter of a second off at most", CastTiming(laterMs = 3_250), shows(run).timing)
        tv.done()
        // one that belongs further away is waited for until it's certain
        assertEquals(Fits.WAITS, run.fit(EN, at(-25.0), certain = false))
        assertEquals(listOf(1, at(-3.3)), listOf(tv.loads.size, run.state.choice.fit))
        assertEquals(Fits.SHOWS, run.fit(EN, at(-25.0), certain = true))
        assertEquals(2, tv.loads.size)
        assertEquals(CastTiming(laterMs = 25_000), tv.loads.last().tracks.single { it.active }.timing)
        assertEquals("the others stay as they are", listOf(CastTiming()), tv.loads.last().tracks.filter { it.from == FR }.map { it.timing })
        assertEquals("nobody asked for a screen, or for a word about it", emptyList<String>(), around.take().filter { it.startsWith("controls") || it == "said" })
    }

    @Test
    fun aFileForAnotherSpeedOrAnotherFileIsLoadedAnew() {
        val run = synced()
        run.fit(EN, at(0.0, FR), certain = true)
        // (the other file is there, once, as it is)
        assertEquals(listOf(1, FR), listOf(tv.loads.size, shows(run).from))
        assertEquals("the viewer's own choice is what it was", EN, run.state.choice.subtitle)
        tv.done(); tv.asked.clear()
        run.fit(EN, at(1.0, FR, 1.04), certain = true)
        assertEquals(CastTiming(1.04, -1_000), shows(run).timing)
        assertEquals(2, tv.loads.size)
        // − and + go on from there
        tv.plays()
        run.shiftSubtitles(250)
        assertEquals(CastTiming(1.04, -750), shows(run).timing)
        assertEquals(2, tv.loads.size)
    }

    /** fewReloads */
    @Test
    fun veraLoadsTheVideoAnewOnlyAFewTimes() {
        val run = synced()
        for (n in 1..CastRun.VERAS_RELOADS) {
            assertEquals(Fits.SHOWS, run.fit(EN, at(-20.0 * n), certain = true))
            tv.plays()
            assertEquals(1 + n, tv.loads.size)
        }
        assertEquals(Fits.REFUSED, run.fit(EN, at(-300.0), certain = true))
        assertEquals(1 + CastRun.VERAS_RELOADS, tv.loads.size)
        assertEquals("a switch is free", Fits.SHOWS, run.fit(EN, at(-20.0 * CastRun.VERAS_RELOADS - 2), certain = false))
        assertEquals(1, tv.done("show").size)
        // another subtitle starts anew
        run.chooseSubtitle(FR)
        tv.plays()
        val before = tv.loads.size
        assertEquals(Fits.SHOWS, run.fit(FR, at(-50.0, FR), certain = true))
        assertEquals(before + 1, tv.loads.size)
    }

    /** refusedIsTheEnd */
    @Test
    fun aTvThatRefusesIsLeftAlone() {
        val run = synced()
        run.fit(EN, at(-30.0), certain = true)
        tv.answers.last()(Answer.NO)
        assertEquals("back to what worked", CastTiming(), tv.loads.last().tracks.single { it.active }.timing)
        assertNull(run.state.choice.fit)
        tv.plays()
        val loads = tv.loads.size
        assertEquals(Fits.REFUSED, run.fit(EN, at(-30.0), certain = true))
        assertEquals(Fits.REFUSED, run.fit(EN, at(-1.0), certain = true))
        assertEquals("as the file has it is what shows", Fits.SHOWS, run.fit(EN, at(0.0), certain = true))
        assertEquals(listOf(loads, 0), listOf(tv.loads.size, tv.done("show").size))
        // the viewer's own − and + still go through
        run.shiftSubtitles(250)
        assertEquals(1, tv.done("show").size)
    }

    @Test
    fun aLateNoToASwitchBeforeTheLastUndoesNothing() {
        val run = synced()
        run.fit(EN, at(-1.0), certain = true)
        run.shiftSubtitles(250)
        run.shiftSubtitles(-250)
        assertEquals("three switches, the last to where the first was", 3, tv.waiting.size)
        val (first, _, last) = tv.waiting.toList()
        last(true)
        first(false)
        assertEquals(CastTiming(laterMs = 1_000), run.state.choice.timing)
        assertEquals(CastChoice(EN, fit = at(-1.0)), around.keeps.last().newest.choice)
        assertEquals("nor does Vera take it for a refusal", Fits.SHOWS, run.fit(EN, at(-2.0), certain = true))
    }

    /** What the viewer moved by hand stays theirs over a restart, also where it's back at nothing, and fewReloads counts on */
    @Test
    fun aRestartKeepsWhoseTimingItIsAndHowManyReloadsAreLeft() {
        val run = synced()
        run.fit(EN, at(-20.0), certain = true)
        tv.plays()
        assertEquals(listOf(false, CastRun.VERAS_RELOADS - 1), around.keeps.last().let { listOf(it.held, it.reloads) })
        run.sync(CastAutoSync(true, SyncSays.HELD))
        run.shiftSubtitles(250); run.shiftSubtitles(-250); tv.done()
        assertEquals(listOf(true, 0L), around.keeps.last().let { listOf(it.held, it.newest.choice.offsetMs) })
        run.sync(CastAutoSync(true)) // Reset
        assertEquals(false, around.keeps.last().held)
        val again = pickedUp(around.keeps.last().copy(reloads = 0), sync = CastAutoSync(true)).also { tv.playsOn(2_000) }
        assertEquals(Fits.REFUSED, again.fit(EN, at(-60.0), certain = true))
    }

    /** viewersOwnStays, refusedFitIsntAskedAgain */
    @Test
    fun whatTheViewerDoesDuringVerasReloadOutlivesItsRefusal() {
        // (at once, or after it took it: then what the viewer does is switched there already)
        for (takes in listOf(false, true)) {
            fun refused(meanwhile: CastRun.() -> Unit): CastRun {
                tv.loads.clear(); tv.asked.clear()
                val run = synced()
                run.fit(EN, at(-30.0), certain = true)
                if (takes) tv.accepts()
                run.meanwhile()
                if (takes) tv.says(Says.IDLE, why = Event.ERROR) else tv.answers.last()(Answer.NO)
                assertEquals("back to what worked", CastTiming(), tv.loads.last().tracks.single { it.active }.timing)
                tv.plays()
                return run
            }
            val off = refused { chooseSubtitle(null) }
            assertEquals(CastChoice(), off.state.choice)
            assertEquals("show []", tv.asked.last { it.startsWith("show") })
            val later = refused { shiftSubtitles(500) }
            assertEquals("their half second, without what was refused", CastTiming(laterMs = 500), shows(later).timing)
            assertEquals(Fits.REFUSED, later.fit(EN, at(-30.0), certain = true))
            val french = refused { chooseSubtitle(FR) }
            assertEquals(CastChoice(FR), french.state.choice)
            assertEquals(FR, shows(french).from)
            assertEquals("nothing was refused for this one", Fits.WAITS, french.fit(FR, at(-30.0, FR), certain = false))
        }
    }

    /** Nothing Vera finds gets in the way of a load on its way, a pause in the connection, or what the viewer just asked */
    @Test
    fun whatVeraFindsWaitsForTheTv() {
        source.copies = true
        val run = run(EN).also { it.sync(CastAutoSync(true)) }
        assertEquals(Fits.WAITS, run.fit(EN, at(-1.0), certain = true))
        assertNull("before the first picture", run.state.choice.fit)
        tv.plays()
        run.suspended()
        assertEquals(Fits.WAITS, run.fit(EN, at(-1.0), certain = true))
        assertNull("without a connection", run.state.choice.fit)
        run.resumed(tv)
        tv.says(Says.PLAYING)
        assertEquals(Fits.WAITS, run.fit(FR, at(-1.0, FR), certain = true))
        assertNull("about another subtitle", run.state.choice.fit)
        run.fit(EN, at(-1.0), certain = true)
        assertEquals(at(-1.0), run.state.choice.fit)
    }

    @Test
    fun turnedOffTheFileIsAsItIsAndTurnedOnItStartsFromThere() {
        val run = synced()
        run.fit(EN, at(-2.0), certain = true); tv.done()
        run.shiftSubtitles(500); tv.done()
        assertEquals(CastTiming(laterMs = 2_500), shows(run).timing)
        run.sync(CastAutoSync(false)); tv.done()
        assertEquals("the viewer's own stays", CastTiming(laterMs = 500), shows(run).timing)
        assertEquals("nothing comes after that", Fits.WAITS, run.fit(EN, at(-2.0), certain = true))
        assertNull(run.state.choice.fit)
        run.sync(CastAutoSync(true)); tv.done()
        assertEquals(CastTiming(), shows(run).timing)
        run.sync(CastAutoSync(true, SyncSays.FITS))
        assertEquals(SyncSays.FITS, around.shown.last().ui("TV").sync!!.says)
        assertEquals(1, tv.loads.size)
        // another subtitle: what was found for this one says nothing about it
        run.fit(EN, at(-2.0), certain = true)
        run.chooseSubtitle(FR)
        assertEquals(CastChoice(FR), run.state.choice)
    }

    /** Vera was closed and opened again: the TV goes on with what it had, and Vera goes on from there */
    @Test
    fun whatVeraFoundIsKeptWithTheCast() {
        val run = synced()
        run.fit(EN, at(-2.0), certain = true)
        tv.done()
        assertEquals(CastChoice(EN, fit = at(-2.0)), around.keeps.last().newest.choice)
        tv.asked.clear()
        val again = pickedUp()
        assertEquals(CastTiming(laterMs = 2_000), again.state.choice.timing)
        assertEquals("nothing is sent for it", listOf(1, 0), listOf(tv.loads.size, tv.done("show").size))
    }

    // --- the phone in between ---

    /** relayInUseRuns, relayStaysToGoBackTo */
    @Test
    fun aReloadGoesThroughTheSameRelayAndKeepsIt() {
        val run = run(EN, relay)
        tv.accepts()
        relay.asked = 1
        tv.plays()
        run.shiftSubtitles(250)
        around.pass(CastRun.CHANGE_MS)
        assertEquals(relay.url, tv.loads.last().url)
        // (the TV asked for the first load, not for this one)
        tv.accepts()
        around.pass(CastRun.UNASKED_MS)
        assertEquals("it went back, through the relay again", listOf(relay.url, CastChoice(EN)), listOf(tv.loads.last().url, run.state.choice))
        assertEquals(3, tv.loads.size)
        relay.asked = 2
        tv.plays()
        assertEquals(0, relay.stops)
        run.stop()
        assertEquals(1, relay.stops)
    }

    /** oldRelayStopsOnce: half-way the phone lost the Wi-Fi, and the video went on from its own link */
    @Test
    fun aRelayStopsOnceTheLinkPlays() {
        val run = run(null, relay)
        relay.asked = 1
        tv.plays()
        tv.says(Says.IDLE, why = Event.ERROR)
        assertEquals(LINK, tv.loads.last().url)
        assertEquals(602_000, tv.loads.last().placeMs)
        tv.accepts()
        tv.says(Says.PLAYING, 602_000)
        assertEquals("the TV's word isn't enough", 0, relay.stops)
        tv.playsOn(2_000)
        assertEquals(1, relay.stops)
        run.stop()
        assertEquals(1, relay.stops)
    }

    // --- another sound ---

    private val sounds = listOf("1" to "en", "2" to "fr", "3" to "ja").map { (id, language) -> CastAudio(id, language, "", language, chosen = false) }
    private fun CastRun.heard() = state.ui("TV").audio.single { it.chosen }.id

    /** What plays plays on while the phone looks into the file, and the video goes on with that sound at the same place */
    @Test
    fun anotherSoundComesThroughThePhone() {
        val run = run(EN)
        run.sounds(sounds, tvs = "1")
        tv.plays()
        assertEquals("1", run.heard())
        run.chooseAudio("1"); run.chooseAudio("9")
        assertEquals(emptyList<String?>(), around.sounds)
        run.chooseAudio("2")
        assertEquals(listOf<String?>("2"), around.sounds)
        assertEquals(1, tv.loads.size)
        assertEquals("chosen at once, and it says that it takes a while", listOf("2", true, false, false),
            run.state.ui("TV").let { listOf(run.heard(), it.changingAudio, it.changingSubtitles, it.standsStill) })
        tv.playsOn(3_000)
        val french = Relay("http://phone/fr.m3u8", "2")
        around.looks.single()(french)
        val load = tv.loads.last()
        assertEquals(listOf(french.url, true, 605_000L, true, 1L), listOf(load.url, load.throughPhone, load.placeMs, load.playing, load.tracks.single { it.active }.id))
        assertEquals(listOf(true, false, true), run.state.ui("TV").let { listOf(it.changingAudio, it.changingSubtitles, it.standsStill) })
        french.asked = 1
        tv.plays()
        assertEquals(listOf("2", false, false), run.state.ui("TV").let { listOf(run.heard(), it.changingAudio, it.standsStill) })
        // Other subtitles keep it (subtitlesKeepTheSoundChosen)
        run.shiftSubtitles(250)
        around.pass(CastRun.CHANGE_MS)
        assertEquals(french.url, tv.loads.last().url)
        assertEquals(listOf(false, true), run.state.ui("TV").let { listOf(it.changingAudio, it.changingSubtitles) })
        tv.plays()
        assertEquals(0, french.stops)
        run.stop()
        assertEquals(1, french.stops)
    }

    /** A video that went through the phone already: its relay goes on until the new one plays, and is gone back to */
    @Test
    fun aSoundThatFailsGoesBackToTheOneBefore() {
        val first = Relay("http://phone/en.m3u8", "1").also { it.asked = 1 }
        val run = run(EN, first)
        run.sounds(sounds, tvs = "3")
        tv.plays()
        assertEquals("the phone's, not the TV's own", "1", run.heard())
        run.chooseAudio("2")
        val french = Relay("http://phone/fr.m3u8", "2")
        around.looks.single()(french)
        assertEquals(0, first.stops)
        around.take()
        around.pass(CastRun.UNASKED_MS)
        assertEquals("the TV never asked for it", first.url, tv.loads.last().url)
        assertEquals(listOf("said"), around.take())
        assertEquals("1", run.heard())
        first.asked = 2
        tv.plays()
        assertEquals(listOf(0, 1), listOf(first.stops, french.stops))
        assertEquals(0, around.ends.size)
    }

    @Test
    fun aSoundThePhoneCantSendChangesNothing() {
        val run = run(EN)
        run.sounds(sounds, tvs = "1")
        tv.plays()
        around.take()
        run.chooseAudio("2")
        around.looks.single()(null)
        assertEquals(1, tv.loads.size)
        assertEquals(listOf("1", false), listOf(run.heard(), run.state.ui("TV").changingAudio))
        assertEquals(listOf("said"), around.take())
        run.chooseAudio("2")
        assertEquals("it can be asked again", 2, around.looks.size)
    }

    /** Only the last one counts, whatever order the phone is done in, and none is left running */
    @Test
    fun twoSoundsChosenQuicklyAreOneReload() {
        val run = run(EN)
        run.sounds(sounds, tvs = "1")
        run.chooseAudio("2")
        assertEquals("before the first picture there's nothing to go back to", 0, around.looks.size)
        tv.plays()
        assertEquals(listOf<String?>("2"), around.sounds)
        run.chooseAudio("3")
        val (french, japanese) = Relay("http://phone/fr", "2") to Relay("http://phone/ja", "3")
        around.looks[0](french)
        around.looks[1](japanese)
        assertEquals(listOf(1, 0), listOf(french.stops, japanese.stops))
        assertEquals(listOf(LINK, japanese.url), tv.loads.map { it.url })
        // Subtitles chosen before that sound was seen playing bring it along, and going back goes past both
        run.shiftSubtitles(250)
        around.pass(CastRun.CHANGE_MS)
        assertEquals(japanese.url, tv.loads.last().url)
        assertTrue(run.state.ui("TV").changingAudio)
        tv.answers.last()(Answer.NO)
        assertEquals(LINK, tv.loads.last().url)
        assertEquals(listOf("1", 0L), listOf(run.heard(), run.state.choice.offsetMs))
    }

    /** Back to the sound that plays while the phone still looks: nothing is sent */
    @Test
    fun aSoundTakenBackIsntSent() {
        val run = run(EN)
        run.sounds(sounds, tvs = "1")
        tv.plays()
        run.chooseAudio("2")
        run.chooseAudio("1")
        around.looks.single()(relay)
        assertEquals(listOf(1, 1), listOf(tv.loads.size, relay.stops))
        assertFalse(run.state.ui("TV").changingAudio)
    }

    @Test
    fun aSoundFoundWhileReconnectingIsLookedForAgain() {
        val run = run(EN)
        run.sounds(sounds, tvs = "1")
        tv.plays()
        run.chooseAudio("2")
        run.suspended()
        around.looks.single()(relay)
        assertEquals(listOf(1, 1), listOf(tv.loads.size, relay.stops))
        run.resumed(tv)
        assertEquals(listOf<String?>("2", "2"), around.sounds)
        run.stop()
        val late = Relay()
        around.looks.last()(late)
        assertEquals("the cast is over", 1, late.stops)
    }

    // --- the connection ---

    /** suspendedSavesAtOnce, placeStaysWhileReconnecting, resumedGoesOn */
    @Test
    fun aDroppedConnectionIsntTheEnd() {
        val run = run()
        tv.plays()
        around.take()
        run.suspended()
        assertEquals("the place is saved at once", listOf("place 602000 paused"), around.take())
        assertTrue(run.state.reconnecting)
        tv.placeMs = 640_000
        tv.ear!!.tick()
        tv.ear!!.status()
        assertEquals(emptyList<String>(), around.take())
        around.pass(30_000)
        val back = Tv()
        back.loads += tv.loads
        back.told = tv.told!!.copy(placeMs = 634_000)
        back.placeMs = 634_000
        run.resumed(back)
        assertFalse(run.state.reconnecting)
        assertNull("the old client is let go", tv.ear)
        back.ear!!.tick()
        assertEquals(listOf("place 634000"), around.take())
        around.pass(CastRun.RECONNECT_MS)
        assertEquals("a late timeout ends nothing", 0, around.ends.size)
    }

    /** notBackClosesOnce */
    @Test
    fun aConnectionThatStaysGoneEndsTheCastOnce() {
        for (ended in listOf(true, false)) {
            around.ends.clear()
            val run = run()
            tv.plays()
            run.suspended()
            if (ended) run.sessionEnded()
            around.pass(CastRun.RECONNECT_MS)
            run.sessionEnded()
            assertEquals(602_000, around.ends.single().placeMs)
        }
    }

    /** A TV that never says a word after the connection is back */
    @Test
    fun aSilentTvEndsTheCastInTime() {
        val run = run()
        tv.plays()
        run.suspended()
        tv.answersAsks = false
        run.resumed(tv)
        assertTrue("until it has said something", run.state.reconnecting)
        around.pass(CastRun.RECONNECT_MS)
        assertEquals(1, around.ends.size)
    }

    /** settledAfterReconnect: a pending load isn't called off by the connection */
    @Test
    fun aLoadPendingWhenTheConnectionDropsIsSettledWhenItsBack() {
        for (got in listOf(true, false)) {
            source.few = true
            tv.loads.clear(); tv.connected = true
            val run = run(EN)
            tv.plays()
            run.chooseSubtitle(FR)
            val change = tv.loads.last()
            // (the SDK calls it off just before, or just after, it says the connection is gone)
            tv.answers.last()(Answer.CALLED_OFF)
            around.pass(200)
            run.suspended()
            around.pass(40_000)
            assertEquals(0, around.ends.size)
            tv.told = CastTv.Told(if (got) change.tag else tv.loads.first().tag, LINK, Says.PLAYING, null, 640_000, 1.0, true)
            run.resumed(tv)
            assertEquals(if (got) 2 else 3, tv.loads.size)
            assertEquals(FR, run.state.choice.subtitle)
            assertEquals(change.tracks, tv.loads.last().tracks)
            if (!got) {
                // (lost once more: that one counts as a refusal)
                run.suspended()
                run.resumed(tv)
                assertEquals(4, tv.loads.size)
                assertEquals(EN, run.state.choice.subtitle)
            }
            assertEquals(0, around.ends.size)
            run.makeRoom()
        }
    }

    /** lostIsSentAgainOnce: the first load, lost before the TV said anything about it, isn't a video it can't play */
    @Test
    fun aFirstLoadLostWithTheConnectionIsSentOnceMore() {
        val run = run(EN, relay)
        val first = tv.loads.single()
        run.setSpeed(1.5)
        run.suspended()
        tv.told = null
        run.resumed(tv)
        val second = tv.loads.last()
        assertEquals(2, tv.loads.size)
        assertEquals(first.copy(tag = Tag("a", 2), speed = 1.5), second)
        assertEquals(0, around.ends.size)
        tv.plays()
        assertEquals("the screen still opens, once", 1, around.log.count { it == "controls" })
        assertEquals(0, relay.stops)
        run.stop()
        around.ends.clear()

        // Lost twice
        val other = run()
        repeat(2) { other.suspended(); tv.told = null; other.resumed(tv) }
        assertEquals(CastRun.REFUSED, around.ends.single().logCode)
    }

    /** What was asked just before the connection dropped: the SDK's "no" is the connection's, not the TV's */
    @Test
    fun aPauseAndASeekLostWithTheConnectionAreAskedAgain() {
        val run = run()
        tv.plays()
        run.setPlaying(false)
        run.seek(900_000)
        tv.connected = false
        tv.done(false)
        run.suspended()
        tv.done("")
        tv.connected = true
        run.resumed(tv)
        assertEquals(listOf("seek 900000", "pause"), tv.done(""))
        assertEquals(listOf(900_000L, false), listOf(run.state.placeMs, run.state.playing))
        // (with the TV there, a no is its own)
        tv.done(false)
        assertEquals(listOf(false, false), listOf(run.state.seekAsked, run.state.playAsked))
    }

    @Test
    fun aLoadCalledOffWithTheConnectionThereIsOver() {
        run()
        tv.answers.last()(Answer.CALLED_OFF)
        assertEquals(0, around.ends.size)
        around.pass(CastRun.CALLED_OFF_MS)
        assertEquals(listOf(false, null), around.ends.single().let { listOf(it.ended, it.error) })
    }

    @Test
    fun aRefusalWithTheConnectionGoneIsntTheTvs() {
        run(EN)
        tv.connected = false
        tv.answers.last()(Answer.NO)
        assertEquals(1, tv.loads.size)
        assertEquals(0, around.ends.size)
    }

    @Test
    fun aSubtitleChosenWhileReconnectingIsSentWhenItsBack() {
        source.few = true
        val run = run(EN)
        tv.plays()
        run.suspended()
        run.chooseSubtitle(FR)
        run.shiftSubtitles(250)
        around.pass(5_000)
        assertEquals(1, tv.loads.size)
        run.resumed(tv)
        assertEquals(2, tv.loads.size)
        assertTrue(tv.loads.last().tracks.single().let { it.id == 2L && it.url.contains("offset=250") })
    }

    // --- play, pause, seek, speed ---

    @Test
    fun whatIsAskedWhileALoadIsOnItsWayComesAfterIt() {
        val run = run()
        run.setPlaying(false)
        run.seek(900_000)
        run.setSpeed(1.5)
        assertEquals(emptyList<String>(), tv.asked)
        tv.says(Says.PLAYING, 600_000)
        tv.accepts()
        assertEquals(listOf("seek 900000", "pause", "speed 1.5"), tv.asked)
        assertEquals(900_000, run.state.placeMs)
        assertFalse(run.state.playing)
    }

    /** Or goes along with the next one, when this one fails */
    @Test
    fun whatIsAskedGoesAlongWithTheNextTry() {
        val run = run(EN)
        run.setPlaying(false)
        run.seek(900_000)
        tv.answers.last()(Answer.NO)
        assertEquals(listOf(900_000L, false), tv.loads.last().let { listOf(it.placeMs, it.playing) })
        tv.says(Says.PAUSED, 900_000)
        tv.accepts()
        assertEquals("nothing is left to ask", emptyList<String>(), tv.asked)
    }

    @Test
    fun aSeekShowsAtOnceAndTheTvsOldPlaceDoesntUndoIt() {
        val run = run()
        tv.plays()
        around.take()
        run.seek(1_000_000)
        assertEquals(listOf("place 1000000 seek"), around.take())
        tv.says(Says.BUFFERING, 602_500)
        assertEquals(1_000_000, run.state.placeMs)
        tv.says(Says.PLAYING, 1_000_100)
        tv.done()
        assertEquals(1_000_100, run.state.placeMs)
        run.seek(99_000_000)
        assertEquals("not past the end", 7_200_000, run.state.placeMs)
    }

    /** playingIsSeen, on the whole: a pause or a seek before the first second doesn't keep a video from counting */
    @Test
    fun aPauseOrASeekBeforeTheFirstSecondBreaksNothing() {
        val run = run()
        tv.says(Says.PLAYING, 600_000)
        tv.accepts()
        tv.playsOn(400)
        run.setPlaying(false); tv.says(Says.PAUSED); tv.done()
        around.pass(60_000)
        assertFalse(run.state.seen)
        run.setPlaying(true); tv.says(Says.PLAYING); tv.done()
        run.seek(900_000); tv.says(Says.PLAYING, 900_000); tv.done()
        assertFalse(run.state.seen)
        tv.playsOn(2_500)
        assertTrue(run.state.seen)
        run.stop()
        assertTrue(around.ends.single().played)
    }

    @Test
    fun aSpeedTheTvRefusesIsTakenBack() {
        val run = run()
        tv.plays()
        run.setSpeed(2.0)
        tv.done(ok = false)
        assertEquals(1.0, run.state.speed, 0.0)
    }

    // --- one playback at a time ---

    /** savedBeforeTheNextStarts, closedOnlyWithNothingInItsPlace */
    @Test
    fun aCastMakesRoomWithoutAWord() {
        val run = run(EN, relay)
        relay.asked = 1
        tv.plays()
        around.take()
        run.save()
        assertEquals(listOf("place 602000 paused"), around.take())
        run.makeRoom()
        assertEquals(listOf("stop"), tv.done("stop"))
        assertEquals(1, relay.stops)
        assertEquals(1, source.stops)
        run.stop(); run.sessionEnded(); run.save(); run.chooseSubtitle(FR); run.setPlaying(true); run.suspended()
        assertEquals(emptyList<String>(), around.take())
        assertEquals("the page has another playback: it hears no close", 0, around.ends.size)
        assertEquals(0, around.left)
    }

    /** The next episode or another stream: the TV waits with what it has, and the page is told with what it's asked for */
    @Test
    fun aCastLeftForAnotherVideoKeepsTheTvPaused() {
        val run = run(EN, relay)
        relay.asked = 1
        tv.plays()
        around.take()
        tv.asked.clear()
        val end = run.leave()!!
        assertEquals(CastRun.End(602_000, 7_200_000, ended = false, error = null, played = true, logCode = null), end)
        assertEquals(listOf("pause"), tv.asked)
        assertEquals(1, relay.stops)
        assertNull("once", run.leave())
        run.stop(); run.sessionEnded()
        assertEquals("closed by who asked, not by the cast", 0, around.ends.size)
        assertEquals(0, around.left)
    }

    @Test
    fun aCastWithoutItsConnectionIsntLeft() {
        val run = run(EN)
        tv.plays()
        run.suspended()
        assertNull(run.leave())
        run.sessionEnded()
        assertEquals(1, around.ends.size)
    }

    // --- subtitles from the phone ---

    /** Through the phone they go along while they're off too, so that turning one on takes no reload */
    @Test
    fun throughThePhoneSubtitlesGoAlongWhileTheyreOff() {
        val run = run(null, relay)
        assertEquals(listOf(false, false), tv.loads.last().tracks.map { it.active })
        relay.asked = 1
        tv.plays()
        run.chooseSubtitle(FR)
        assertEquals(listOf("show [2]"), tv.done("show"))
        assertEquals(1, tv.loads.size)
    }

    /** retryKnowsTheSwitch */
    @Test
    fun whatIsSwitchedMeanwhileGoesAlongWithTheNextTry() {
        for (on in listOf(true, false)) {
            tv.loads.clear()
            val run = run(if (on) null else EN, relay)
            tv.accepts()
            run.chooseSubtitle(if (on) FR else null)
            tv.says(Says.IDLE, why = Event.ERROR)
            assertEquals(LINK, tv.loads.last().url)
            // (from its own link none is listed while they're off)
            assertEquals(if (on) listOf(2L) else emptyList(), tv.loads.last().tracks.filter { it.active || !on }.map { it.id })
            tv.answers.last()(Answer.NO)
            assertEquals("one more try only for a subtitle that is on", if (on) 3 else 2, tv.loads.size)
            run.makeRoom()
        }
    }

    @Test
    fun aSubtitleNoTvCanShowIsSaidNotDropped() {
        val run = run(BROKEN)
        assertEquals(1, around.take().count { it == "said" })
        assertNull(run.state.choice.subtitle)
        assertTrue(tv.loads.single().tracks.isEmpty())
        tv.plays()
        run.chooseSubtitle(BROKEN)
        assertEquals(1, around.take().count { it == "said" })
        assertNull(run.state.choice.subtitle)
    }

    /** The TV says nothing when it can't get to the phone's subtitles: five seconds of video without asking is the sign */
    @Test
    fun subtitlesTheTvNeverAsksForAreSaid() {
        source.fromPhone = true
        val run = run(EN)
        tv.plays()
        around.take()
        run.setPlaying(false); tv.says(Says.PAUSED); tv.done()
        around.pass(60_000)
        assertFalse("paused time doesn't count", run.state.subtitlesFailed)
        run.setPlaying(true); tv.says(Says.PLAYING); tv.done()
        tv.playsOn(5_000)
        assertTrue(run.state.ui("TV").subtitlesFailed)
        assertEquals(1, around.take().count { it == "said" })
        run.retrySubtitles()
        assertEquals("sent again", 2, tv.loads.size)
        assertEquals("as it was", 1L, tv.loads.last().tracks.single { it.active }.id)
        assertFalse(run.state.subtitlesFailed)
        tv.accepts()
        run.subtitleAsked(1)
        tv.says(Says.PLAYING)
        tv.playsOn(30_000)
        assertFalse(run.state.subtitlesFailed)
    }

    @Test
    fun onlyTheSubtitleThatIsOnIsSpokenOf() {
        source.fromPhone = true
        val run = run(EN)
        run.subtitleAsked(1)
        run.subtitleAsked(2)
        tv.plays()
        around.take()
        // (the TV had it already, so it won't ask again)
        run.chooseSubtitle(FR)
        tv.done()
        tv.playsOn(30_000)
        assertFalse(run.state.subtitlesFailed)
        run.subtitleFailed(2)
        run.subtitleFailed(2)
        assertEquals(1, around.take().count { it == "said" })
        assertTrue(run.state.subtitlesFailed)
        run.chooseSubtitle(null)
        assertFalse(run.state.subtitlesFailed)
    }

    /** An SRT whose times Media3 can't read gives no cues: trying it again is no use, and the viewer hears so */
    @Test
    fun aSubtitleWithNothingToReadSaysSo() {
        source.fromPhone = true
        val run = run(EN)
        tv.plays()
        run.subtitleAsked(1); run.subtitleFailed(1, unreadable = true)
        assertEquals("This subtitle file can't be read. Pick another one.", around.words.last())
        assertTrue(run.state.subtitlesFailed)
    }

    /** reloadOnlyForWhatIsntThere: the TV asked for it while it was off, got nothing, and won't ask again by itself */
    @Test
    fun aSubtitleThatFailedWhileItWasOffIsFetchedWhenChosen() {
        source.fromPhone = true
        val run = run(EN)
        run.subtitleAsked(1); run.subtitleAsked(2)
        run.subtitleFailed(2)
        assertEquals("not spoken of while it's off", emptyList<String>(), around.take())
        tv.plays()
        assertFalse(run.state.subtitlesFailed)
        run.chooseSubtitle(FR)
        assertEquals(listOf(FR), source.forgotten)
        assertEquals(2, tv.loads.size)
        assertEquals(listOf(2L), tv.loads.last().tracks.filter { it.active }.map { it.id })
        // Still not to be had: now it's said, and Retry is there
        tv.plays()
        run.subtitleAsked(2); run.subtitleFailed(2)
        assertTrue(run.state.subtitlesFailed)
        // Away and back: not silently nothing
        run.chooseSubtitle(EN); tv.done()
        assertFalse(run.state.subtitlesFailed)
        run.chooseSubtitle(FR)
        assertEquals(3, tv.loads.size)
        tv.plays()
        run.subtitleAsked(2); run.subtitleFailed(2)
        assertTrue(run.state.subtitlesFailed)
        run.retrySubtitles()
        assertEquals(listOf(FR, FR, FR), source.forgotten)
        assertEquals(4, tv.loads.size)
        // (one the TV got after all is switched as any other)
        tv.plays()
        run.subtitleAsked(2)
        run.chooseSubtitle(EN); run.chooseSubtitle(FR)
        assertEquals(4, tv.loads.size)
    }

    /** The addons' own links: the phone can't hear what the TV asks for, so silence says nothing */
    @Test
    fun linksOfTheAddonsArentWaitedFor() {
        val run = run(EN)
        tv.plays()
        tv.playsOn(60_000)
        assertFalse(run.state.subtitlesFailed)
    }

    // --- back after a while ---

    /** theTvsWordComesFirst */
    @Test
    fun theTvIsAskedBeforeAnythingIsSaved() {
        val run = run()
        tv.plays()
        around.take()
        tv.answersAsks = false
        run.lookAgain()
        assertTrue(run.state.ui("TV").checking)
        tv.placeMs = 900_000 // (as if it had played on)
        tv.ear!!.tick()
        run.save()
        assertEquals(emptyList<String>(), around.take())
        assertEquals(602_000, run.state.placeMs)
        // it was paused at 11:00 with the TV's own remote
        tv.says(Says.PAUSED, 660_000)
        assertEquals(listOf("place 660000 paused"), around.take())
        assertEquals(listOf(false, Playback.PAUSED), run.state.ui("TV").let { listOf(it.checking, it.playback) })
        around.pass(60_000)
        assertEquals("it isn't asked any more", emptyList<String>(), around.take())
    }

    @Test
    fun aTickAfterFarTooLongAsksFirst() {
        run()
        tv.plays()
        around.take()
        tv.placeMs = 1_290_000
        around.pass(690_000)
        tv.told = tv.told!!.copy(says = Says.PAUSED, placeMs = 660_000)
        tv.answersAsks = false
        tv.ear!!.tick()
        assertEquals("not where it would be by now", emptyList<String>(), around.take())
        tv.answersAsks = true
        tv.placeMs = 660_000
        around.pass(2_000)
        assertEquals(listOf("place 660000 paused"), around.take())
    }

    @Test
    fun aVideoThatEndedMeanwhileEndsAsWatched() {
        run()
        tv.plays()
        tv.told = tv.told!!.copy(says = Says.IDLE, why = Event.FINISHED)
        last!!.lookAgain()
        assertTrue(around.ends.single().ended)
    }

    @Test
    fun aSubtitleChosenWhileItAsksIsSentAfter() {
        source.few = true
        val run = run(EN)
        tv.plays()
        tv.answersAsks = false
        run.lookAgain()
        run.chooseSubtitle(FR)
        assertEquals(1, tv.loads.size)
        tv.says(Says.PLAYING, 650_000)
        assertEquals(2, tv.loads.size)
        assertEquals(650_000L, tv.loads.last().placeMs)
    }

    @Test
    fun aConnectionThatDropsWhileItAsksIsWaitedForAsAnyOther() {
        val run = run()
        tv.plays()
        tv.answersAsks = false
        run.lookAgain()
        run.suspended()
        assertEquals(listOf(true, false), listOf(run.state.reconnecting, run.state.checking))
        run.lookAgain()
        assertFalse(run.state.checking)
        around.pass(CastRun.RECONNECT_MS)
        assertEquals(1, around.ends.size)
        assertEquals(0, around.left)
    }

    // --- Vera was closed, and the TV played on ---

    /** Vera is opened again: what was [kept] goes on with the TV, which still has load [tvs] */
    private fun pickedUp(kept: CastKept = around.keeps.last(), tvs: Int = kept.load, sync: CastAutoSync? = null): CastRun {
        around.take()
        return CastRun(
            kept.playback, kept.url, kept.contentType,
            CastSessionState(CastTitle("A film", "", null), placeMs = tv.told!!.placeMs, choice = kept.newest.choice, look = kept.look, sync = sync),
            Source(), { CastSubtitleStyle.from(null, it) }, CastLoadNumbers({ this.kept }, { this.kept = it }), 0, tv, around,
        ).also { last = it; it.pickUp(kept, tvs) }
    }

    @Test
    fun aCastPickedUpGoesOnAsItWas() {
        run(EN)
        tv.plays()
        val run = pickedUp()
        assertEquals("nothing is sent for it", 1, tv.loads.size)
        assertEquals(listOf(Playback.PLAYING, EN), run.state.ui("TV").let { listOf(it.playback, it.choice.subtitle) })
        around.take()
        tv.playsOn(5_000)
        tv.ear!!.tick()
        assertEquals(listOf("place 607000"), around.take())
        around.pass(60_000) { tv.placeMs += 0 }
        assertEquals("no limit for an answer runs", 0, around.ends.size)
        // Its subtitles were a server's that is gone: other ones take a reload, under the next number
        run.chooseSubtitle(FR)
        assertEquals(listOf(Tag("a", 2), listOf(2L)), tv.loads.last().let { listOf(it.tag, it.tracks.filter { t -> t.active }.map { t -> t.id }) })
        tv.plays()
        tv.says(Says.IDLE, 0, why = Event.FINISHED)
        assertTrue(around.ends.single().ended)
    }

    @Test
    fun aPausedCastIsPickedUpPaused() {
        val before = run()
        tv.plays()
        before.setPlaying(false)
        tv.says(Says.PAUSED)
        val run = pickedUp()
        assertEquals(Playback.PAUSED, run.state.ui("TV").playback)
        assertEquals(emptyList<String>(), tv.done("play"))
    }

    @Test
    fun subtitlesFromBeforeCanBeTurnedOffAndTakeAReloadToComeBack() {
        run(EN)
        tv.plays()
        val run = pickedUp()
        run.chooseSubtitle(null)
        assertEquals(listOf("show []"), tv.done("show"))
        tv.done()
        run.chooseSubtitle(EN)
        assertEquals(2, tv.loads.size)
    }

    /** The relay closed with Vera, so the TV runs dry soon: `relayGoneMeansTheLink` */
    @Test
    fun aVideoThatCameThroughThePhoneIsSentAgainAtOnce() {
        run(EN, Relay(sound = "1/eac3"))
        tv.plays()
        val run = pickedUp()
        assertTrue(run.state.ui("TV").throughPhone)
        assertEquals(listOf("1/eac3"), around.sounds)
        tv.playsOn(3_000)
        val now = Relay("http://phone/again.m3u8", "1/eac3")
        around.looks.single()(now)
        val load = tv.loads.last()
        assertEquals(listOf(now.url, true, 605_000L, listOf(1L)), listOf(load.url, load.throughPhone, load.placeMs, load.tracks.filter { it.active }.map { it.id }))
        // It fails: the relay from before isn't there to go back to, so the link it is
        tv.answers.last()(Answer.NO)
        assertEquals(listOf(LINK, false), tv.loads.last().let { listOf(it.url, it.throughPhone) })
        tv.plays()
        assertEquals(1, now.stops)
        assertEquals(1, around.looks.size)
    }

    @Test
    fun aTvThatRunsDryFirstGetsTheLink() {
        run(null, Relay(sound = "1/eac3"))
        tv.plays()
        pickedUp()
        tv.says(Says.IDLE, 0, why = Event.ERROR)
        assertEquals(LINK, tv.loads.last().url)
        val late = Relay("http://phone/again.m3u8", "1/eac3")
        around.looks.single()(late)
        assertEquals("one load at a time", 2, tv.loads.size)
        assertEquals(0, around.ends.size)
    }

    /** Closed between keeping a reload and the TV getting it (`older`) */
    @Test
    fun aReloadThatNeverGotThereIsMadeAgain() {
        source.few = true
        val before = run(EN)
        tv.plays()
        before.chooseSubtitle(FR)
        val pending = around.keeps.last()
        assertEquals(listOf(2, FR, EN), listOf(pending.load, pending.newest.choice.subtitle, pending.back!!.choice.subtitle))
        pickedUp(pending, tvs = 1)
        assertEquals(Tag("a", 3), tv.loads.last().tag)
        assertEquals(listOf(2L), tv.loads.last().tracks.filter { it.active }.map { it.id })
        tv.answers.last()(Answer.NO)
        assertEquals("back to what showed", listOf(1L), tv.loads.last().tracks.filter { it.active }.map { it.id })
    }

    @Test
    fun aReloadOnItsWayStillKnowsWhatToGoBackTo() {
        source.few = true
        val before = run(EN)
        tv.plays()
        before.chooseSubtitle(FR)
        val pending = around.keeps.last()
        tv.says(Says.LOADING)
        val run = pickedUp(pending)
        tv.says(Says.IDLE, 0, why = Event.ERROR)
        assertEquals(listOf(1L), tv.loads.last().tracks.filter { it.active }.map { it.id })
        assertEquals(EN, run.state.choice.subtitle)
    }

    // --- an addon that answers late ---

    @Test
    fun aLateSubtitleIsListedAndSentOnlyWhenItsChosen() {
        val run = run(EN)
        tv.plays()
        val late = "https://subs.example/late.srt"
        run.moreSubtitles(listOf(CastSubtitleEntry(late, "spa", "Spanish")), listOf(CastSubtitle(late, "Spanish", "spa")), late)
        assertEquals(listOf(late), run.state.ui("TV").let { it.subtitles.map { s -> s.url } })
        assertEquals(late, run.state.ui("TV").bestSubtitle)
        assertEquals("nothing is sent for it", 1, tv.loads.size)
        assertEquals(emptyList<String>(), tv.done("show"))
        run.chooseSubtitle(late)
        assertEquals(2, tv.loads.size)
        assertEquals(listOf(3L), tv.loads.last().tracks.filter { it.active }.map { it.id })
    }

    // --- what is kept for the next video ---

    /** Only what the TV was asked is remembered: a tap while it reconnects changed the saved speed and size, and nothing on the TV */
    @Test
    fun whatIsntTakenSaysSo() {
        val run = run(EN)
        run.sounds(sounds, tvs = "1")
        tv.plays()
        assertTrue(run.setSpeed(1.5))
        assertTrue(run.setSubtitleStyle(CastSubtitleLook(1.3f), null))
        assertTrue(run.chooseAudio("2"))
        assertFalse("it's chosen already", run.chooseAudio("2"))
        val before = run.state
        run.suspended()
        assertFalse(run.setSpeed(2.0))
        assertFalse(run.setSubtitleStyle(CastSubtitleLook(1.6f), 80))
        assertFalse(run.chooseAudio("3"))
        assertEquals(listOf(before.speed, before.look, before.choice, before.extras), run.state.let { listOf(it.speed, it.look, it.choice, it.extras) })
        run.stop()
        assertFalse(run.setSpeed(2.0))
    }

    /** As in the phone's player (VeraPlaySpeedTest) */
    @Test
    fun aWatchPartyHasOneSpeed() {
        val run = run()
        tv.plays()
        run.setSpeed(1.5)
        assertTrue(run.state.ui("TV").speedSupported)
        tv.done("speed")
        run.party(on = true, guest = false, speed = 1.0)
        assertEquals(listOf("speed 1.0"), tv.done("speed"))
        assertFalse(run.state.ui("TV").speedSupported)
        assertFalse(run.setSpeed(2.0))
        run.party(on = true, guest = false, speed = 1.0)
        assertEquals("only its people changed", emptyList<String>(), tv.done("speed"))
        run.party(on = false, guest = false, speed = 1.5)
        assertEquals(listOf("speed 1.5"), tv.done("speed"))
        assertTrue(run.state.ui("TV").speedSupported)
    }

    /** The page never takes the next episode back when the host changes, and Next does nothing for a guest */
    @Test
    fun aGuestIsntOfferedTheNextEpisode() {
        val run = run()
        tv.plays()
        run.around { it.copy(next = CastNext("The Show", "S1 · E4")) }
        run.party(on = true, guest = false, speed = 1.0)
        assertTrue(run.state.ui("TV").next != null)
        run.party(on = true, guest = true, speed = 1.0)
        assertNull(run.state.ui("TV").next)
        run.party(on = true, guest = false, speed = 1.0)
        assertTrue("the host again", run.state.ui("TV").next != null)
    }

    /** nothingToAskIsRight: set back just as the Wi-Fi drops, both are what the video was sent with, and not what the TV has */
    @Test
    fun whatGotLostWithTheConnectionIsAskedAgain() {
        val run = run(EN)
        val look = run.state.look
        tv.plays()
        run.setSpeed(1.5); run.setSubtitleStyle(CastSubtitleLook(1.3f), null)
        tv.done()
        run.setSpeed(1.0); run.setSubtitleStyle(look, null)
        tv.connected = false
        tv.done(ok = false)
        run.suspended()
        assertEquals(1.0, run.state.speed, 0.0)
        tv.asked.clear()
        tv.connected = true
        run.resumed(tv)
        val again = tv.asked.toList()
        assertEquals(again.toString(), listOf("speed 1.0", "style 1.0"), again.filter { it.startsWith("speed") || it.startsWith("style") })
        tv.done()
        run.suspended(); run.resumed(tv)
        assertEquals("the TV said yes to these", again, tv.asked.toList())
    }

    @Test
    fun aPartyThatBeginsWhileItReconnectsSlowsTheTv() {
        val run = run()
        tv.plays()
        run.setSpeed(1.5)
        tv.done()
        run.suspended()
        run.party(on = true, guest = false, speed = 1.0)
        tv.asked.clear()
        run.resumed(tv)
        assertEquals(listOf("speed 1.0"), tv.done("speed"))
    }

    /** nothingToAskIsRight: the TV can have done what it never got to answer */
    @Test
    fun anAnswerThatNeverCameIsAskedForAgain() {
        val run = run()
        tv.plays()
        run.setSpeed(1.5); run.setSpeed(1.0)
        tv.connected = false
        tv.done(ok = false)
        run.suspended()
        tv.asked.clear()
        tv.connected = true
        run.resumed(tv)
        assertEquals(listOf("speed 1.0"), tv.done("speed"))
    }
}
