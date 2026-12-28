package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastChoice
import com.notdxbi.dxbi.tv.playback.CastMade
import com.notdxbi.dxbi.tv.playback.CastSessionState
import com.notdxbi.dxbi.tv.playback.CastSubtitleLinks
import com.notdxbi.dxbi.tv.playback.CastSubtitleList
import com.notdxbi.dxbi.tv.playback.CastTitle
import com.notdxbi.dxbi.tv.playback.CastTv.Says
import com.notdxbi.dxbi.tv.playback.CastUiState
import com.notdxbi.dxbi.tv.playback.CastUiState.Playback
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CastSessionStateTest {
    /** Play or pause is only offered while there is a TV to do it */
    @Test
    fun theNotificationOffersWhatWorks() {
        val state = CastSessionState(CastTitle("A film", "", null), placeMs = 0)
        assertEquals(CastService.Note("TV", "A film", playing = true), CastService.Note.of(state, "TV", onTv = true))
        assertEquals(false, CastService.Note.of(state.playAsked(false), "TV", onTv = true).playing)
        assertEquals("still on its way", null, CastService.Note.of(state, "TV", onTv = false).playing)
        assertEquals("nothing gets there now", null, CastService.Note.of(state.suspended(), "TV", onTv = true).playing)
    }

    private val begin = CastSessionState(CastTitle("A film", "", null), placeMs = 600_000, choice = CastChoice("https://subs.example/en.vtt"))
    private fun CastSessionState.hears(says: Says, seen: Boolean, placeMs: Long = 600_000, nowMs: Long = 0) =
        told(says, placeMs, 7_200_000, speedSupported = true, seen = seen, nowMs = nowMs)
    private val CastSessionState.shown get() = ui("TV").playback

    /** What the owner's TV says after a load: PLAYING, BUFFERING and PLAYING again before the first picture */
    @Test
    fun theFirstPictureEndsTheStartAndNothingFlickersBefore() {
        var state = begin.sent(change = false, throughPhone = true)
        val shown = ArrayList<Playback>()
        shown += state.shown
        state = state.answered()
        for (says in listOf(Says.LOADING, Says.PLAYING, Says.BUFFERING, Says.PLAYING)) {
            state = state.hears(says, seen = false)
            shown += state.shown
        }
        assertEquals(setOf(Playback.STARTING), shown.toSet())
        assertEquals(Playback.PLAYING, state.hears(Says.PLAYING, seen = true).shown)
        assertEquals(Playback.BUFFERING, state.hears(Says.BUFFERING, seen = true).shown)
    }

    @Test
    fun aChangeOfSubtitlesDoesntLookLikeAStart() {
        val playing = begin.sent(false, false).answered().hears(Says.PLAYING, seen = true)
        var state = playing.sent(change = true, throughPhone = false)
        for (says in listOf(null, Says.LOADING, Says.PLAYING, Says.BUFFERING, Says.PLAYING)) {
            if (says != null) state = state.answered().hears(says, seen = false)
            assertEquals("$says", Playback.PLAYING, state.shown)
            assertTrue(state.ui("TV").changingSubtitles)
        }
        assertFalse(state.hears(Says.PLAYING, seen = true).ui("TV").changingSubtitles)
        // (paused, the TV's answer is all there is to wait for)
        val paused = playing.playAsked(false).sent(change = true, throughPhone = false)
        assertEquals(Playback.PAUSED, paused.shown)
        assertFalse(paused.answered().hears(Says.PAUSED, seen = false).ui("TV").changingSubtitles)
    }

    @Test
    fun playingIsWhatTheViewerWants() {
        val sent = begin.sent(false, false).answered()
        assertTrue("some devices say PAUSED before they begin", sent.hears(Says.PAUSED, seen = false).playing)
        val playing = sent.hears(Says.PLAYING, seen = false)
        assertFalse("paused with the TV's remote", playing.hears(Says.PAUSED, seen = false).playing)
        assertFalse("a device that is loading doesn't change it", playing.playAsked(false).hears(Says.BUFFERING, seen = false).playing)
        // (asked on the phone: what the TV says until it's done is from before)
        val asked = playing.playAsked(false)
        assertFalse(asked.hears(Says.PLAYING, seen = true).playing)
        assertTrue(asked.copy(playAsked = false).hears(Says.PLAYING, seen = true).playing)
    }

    /** placeKeptWhilePending, placeStaysWhileReconnecting */
    @Test
    fun thePlaceIsThisLoadsOwn() {
        val sent = begin.sent(false, false)
        assertEquals("until it's answered it can be the video before's", 600_000, sent.hears(Says.PLAYING, false, placeMs = 5_000).placeMs)
        val playing = sent.answered().hears(Says.PLAYING, true, placeMs = 605_000)
        assertEquals(605_000, playing.placeMs)
        assertEquals("0 is no place", 605_000, playing.hears(Says.BUFFERING, true, placeMs = 0).placeMs)
        assertEquals(605_000, playing.suspended().hears(Says.PLAYING, true, placeMs = 640_000).placeMs)
        assertEquals("a seek is on its way", 900_000, playing.seekAsked(900_000, 0).hears(Says.PLAYING, true, placeMs = 606_000).placeMs)
        // (resumedGoesOn)
        assertEquals(playing, playing.suspended().resumed())
    }

    /** reloadKeepsEverythingElse */
    @Test
    fun aLoadCarriesWhatThereIsToCarry() {
        val state = begin.sent(false, false).answered().hears(Says.PLAYING, true, 700_000).playAsked(false).copy(speed = 1.25)
        val sent = state.sent(change = true, throughPhone = false)
        assertEquals(listOf(700_000L, false, 1.25, state.choice, 7_200_000L), listOf(sent.placeMs, sent.playing, sent.speed, sent.choice, sent.durationMs))
        assertFalse("nothing is left to ask", sent.playAsked)
    }

    @Test
    fun thePositionGoesOnBetweenTheTvsWords() {
        val ui = begin.copy(speed = 1.5).sent(false, false).answered().hears(Says.PLAYING, true, 600_000, nowMs = 50_000).ui("TV")
        assertEquals(615_000, ui.positionAt(60_000))
        assertEquals("not past the end", 7_200_000, ui.positionAt(50_000_000))
        assertEquals(600_000, ui.copy(playback = Playback.PAUSED).positionAt(60_000))
        assertEquals(600_000, ui.copy(connection = CastUiState.Connection.RECONNECTING).positionAt(60_000))
    }

    /** Today's subtitles: the addons' own WebVTT links, and only while one is on */
    @Test
    fun subtitleLinksGoStraightToTheTv() {
        val stream = JSONObject().put("url", "https://cdn.example/movie.mp4").put(
            "subtitles",
            JSONArray()
                .put(JSONObject().put("url", "https://subs.example/en.vtt").put("lang", "eng").put("label", "English"))
                .put(JSONObject().put("url", "https://subs.example/en.srt").put("lang", "eng"))
                .put(JSONObject().put("url", "https://subs.example/fr.vtt").put("lang", "fre")),
        )
        val links = CastSubtitleLinks(stream)
        assertEquals("a listed one makes the TV ask for CORS headers", emptyList<Any>(), links.tracks(CastMade(null)))
        val french = links.tracks(CastMade("https://subs.example/fr.vtt"))
        assertEquals(listOf(1L to false, 2L to true), french.map { it.id to it.active })
        assertEquals("the same id for the same subtitle", 1L, links.tracks(CastMade("https://subs.example/en.vtt")).single { it.active }.id)
        CastSubtitleList.add(stream, JSONArray("""[{"url":"https://subs.example/late.vtt","lang":"spa","label":"Spanish"}]"""))
        assertEquals("Spanish", links.tracks(CastMade("https://subs.example/late.vtt")).single { it.active }.name)
        assertTrue("one a TV can't show", links.tracks(CastMade("https://subs.example/en.srt")).none { it.active })
    }
}
