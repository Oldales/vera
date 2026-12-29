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

/** What borrowed subtitles are in the menu, in what is remembered, and for whoever plays the video next */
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
}
