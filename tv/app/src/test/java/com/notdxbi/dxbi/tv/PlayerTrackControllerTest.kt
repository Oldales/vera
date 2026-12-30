package com.notdxbi.dxbi.tv

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.Locale
import com.notdxbi.dxbi.tv.playback.AudioTrackOption
import com.notdxbi.dxbi.tv.playback.PlayerTrackController
import com.notdxbi.dxbi.tv.playback.SavedSubtitles
import com.notdxbi.dxbi.tv.playback.SpokenAudio
import com.notdxbi.dxbi.tv.playback.SubtitleChoice
import com.notdxbi.dxbi.tv.playback.SubtitleFromTv
import com.notdxbi.dxbi.tv.playback.TrackClock
import com.notdxbi.dxbi.tv.playback.TrackPlayerPort
import com.notdxbi.dxbi.tv.playback.TrackPrefs
import com.notdxbi.dxbi.tv.playback.TrackPrefsPort
import com.notdxbi.dxbi.tv.playback.TrackScheduler
import com.notdxbi.dxbi.tv.playback.TrackSnapshot
import com.notdxbi.dxbi.tv.playback.VeraSubtitleStart
import com.notdxbi.dxbi.tv.playback.VeraSubtitles

class PlayerTrackControllerTest {
    private var savedLocale: Locale = Locale.getDefault()

    @Before
    fun setUpLocale() {
        savedLocale = Locale.getDefault()
        Locale.setDefault(Locale.US)
    }

    @After
    fun tearDownLocale() {
        Locale.setDefault(savedLocale)
    }

    private class FakeClock(var nowMs: Long = 0L) : TrackClock {
        override fun elapsedMs(): Long = nowMs
    }

    private class FakeScheduler : TrackScheduler {
        var scheduledDelayMs: Long? = null
        var pendingAction: (() -> Unit)? = null
        var scheduleCount: Int = 0
        var cancelCount: Int = 0

        override fun scheduleOnce(delayMs: Long, action: () -> Unit) {
            scheduledDelayMs = delayMs
            pendingAction = action
            scheduleCount++
        }

        override fun cancel() {
            if (pendingAction != null) cancelCount++
            pendingAction = null
        }

        fun fire() {
            val action = pendingAction ?: return
            pendingAction = null
            action()
        }
    }

    private class FakePrefs(
        var audioLanguage: String? = null,
        var subtitles: String? = null,
    ) : TrackPrefsPort {
        override fun read(): TrackPrefs = TrackPrefs(audioLanguage = audioLanguage, subtitles = subtitles)
        override fun saveAudio(lang: String?) { audioLanguage = lang }
        override fun saveSubtitles(value: String?) { subtitles = value }
    }

