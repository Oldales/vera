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
            rank = { c, dub -> BorrowSubtitleRules.phoneMenuRank(c, c.late?.sameLength == true, dub, cameLate = false) },
        )
        assertEquals(1, menu.size)
        assertEquals(listOf("f", "s", "c1", "a", "c2"), menu[0].versions.map { it.of.id })
    }

    @Test
    fun phoneMenuRankOrdersDubAndNonDubAndKeepsCameLateLast() {
        val filePlain = SubtitleChoice("f", lang = "eng", label = "English", source = VeraSubtitles.IN_FILE)
        val fileSdh = SubtitleChoice("fs", lang = "eng", label = "English [SDH]", source = VeraSubtitles.IN_FILE, isCaption = true)
        val sameCopyPlain = SubtitleChoice(
            "c1", lang = "eng", label = "English", source = VeraSubtitles.FROM_OTHER_COPY, isLate = true,
            late = LateSubtitle("borrow-sub://1/3", "eng", "English", "copy", mimeType = MimeTypes.APPLICATION_SUBRIP, sameLength = true),
        )
        val sameCopySdh = SubtitleChoice(
            "c1s", lang = "eng", label = "English [SDH]", source = VeraSubtitles.FROM_OTHER_COPY, isLate = true, isCaption = true,
            late = LateSubtitle("borrow-sub://1/4", "eng", "English [SDH]", "copy", mimeType = MimeTypes.APPLICATION_SUBRIP, sameLength = true),
        )
        val addonPlain = SubtitleChoice("a", lang = "eng", label = "English", source = VeraSubtitles.FROM_ADDON, isLate = true)
        val borrowedSlot = SubtitleChoice(VeraStandbySlots.BORROWED_SUBTITLE_ID, lang = "eng", label = "English", source = VeraSubtitles.IN_FILE, isBorrowed = true)
        val lateRow = SubtitleChoice(
            "late", lang = "eng", label = "English [CC]", url = "borrow-sub://2/5", source = VeraSubtitles.FROM_OTHER_COPY, isLate = true, isCaption = true,
            late = LateSubtitle("borrow-sub://2/5", "eng", "English [CC]", "copy", mimeType = MimeTypes.APPLICATION_SUBRIP, sameLength = true),
        )
        val cameLate = setOf("borrow-sub://2/5")

        // Non-dub: file (plain < SDH) < same-length copy (plain < SDH) < addon < cameLate
        val nonDub = VeraLanguageMenu.subtitles(
            listOf(lateRow, addonPlain, sameCopySdh, sameCopyPlain, fileSdh, filePlain),
            wanted = listOf("eng"),
            dubLanguage = null,
            rank = { c, dub -> BorrowSubtitleRules.phoneMenuRank(c, c.late?.sameLength == true, dub, c.url != null && c.url in cameLate) },
        ).single()
        assertEquals(listOf("f", "fs", "c1", "c1s", "a", "late"), nonDub.versions.map { it.of.id })

        // Dub in English: borrowed slot first, then SDH/CC (file, then other copy), then regular, and cameLate stays last!
        val dub = VeraLanguageMenu.subtitles(
            listOf(lateRow, filePlain, addonPlain, sameCopySdh, fileSdh, borrowedSlot),
            wanted = listOf("eng"),
            dubLanguage = "eng",
            rank = { c, isDub -> BorrowSubtitleRules.phoneMenuRank(c, c.late?.sameLength == true, isDub, c.url != null && c.url in cameLate) },
        ).single()
        assertEquals(listOf(VeraStandbySlots.BORROWED_SUBTITLE_ID, "fs", "c1s", "f", "a", "late"), dub.versions.map { it.of.id })
    }

    @Test
    fun sameBorrowedCopyTrackIsNotListedTwiceWhileSlotIsActive() {
        val offered = ArrayList<LateSubtitle>()
        val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined)
        val copy = BorrowCopySpec("https://host.example/movie.mkv", emptyMap())
        val index = BorrowSubtitleIndex(
            durationMs = 120_000L, fileSize = 1_000_000L, scale = 1_000_000L,
            tracks = listOf(
                BorrowSubtitleTrack(3L, "S_TEXT/UTF8", MimeTypes.APPLICATION_SUBRIP, "fra", "French [CC]", ByteArray(0), false, ByteArray(0), BorrowCues()),
                BorrowSubtitleTrack(4L, "S_TEXT/UTF8", MimeTypes.APPLICATION_SUBRIP, "eng", "English", ByteArray(0), false, ByteArray(0), BorrowCues()),
            ),
            attachmentsAt = -1L,
        )
        val borrowedSubs = BorrowedSubtitles(
            possible = true,
            scope = scope,
            host = object : BorrowSubtitleHost {
                override val filmMs = 120_000L
                override val autoSync = false
                override fun allowed() = true
                override suspend fun copies(opened: List<String>) = listOf(copy)
                override fun link(copy: BorrowCopySpec, size: Long, onBlocked: () -> Unit) = null
                override fun permits(url: String, led: String?, dispositions: List<String>) = true
                override fun found(subtitles: List<LateSubtitle>) { offered += subtitles }
                override fun lost() {}
            },
        )
        borrowedSubs.remember(copy, index, 1_000_000L, null, emptyList())
        borrowedSubs.menu(true)
        // Offer synchronously via a second look after remember; SETTLE_MS is skipped if copies already known, so wait briefly.
        val deadline = System.nanoTime() + 2_000_000_000L
        while (offered.size < 2 && System.nanoTime() < deadline) Thread.sleep(10)
        assertEquals(2, offered.size)

        val frCopyUrl = offered.first { it.lang == "fra" }.url
        val enCopyUrl = offered.first { it.lang == "eng" }.url
        assertTrue(borrowedSubs.matchesTrack(frCopyUrl, copy.url, 3L))
        assertFalse(borrowedSubs.matchesTrack(enCopyUrl, copy.url, 3L))
        assertFalse(borrowedSubs.matchesTrack(frCopyUrl, "https://other.example/movie.mkv", 3L))

        val slotChoice = SubtitleChoice(VeraStandbySlots.BORROWED_SUBTITLE_ID, lang = "fra", label = "French [CC]", source = VeraSubtitles.IN_FILE, isCaption = true, isBorrowed = true)
        val frCopyChoice = SubtitleChoice("copy:late:1", lang = "fra", label = "French [CC]", url = frCopyUrl, source = VeraSubtitles.FROM_OTHER_COPY, isLate = true)
        val enCopyChoice = SubtitleChoice("copy:late:2", lang = "eng", label = "English", url = enCopyUrl, source = VeraSubtitles.FROM_OTHER_COPY, isLate = true)
        val all = listOf(slotChoice, frCopyChoice, enCopyChoice)

        // With the standby slot active for (copy.url, 3L), the duplicate French From-another-copy row is hidden while English stays.
        val visibleActive = all.filterNot { c ->
            val same = borrowedSubs.matchesTrack(c.url, copy.url, 3L)
            BorrowRules.hideCopyRow(slotActive = true, sameCopy = same, sameTrack = same, rowSelected = c.isSelected)
        }
        assertEquals(listOf(VeraStandbySlots.BORROWED_SUBTITLE_ID, "copy:late:2"), visibleActive.map { it.id })

        // Once playback returns to own audio (slot inactive), the French From-another-copy row is visible again.
        val visibleInactive = listOf(frCopyChoice, enCopyChoice).filterNot { c ->
            val same = borrowedSubs.matchesTrack(c.url, copy.url, 3L)
            BorrowRules.hideCopyRow(slotActive = false, sameCopy = same, sameTrack = same, rowSelected = c.isSelected)
        }
        assertEquals(listOf("copy:late:1", "copy:late:2"), visibleInactive.map { it.id })
        borrowedSubs.release()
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
