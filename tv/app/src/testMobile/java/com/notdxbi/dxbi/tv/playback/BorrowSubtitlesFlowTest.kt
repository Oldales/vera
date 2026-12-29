package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.MimeTypes
import com.notdxbi.dxbi.tv.LateSubtitle
import com.notdxbi.dxbi.tv.veraStreamNow
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure policy, menu, SavedSubtitles compatibility, pace reserve, and SubtitleSync-boundary tests for C1.
 */
class BorrowSubtitlesFlowTest {

    @Test
    fun savedSubtitlesKindsBackwardCompatible() {
        assertEquals(0, VeraSubtitles.IN_FILE)
        assertEquals(1, VeraSubtitles.WITH_STREAM)
        assertEquals(2, VeraSubtitles.FROM_ADDON)
        assertEquals(3, VeraSubtitles.FROM_OTHER_COPY)
        assertEquals("From another copy", VeraSubtitles.SOURCE_NAMES[VeraSubtitles.FROM_OTHER_COPY])
        assertEquals(VeraSubtitles.FROM_OTHER_COPY, VeraSubtitles.lateSource("copy"))
        assertEquals(VeraSubtitles.FROM_OTHER_COPY, VeraSubtitles.sourceOf("copy:late:123"))

        assertEquals(VeraSubtitles.IN_FILE, SavedSubtitles.parse("on:eng|file")?.source)
        assertEquals(VeraSubtitles.WITH_STREAM, SavedSubtitles.parse("on:eng|stream")?.source)
        assertEquals(VeraSubtitles.FROM_ADDON, SavedSubtitles.parse("on:eng|addon")?.source)
        assertEquals(VeraSubtitles.FROM_OTHER_COPY, SavedSubtitles.parse("on:eng|copy")?.source)
        assertEquals("on:eng|copy", SavedSubtitles.on(SubtitleChoice("copy:late:1", lang = "eng", label = "English", source = VeraSubtitles.FROM_OTHER_COPY)))
    }

    @Test
    fun menuRankPlacesSameLengthCopyBeforeAddonAndDiffLengthAfterAddon() {
        val file = SubtitleChoice("f", lang = "eng", label = "English", source = VeraSubtitles.IN_FILE)
        val stream = SubtitleChoice("s", lang = "eng", label = "English", source = VeraSubtitles.WITH_STREAM)
        val sameCopy = SubtitleChoice(
            "c1", lang = "eng", label = "English", source = VeraSubtitles.FROM_OTHER_COPY, isLate = true,
            late = LateSubtitle("borrow-sub://a/1", "eng", "English", "copy", mimeType = MimeTypes.APPLICATION_SUBRIP, sameLength = true),
        )
        val addon = SubtitleChoice("a", lang = "eng", label = "English", source = VeraSubtitles.FROM_ADDON, isLate = true)
        val diffCopy = SubtitleChoice(
            "c2", lang = "eng", label = "English", source = VeraSubtitles.FROM_OTHER_COPY, isLate = true,
            late = LateSubtitle("borrow-sub://b/1", "eng", "English", "copy", mimeType = MimeTypes.APPLICATION_SUBRIP, sameLength = false),
        )
        val menu = VeraLanguageMenu.subtitles(
            listOf(diffCopy, addon, sameCopy, stream, file),
            wanted = listOf("eng"),
            rank = { c -> BorrowSubtitleRules.menuRank(c.source, c.late?.sameLength == true) },
        )
        assertEquals(1, menu.size)
        assertEquals(listOf("f", "s", "c1", "a", "c2"), menu[0].versions.map { it.of.id })
    }

    @Test
    fun budgetAndReservePreventStarvingFilmOrAudio() {
        assertFalse(BorrowSubtitleRules.maySendRequest(buffering = true, audioGetting = false, left = BorrowPace.FULL))
        assertFalse(BorrowSubtitleRules.maySendRequest(buffering = false, audioGetting = true, left = BorrowPace.FULL))
        assertFalse(BorrowSubtitleRules.maySendRequest(buffering = false, audioGetting = false, left = BorrowPace.RESERVE))
        assertTrue(BorrowSubtitleRules.maySendRequest(buffering = false, audioGetting = false, left = BorrowPace.RESERVE + BorrowPace.ONE))

        assertFalse(BorrowSubtitleRules.mayProbeCopy(alreadyOpened = false, newOpenedSoFar = 0, menuOpened = false))
        assertTrue(BorrowSubtitleRules.mayProbeCopy(alreadyOpened = false, newOpenedSoFar = 0, menuOpened = true))
        assertTrue(BorrowSubtitleRules.mayProbeCopy(alreadyOpened = false, newOpenedSoFar = 1, menuOpened = true))
        assertFalse(BorrowSubtitleRules.mayProbeCopy(alreadyOpened = false, newOpenedSoFar = 2, menuOpened = true))
        assertTrue(BorrowSubtitleRules.mayProbeCopy(alreadyOpened = true, newOpenedSoFar = 5, menuOpened = true))

        var now = 0L
        val pace = BorrowPace { now }
        // Drain down to exactly RESERVE + ONE
        repeat(129) { assertEquals(0L, pace.ask(BorrowPace.RESERVE)) }
        assertEquals(BorrowPace.RESERVE + BorrowPace.ONE, pace.left())
        assertEquals(0L, pace.ask(BorrowPace.RESERVE))
        assertEquals(BorrowPace.RESERVE, pace.left())
        // Next subtitle ask waits, while audio (reserve=0) can still go immediately!
        assertTrue(pace.ask(BorrowPace.RESERVE) > 0L)
        assertEquals(0L, pace.ask(0L))
    }

