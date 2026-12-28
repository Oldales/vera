package com.notdxbi.dxbi.tv.phone.ui.cast

import com.notdxbi.dxbi.tv.playback.CastChoice
import com.notdxbi.dxbi.tv.playback.CastNext
import com.notdxbi.dxbi.tv.playback.CastPending
import com.notdxbi.dxbi.tv.playback.CastSkip
import com.notdxbi.dxbi.tv.playback.CastAudio
import com.notdxbi.dxbi.tv.playback.CastSubtitle
import com.notdxbi.dxbi.tv.playback.MenuLanguage
import com.notdxbi.dxbi.tv.playback.CastTitle
import com.notdxbi.dxbi.tv.playback.CastTransition
import com.notdxbi.dxbi.tv.playback.CastUiState
import com.notdxbi.dxbi.tv.playback.VeraQuality
import com.notdxbi.dxbi.tv.playback.VeraSubtitles
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CastRulesTest {
    private val playing = CastUiState(
        connection = CastUiState.Connection.CONNECTED,
        deviceName = "Living Room TV",
        playback = CastUiState.Playback.PLAYING,
        title = CastTitle("The Glass Harbor", "S1 E3 · Low Tide", null),
        positionMs = 862_000,
        durationMs = 2_890_000,
        skips = listOf(CastSkip("intro", 86_700, 216_750), CastSkip("credits", 2_658_800, 2_890_000)),
        creditsAtMs = 2_658_800,
        next = CastNext("High Water", "S1 E4"),
    )
    private fun moving(kind: CastTransition.Kind, step: CastTransition.Step, error: String? = null) =
        playing.copy(transition = CastTransition(kind, step, error))
    private val ends: (Long) -> String = { "at $it" }

    // ---- which state shows what ----

    @Test fun `a lost connection comes before everything else`() {
        val s = moving(CastTransition.Kind.NEXT, CastTransition.Step.FAILED).copy(connection = CastUiState.Connection.RECONNECTING, error = "x")
        assertEquals(CastStage.RECONNECTING, CastRules.stage(s))
        assertEquals("Reconnecting to Living Room TV…", CastRules.words(s)!!.title)
        assertTrue(CastRules.words(s)!!.asks.isEmpty())
    }

    @Test fun `looking for the next episode while the last one still plays covers the picture`() {
        val s = moving(CastTransition.Kind.NEXT, CastTransition.Step.LOOKING)
        assertEquals("Looking for S1 · E4…", CastRules.words(s)!!.title)
        assertEquals("", CastRules.words(s)!!.sub)
        assertEquals("Up next", CastRules.middle(s, 0, 0, ends))
        val longer = moving(CastTransition.Kind.NEXT, CastTransition.Step.STILL_LOOKING)
        assertEquals("This is taking longer than usual", CastRules.words(longer)!!.sub)
        assertEquals(listOf(CastAsk.CANCEL_LOOKING), CastRules.words(longer)!!.asks)
    }

    @Test fun `another stream and a spare say so`() {
        assertEquals("Switching stream…", CastRules.words(moving(CastTransition.Kind.STREAM, CastTransition.Step.LOOKING))!!.title)
        assertEquals("Trying another stream…", CastRules.words(moving(CastTransition.Kind.SPARE, CastTransition.Step.LOOKING))!!.title)
        assertEquals("Switching…", CastRules.middle(moving(CastTransition.Kind.SPARE, CastTransition.Step.LOOKING), 0, 0, ends))
    }

    @Test fun `a failure offers another stream only when there is one`() {
        val s = moving(CastTransition.Kind.STREAM, CastTransition.Step.FAILED, "The TV couldn't load this stream.")
        assertEquals("Couldn't play on Living Room TV", CastRules.words(s)!!.title)
        assertEquals("The TV couldn't load this stream.", CastRules.words(s)!!.sub)
        assertEquals(listOf(CastAsk.RETRY), CastRules.words(s)!!.asks)
        val streams = listOf(VeraQuality("a", "4K", "", true), VeraQuality("b", "1080p", "", false))
        assertEquals(listOf(CastAsk.RETRY, CastAsk.SWITCH_STREAM), CastRules.words(s.copy(streams = streams))!!.asks)
        assertEquals("Stopped", CastRules.middle(s, 0, 0, ends))
        // (those are the streams of the episode that is over)
        assertEquals(listOf(CastAsk.RETRY), CastRules.words(moving(CastTransition.Kind.NEXT, CastTransition.Step.FAILED).copy(streams = streams))!!.asks)
    }

    @Test fun `the sheet is only open while its rows do something`() {
        val all = CastPage.entries.toSet()
        fun open(s: CastUiState) = all.filter { CastRules.allows(it, s) }.toSet()
        val s = playing.copy(speedSupported = true, streams = listOf(VeraQuality("a", "4K", "", true), VeraQuality("b", "1080p", "", false)))
        assertEquals(all, open(s))
        assertEquals("while other subtitles or another sound come too", all, open(s.copy(changingAudio = true, standsStill = true)))
        assertEquals(all - CastPage.SPEED - CastPage.NEXT, open(s.copy(speedSupported = false, next = null)))
        val device = setOf(CastPage.DEVICE)
        assertEquals(device, open(s.copy(connection = CastUiState.Connection.RECONNECTING)))
        assertEquals(device, open(s.copy(playback = CastUiState.Playback.STARTING)))
        assertEquals(device, open(s.copy(controlsOnly = true)))
        for (step in listOf(CastTransition.Step.LOOKING, CastTransition.Step.STILL_LOOKING)) {
            assertEquals(device, open(s.copy(transition = CastTransition(CastTransition.Kind.NEXT, step))))
        }
        val failed = CastTransition.Step.FAILED
        assertEquals(device + CastPage.STREAMS, open(s.copy(transition = CastTransition(CastTransition.Kind.SPARE, failed))))
        assertEquals(device, open(s.copy(transition = CastTransition(CastTransition.Kind.NEXT, failed))))
    }

    @Test fun `opened from the notification it waits long for the first picture only`() {
        CastScreens.show(waitMs = 15_000)
        assertEquals(15_000L, CastScreens.graceMs(shown = false))
        assertEquals("the cast ended while it was open", 600L, CastScreens.graceMs(shown = true))
        CastScreens.show()
        assertEquals(600L, CastScreens.graceMs(shown = false))
        CastScreens.hide()
    }

    @Test fun `starting through the phone says what it waits for`() {
        val s = playing.copy(playback = CastUiState.Playback.STARTING)
        assertEquals("", CastRules.words(s)!!.sub)
        assertEquals("Preparing the video…", CastRules.words(s.copy(throughPhone = true))!!.sub)
        assertEquals(listOf(CastAsk.CANCEL_START), CastRules.words(s)!!.asks)
    }

    @Test fun `a cast that ended with an error still shows, one that just ended doesn't`() {
        val over = CastUiState(connection = CastUiState.Connection.CONNECTED, deviceName = "TV")
        assertEquals(CastStage.NONE, CastRules.stage(over))
        assertFalse(CastRules.shows(over))
        assertEquals(CastStage.FAILED, CastRules.stage(over.copy(error = "The TV stopped.")))
        // (with nothing left to try again it's the notice that tells, not an empty screen)
        assertFalse(CastRules.shows(over.copy(error = "The TV stopped.")))
        assertTrue(CastRules.shows(playing.copy(playback = CastUiState.Playback.NOTHING, error = "The TV stopped.")))
    }

    @Test fun `the small line goes by what matters most`() {
        val all = playing.copy(subtitlesFailed = true, changingSubtitles = true, controlsOnly = true, checking = true, playback = CastUiState.Playback.BUFFERING)
        assertEquals(CastLine.SUBTITLES_FAILED, CastRules.line(all))
        assertEquals(CastLine.SUBTITLES, CastRules.line(all.copy(subtitlesFailed = false)))
        assertEquals(CastLine.CONTROLS_ONLY, CastRules.line(all.copy(subtitlesFailed = false, changingSubtitles = false)))
        assertEquals(CastLine.SOUND, CastRules.line(playing.copy(changingAudio = true)))
        assertEquals(CastLine.SOUND, CastRules.line(playing.copy(changingAudio = true, standsStill = true, playback = CastUiState.Playback.PAUSED)))
        assertEquals(CastLine.CHECKING, CastRules.line(playing.copy(checking = true)))
        assertEquals(CastLine.BUFFERING, CastRules.line(playing.copy(playback = CastUiState.Playback.BUFFERING)))
        assertNull(CastRules.line(playing))
        assertNull(CastRules.line(all.copy(connection = CastUiState.Connection.RECONNECTING)))
    }

    // ---- times ----

    @Test fun `times have hours only from an hour on`() {
        assertEquals("0:00", CastRules.clock(-5))
        assertEquals("14:22", CastRules.clock(862_999))
        assertEquals("1:14:22", CastRules.clock(4_462_000))
    }

    @Test fun `the end comes sooner at a higher speed`() {
        assertEquals(1_000L + 100_000L, CastRules.endsAtMs(1_000, 0, 100_000, 1.0))
        assertEquals(1_000L + 50_000L, CastRules.endsAtMs(1_000, 0, 100_000, 2.0))
        assertEquals(1_000L, CastRules.endsAtMs(1_000, 120_000, 100_000, 1.0))
    }

    @Test fun `the middle says the part, the pause or the end`() {
        // (30 s on: the clock shows whole minutes, so that is the nearest one)
        assertEquals("ends at ${2_890_000 - 862_000 + 30_000}", CastRules.middle(playing, 862_000, 0, ends))
        assertEquals("Intro · ends at ${2_890_000 - 102_000 + 30_000}", CastRules.middle(playing, 102_000, 0, ends))
        assertEquals("Paused", CastRules.middle(playing.copy(playback = CastUiState.Playback.PAUSED), 0, 0, ends))
        assertEquals("", CastRules.middle(playing.copy(durationMs = 0, skips = emptyList()), 0, 0, ends))
    }

    @Test fun `the place is spoken in words`() {
        assertEquals("14 minutes 22 seconds of 48 minutes 10 seconds", CastRules.spoken(862_000, 2_890_000))
        assertEquals("1 hour 1 second", CastRules.spoken(3_601_000, 0))
        assertEquals("0 seconds", CastRules.spoken(0, 0))
    }

    // ---- the seek bar ----

    @Test fun `letting go at the end leaves a second, and a drag never goes past the ends`() {
        assertEquals(2_889_000L, CastRules.landing(1.4f, 2_890_000))
        assertEquals(0L, CastRules.landing(-.2f, 2_890_000))
        assertEquals(1_445_000L, CastRules.landing(.5f, 2_890_000))
        assertEquals(0L, CastRules.landing(.5f, 0))
    }

    @Test fun `the bar stays where a finger let go until the video is there, and not for good`() {
        assertEquals("the place is still the one before", 3_000L, CastRules.holdMs(600_000, 60_000))
        assertEquals(3_000L, CastRules.holdMs(60_000, 600_000))
        assertEquals(0L, CastRules.holdMs(600_000, 600_000))
        assertEquals("it plays on", 0L, CastRules.holdMs(600_000, 601_000))
    }

    @Test fun `ten seconds back and forth stay inside the video`() {
        assertEquals(0L, CastRules.jump(4_000, -10_000, 60_000))
        assertEquals(59_000L, CastRules.jump(55_000, 10_000, 60_000))
        assertEquals(14_000L, CastRules.jump(4_000, 10_000, 0))
    }

    @Test fun `the bar is cut at the intro and the credits`() {
        val pieces = CastRules.pieces(playing, 372f)
        assertEquals(listOf(false, true, false, true), pieces.map { it.marked })
        assertEquals(.03f, pieces[0].to, .001f)
        assertEquals(.075f, pieces[1].to, .001f)
        assertEquals(.92f, pieces[2].to, .001f)
        assertEquals(1f, pieces.last().to)
        pieces.zipWithNext { a, b -> assertEquals(a.to, b.from) }
    }

    @Test fun `a cut that would leave a dot is left out`() {
        val s = playing.copy(skips = listOf(CastSkip("intro", 5_000, 90_000)), creditsAtMs = 2_885_000)
        val pieces = CastRules.pieces(s, 372f)
        assertEquals(2, pieces.size)
        assertTrue(pieces[0].marked)
        assertEquals(listOf(CastPiece(0f, 1f, false)), CastRules.pieces(playing.copy(durationMs = 0), 372f))
    }

    @Test fun `a film's credits are one piece`() {
        val s = playing.copy(skips = emptyList())
        assertEquals(listOf(false, true), CastRules.pieces(s, 372f).map { it.marked })
    }

    // ---- skipping ----

    @Test fun `the pill comes with its part and goes before its end`() {
        assertNull(CastRules.offer(playing, 80_000))
        assertEquals(CastSkipOffer.Past("Skip intro", 216_750), CastRules.offer(playing, 102_000))
        assertNull(CastRules.offer(playing, 216_000))
        assertEquals(CastSkipOffer.Next, CastRules.offer(playing, 2_700_000))
        assertNull(CastRules.offer(playing.copy(next = null), 2_700_000))
        assertNull(CastRules.offer(playing.copy(playback = CastUiState.Playback.STARTING), 102_000))
        assertNull(CastRules.offer(playing.copy(controlsOnly = true), 102_000))
    }

    @Test fun `credits with a scene after them can be skipped without a next episode`() {
        val s = playing.copy(next = null, creditsAtMs = null, skips = listOf(CastSkip("credits", 2_000_000, 2_500_000)))
        assertEquals(CastSkipOffer.Past("Skip outro", 2_500_000), CastRules.offer(s, 2_100_000))
    }

    // ---- words of a title ----

    @Test fun `an episode reads the same however the page wrote it`() {
        assertEquals("S1 · E3 · Low Tide", CastRules.episode("S1 E3 · Low Tide"))
        assertEquals("S1 · E3 · Low Tide", CastRules.episode("S1 · E3 · Low Tide"))
        assertEquals("S2 · E10", CastRules.episode("S2 E10"))
        assertEquals("Part one", CastRules.episode("Part one"))
        assertEquals("S1 · E4 · High Water", CastRules.nextTitle(playing.next!!))
    }

    @Test fun `a video without a title is still called something`() {
        assertEquals("The Glass Harbor", CastRules.title(playing))
        assertEquals("Open cast controls for The Glass Harbor", CastRules.opens(playing))
        assertEquals("Connected · The Glass Harbor", CastRules.connection(playing))
        for (title in listOf(null, CastTitle(" ", "", null))) {
            val s = playing.copy(title = title, controlsOnly = true)
            assertEquals("Playing on Living Room TV", CastRules.title(s))
            assertEquals("Open cast controls. Playing on Living Room TV", CastRules.opens(s))
            assertEquals("Connected", CastRules.connection(s))
            assertEquals("Reconnecting", CastRules.connection(s.copy(connection = CastUiState.Connection.RECONNECTING)))
        }
        assertEquals("Playing on your TV", CastRules.title(playing.copy(title = null, deviceName = null)))
    }

    @Test fun `the bar over the tabs`() {
        assertEquals("Living Room TV · S1 · E3", CastRules.barLine(playing, 0))
        assertEquals("Paused · Living Room TV", CastRules.barLine(playing.copy(playback = CastUiState.Playback.PAUSED), 0))
        assertEquals("Reconnecting to Living Room TV…", CastRules.barLine(playing.copy(connection = CastUiState.Connection.RECONNECTING), 0))
        assertEquals("Living Room TV · 1:14:22", CastRules.barLine(playing.copy(title = CastTitle("Film", "", null)), 4_462_000))
    }

    // ---- subtitles ----

    private fun sub(url: String, name: String, language: String?, detail: String = "x", source: Int = VeraSubtitles.FROM_ADDON) =
        CastSubtitle(url, name, language, source, detail)
    private val subs = listOf(
        sub("es", "Spanish", "spa"), sub("en2", "English", "eng"), sub("fr", "French", "fre"), sub("en", "English", "eng"), sub("sdh", "English (SDH)", "eng"),
    )

    private fun menu(subtitles: List<CastSubtitle>, best: String?) = CastRules.subtitleMenu(subtitles, best, listOf("en"))
    private fun versions(row: MenuLanguage<*>) = row.versions.map { listOf(it.title, it.detail).filter(String::isNotEmpty).joinToString(" | ") }

    @Test fun `subtitles by language, the best one first in its own`() {
        val all = menu(subs, "en")
        assertEquals(listOf("English", "French", "Spanish"), all.map { it.name })
        assertEquals(listOf("en", "en2", "sdh"), all[0].versions.map { it.of.url })
        assertEquals(listOf("x", "x 2", "SDH | x"), versions(all[0]))
        assertEquals("nothing is lost", subs.size, all.sumOf { it.versions.size })
    }

    @Test fun `the menus begin with the viewer's languages, whatever the file or the addons have first`() {
        val stream = org.json.JSONObject("""{"subtitleLanguage":"eng","subtitleLanguage2":"fre","audioLanguage":"eng","originalLanguage":"ja"}""")
        val wanted = com.notdxbi.dxbi.tv.playback.CastLanguages.of(stream, device = "de")
        assertEquals(listOf("eng", "fre", "de"), wanted.subtitles)
        assertEquals(listOf("eng", "ja", "de"), wanted.audio)
        val many = listOf("ara", "dan", "dut", "eng", "fre", "ita", "spa").map { sub(it, it, it) }
        val rows = CastLanguageMenu(wanted.subtitles).rows
        val all = CastRules.subtitleMenu(many, null, wanted.subtitles)
        rows.look(all, null)
        assertEquals(listOf("English", "French"), rows.main(all).map { it.name })
        val sounds = listOf("jpn", "eng").map { CastAudio(it, it, "", it, false) }
        val sound = CastLanguageMenu(wanted.audio).rows
        CastRules.audioMenu(sounds, wanted.audio).let { sound.look(it, "jpn"); assertEquals(listOf("English", "Japanese"), sound.main(it).map { l -> l.name }) }
    }

    @Test fun `without a detail of its own a subtitle says where it's from`() {
        val row = menu(listOf(sub("a", "12345", "eng", detail = "")), null).single()
        assertEquals("English", row.name)
        assertEquals(listOf("From a subtitle addon"), versions(row))
    }

    @Test fun `the switch brings back what was on, else the best one, else the first`() {
        val wanted = listOf("en")
        fun open(best: String?, last: Array<String?> = arrayOf(null)) =
            CastSubtitleMenu(CastLanguageMenu(wanted).apply { rows.look(menu(subs, best), null) }, menu(subs, best), best, last)
        val menu = open("en")
        assertNull(menu.flip(false, "fr"))
        assertEquals("fr", menu.flip(true, null))
        assertEquals("en", open("en").flip(true, null))
        assertEquals("the video before had it", "en", open("en", arrayOf("gone")).flip(true, null))
        assertEquals("en2", open(null).flip(true, null))
    }

    @Test fun `sound by language, what talks about the picture last`() {
        val all = CastRules.audioMenu(
            listOf(
                CastAudio("1", "English · Commentary by the director", "Stereo", "eng", false), CastAudio("2", "English", "5.1 · Dolby Digital", "eng", true),
                CastAudio("3", "French", "Stereo", "fre", false), CastAudio("4", "Track 4", "", null, false),
            ), listOf("eng"),
        )
        assertEquals(listOf("English", "French", "Track 4"), all.map { it.name })
        assertEquals(listOf("5.1 | Dolby Digital", "Commentary by the director | Stereo"), versions(all[0]))
    }

    @Test fun `what was picked for one cast isn't picked for the next`() {
        val film = CastPending(CastTitle("Film", "", null), "TV", subs, best = "en", stream = "1080p", ask = 1)
        assertEquals("en", CastRules.picked(film, null))
        val off = CastPicked(1, null)
        assertNull(CastRules.picked(film, off))
        assertNull("a better one that comes later doesn't take its place", CastRules.picked(film.copy(best = "en2"), off))
        assertEquals("the same film cast again", "en", CastRules.picked(film.copy(ask = 2), off))
    }

    @Test fun `timing and speed as the design writes them`() {
        assertEquals("-0.25 s", CastRules.timing(-250))
        assertEquals("+1.50 s", CastRules.timing(1_500))
        assertEquals("0.00 s", CastRules.timing(0))
        assertEquals(listOf("0.5x", "0.75x", "Normal", "1.25x", "1.5x", "1.75x", "2x"), CastRules.SPEEDS.map(CastRules::speed))
    }

    @Test fun `volume in whole percent`() {
        assertEquals("68%", CastRules.percent(.68, false))
        assertEquals("0%", CastRules.percent(.68, true))
        assertEquals("", CastRules.percent(null, false))
    }

    @Test fun `the layout goes by the screen and the text`() {
        assertEquals(36.dp, CastSizes.of(412.dp, 915.dp, 1f).top)
        assertEquals(28.dp, CastSizes.of(360.dp, 640.dp, 1f).top)
        assertTrue(CastSizes.of(412.dp, 915.dp, 2f).roomy)
        assertEquals(236.dp, CastSizes.of(915.dp, 412.dp, 1f).stillWidth)
        assertEquals(448.dp, CastSizes.of(1280.dp, 800.dp, 1f).stillWidth)
    }
}