    private class FakePlayer(
        var currentSnapshot: TrackSnapshot = TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = false),
    ) : TrackPlayerPort {
        val selectedAudio = mutableListOf<AudioTrackOption>()
        val selectedSubtitles = mutableListOf<SubtitleChoice>()
        val attachedLate = mutableListOf<Pair<SubtitleChoice, List<LateSubtitle>>>()
        var disableSubtitlesCount = 0
        var userSubtitleActionCount = 0
        var stateChangedCount = 0
        val noSubtitlesNotes = mutableListOf<String>()
        var onAttachLateHook: ((SubtitleChoice, List<LateSubtitle>) -> Unit)? = null

        override fun snapshot(): TrackSnapshot = currentSnapshot

        override fun selectAudio(option: AudioTrackOption) {
            selectedAudio += option
            currentSnapshot = currentSnapshot.copy(
                audio = currentSnapshot.audio.map {
                    it.copy(isSelected = it.groupIndex == option.groupIndex && it.trackIndex == option.trackIndex)
                },
            )
        }

        override fun selectSubtitle(choice: SubtitleChoice) {
            selectedSubtitles += choice
            allowed = true
            currentSnapshot = currentSnapshot.copy(
                subtitlesOn = true,
                subtitles = currentSnapshot.subtitles.map {
                    it.copy(isSelected = it.groupIndex == choice.groupIndex && it.trackIndex == choice.trackIndex)
                },
            )
        }

        override fun disableSubtitles() {
            disableSubtitlesCount++
            allowed = false
            currentSnapshot = currentSnapshot.copy(
                subtitlesOn = false,
                subtitles = currentSnapshot.subtitles.map { it.copy(isSelected = false) },
            )
        }

        var allowed = false
        override fun subtitlesAllowed(): Boolean = allowed
        /** The player's own thread hasn't let go of the one that was turned off yet */
        var slow = false
        override fun allowSubtitles(): Boolean {
            if (!slow) allowed = true
            return !slow
        }

        override fun attachLateSubtitle(choice: SubtitleChoice, allLate: List<LateSubtitle>) {
            attachedLate += choice to allLate
            onAttachLateHook?.invoke(choice, allLate)
        }

        override fun onUserSubtitleAction() {
            userSubtitleActionCount++
        }

        override fun onStateChanged() {
            stateChangedCount++
        }

        override fun onNoSubtitles(language: String) {
            noSubtitlesNotes += language
        }
    }

    private fun audio(
        index: Int,
        lang: String?,
        label: String? = null,
        isCommentary: Boolean = false,
        isSelected: Boolean = false,
        isSupported: Boolean = true,
        channels: Int = 6,
        mimeType: String? = "audio/eac3",
    ) = AudioTrackOption(
        id = "a:$index",
        groupIndex = 0,
        trackIndex = index,
        lang = lang,
        label = label,
        channels = channels,
        mimeType = mimeType,
        bitrate = 640_000,
        isCommentary = isCommentary,
        isSelected = isSelected,
        detail = PlayerTrackController.audioDetail(channels, mimeType, isSupported),
        isSupported = isSupported,
    )

    private fun attachedSub(
        index: Int,
        lang: String?,
        label: String? = null,
        id: String? = "$index",
        source: Int = VeraSubtitles.IN_FILE,
        isForced: Boolean = false,
        isSelected: Boolean = false,
    ) = SubtitleChoice(
        id = id,
        groupIndex = 1,
        trackIndex = index,
        lang = lang,
        label = label,
        url = null,
        isForced = isForced,
        isLate = false,
        isSelected = isSelected,
        source = source,
        late = null,
    )

    private fun controller(
        player: FakePlayer,
        prefs: FakePrefs = FakePrefs(),
        clock: FakeClock = FakeClock(0L),
        scheduler: FakeScheduler = FakeScheduler(),
        subtitleLanguage: String = "",
        subtitleLanguage2: String = "",
        audioLanguage: String = "",
        defaultLanguage: String = "en",
        subtitleMenuLanguage: String = "",
        subtitlesStartOff: Boolean = false,
        subtitlesForeign: Boolean = false,
        originalLanguage: String = "",
        fromTv: SubtitleFromTv? = null,
    ) = PlayerTrackController(
        player = player,
        prefs = prefs,
        clock = clock,
        scheduler = scheduler,
        subtitleLanguage = subtitleLanguage,
        subtitleLanguage2 = subtitleLanguage2,
        audioLanguage = audioLanguage,
        subtitleMenuLanguage = subtitleMenuLanguage,
        subtitlesStartOff = subtitlesStartOff,
        subtitlesForeign = subtitlesForeign,
        originalLanguage = originalLanguage,
        fromTv = fromTv,
        defaultLanguageProvider = { defaultLanguage },
    )

    private fun lateChoiceAttached(late: LateSubtitle, index: Int, isSelected: Boolean) =
        attachedSub(index, late.lang, late.label, id = "$index:${VeraSubtitles.lateId(late)}", source = VeraSubtitles.lateSource(late.source), isSelected = isSelected)

    // -----------------------------------------------------------------------------------------------
    // A video that comes back from the TV

    /** The very subtitle the TV showed, not another that fits as well, and off when it showed none */
    @Test
    fun backFromTheTvSubtitlesAreAsTheyWereThere() {
        val first = attachedSub(0, "en", "English", id = "1:addon:0", source = VeraSubtitles.FROM_ADDON, isSelected = true)
        val second = attachedSub(1, "en", "English", id = "2:addon:1", source = VeraSubtitles.FROM_ADDON)
        fun played(fromTv: SubtitleFromTv?) = FakePlayer(TrackSnapshot(emptyList(), listOf(first, second), subtitlesOn = true)).also {
            controller(it, FakePrefs(subtitles = "on:en|addon"), subtitleLanguage = "eng", fromTv = fromTv).onTracksChanged()
        }
        assertEquals(emptyList<SubtitleChoice>(), played(null).selectedSubtitles)
        assertEquals(listOf(second), played(SubtitleFromTv("addon:1")).selectedSubtitles)
        assertEquals(1, played(SubtitleFromTv(null)).disableSubtitlesCount)
        val gone = played(SubtitleFromTv("addon:7"))
        assertEquals("as without the TV", listOf(0, 0), listOf(gone.selectedSubtitles.size, gone.disableSubtitlesCount))
        // (files the player has no tracks for)
        val files = listOf(LateSubtitle("https://subs/1.srt", "en", "English", start = true), LateSubtitle("https://subs/2.srt", "en", "English 2"))
        val player = FakePlayer()
        val c = controller(player, FakePrefs(subtitles = "on:en|addon"), subtitleLanguage = "eng", fromTv = SubtitleFromTv("addon:1", VeraSubtitles.lateId(files[1])))
        c.onLateSubtitlesUpdated(files)
        player.currentSnapshot = TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = true)
        c.onTracksChanged()
        assertEquals(listOf(files[1]), player.attachedLate.map { it.first.late })
    }

    // -----------------------------------------------------------------------------------------------
    // The file the page picked to start with, which the player has no track for (SubtitleAutoSpec's `startsWith`)

    private val pageEn = LateSubtitle("https://subs/en.srt", "eng", "English", start = true)
    private val pageEn2 = LateSubtitle("https://subs/en2.srt", "eng", "English 2")

    /** Which of the files is turned on once the video's own tracks are known */
    private fun startsWith(own: List<SubtitleChoice>, files: List<LateSubtitle>, saved: String? = null, second: String = ""): List<LateSubtitle?> {
        val player = FakePlayer()
        val c = controller(player, FakePrefs(subtitles = saved), subtitleLanguage = "eng", subtitleLanguage2 = second)
        c.onLateSubtitlesUpdated(files)
        assertEquals("not before the video is there", 0, player.attachedLate.size)
        player.currentSnapshot = TrackSnapshot(emptyList(), own, subtitlesOn = own.any { it.isSelected }, hasAnyTracks = true)
        c.onTracksChanged()
        c.onTracksChanged()
        return player.attachedLate.map { it.first.late }
    }

    @Test
    fun theFileToStartWithIsTurnedOnOnceTheVideoIsThere() {
        assertEquals("not just any in that language", listOf(pageEn), startsWith(emptyList(), listOf(pageEn2, pageEn)))
        val german = attachedSub(0, "ger", "German", isSelected = true)
        assertEquals(listOf(pageEn), startsWith(listOf(german), listOf(pageEn)))
        val signs = attachedSub(0, "eng", "Signs & Songs", isSelected = true)
        assertEquals(listOf(pageEn), startsWith(listOf(signs), listOf(pageEn)))
        // the video's own in that language: Media3 took the marked file, unless the video marks its own as well
        val own = attachedSub(0, "eng", "English", isSelected = true)
        assertEquals(listOf(pageEn), startsWith(listOf(own), listOf(pageEn)))
        assertEquals(emptyList<LateSubtitle>(), startsWith(listOf(own.copy(isDefault = true)), listOf(pageEn)))
    }

    @Test
    fun theFileToStartWithGivesWayToWhatTheTitleRemembers() {
        assertEquals("off stays off", emptyList<LateSubtitle>(), startsWith(emptyList(), listOf(pageEn), saved = "off"))
        val french = LateSubtitle("https://subs/fr.srt", "fre", "French")
        assertEquals(listOf(french), startsWith(emptyList(), listOf(pageEn, french), saved = "on:fre|addon"))
        val own = attachedSub(0, "eng", "English", isSelected = true)
        assertEquals("the viewer's was the video's own", emptyList<LateSubtitle>(), startsWith(listOf(own), listOf(pageEn), saved = "on:eng|file"))
    }

    @Test
    fun aFileToStartWithInTheSecondLanguageShowsAtOnceUntilTheFirstComes() {
        val french = LateSubtitle("https://subs/fr.srt", "fre", "French", start = true)
        assertEquals(listOf(french), startsWith(emptyList(), listOf(french), second = "fre"))
        val signs = attachedSub(0, "eng", "Signs & Songs", isSelected = true)
        assertEquals("signs in the first are there: it waits", emptyList<LateSubtitle>(), startsWith(listOf(signs), listOf(french), second = "fre"))

        val player = FakePlayer()
        val c = controller(player, subtitleLanguage = "eng", subtitleLanguage2 = "fre")
        c.onLateSubtitlesUpdated(listOf(french))
        player.currentSnapshot = TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = true)
        c.onTracksChanged()
        player.currentSnapshot = TrackSnapshot(emptyList(), listOf(lateChoiceAttached(french, 0, isSelected = true)), subtitlesOn = true)
        c.onTracksChanged()
        c.onLateSubtitlesUpdated(listOf(french, pageEn2))
        assertEquals(listOf(french, pageEn2), player.attachedLate.map { it.first.late })
    }

    @Test
    fun whenTheFileToStartWithCantBeHadAnotherInThatLanguageShows() {
        val player = FakePlayer()
        val clock = FakeClock()
        val timer = FakeScheduler()
        val c = controller(player, clock = clock, scheduler = timer, subtitleLanguage = "eng")
        c.onLateSubtitlesUpdated(listOf(pageEn, pageEn2))
        player.currentSnapshot = TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = true)
        c.onTracksChanged()
        assertEquals(listOf(pageEn), player.attachedLate.map { it.first.late })
        assertTrue("another is on its way", c.onLateSubtitleFailed(pageEn))
        assertEquals(listOf(pageEn, pageEn2), player.attachedLate.map { it.first.late })
        assertFalse("none left", c.onLateSubtitleFailed(pageEn2))
        c.onTracksChanged()
        assertEquals("neither is tried again", 2, player.attachedLate.size)
        assertEquals("the viewer still can", 2, c.subtitleChoices().size)
        // the wait goes on: one that comes now still shows, and that fails too
        val pageEn3 = LateSubtitle("https://subs/en3.srt", "eng", "English 3")
        c.onLateSubtitlesUpdated(listOf(pageEn, pageEn2, pageEn3))
        assertEquals(pageEn3, player.attachedLate.last().first.late)
        assertFalse(c.onLateSubtitleFailed(pageEn3))
        clock.nowMs = PlayerTrackController.SUBTITLE_WAIT_MS + PlayerTrackController.SUBTITLE_WAIT_GRACE_MS
        timer.fire()
        assertEquals("the viewer hears of it once", listOf("eng"), player.noSubtitlesNotes)
        assertEquals(3, player.attachedLate.size)
        assertEquals("and by hand it's asked for again", PlayerTrackController.ToggleSubtitleResult.TURNED_ON, c.toggleSubtitles())
        assertEquals(4, player.attachedLate.size)
    }

    @Test
    fun aFileOfAnotherKindThatCantBeHadIsntAskedForAgainAndAgain() {
        val player = FakePlayer()
        val clock = FakeClock()
        val timer = FakeScheduler()
        // (the title remembers one in the file, so an addon's isn't quite it)
        val c = controller(player, FakePrefs(subtitles = "on:eng|file"), clock = clock, scheduler = timer, subtitleLanguage = "eng")
        c.onLateSubtitlesUpdated(listOf(pageEn2))
        player.currentSnapshot = TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = true)
        c.onTracksChanged()
        assertEquals(1, player.attachedLate.size)
        assertFalse(c.onLateSubtitleFailed(pageEn2))
        repeat(3) {
            clock.nowMs += PlayerTrackController.SUBTITLE_WAIT_MS + PlayerTrackController.SUBTITLE_WAIT_GRACE_MS
            timer.fire()
            c.onTracksChanged()
        }
        assertEquals(1, player.attachedLate.size)
    }

    @Test
    fun aFileTheViewerPickedThatCantBeHadStartsNothingElse() {
        val player = FakePlayer(TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = true))
        val c = controller(player, subtitleLanguage = "eng")
        c.onLateSubtitlesUpdated(listOf(pageEn, pageEn2))
        c.pickSubtitle(c.subtitleChoices().single { it.late == pageEn2 })
        val asked = player.attachedLate.size
        assertFalse(c.onLateSubtitleFailed(pageEn2))
        assertEquals(asked, player.attachedLate.size)
    }

    @Test
    fun everyFileIsInTheMenuOnceWithTheOneThatShowsMarked() {
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(lateChoiceAttached(pageEn, 0, isSelected = true)), subtitlesOn = true))
        val c = controller(player, subtitleLanguage = "eng")
        c.onLateSubtitlesUpdated(listOf(pageEn, pageEn2))
        assertEquals(listOf("English" to true, "English 2" to false), c.subtitleChoices().map { it.label to it.isSelected })
    }

    // -----------------------------------------------------------------------------------------------
    // Audio restoration & commentary avoidance

    @Test
    fun savedAudioLanguageSelectsNonCommentarySupportedTrackAcrossIsoCodes() {
        val en = audio(0, "en", "English", isSelected = true)
        val jaUnsupported = audio(1, "jpn", "Japanese TrueHD", isSupported = false)
        val jaCommentary = audio(2, "jpn", "Director's Commentary")
        val jaMain = audio(3, "jpn", "Japanese")
        val player = FakePlayer(TrackSnapshot(listOf(en, jaUnsupported, jaCommentary, jaMain), emptyList(), subtitlesOn = false))
        val prefs = FakePrefs(audioLanguage = "ja")
        val c = controller(player, prefs)

        c.onTracksChanged()

        assertEquals(listOf(jaMain), player.selectedAudio)
    }

    @Test
    fun commentaryAvoidanceByLabelSwitchesToMainTrackInSameLanguage() {
        val comment = audio(0, "en", "Director Commentary", isSelected = true)
        val main = audio(1, "eng", "English 5.1")
        val spanish = audio(2, "es", "Spanish")
        val player = FakePlayer(TrackSnapshot(listOf(comment, main, spanish), emptyList(), subtitlesOn = false))
        val c = controller(player)

        c.onTracksChanged()

        assertEquals(listOf(main), player.selectedAudio)
    }

    @Test
    fun commentaryAvoidanceByRoleFlagSwitchesEvenWithPlainLabel() {
        val comment = audio(0, "en", "English", isCommentary = true, isSelected = true)
        val main = audio(1, "en", "English")
        val player = FakePlayer(TrackSnapshot(listOf(comment, main), emptyList(), subtitlesOn = false))
        val c = controller(player)

        c.onTracksChanged()

        assertEquals(listOf(main), player.selectedAudio)
    }

    @Test
    fun commentaryAvoidanceDoesNotSwitchToDifferentLanguage() {
        val comment = audio(0, "en", "Commentary", isCommentary = true, isSelected = true)
        val french = audio(1, "fr", "French")
        val player = FakePlayer(TrackSnapshot(listOf(comment, french), emptyList(), subtitlesOn = false))
        val c = controller(player)

        c.onTracksChanged()

        assertTrue(player.selectedAudio.isEmpty())
    }

    @Test
    fun commentaryAvoidanceHandlesNullLanguageTracks() {
        val comment = audio(0, null, "Audio Commentary", isSelected = true)
        val main = audio(1, null, "Main Track")
        val player = FakePlayer(TrackSnapshot(listOf(comment, main), emptyList(), subtitlesOn = false))
        val c = controller(player)

        c.onTracksChanged()

        assertEquals(listOf(main), player.selectedAudio)
    }

    @Test
    fun savedAudioLanguageAlreadySelectedDoesNotReselect() {
        val en = audio(0, "en", "English", isSelected = true)
        val player = FakePlayer(TrackSnapshot(listOf(en), emptyList(), subtitlesOn = false))
        val c = controller(player, FakePrefs(audioLanguage = "eng"))

        c.onTracksChanged()

        assertTrue(player.selectedAudio.isEmpty())
    }

    // -----------------------------------------------------------------------------------------------
    // Subtitle restoration: saved "off" and "on:<lang>"

    @Test
    fun savedSubtitlesOffDisablesImmediatelyAndIgnoresLateSubtitles() {
        val en = attachedSub(0, "en", "English", isSelected = true)
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(en), subtitlesOn = true))
        val scheduler = FakeScheduler()
        val c = controller(player, FakePrefs(subtitles = "off"), scheduler = scheduler)

        c.onTracksChanged()
        assertEquals(1, player.disableSubtitlesCount)
        assertNull(scheduler.pendingAction)

        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en.srt", "en", "English")))
        assertTrue(player.attachedLate.isEmpty())
        assertTrue(player.selectedSubtitles.isEmpty())
    }

    @Test
    fun savedSubtitlesOnMatchesAttachedLanguageImmediately() {
        val fr = attachedSub(0, "fr", "French")
        val en = attachedSub(1, "en", "English")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(fr, en), subtitlesOn = false))
        val scheduler = FakeScheduler()
        val c = controller(player, FakePrefs(subtitles = "on:eng"), scheduler = scheduler)

        c.onTracksChanged()

        assertEquals(listOf(en), player.selectedSubtitles)
        assertNull(scheduler.pendingAction)
    }

    @Test
    fun anotherCopysSubtitlesArentPickedByThemselvesNorCalledMissing() {
        for ((lang, notes) in listOf("en" to emptyList(), "fr" to listOf("en"))) {
            val player = FakePlayer(TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = true))
            val clock = FakeClock(0L)
            val scheduler = FakeScheduler()
            val c = controller(player, FakePrefs(subtitles = "on:en"), clock = clock, scheduler = scheduler)
            c.onTracksChanged()
            c.onLateSubtitlesUpdated(listOf(LateSubtitle("borrow-sub://1/3", lang, "", source = "copy")))
            clock.nowMs = 15_200L
            scheduler.fire()
            assertEquals(notes, player.noSubtitlesNotes)
            assertTrue(player.attachedLate.isEmpty())
        }
    }

    @Test
    fun savedSubtitlesOnNeverFallsBackToAnotherLanguageAndNotesOnceAfterWait() {
        val es = attachedSub(0, "es", "Spanish")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(es), subtitlesOn = false))
        val clock = FakeClock(0L)
        val scheduler = FakeScheduler()
        val c = controller(player, FakePrefs(subtitles = "on:en"), clock = clock, scheduler = scheduler)

        // First track exposure at monotonic t = 0L (also tests zero-timestamp sentinel safety)
        c.onTracksChanged()
        assertTrue(player.selectedSubtitles.isEmpty())
        assertEquals(PlayerTrackController.SUBTITLE_WAIT_MS + PlayerTrackController.SUBTITLE_WAIT_GRACE_MS, scheduler.scheduledDelayMs)

        // At 14,999ms: still waiting for English
        clock.nowMs = 14_999L
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/fr.srt", "fr", "French")))
        assertTrue(player.selectedSubtitles.isEmpty())
        assertTrue(player.attachedLate.isEmpty())

        // At 15,200ms timer fires: no English anywhere, subtitles stay off and the viewer is told once
        clock.nowMs = 15_200L
        scheduler.fire()
        assertTrue(player.selectedSubtitles.isEmpty())
        assertEquals(listOf("en"), player.noSubtitlesNotes)
        c.onTracksChanged()
        assertEquals(listOf("en"), player.noSubtitlesNotes)
    }

    @Test
    fun savedSubtitlesOnPicksLateMatchingLanguageDuringWaitWindow() {
        val es = attachedSub(0, "es", "Spanish")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(es), subtitlesOn = false))
        val clock = FakeClock(1_000L)
        val scheduler = FakeScheduler()
        val c = controller(player, FakePrefs(subtitles = "on:eng"), clock = clock, scheduler = scheduler)

        c.onTracksChanged()
        assertTrue(player.attachedLate.isEmpty())

        clock.nowMs = 3_500L
        val lateEn = LateSubtitle("https://subs/en.srt", "en", "English")
        c.onLateSubtitlesUpdated(listOf(lateEn))

        assertEquals(1, player.attachedLate.size)
        assertEquals("https://subs/en.srt", player.attachedLate[0].first.url)
        assertEquals(listOf(lateEn), player.attachedLate[0].second)
        assertNull(scheduler.pendingAction)
    }

    @Test
    fun savedEnglishTurnsOffAForeignDefaultTrackThenAttachesLateEnglish() {
        val fr = attachedSub(0, "fr", "French", isSelected = true)
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(fr), subtitlesOn = true))
        val clock = FakeClock(5_000L)
        val c = controller(player, FakePrefs(subtitles = "on:en"), clock = clock)

        c.onTracksChanged()
        assertTrue(player.selectedSubtitles.isEmpty())
        assertEquals("the French default track must not show while waiting for English", 1, player.disableSubtitlesCount)
        assertTrue("no note before the wait is over", player.noSubtitlesNotes.isEmpty())

        clock.nowMs = 7_000L
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en.srt", "en", "English")))

        assertEquals(1, player.attachedLate.size)
        assertEquals("https://subs/en.srt", player.attachedLate[0].first.url)
    }

    // -----------------------------------------------------------------------------------------------
    // Subtitle restoration: prefs.subtitles == null

    @Test
    fun nullPrefsWithFullEnglishAlreadyOnKeepsIt() {
        val addonEn = attachedSub(0, "en", "English", id = "addon:0", source = VeraSubtitles.FROM_ADDON, isSelected = true)
        val fileEn = attachedSub(1, "en", "English", id = "1", source = VeraSubtitles.IN_FILE, isSelected = false)
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(addonEn, fileEn), subtitlesOn = true))
        val c = controller(player, subtitleLanguage = "en")

        c.onTracksChanged()
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en2.srt", "en", "English")))

        assertTrue("full English already shows: no switch", player.selectedSubtitles.isEmpty())
        assertTrue(player.attachedLate.isEmpty())
        assertEquals(0, player.disableSubtitlesCount)
    }

    @Test
    fun nullPrefsWithForeignTrackOnSwitchesToLateEnglishOnce() {
        val fr = attachedSub(0, "fr", "French", id = "0", source = VeraSubtitles.IN_FILE, isSelected = true)
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(fr), subtitlesOn = true))
        val c = controller(player, subtitleLanguage = "en")
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en.srt", "en", "English")))

        c.onTracksChanged()
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en2.srt", "en", "English")))

        assertEquals("English replaces the French default track, once", 1, player.attachedLate.size)
        assertTrue(player.selectedSubtitles.isEmpty())
    }

    @Test
    fun nullPrefsWithAutoLanguageMatchesPrimaryImmediatelyAndSecondaryOnlyAfter15s() {
        val secondary = attachedSub(0, "es", "Spanish")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(secondary), subtitlesOn = false))
        val clock = FakeClock(0L)
        val scheduler = FakeScheduler()
        val c = controller(
            player,
            clock = clock,
            scheduler = scheduler,
            subtitleLanguage = "en",
            subtitleLanguage2 = "es",
        )

        c.onTracksChanged()
        assertTrue("secondary must not be picked before 15s", player.selectedSubtitles.isEmpty())

        clock.nowMs = 14_999L
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/de.srt", "de", "German")))
        assertTrue(player.selectedSubtitles.isEmpty())

        clock.nowMs = 15_000L
        scheduler.fire()
        assertEquals(listOf(secondary), player.selectedSubtitles)
    }

    @Test
    fun nullPrefsWithAutoLanguageDoesNotPickUnrelatedLanguageAfter15s() {
        val german = attachedSub(0, "de", "German")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(german), subtitlesOn = false))
        val clock = FakeClock(100L)
        val scheduler = FakeScheduler()
        val c = controller(
            player,
            clock = clock,
            scheduler = scheduler,
            subtitleLanguage = "en",
            subtitleLanguage2 = "es",
        )

        c.onTracksChanged()
        clock.nowMs = 20_000L
        scheduler.fire()

        assertTrue(player.selectedSubtitles.isEmpty())
        assertTrue(player.attachedLate.isEmpty())
    }

    @Test
    fun nullPrefsWithAutoLanguageAttachesLatePrimaryImmediatelyOnVideoOnlyStream() {
        val player = FakePlayer(TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = true))
        val clock = FakeClock(2_000L)
        val c = controller(player, clock = clock, subtitleLanguage = "en")

        c.onTracksChanged()
        val lateEn = LateSubtitle("https://subs/en.srt", "en", "English")
        c.onLateSubtitlesUpdated(listOf(lateEn))

        assertEquals(1, player.attachedLate.size)
        assertEquals("https://subs/en.srt", player.attachedLate[0].first.url)
    }

    // -----------------------------------------------------------------------------------------------
    // subsTouched precedence & synchronous re-entrancy guard

    @Test
    fun subsTouchedOverridesLateArrivalAnd15sTimer() {
        val es = attachedSub(0, "es", "Spanish")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(es), subtitlesOn = false))
        val clock = FakeClock(0L)
        val scheduler = FakeScheduler()
        val prefs = FakePrefs(subtitles = "on:en")
        val c = controller(player, prefs = prefs, clock = clock, scheduler = scheduler)

        // Start waiting for English
        c.onTracksChanged()
        assertTrue(player.selectedSubtitles.isEmpty())

        // User explicitly turns subtitles Off while waiting
        c.disableSubtitles()
        assertEquals("off|on:en", prefs.subtitles)
        assertEquals(1, player.disableSubtitlesCount)
        assertEquals(1, player.userSubtitleActionCount)

        // Late English arrives -> must be ignored
        clock.nowMs = 3_000L
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en.srt", "en", "English")))
        assertTrue(player.attachedLate.isEmpty())

        // 15s timer fires -> must be ignored
        clock.nowMs = 15_200L
        scheduler.fire()
        assertTrue(player.selectedSubtitles.isEmpty())
        assertTrue(player.attachedLate.isEmpty())
    }

    @Test
    fun subsTouchedBeforeTracksArriveStillRestoresAudio() {
        val en = audio(0, "en", "English", isSelected = true)
        val ja = audio(1, "ja", "Japanese")
        val enSub = attachedSub(0, "en", "English")
        val player = FakePlayer(TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = false))
        val prefs = FakePrefs(audioLanguage = "ja", subtitles = "on:en")
        val c = controller(player, prefs = prefs)

        // User touches subtitles before any tracks exist
        c.disableSubtitles()

        // Tracks arrive later: audio must still restore, subtitles must NOT override user's "off"
        player.currentSnapshot = TrackSnapshot(listOf(en, ja), listOf(enSub), subtitlesOn = false)
        c.onTracksChanged()

        assertEquals(listOf(ja), player.selectedAudio)
        assertTrue(player.selectedSubtitles.isEmpty())
    }

    @Test
    fun synchronousReEntryDuringAttachLateSubtitleDoesNotDoubleAttachForSavedPrefs() {
        val player = FakePlayer(TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = true))
        val lateEn = LateSubtitle("https://subs/en.srt", "en", "English")
        val c = controller(player, prefs = FakePrefs(subtitles = "on:en"))
        // Mirrors PlayerActivity.attachLateSubtitlesAndSelect synchronously calling lateSubtitlesUpdated(emptyList())
        player.onAttachLateHook = { _, _ ->
            c.onLateSubtitlesUpdated(emptyList())
        }

        c.onTracksChanged()
        c.onLateSubtitlesUpdated(listOf(lateEn))

        assertEquals(1, player.attachedLate.size)
        assertEquals(listOf(lateEn), player.attachedLate[0].second)
    }

    @Test
    fun synchronousReEntryDuringAttachLateSubtitleDoesNotDoubleAttachForAutoLanguage() {
        val player = FakePlayer(TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = true))
        val lateEn = LateSubtitle("https://subs/en.srt", "en", "English")
        val c = controller(player, subtitleLanguage = "en")
        player.onAttachLateHook = { _, _ ->
            c.onLateSubtitlesUpdated(emptyList())
        }

        c.onTracksChanged()
        c.onLateSubtitlesUpdated(listOf(lateEn))

        assertEquals(1, player.attachedLate.size)
    }

    // -----------------------------------------------------------------------------------------------
    // Phone toggleSubtitles & autoSubs

    @Test
    fun turnedOffAndOnTheyComeBackInTheLanguagePickedByHand() {
        val en = attachedSub(0, "en", "English", isSelected = true)
        val latin = attachedSub(1, "es", "Latin America")
        val spain = attachedSub(2, "es", "Spain")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(en, latin, spain), subtitlesOn = true))
        val prefs = FakePrefs()
        val c = controller(player, prefs = prefs, subtitleLanguage = "en")
        c.pickSubtitle(spain)
        c.toggleSubtitles()
        c.toggleSubtitles()
        assertEquals("the very one, not another in its language", "Spain", player.selectedSubtitles.last().label)
        // Off in the menu does the same, and so does the next episode, which starts without
        c.disableSubtitles()
        assertEquals("off|on:es|file", prefs.subtitles)
        val next = FakePlayer(TrackSnapshot(emptyList(), listOf(en, latin), subtitlesOn = true))
        val later = controller(next, prefs = prefs, subtitleLanguage = "en")
        later.onTracksChanged()
        assertFalse(next.currentSnapshot.subtitlesOn)
        assertEquals("and the menu's best match (a TV has no button for it)", "es", later.topSubtitles().first().lang)
        assertEquals(listOf("es", "en"), later.preferredLanguages().take(2))
        later.toggleSubtitles()
        assertEquals("es", next.selectedSubtitles.last().lang)
        assertEquals("on:es|file", prefs.subtitles)
    }

    @Test
    fun toggleSubtitlesTurnsOffThenBackOnAndHandlesEmptyList() {
        val en = attachedSub(0, "en", "English", isSelected = true)
        val es = attachedSub(1, "es", "Spanish", isSelected = false)
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(en, es), subtitlesOn = true))
        val prefs = FakePrefs()
        val c = controller(player, prefs = prefs, subtitleLanguage = "en")

        assertTrue(c.autoSubs)
        assertEquals(PlayerTrackController.ToggleSubtitleResult.TURNED_OFF, c.toggleSubtitles())
        assertEquals("off|on:en|file", prefs.subtitles)
        assertEquals(1, player.disableSubtitlesCount)

        assertEquals(PlayerTrackController.ToggleSubtitleResult.TURNED_ON, c.toggleSubtitles())
        assertEquals("on:en|file", prefs.subtitles)
        assertEquals(listOf(en.copy(isSelected = false)), player.selectedSubtitles)
        assertTrue(player.currentSnapshot.subtitlesOn)

        // Picking non-top subtitle sets autoSubs = false; picking top sets autoSubs = true
        c.pickSubtitle(es, isAutoPick = false)
        assertFalse(c.autoSubs)
        assertEquals("on:es|file", prefs.subtitles)

        c.pickSubtitle(en, isAutoPick = true)
        assertTrue(c.autoSubs)
        assertEquals("on:en|file", prefs.subtitles)

        // When no subtitles exist, toggle returns NONE_AVAILABLE and preserves prefs
        player.currentSnapshot = TrackSnapshot(emptyList(), emptyList(), subtitlesOn = false, hasAnyTracks = true)
        assertEquals(PlayerTrackController.ToggleSubtitleResult.NONE_AVAILABLE, c.toggleSubtitles())
        assertEquals("on:en|file", prefs.subtitles)
    }

    @Test
    fun toggleOnPrefersTheRememberedKind() {
        val fileEn = attachedSub(0, "en", "English")
        val signsEn = attachedSub(1, "en", "English Signs & Songs")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(fileEn, signsEn), subtitlesOn = false))
        val prefs = FakePrefs(subtitles = "on:en|file|signs")
        val c = controller(player, prefs = prefs, subtitleLanguage = "en")
        c.disableSubtitles()
        prefs.subtitles = "on:en|file|signs"

        assertEquals(PlayerTrackController.ToggleSubtitleResult.TURNED_ON, c.toggleSubtitles())
        assertEquals(listOf(signsEn), player.selectedSubtitles)
        assertEquals("on:en|file|signs", prefs.subtitles)
    }

    // -----------------------------------------------------------------------------------------------
    // Reported symptoms (phone, English): vera/proofs/SubtitleAutoSpec.lean

    @Test
    fun startsInEnglishNotTheFilesForeignDefaultTrack() {
        val esDefault = attachedSub(0, "es", "Spanish", isSelected = true)
        val en = attachedSub(1, "en", "English")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(esDefault, en), subtitlesOn = true))
        val c = controller(player, subtitleLanguage = "en")

        c.onTracksChanged()
        c.onTracksChanged()

        assertEquals(listOf(en), player.selectedSubtitles)
        assertEquals(0, player.disableSubtitlesCount)
    }

    @Test
    fun noEnglishAnywhereTurnsSubtitlesOffAndNotesOnce() {
        val frDefault = attachedSub(0, "fr", "French", isSelected = true)
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(frDefault), subtitlesOn = true))
        val clock = FakeClock(0L)
        val scheduler = FakeScheduler()
        val c = controller(player, clock = clock, scheduler = scheduler, subtitleLanguage = "en")

        c.onTracksChanged()
        assertFalse("off straight away, not French", player.currentSnapshot.subtitlesOn)
        clock.nowMs = 9_000L
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/de.srt", "de", "German")))
        assertTrue(player.attachedLate.isEmpty())

        clock.nowMs = 15_200L
        scheduler.fire()
        c.onTracksChanged()
        assertEquals(listOf("en"), player.noSubtitlesNotes)
        assertTrue(player.selectedSubtitles.isEmpty())
        assertTrue(player.attachedLate.isEmpty())

        // English that comes after the wait still switches in
        clock.nowMs = 30_000L
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en.srt", "en", "English")))
        assertEquals(1, player.attachedLate.size)
    }

    @Test
    fun aManualPickIsNeverChangedLater() {
        val en = attachedSub(0, "en", "English", isSelected = true)
        val es = attachedSub(1, "es", "Spanish")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(en, es), subtitlesOn = true))
        val clock = FakeClock(0L)
        val scheduler = FakeScheduler()
        val prefs = FakePrefs()
        val c = controller(player, prefs = prefs, clock = clock, scheduler = scheduler, subtitleLanguage = "en")
        c.onTracksChanged()

        c.pickSubtitle(es)
        player.selectedSubtitles.clear()
        clock.nowMs = 20_000L
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en.srt", "en", "English")))
        scheduler.fire()
        c.onTracksChanged()

        assertTrue(player.selectedSubtitles.isEmpty())
        assertTrue(player.attachedLate.isEmpty())
        assertEquals("on:es|file", prefs.subtitles)
    }

    @Test
    fun signsOnlyEnglishShowsUntilFullEnglishArrivesThenIsReplacedOnce() {
        val signs = attachedSub(0, "en", "Signs & Songs")
        val ja = attachedSub(1, "ja", "Japanese")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(ja, signs), subtitlesOn = false))
        val clock = FakeClock(0L)
        val c = controller(player, clock = clock, subtitleLanguage = "en")

        c.onTracksChanged()
        assertEquals("signs-only English shows while nothing better is there", listOf(signs), player.selectedSubtitles)

        clock.nowMs = 4_000L
        val full = LateSubtitle("https://subs/en.srt", "en", "English", source = "addon")
        c.onLateSubtitlesUpdated(listOf(full))
        assertEquals(1, player.attachedLate.size)
        assertEquals("https://subs/en.srt", player.attachedLate[0].first.url)

        clock.nowMs = 6_000L
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en-2.srt", "en", "English", source = "addon")))
        assertEquals("replaced once, not again", 1, player.attachedLate.size)
    }

    @Test
    fun fullEnglishInTheFileBeatsSignsOnlyMarkedForced() {
        val forced = attachedSub(0, "en", "English", isForced = true)
        val full = attachedSub(1, "en", "English SDH")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(forced, full), subtitlesOn = false))
        val c = controller(player, subtitleLanguage = "en")

        c.onTracksChanged()

        assertEquals(listOf(full), player.selectedSubtitles)
    }

    @Test
    fun rememberedAddonKindWaitsForTheAddonOverTheFilesTrack() {
        val fileEn = attachedSub(0, "en", "English")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(fileEn), subtitlesOn = false))
        val clock = FakeClock(0L)
        val c = controller(player, prefs = FakePrefs(subtitles = "on:en|addon"), clock = clock, subtitleLanguage = "en")

        c.onTracksChanged()
        assertEquals("the file's English shows while the addon's is not there", listOf(fileEn), player.selectedSubtitles)

        clock.nowMs = 3_000L
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en.srt", "en", "English", source = "addon")))
        assertEquals(1, player.attachedLate.size)
    }

    @Test
    fun aLateSubtitleBeingAddedIsNotUndoneByInBetweenTracks() {
        val frDefault = attachedSub(0, "fr", "French", isSelected = true)
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(frDefault), subtitlesOn = true))
        val c = controller(player, subtitleLanguage = "en")
        c.onTracksChanged()
        assertEquals(1, player.disableSubtitlesCount)
        // The player re-enables the French default while it rebuilds; signs-only English is the best there is
        val late = LateSubtitle("https://subs/en-forced.srt", "en", "English Forced", source = "addon")
        player.onAttachLateHook = { _, _ -> c.onLateSubtitlesUpdated(emptyList()) }
        c.onLateSubtitlesUpdated(listOf(late))
        assertEquals(1, player.attachedLate.size)

        // In between: the old tracks, then the new ones with French still selected and the late one unselected
        player.currentSnapshot = TrackSnapshot(emptyList(), listOf(frDefault), subtitlesOn = true)
        c.onTracksChanged()
        val attachedUnselected = lateChoiceAttached(late, 1, isSelected = false)
        player.currentSnapshot = TrackSnapshot(emptyList(), listOf(frDefault, attachedUnselected), subtitlesOn = true)
        c.onTracksChanged()
        assertEquals("no step while the player selects it", 1, player.disableSubtitlesCount)

        // Then the player selects it: signs-only English beats nothing, so it stays
        player.currentSnapshot = TrackSnapshot(emptyList(), listOf(frDefault.copy(isSelected = false), attachedUnselected.copy(isSelected = true)), subtitlesOn = true)
        c.onTracksChanged()
        assertEquals(1, player.disableSubtitlesCount)
        assertTrue(player.selectedSubtitles.isEmpty())
    }

    @Test
    fun startOffWithNothingRememberedTurnsTheDefaultTrackOff() {
        val enDefault = attachedSub(0, "en", "English", isSelected = true)
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(enDefault), subtitlesOn = true))
        val c = controller(player, subtitleLanguage = "", subtitleMenuLanguage = "en", subtitlesStartOff = true)

        c.onTracksChanged()
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en.srt", "en", "English")))

        assertFalse(player.currentSnapshot.subtitlesOn)
        assertTrue(player.attachedLate.isEmpty())
        assertTrue(player.noSubtitlesNotes.isEmpty())
    }

    @Test
    fun startOffStillRestoresSubtitlesRememberedOnForThisTitle() {
        val en = attachedSub(0, "en", "English")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(en), subtitlesOn = false))
        val c = controller(player, prefs = FakePrefs(subtitles = "on:en|file"), subtitleLanguage = "", subtitlesStartOff = true)

        c.onTracksChanged()

        assertEquals(listOf(en), player.selectedSubtitles)
    }

    @Test
    fun startOffKeepsSubtitlesOffWhenThePlayerTurnsOneOnLaterUntilTheViewerActs() {
        val enAudio = audio(0, "en", "English", isSelected = true)
        val jaAudio = audio(1, "ja", "Japanese")
        val en = attachedSub(0, "en", "English")
        val player = FakePlayer(TrackSnapshot(listOf(enAudio, jaAudio), listOf(en), subtitlesOn = false))
        val c = controller(player, prefs = FakePrefs(audioLanguage = "ja"), subtitleLanguage = "", subtitleMenuLanguage = "en", subtitlesStartOff = true)

        c.onTracksChanged()
        assertEquals(listOf(jaAudio), player.selectedAudio)
        assertEquals(0, player.disableSubtitlesCount)

        // A later track event: the player has selected the English subtitle on its own
        player.currentSnapshot = player.currentSnapshot.copy(subtitlesOn = true, subtitles = listOf(en.copy(isSelected = true)))
        c.onTracksChanged()
        assertFalse(player.currentSnapshot.subtitlesOn)
        assertEquals(1, player.disableSubtitlesCount)
        assertEquals("audio is restored once, not again", listOf(jaAudio), player.selectedAudio)
        assertTrue(player.currentSnapshot.audio.first { it.lang == "ja" }.isSelected)

        // Once the viewer turns them on, they stay on
        assertEquals(PlayerTrackController.ToggleSubtitleResult.TURNED_ON, c.toggleSubtitles())
        c.onTracksChanged()
        assertTrue(player.currentSnapshot.subtitlesOn)
        assertEquals(1, player.disableSubtitlesCount)
    }

    @Test
    fun toggleWithStartOffUsesStremiosSubtitleLanguage() {
        val es = attachedSub(0, "es", "Spanish")
        val en = attachedSub(1, "en", "English")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(es, en), subtitlesOn = false))
        val prefs = FakePrefs()
        val c = controller(player, prefs = prefs, subtitleLanguage = "", subtitleMenuLanguage = "en", subtitlesStartOff = true)
        c.onTracksChanged()
        assertTrue(player.selectedSubtitles.isEmpty())

        assertEquals(PlayerTrackController.ToggleSubtitleResult.TURNED_ON, c.toggleSubtitles())
        assertEquals(listOf(en), player.selectedSubtitles)
        assertEquals("on:en|file", prefs.subtitles)
    }

    @Test
    fun signsOnlyShowsAtOnceThenTheSecondLanguageThenFullEnglish() {
        val signs = attachedSub(0, "en", "Signs & Songs")
        val es = attachedSub(1, "es", "Spanish")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(signs, es), subtitlesOn = false))
        val clock = FakeClock(0L)
        val scheduler = FakeScheduler()
        val c = controller(player, clock = clock, scheduler = scheduler, subtitleLanguage = "en", subtitleLanguage2 = "es")

        c.onTracksChanged()
        assertEquals("signs-only English shows at once", listOf(signs), player.selectedSubtitles)

        clock.nowMs = 5_000L
        c.onTracksChanged()
        assertEquals("the second language waits for addons", listOf(signs), player.selectedSubtitles)

        clock.nowMs = 15_200L
        scheduler.fire()
        assertEquals("full Spanish replaces signs-only English after the wait", listOf(signs, es), player.selectedSubtitles)
        c.onTracksChanged()
        assertEquals("never back to signs", listOf(signs, es), player.selectedSubtitles)

        clock.nowMs = 20_000L
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en.srt", "en", "English", source = "addon")))
        assertEquals("full English replaces Spanish", 1, player.attachedLate.size)
        assertEquals("https://subs/en.srt", player.attachedLate[0].first.url)
        assertEquals(0, player.disableSubtitlesCount)
    }

    @Test
    fun aRememberedFullEnglishKeepsSignsOnlyOverTheSecondLanguage() {
        val signs = attachedSub(0, "en", "Signs & Songs")
        val es = attachedSub(1, "es", "Spanish")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(signs, es), subtitlesOn = false))
        val clock = FakeClock(0L)
        val scheduler = FakeScheduler()
        val c = controller(player, prefs = FakePrefs(subtitles = "on:en|file"), clock = clock, scheduler = scheduler, subtitleLanguage = "en", subtitleLanguage2 = "es")

        c.onTracksChanged()
        clock.nowMs = 15_200L
        scheduler.fire()
        c.onTracksChanged()

        assertEquals(listOf(signs), player.selectedSubtitles)
    }

    @Test
    fun aShowRememberedAsSignsKeepsSigns() {
        val signs = attachedSub(0, "en", "Signs & Songs")
        val full = attachedSub(1, "en", "English")
        val es = attachedSub(2, "es", "Spanish")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(full, signs, es), subtitlesOn = false))
        val clock = FakeClock(0L)
        val scheduler = FakeScheduler()
        val c = controller(player, prefs = FakePrefs(subtitles = "on:en|file|signs"), clock = clock, scheduler = scheduler, subtitleLanguage = "en", subtitleLanguage2 = "es")

        c.onTracksChanged()
        assertEquals(listOf(signs), player.selectedSubtitles)

        clock.nowMs = 20_000L
        scheduler.fire()
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en.srt", "en", "English", source = "addon")))
        c.onTracksChanged()
        assertEquals(listOf(signs), player.selectedSubtitles)
        assertTrue(player.attachedLate.isEmpty())
    }

    @Test
    fun aSignsOnlySecondLanguageTrackNeverReplacesSignsOnlyInTheWantedLanguage() {
        val signs = attachedSub(0, "en", "Signs & Songs")
        val esForced = attachedSub(1, "es", "Spanish (Forced)", isForced = true)
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(signs, esForced), subtitlesOn = false))
        val clock = FakeClock(0L)
        val scheduler = FakeScheduler()
        val c = controller(player, clock = clock, scheduler = scheduler, subtitleLanguage = "en", subtitleLanguage2 = "es")

        c.onTracksChanged()
        assertEquals(listOf(signs), player.selectedSubtitles)

        clock.nowMs = 15_200L
        scheduler.fire()
        c.onTracksChanged()
        assertEquals("signs-only Spanish isn't the second language: English signs stay", listOf(signs), player.selectedSubtitles)
        assertEquals(0, player.disableSubtitlesCount)
        assertTrue(player.currentSnapshot.subtitlesOn)
    }

    @Test
    fun ccWithAMissingRememberedLanguageUsesTheSettingsLanguageBeforeAnyTrack() {
        val ja = attachedSub(0, "ja", "Japanese")
        val lateEn = LateSubtitle("https://subs/en.srt", "en", "English", source = "addon")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(ja), subtitlesOn = false))
        val prefs = FakePrefs(subtitles = "on:fr|addon")
        val c = controller(player, prefs = prefs, subtitleLanguage = "", subtitleMenuLanguage = "en", subtitlesStartOff = true)
        c.onTracksChanged()
        c.onLateSubtitlesUpdated(listOf(lateEn))
        assertTrue(player.selectedSubtitles.isEmpty())
        assertTrue(player.attachedLate.isEmpty())

        assertEquals(PlayerTrackController.ToggleSubtitleResult.TURNED_ON, c.toggleSubtitles())
        assertTrue("not the file's Japanese", player.selectedSubtitles.isEmpty())
        assertEquals(1, player.attachedLate.size)
        assertEquals("https://subs/en.srt", player.attachedLate[0].first.url)
        assertEquals("on:en|addon", prefs.subtitles)
    }

    @Test
    fun startOffLeavesAShowRememberedOnWithoutALanguageAlone() {
        val untagged = attachedSub(0, null, "Track 1", isSelected = true)
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(untagged), subtitlesOn = true))
        val c = controller(player, prefs = FakePrefs(subtitles = "on:|file"), subtitleLanguage = "", subtitleMenuLanguage = "en", subtitlesStartOff = true)

        c.onTracksChanged()
        assertEquals("remembered on: the player's selection stays", 0, player.disableSubtitlesCount)
        assertTrue(player.currentSnapshot.subtitlesOn)

        // A later track event with the player's selection still on
        player.currentSnapshot = player.currentSnapshot.copy(subtitles = listOf(untagged.copy(isSelected = true)))
        c.onTracksChanged()
        assertEquals(0, player.disableSubtitlesCount)
        assertTrue(player.currentSnapshot.subtitlesOn)
        assertTrue(player.selectedSubtitles.isEmpty())
    }

    @Test
    fun startOffTurnsOnTheRememberedUntaggedTrackWhenNothingIsSelected() {
        val en = attachedSub(0, "en", "English")
        val untagged = attachedSub(1, null, "Track 2")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(en, untagged), subtitlesOn = false))
        val prefs = FakePrefs(subtitles = "on:|file")
        val c = controller(player, prefs = prefs, subtitleLanguage = "", subtitleMenuLanguage = "en", subtitlesStartOff = true)

        c.onTracksChanged()
        assertEquals("the untagged track from the file, not the settings language", listOf(untagged), player.selectedSubtitles)
        assertTrue(player.currentSnapshot.subtitlesOn)
        assertEquals(0, player.disableSubtitlesCount)
        assertEquals("on:|file", prefs.subtitles)

        c.onTracksChanged()
        assertEquals("settled: no second switch", listOf(untagged), player.selectedSubtitles)
    }

    @Test
    fun startOffRememberedOnWithoutAnUntaggedTrackUsesTheCcOrder() {
        val ja = attachedSub(0, "ja", "Japanese")
        val en = attachedSub(1, "en", "English")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(ja, en), subtitlesOn = false))
        val c = controller(player, prefs = FakePrefs(subtitles = "on:|file"), subtitleLanguage = "", subtitleMenuLanguage = "en", subtitlesStartOff = true)

        c.onTracksChanged()
        assertEquals("the file has all its tracks: the settings language at once", listOf(en), player.selectedSubtitles)
        assertEquals(0, player.disableSubtitlesCount)
    }

    @Test
    fun startOffRememberedAddonWaitsForAnUntaggedAddonTrack() {
        val en = attachedSub(0, "en", "English")
        val lateUntagged = LateSubtitle("https://subs/untagged.srt", "", "Subtitles", source = "addon")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(en), subtitlesOn = false))
        val c = controller(player, prefs = FakePrefs(subtitles = "on:|addon"), subtitleLanguage = "", subtitleMenuLanguage = "en", subtitlesStartOff = true)

        c.onTracksChanged()
        assertTrue("addon subtitles may still come: wait", player.selectedSubtitles.isEmpty())
        assertTrue(player.attachedLate.isEmpty())

        c.onLateSubtitlesUpdated(listOf(lateUntagged))
        assertTrue(player.selectedSubtitles.isEmpty())
        assertEquals(1, player.attachedLate.size)
        assertEquals("https://subs/untagged.srt", player.attachedLate[0].first.url)
    }

    @Test
    fun startOffRememberedAddonFallsBackToTheCcOrderAfterTheWait() {
        val ja = attachedSub(0, "ja", "Japanese")
        val en = attachedSub(1, "en", "English")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(ja, en), subtitlesOn = false))
        val clock = FakeClock(0L)
        val scheduler = FakeScheduler()
        val c = controller(
            player, prefs = FakePrefs(subtitles = "on:|addon"), clock = clock, scheduler = scheduler,
            subtitleLanguage = "", subtitleMenuLanguage = "en", subtitlesStartOff = true,
        )

        c.onTracksChanged()
        assertTrue(player.selectedSubtitles.isEmpty())

        clock.nowMs = 15_200L
        scheduler.fire()
        assertEquals(listOf(en), player.selectedSubtitles)
        assertEquals(0, player.disableSubtitlesCount)
    }

    @Test
    fun ccSkipsASignsOnlyTrackInTheRememberedLanguageForTheSettingsLanguage() {
        val frForced = attachedSub(0, "fr", "French (Forced)", isForced = true)
        val en = attachedSub(1, "en", "English")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(frForced, en), subtitlesOn = false))
        val prefs = FakePrefs(subtitles = "on:fr|addon")
        val c = controller(player, prefs = prefs, subtitleLanguage = "en")

        assertEquals(PlayerTrackController.ToggleSubtitleResult.TURNED_ON, c.toggleSubtitles())
        assertEquals("signs-only French isn't the remembered French", listOf(en), player.selectedSubtitles)
        assertEquals("on:en|file", prefs.subtitles)
    }

    @Test
    fun ccKeepsASignsOnlyTrackInTheRememberedLanguageWhenSignsWereRemembered() {
        val frForced = attachedSub(0, "fr", "French (Forced)", isForced = true)
        val en = attachedSub(1, "en", "English")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(frForced, en), subtitlesOn = false))
        val prefs = FakePrefs(subtitles = "on:fr|file|signs")
        val c = controller(player, prefs = prefs, subtitleLanguage = "en")

        assertEquals(PlayerTrackController.ToggleSubtitleResult.TURNED_ON, c.toggleSubtitles())
        assertEquals(listOf(frForced), player.selectedSubtitles)
        assertEquals("on:fr|file|signs", prefs.subtitles)
    }

    @Test
    fun bestMatchRanksTheSubtitleLanguageBeforeTheAudioLanguage() {
        val player = FakePlayer()
        val c = controller(player, subtitleLanguage = "", subtitleMenuLanguage = "en", audioLanguage = "ja", defaultLanguage = "fr")

        assertEquals(listOf("en", "ja", "fr"), c.preferredLanguages())
        val withSaved = controller(player, prefs = FakePrefs(subtitles = "on:es|addon"), subtitleLanguage = "en", audioLanguage = "ja")
        assertEquals(listOf("es", "en", "ja"), withSaved.preferredLanguages())
    }

    @Test
    fun savedSubtitlesParseOldAndNewValues() {
        assertNull(SavedSubtitles.parse(null))
        assertTrue(SavedSubtitles.parse("off")!!.off)
        assertEquals(SavedSubtitles(off = true, lang = "fr", source = VeraSubtitles.IN_FILE), SavedSubtitles.parse("off|on:fr|file"))
        assertEquals("twice off is off once", "off|on:fr|file", SavedSubtitles.off(null, "off|on:fr|file"))
        assertEquals("off", SavedSubtitles.off(null, "on:|file"))
        assertEquals("off", SavedSubtitles.off(null, null))
        assertEquals(SavedSubtitles(off = false, lang = "eng"), SavedSubtitles.parse("on:eng"))
        assertEquals(SavedSubtitles(off = false, lang = ""), SavedSubtitles.parse("on:"))
        assertEquals(SavedSubtitles(off = false, lang = "en", source = VeraSubtitles.FROM_ADDON), SavedSubtitles.parse("on:en|addon"))
        assertEquals(SavedSubtitles(off = false, lang = "en", source = VeraSubtitles.IN_FILE, signs = true), SavedSubtitles.parse("on:en|file|signs"))
        assertNull(SavedSubtitles.parse("garbage"))
        assertEquals("on:en|stream", SavedSubtitles.on(attachedSub(0, "en", "English", source = VeraSubtitles.WITH_STREAM)))
        assertEquals("on:en|file|signs", SavedSubtitles.on(attachedSub(0, "en", "English", isForced = true)))
    }

    @Test
    fun releaseCancelsPendingTimer() {
        val es = attachedSub(0, "es", "Spanish")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(es), subtitlesOn = false))
        val scheduler = FakeScheduler()
        val c = controller(player, prefs = FakePrefs(subtitles = "on:en"), scheduler = scheduler)

        c.onTracksChanged()
        assertTrue(scheduler.pendingAction != null)

        c.release()
        assertNull(scheduler.pendingAction)
        assertEquals(1, scheduler.cancelCount)
    }

    // -----------------------------------------------------------------------------------------------
    // Formatting, deduplication & pickAudio guards

    @Test
    fun formattingHelpersGuardInvalidChannelsAndFormatCodecsCleanly() {
        assertEquals("Mono", PlayerTrackController.channelName(1))
        assertEquals("Stereo", PlayerTrackController.channelName(2))
        assertEquals("4 channels", PlayerTrackController.channelName(4))
        assertEquals("5.1", PlayerTrackController.channelName(6))
        assertEquals("7.1", PlayerTrackController.channelName(8))
        assertEquals("16 channels", PlayerTrackController.channelName(16))
        assertNull(PlayerTrackController.channelName(0))
        assertNull(PlayerTrackController.channelName(-1))
        assertNull(PlayerTrackController.channelName(33))

        assertEquals("Dolby Digital", PlayerTrackController.audioKind("audio/ac3"))
        assertEquals("Dolby Digital+", PlayerTrackController.audioKind("audio/eac3"))
        assertEquals("Dolby Digital+", PlayerTrackController.audioKind("audio/eac3-joc"))
        assertEquals("TrueHD", PlayerTrackController.audioKind("audio/true-hd"))
        assertEquals("DTS", PlayerTrackController.audioKind("audio/vnd.dts"))
        assertEquals("DTS", PlayerTrackController.audioKind("audio/vnd.dts.hd"))
        assertEquals("DTS", PlayerTrackController.audioKind("audio/vnd.dts.hd;profile=lbr"))
        assertNull(PlayerTrackController.audioKind("audio/mp4a-latm"))

        assertEquals("5.1 · Dolby Digital+", PlayerTrackController.audioDetail(6, "audio/eac3", isSupported = true))
        assertEquals("Dolby Digital · can't play here", PlayerTrackController.audioDetail(0, "audio/ac3", isSupported = false))
        assertEquals("", PlayerTrackController.audioDetail(-1, null, isSupported = true))

        assertEquals("English · SDH", PlayerTrackController.trackName("en", "SDH", "Audio"))
        assertEquals("English SDH", PlayerTrackController.trackName("en", "English SDH", "Audio"))
        assertEquals("Track 2", PlayerTrackController.tvAudioName(audio(1, null, null), 2))
    }

    @Test
    fun pickAudioIgnoresUnsupportedTrackAndSavesLanguageForSupported() {
        val unsupported = audio(0, "en", "TrueHD", isSupported = false)
        val supported = audio(1, "fr", "French", isSupported = true)
        val player = FakePlayer(TrackSnapshot(listOf(unsupported, supported), emptyList(), subtitlesOn = false))
        val prefs = FakePrefs()
        val c = controller(player, prefs)

        c.pickAudio(unsupported)
        assertTrue(player.selectedAudio.isEmpty())
        assertNull(prefs.audioLanguage)

        c.pickAudio(supported)
        assertEquals(listOf(supported), player.selectedAudio)
        assertEquals("fr", prefs.audioLanguage)
    }

    @Test
    fun replayPrefersAttachedAndKeepsTheSavedOffChoice() {
        val en = attachedSub(0, "en")
        val prefs = FakePrefs(subtitles = "off|on:fr|addon")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(en), subtitlesOn = false))
        val c = controller(player, prefs)
        c.onTracksChanged()
        c.onLateSubtitlesUpdated(listOf(LateSubtitle("https://subs/en.srt", "en", "English")))

        c.replayJump(60_000, 50_000, true, false, { true }) { _, _ -> error("already attached") }
        c.replayJump(50_000, 40_000, true, false, { true }, showLate = null)
        c.replayPosition(59_999)
        assertEquals(listOf(en), player.selectedSubtitles)
        assertTrue(c.subtitlesOn())

        c.replayPosition(60_000)
        assertFalse(c.subtitlesOn())
        assertEquals("off|on:fr|addon", prefs.subtitles)
        assertEquals(0, player.userSubtitleActionCount)
    }

    private fun PlayerTrackController.jumpBack() =
        replayJump(60_000, 50_000, enabled = true, selectionPending = false, canShowAttached = { true }, showLate = null)

    @Test
    fun offDuringAReplayKeepsWhatTheTitleRemembered() {
        for (off in listOf<(PlayerTrackController) -> Unit>({ it.disableSubtitles() }, { it.toggleSubtitles() })) {
            val player = FakePlayer(TrackSnapshot(emptyList(), listOf(attachedSub(0, "en")), subtitlesOn = false))
            val prefs = FakePrefs(subtitles = "off|on:fr|addon")
            val c = controller(player, prefs)
            c.onTracksChanged()
            c.jumpBack()
            assertTrue(c.subtitlesOn())
            off(c)
            assertFalse(c.subtitlesOn())
            assertFalse(c.replayingSubtitles)
            assertEquals("off|on:fr|addon", prefs.subtitles)
        }
    }

    @Test
    fun aReplayNeverFetchesSubtitlesOfAnotherCopy() {
        val copy = LateSubtitle("borrow-sub://1/3", "eng", "English", source = "copy")
        fun shown(loaded: Boolean?): LateSubtitle? {
            var got: LateSubtitle? = null
            val c = controller(FakePlayer(TrackSnapshot(listOf(audio(0, "en")), emptyList(), subtitlesOn = false)), FakePrefs(subtitles = "off"))
            c.onTracksChanged()
            c.onLateSubtitlesUpdated(listOf(copy))
            val show = { late: LateSubtitle, _: Long -> got = late }
            if (loaded == null) c.replayJump(60_000, 50_000, true, false, { true }, showLate = show)
            else c.replayJump(60_000, 50_000, true, false, { true }, hasLate = { loaded }, showLate = show)
            assertEquals(got != null, c.replayingSubtitles)
            return got
        }
        assertNull(shown(null))
        assertNull(shown(false))
        assertEquals(copy, shown(true))
    }

    @Test
    fun aReplayIsInTheViewersLanguageOrNotAtAll() {
        fun shown(vararg subs: SubtitleChoice, saved: String? = "off", language: String = "en"): SubtitleChoice? {
            val player = FakePlayer(TrackSnapshot(emptyList(), subs.toList(), subtitlesOn = false))
            val c = controller(player, FakePrefs(subtitles = saved), subtitleMenuLanguage = language)
            c.onTracksChanged()
            c.jumpBack()
            assertEquals(c.replayingSubtitles, player.selectedSubtitles.isNotEmpty())
            return player.selectedSubtitles.singleOrNull()
        }
        val sv = attachedSub(0, "sv")
        val en = attachedSub(1, "en")
        val fr = attachedSub(2, "fr")
        assertNull("another language", shown(sv))
        assertNull("nobody knows which", shown(attachedSub(0, null)))
        assertNull("signs only", shown(attachedSub(0, "en", "Signs & Songs")))
        assertNull("signs only, also for who had those on", shown(attachedSub(0, "en", isForced = true), saved = "off|on:en|file|signs"))
        assertNull("a commentary", shown(attachedSub(0, "en", "Director's Commentary")))
        assertNull(shown(attachedSub(0, "en").copy(isCommentary = true)))
        assertEquals(en, shown(sv, en, fr))
        assertEquals("what the title remembers first", fr, shown(sv, en, fr, saved = "off|on:fr|file"))
        assertEquals("the device's, when it's all there is", en, shown(sv, en, language = "de"))
    }

    @Test
    fun aReplayTakesTheVeryOneTheViewerTurnedOff() {
        val sdh = attachedSub(1, "en", "SDH")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(attachedSub(0, "en"), sdh), subtitlesOn = false))
        val c = controller(player, FakePrefs(subtitles = "off"))
        c.onTracksChanged()
        c.pickSubtitle(sdh)
        c.disableSubtitles()
        c.jumpBack()
        assertEquals(sdh, player.selectedSubtitles.last())
        assertEquals(2, player.selectedSubtitles.size)
    }

    @Test
    fun afterAReplayThePlayerMayDoWhatItMightBefore() {
        for (allowed in listOf(true, false)) {
            val player = FakePlayer(TrackSnapshot(emptyList(), listOf(attachedSub(0, "en")), subtitlesOn = false))
            val c = controller(player)
            c.onTracksChanged()
            player.allowed = allowed
            player.slow = true
            c.jumpBack()
            c.replayPosition(60_000)
            assertFalse(c.subtitlesOn())
            assertFalse("not while the replay's own could still pass for the viewer's", player.allowed)
            // (another jump back at that very moment)
            c.jumpBack()
            c.replayPosition(60_000)
            player.slow = false
            c.onTracksChanged()
            assertEquals(allowed, player.allowed)
            c.disableSubtitles()
            c.onTracksChanged()
            assertFalse("the viewer's Off stays", player.allowed)
        }
    }

    @Test
    fun replayLeavesOnTracksAndManualChoiceAlone() {
        val en = attachedSub(0, "en")
        val fr = attachedSub(1, "fr")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(en, fr), subtitlesOn = false))
        val prefs = FakePrefs(subtitles = "off")
        val c = controller(player, prefs)
        c.onTracksChanged()
        c.replayJump(60_000, 50_000, true, false, { true }, showLate = null)
        c.pickSubtitle(fr)
        c.replayPosition(60_000)
        c.replayJump(80_000, 70_000, true, false, { true }, showLate = null)
        c.replayPosition(80_000)
        assertFalse(c.replayingSubtitles)
        assertEquals(listOf(en, fr), player.selectedSubtitles)
        assertEquals(fr.id, c.selectedSubtitle()?.id)
        assertEquals("on:fr|file", prefs.subtitles)
    }

    @Test
    fun lateReplayChecksPositionAndCannotAttachByReload() {
        val signs = attachedSub(0, "en", "Signs & Songs")
        val en = LateSubtitle("https://subs/en.srt", "en", "English")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(signs), subtitlesOn = false))
        val c = controller(player, FakePrefs(subtitles = "off"))
        c.onTracksChanged()
        c.onLateSubtitlesUpdated(listOf(en))
        c.replayJump(60_000, 50_000, true, false, { true }, showLate = null)
        assertFalse(c.replayingSubtitles)

        var request: Long? = null
        c.replayJump(60_000, 50_000, true, false, { true }) { file, ticket ->
            assertEquals(en, file)
            request = ticket
        }
        val ticket = checkNotNull(request)
        assertTrue(c.canShowReplay(ticket, 59_999))
        assertFalse(c.canShowReplay(ticket, 60_000))
        c.release()
        assertFalse(c.canShowReplay(ticket, 50_000))
        assertTrue(player.selectedSubtitles.isEmpty())
        assertTrue(player.attachedLate.isEmpty())
    }

    @Test
    fun subtitleChoicesDeduplicatesAlreadyAttachedLateSubtitles() {
        val late = LateSubtitle("https://subs/en.srt", "en", "English", source = "addon")
        val lateId = VeraSubtitles.lateId(late)
        val attached = attachedSub(0, "en", "English", id = "2:$lateId", source = VeraSubtitles.FROM_ADDON)
        val otherLate = LateSubtitle("https://subs/fr.srt", "fr", "French", source = "stream")
        val player = FakePlayer(TrackSnapshot(emptyList(), listOf(attached), subtitlesOn = false))
        val c = controller(player)

        c.onLateSubtitlesUpdated(listOf(late, otherLate))
        val choices = c.subtitleChoices()

        assertEquals(2, choices.size)
        assertFalse(choices[0].isLate)
        assertTrue(choices[1].isLate)
        assertEquals("https://subs/fr.srt", choices[1].url)
    }

    // -----------------------------------------------------------------------------------------------
    // "Only for foreign audio" (SubtitleAutoSpec, "The setting and the audio that plays")

    private fun foreignOnly(
        player: FakePlayer,
        prefs: FakePrefs = FakePrefs(),
        clock: FakeClock = FakeClock(),
        scheduler: FakeScheduler = FakeScheduler(),
        original: String = "",
        second: String = "",
    ) = controller(player, prefs = prefs, clock = clock, scheduler = scheduler, subtitleMenuLanguage = "eng", subtitleLanguage2 = second,
        subtitlesForeign = true, originalLanguage = original)

    private fun video(audio: List<AudioTrackOption>, subs: List<SubtitleChoice>) =
        FakePlayer(TrackSnapshot(audio, subs, subtitlesOn = subs.any { it.isSelected }))

    @Test
    fun foreignAudioStartsSubtitlesInTheViewersLanguage() {
        val fr = attachedSub(0, "fr", "French")
        val en = attachedSub(1, "en", "English")
        val player = video(listOf(audio(0, "ja", isSelected = true)), listOf(fr, en))
        foreignOnly(player).onTracksChanged()
        assertEquals(listOf(en), player.selectedSubtitles)
    }

    @Test
    fun ownAudioTurnsAFullDefaultSubtitleOffButKeepsSignsOnly() {
        val full = video(listOf(audio(0, "en-US", isSelected = true)), listOf(attachedSub(0, "en", "English", isSelected = true)))
        foreignOnly(full).onTracksChanged()
        assertFalse(full.currentSnapshot.subtitlesOn)

        val signs = video(listOf(audio(0, "eng", isSelected = true)),
            listOf(attachedSub(0, "en", "Signs & Songs", isForced = true, isSelected = true)))
        foreignOnly(signs).onTracksChanged()
        assertTrue(signs.currentSnapshot.subtitlesOn)

        val other = video(listOf(audio(0, "eng", isSelected = true)),
            listOf(attachedSub(0, "fr", "Forced", isForced = true, isSelected = true)))
        foreignOnly(other).onTracksChanged()
        assertFalse(other.currentSnapshot.subtitlesOn)
    }

    @Test
    fun audioWithoutALanguageCountsAsTheTitlesOwn() {
        val en = attachedSub(0, "en", "English")
        fun shown(original: String, tag: String? = "und"): Boolean {
            val player = video(listOf(audio(0, tag, isSelected = true)), listOf(en))
            foreignOnly(player, original = original).onTracksChanged()
            return player.currentSnapshot.subtitlesOn
        }
        assertTrue(shown("ja"))
        assertTrue(shown("ko", tag = null))
        assertFalse(shown("en"))
        assertFalse("nobody knows: nothing is turned on", shown(""))
    }

    @Test
    fun audioNobodyCanNameLeavesAShownSubtitleInTheViewersLanguage() {
        val mine = video(listOf(audio(0, null, isSelected = true)), listOf(attachedSub(0, "en", "English", isSelected = true)))
        foreignOnly(mine).onTracksChanged()
        assertTrue(mine.currentSnapshot.subtitlesOn)

        val other = video(listOf(audio(0, null, isSelected = true)), listOf(attachedSub(0, "fr", "French", isSelected = true)))
        foreignOnly(other).onTracksChanged()
        assertFalse(other.currentSnapshot.subtitlesOn)
    }

    @Test
    fun theAudioRememberedForTheShowDecidesNotTheFilesFirst() {
        val en = attachedSub(0, "en", "English")
        val player = video(listOf(audio(0, "en", isSelected = true), audio(1, "ja")), listOf(en))
        foreignOnly(player, prefs = FakePrefs(audioLanguage = "ja")).onTracksChanged()
        assertEquals(listOf(en), player.selectedSubtitles)
    }

    @Test
    fun changingTheAudioTurnsSubtitlesOnAndOff() {
        val ja = audio(0, "ja", isSelected = true)
        val enAudio = audio(1, "en")
        val en = attachedSub(0, "en", "English")
        val player = video(listOf(ja, enAudio), listOf(en))
        val c = foreignOnly(player)
        c.onTracksChanged()
        assertTrue(player.currentSnapshot.subtitlesOn)
        c.pickAudio(enAudio)
        c.onTracksChanged()
        assertFalse(player.currentSnapshot.subtitlesOn)
        c.pickAudio(ja)
        c.onTracksChanged()
        assertTrue(player.currentSnapshot.subtitlesOn)

        // Once the viewer has chosen, the audio no longer decides
        c.disableSubtitles()
        c.pickAudio(enAudio)
        c.onTracksChanged()
        c.pickAudio(ja)
        c.onTracksChanged()
        assertFalse(player.currentSnapshot.subtitlesOn)
    }

    @Test
    fun aLateSubtitleStartsOnlyWithForeignAudio() {
        val late = LateSubtitle("https://subs/en.srt", "eng", "English")
        val own = video(listOf(audio(0, "en", isSelected = true)), emptyList())
        foreignOnly(own).run { onTracksChanged(); onLateSubtitlesUpdated(listOf(late)) }
        assertTrue(own.attachedLate.isEmpty())

        val foreign = video(listOf(audio(0, "ja", isSelected = true)), emptyList())
        foreignOnly(foreign).run { onTracksChanged(); onLateSubtitlesUpdated(listOf(late)) }
        assertEquals(1, foreign.attachedLate.size)
    }

    @Test
    fun audioChangedInsideTheWaitStillWaitsForAddonSubtitlesThenUsesTheSecondLanguage() {
        val ja = audio(0, "ja", isSelected = true)
        val fr = attachedSub(0, "fr", "French")
        val en = attachedSub(1, "en", "English", isSelected = true)
        val clock = FakeClock(0L)
        val scheduler = FakeScheduler()
        val player = video(listOf(audio(1, "en", isSelected = true), ja.copy(isSelected = false)), listOf(fr))
        val c = foreignOnly(player, clock = clock, scheduler = scheduler, second = "fre")
        c.onTracksChanged()
        assertFalse(player.currentSnapshot.subtitlesOn)
        clock.nowMs = 5_000L
        c.pickAudio(ja)
        c.onTracksChanged()
        assertTrue("still waiting for one in the first language", player.selectedSubtitles.isEmpty())
        clock.nowMs = 15_200L
        scheduler.fire()
        assertEquals(listOf(fr), player.selectedSubtitles)
        assertFalse(player.selectedSubtitles.contains(en))
    }

    @Test
    fun whatTheShowRemembersWinsOverTheAudio() {
        val en = attachedSub(0, "en", "English")
        val on = video(listOf(audio(0, "en", isSelected = true)), listOf(en))
        foreignOnly(on, prefs = FakePrefs(subtitles = "on:en|file")).onTracksChanged()
        assertEquals(listOf(en), on.selectedSubtitles)

        val off = video(listOf(audio(0, "ja", isSelected = true)), listOf(en))
        foreignOnly(off, prefs = FakePrefs(subtitles = "off")).onTracksChanged()
        assertFalse(off.currentSnapshot.subtitlesOn)
    }

    @Test
    fun theViewersOwnLanguageComesFirstInTheMenu() {
        assertEquals(listOf("eng", "fre"), foreignOnly(FakePlayer(), second = "fre").preferredLanguages().take(2))
    }

    @Test
    fun spokenLanguagesAreComparedWithoutRegionsAndAcrossCodes() {
        fun kind(mine: String, track: String?, original: String? = "") = VeraSubtitleStart.audio(mine, track, original)
        assertEquals(SpokenAudio.MINE, kind("eng", "en-GB"))
        assertEquals(SpokenAudio.MINE, kind("fre", "fr"))
        assertEquals(SpokenAudio.MINE, kind("ger", "deu"))
        assertEquals(SpokenAudio.MINE, kind("pob", "pt-BR"))
        assertEquals(SpokenAudio.MINE, kind("pob", "por"))
        assertEquals(SpokenAudio.MINE, kind("nob", "no"))
        assertEquals(SpokenAudio.MINE, kind("chi", "cmn"))
        // As Media3 writes them: under a wider language
        for ((mine, track) in listOf("hrv" to "hbs-hrv", "srp" to "hbs-srp", "scc" to "hbs-srp-latn", "bos" to "hbs-bos", "ind" to "ms-ind",
            "nob" to "no-nob", "nno" to "no-nno", "chi" to "zh-cmn", "ara" to "ar-arb")) {
            assertEquals(track, SpokenAudio.MINE, kind(mine, track))
            assertTrue(track, VeraSubtitles.sameLanguage(track, mine))
        }
        assertEquals(SpokenAudio.FOREIGN, kind("may", "ms-ind"))
        assertEquals(SpokenAudio.FOREIGN, kind("hrv", "hbs-srp"))
        assertEquals(SpokenAudio.MINE, kind("may", "ms"))
        assertEquals(SpokenAudio.FOREIGN, kind("chi", null, "cn"))
        assertEquals(SpokenAudio.FOREIGN, kind("eng", "ja"))
        assertEquals("the track's own tag comes before the title's language", SpokenAudio.MINE, kind("eng", "en", "ja"))
        for (tag in listOf(null, "", "und", "mul", "zxx", "mis", "qaa", "xx")) assertEquals(SpokenAudio.UNKNOWN, kind("eng", tag))
        assertEquals(SpokenAudio.UNKNOWN, kind("", "ja"))
    }

    @Test
    fun dubAudioPrefersBorrowedThenCaptionSubtitlesWhileOriginalPrefersRegular() {
        val regular = SubtitleChoice("s:0", 1, 0, "en", "English", source = VeraSubtitles.IN_FILE)
        val sdh = SubtitleChoice("s:1", 1, 1, "en", "English [CC]", source = VeraSubtitles.IN_FILE, isCaption = true)
        val borrowedSub = SubtitleChoice(com.notdxbi.dxbi.tv.playback.VeraStandbySlots.BORROWED_SUBTITLE_ID, 1, 2, "en", "English", source = VeraSubtitles.IN_FILE, isBorrowed = true)

        // Original audio (English film with English audio): regular comes ahead of CC/SDH even if SDH is listed first.
        val origPlayer = FakePlayer(TrackSnapshot(
            audio = listOf(audio(0, "en", isSelected = true)),
            subtitles = listOf(sdh, regular),
            subtitlesOn = false,
            hasAnyTracks = true,
        ))
        val origCtrl = PlayerTrackController(
            player = origPlayer, prefs = FakePrefs(), clock = FakeClock(), scheduler = FakeScheduler(),
            subtitleMenuLanguage = "eng", subtitlesStartOff = true, originalLanguage = "en",
        )
        assertNull(origCtrl.dubLanguage())
        assertEquals(PlayerTrackController.ToggleSubtitleResult.TURNED_ON, origCtrl.toggleSubtitles())
        assertEquals(listOf(regular), origPlayer.selectedSubtitles)

        // Dubbed audio (Japanese anime playing English dub): CC/SDH beats regular on CC toggle.
        val dubPlayer = FakePlayer(TrackSnapshot(
            audio = listOf(audio(0, "en", isSelected = true), audio(1, "ja", isSelected = false)),
            subtitles = listOf(regular, sdh),
            subtitlesOn = false,
            hasAnyTracks = true,
        ))
        val dubCtrl = PlayerTrackController(
            player = dubPlayer, prefs = FakePrefs(), clock = FakeClock(), scheduler = FakeScheduler(),
            subtitleMenuLanguage = "eng", subtitlesStartOff = true, originalLanguage = "ja",
        )
        assertEquals("eng", dubCtrl.dubLanguage())
        assertEquals(PlayerTrackController.ToggleSubtitleResult.TURNED_ON, dubCtrl.toggleSubtitles())
        assertEquals(listOf(sdh), dubPlayer.selectedSubtitles)

        // Borrow Audio active: borrowed copy's subtitle beats in-file CC/SDH and regular.
        val borrowAudio = AudioTrackOption(
            id = com.notdxbi.dxbi.tv.playback.VeraStandbySlots.BORROWED_AUDIO_ID,
            groupIndex = 0, trackIndex = 0, lang = "en", label = null, isSelected = true,
        )
        val borrowPlayer = FakePlayer(TrackSnapshot(
            audio = listOf(borrowAudio),
            subtitles = listOf(regular, sdh, borrowedSub),
            subtitlesOn = false,
            hasAnyTracks = true,
        ))
        val borrowCtrl = PlayerTrackController(
            player = borrowPlayer, prefs = FakePrefs(), clock = FakeClock(), scheduler = FakeScheduler(),
            subtitleMenuLanguage = "eng", subtitlesStartOff = true, originalLanguage = "",
        )
        assertEquals("eng", borrowCtrl.dubLanguage())
        assertEquals(PlayerTrackController.ToggleSubtitleResult.TURNED_ON, borrowCtrl.toggleSubtitles())
        assertEquals(listOf(borrowedSub), borrowPlayer.selectedSubtitles)
    }

    @Test
    fun fallbackForLanguageSelectsBestNonBorrowedSubtitleInSameLanguage() {
        val borrowedSpa = SubtitleChoice(
            id = com.notdxbi.dxbi.tv.playback.VeraStandbySlots.BORROWED_SUBTITLE_ID,
            groupIndex = 1, trackIndex = 0, lang = "es", label = "Spanish (copy)",
            url = null, isForced = false, isLate = false, isSelected = true,
            source = VeraSubtitles.IN_FILE, late = null, isBorrowed = true,
        )
        val fileSpa = attachedSub(1, "es", "Spanish", id = "spa-file", isSelected = false)
        val fileEng = attachedSub(2, "en", "English", id = "eng-file", isSelected = false)

        val player = FakePlayer(TrackSnapshot(
            audio = listOf(audio(0, "en", isSelected = true)),
            subtitles = listOf(borrowedSpa, fileSpa, fileEng),
            subtitlesOn = true,
            hasAnyTracks = true,
        ))
        val ctrl = controller(player, subtitleLanguage = "eng")
        assertTrue(ctrl.fallbackForLanguage("es"))
        assertEquals(listOf(fileSpa), player.selectedSubtitles)
        assertEquals(0, player.disableSubtitlesCount)

        // Commentary and signs-only tracks in same language must NOT be picked by fallbackForLanguage.
        val commSpa = attachedSub(3, "es", "Spanish (Commentary)", id = "spa-comm", isSelected = false).copy(isCommentary = true)
        val signsSpa = attachedSub(4, "es", "Spanish (Signs & Songs)", id = "spa-signs", isSelected = false)
        val noMatchPlayer = FakePlayer(TrackSnapshot(
            audio = listOf(audio(0, "en", isSelected = true)),
            subtitles = listOf(borrowedSpa, commSpa, signsSpa, fileEng),
            subtitlesOn = true,
            hasAnyTracks = true,
        ))
        val noMatchCtrl = controller(noMatchPlayer, subtitleLanguage = "eng")
        assertFalse("fallbackForLanguage must skip commentary and signs-only tracks", noMatchCtrl.fallbackForLanguage("es"))

        // Late addon subtitle in same language is attached when no in-file track matches,
        // while FROM_OTHER_COPY ("copy") tracks are NEVER auto-picked as fallback.
        val copySpa = LateSubtitle("borrow-sub://1/3", "spa", "Spanish (other copy)", source = "copy")
        noMatchCtrl.onLateSubtitlesUpdated(listOf(copySpa))
        assertFalse("fallbackForLanguage must never auto-pick FROM_OTHER_COPY", noMatchCtrl.fallbackForLanguage("es"))

        // If the first late addon fallback fails (even after user touched subtitles), try the next addon;
        // when all fallbacks fail while still on a dead borrowed slot, disable subtitles cleanly and return false
        // so the player still informs the user that subtitles couldn't load.
        val lateSpa1 = LateSubtitle("https://subs/es1.srt", "spa", "Spanish 1", source = "addon")
        val lateSpa2 = LateSubtitle("https://subs/es2.srt", "spa", "Spanish 2", source = "addon")
        noMatchCtrl.pickSubtitle(borrowedSpa) // sets subsTouched = true
        noMatchCtrl.onLateSubtitlesUpdated(listOf(copySpa, lateSpa1, lateSpa2))
        assertTrue(noMatchCtrl.fallbackForLanguage("es"))
        assertEquals(listOf(lateSpa1), noMatchPlayer.attachedLate.map { it.first.late })

        // First addon 404s -> tries second addon automatically, skipping failed lateSpa1, copySpa, and commSpa.
        assertTrue(noMatchCtrl.onLateSubtitleFailed(lateSpa1))
        assertEquals(listOf(lateSpa1, lateSpa2), noMatchPlayer.attachedLate.map { it.first.late })
        assertEquals(0, noMatchPlayer.disableSubtitlesCount)

        // Second addon also 404s -> disables subtitles cleanly and returns false (nothing replaced it).
        assertFalse(noMatchCtrl.onLateSubtitleFailed(lateSpa2))
        assertEquals(1, noMatchPlayer.disableSubtitlesCount)
        assertFalse(noMatchPlayer.currentSnapshot.subtitlesOn)
    }
}