    @Test
    fun autoPickNeverChoosesBorrowedCopyAndNextEpisodeFallsBackToSameLanguage() {
        var applied: SubtitleChoice? = null
        val saved = TrackPrefs(subtitles = "on:eng|copy")
        val copyLate = LateSubtitle("borrow-sub://a/1", "eng", "English", "copy", mimeType = MimeTypes.APPLICATION_SUBRIP, sameLength = true)
        val addonSub = SubtitleChoice("addon:0", lang = "eng", label = "English", source = VeraSubtitles.FROM_ADDON)
        val ctrl = PlayerTrackController(
            player = object : TrackPlayerPort {
                override fun snapshot() = TrackSnapshot(emptyList(), listOf(addonSub), subtitlesOn = false, hasAnyTracks = true)
                override fun selectAudio(option: AudioTrackOption) {}
                override fun selectSubtitle(choice: SubtitleChoice) { applied = choice }
                override fun disableSubtitles() {}
                override fun attachLateSubtitle(choice: SubtitleChoice, allLate: List<LateSubtitle>) { applied = choice }
            },
            prefs = object : TrackPrefsPort {
                override fun read() = saved
                override fun saveAudio(lang: String?) {}
                override fun saveSubtitles(value: String?) {}
            },
            clock = object : TrackClock { override fun elapsedMs() = 20_000L },
            scheduler = object : TrackScheduler {
                override fun scheduleOnce(delayMs: Long, action: () -> Unit) {}
                override fun cancel() {}
            },
            subtitleLanguage = "eng",
        )
        ctrl.onLateSubtitlesUpdated(listOf(copyLate))
        ctrl.restoreIfReady()
        // Remembered "on:eng|copy" must never auto-pick borrow-sub://; it picks the addon track as PART instead.
        assertNotNull(applied)
        assertEquals("addon:0", applied?.id)
    }

    @Test
    fun lateSubsFormatUsesExplicitMimeTypeAndStreamNowSkipsBorrowedUrls() {
        val slots = VeraLateSubs()
        val sub = LateSubtitle("borrow-sub://abc/4", "jpn", "Styled ASS", "copy", mimeType = MimeTypes.TEXT_SSA, sameLength = true)
        val group = slots.activate(sub, emptyList())
        val fmt = slots.formatIn(group.id)
        assertEquals(MimeTypes.TEXT_SSA, fmt?.codecs)
        assertEquals("copy:late:${sub.url.hashCode()}", fmt?.id)

        val now = veraStreamNow(
            JSONObject().put("url", "https://a.example/v.mkv"),
            listOf(sub, LateSubtitle("https://a.example/a.srt", "eng", "English", "addon")),
            next = null,
            skips = emptyList(),
        )
        val arr = now.getJSONArray("subtitles")
        assertEquals(1, arr.length())
        assertEquals("https://a.example/a.srt", arr.getJSONObject(0).getString("url"))
    }

    @Test
    fun fontSelectionMatchesStylesAndOverrideTagsWhenOverEagerCap() {
        val ass = """
            [V4+ Styles]
            Format: Name, Fontname, Fontsize
            Style: Default,Noto Sans,50
            [Events]
            Dialogue: 0,0:00:01.00,0:00:02.00,Default,,{\fnFancyTitle}Hello
        """.trimIndent()
        assertEquals(setOf("notosans", "fancytitle"), BorrowSubtitleRules.referencedFontFamilies(ass))

        val huge = 3L shl 20
        val atts = listOf(
            BorrowSubtitleAttachment("NotoSans-Regular.ttf", "font/ttf", 0, huge),
            BorrowSubtitleAttachment("FancyTitle.otf", "font/otf", huge, huge),
            BorrowSubtitleAttachment("UnusedCJK.ttf", "font/ttf", huge * 2, huge),
        )
        val picked = BorrowSubtitleRules.selectFonts(atts, ass, maxFontBytes = 10L shl 20, maxTotalBytes = 16L shl 20)
        assertEquals(listOf("NotoSans-Regular.ttf", "FancyTitle.otf"), picked.map { it.name })
    }

    @Test
    fun borrowSubtitleUrlRoundTripAndInvalidCases() {
        val url = BorrowSubtitleRules.urlFor("abc123", 4L)
        assertTrue(BorrowSubtitleRules.isBorrowedUrl(url))
        assertEquals("abc123" to 4L, BorrowSubtitleRules.parseUrl(url))
        assertNull(BorrowSubtitleRules.parseUrl("https://a.example/sub.srt"))
        assertNull(BorrowSubtitleRules.parseUrl("borrow-sub://abc/0"))
        assertNull(BorrowSubtitleRules.parseUrl("borrow-sub:///4"))
    }
}
