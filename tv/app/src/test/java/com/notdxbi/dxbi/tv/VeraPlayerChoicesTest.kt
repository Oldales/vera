package com.notdxbi.dxbi.tv

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.playback.VeraQualities
import com.notdxbi.dxbi.tv.playback.VeraQuality
import com.notdxbi.dxbi.tv.playback.VeraSubtitleInfo
import com.notdxbi.dxbi.tv.playback.VeraSubtitles

/** The player menus' lists (VeraPlayerChoices.kt), shared by the TV's PlayerControls and a phone's PhoneControls */
class VeraPlayerChoicesTest {
    // (language names are the device's: the tests read them in English)
    private var locale: java.util.Locale = java.util.Locale.getDefault()

    @org.junit.Before
    fun english() {
        locale = java.util.Locale.getDefault()
        java.util.Locale.setDefault(java.util.Locale.US)
    }

    @org.junit.After
    fun restore() = java.util.Locale.setDefault(locale)

    private data class Sub(
        override val lang: String?,
        override val label: String?,
        override val source: Int,
        override val forced: Boolean = false,
        val late: Boolean = false,
        override val caption: Boolean = false,
        override val borrowed: Boolean = false,
    ) : VeraSubtitleInfo

    private fun stream(vararg rows: JSONObject) = JSONObject().put("qualities", JSONArray().apply { rows.forEach { put(it) } })
    private fun quality(link: String, label: String, current: Boolean = false, detail: String = "", res: Int = 0, mbps: Double = 0.0) =
        JSONObject().put("link", link).put("label", label).put("current", current).put("detail", detail).put("res", res).put("mbps", mbps)

    @Test
    fun qualitiesKeepThePagesOrderAndDropRowsWithoutALinkOrName() {
        val list = VeraQualities.parse(stream(
            quality("#/player/a", "4K", detail = "Ready to play · 18.2 GB", res = 2160, mbps = 31.4),
            quality("", "1080p"),
            quality("#/player/b", "1080p", current = true, res = 1080, mbps = 8.0),
            quality("#/player/c", ""),
            quality("#/player/d", "720p", res = 720),
        ))
        assertEquals(listOf("#/player/a", "#/player/b", "#/player/d"), list.map { it.link })
        assertEquals(listOf(false, true, false), list.map { it.current })
        assertEquals(2160, list[0].res)
        assertEquals(31.4, list[0].mbps, 0.0001)
    }

    @Test
    fun qualityShowsOnlyWithAnotherStreamToSwitchTo() {
        assertFalse(VeraQualities.canSwitch(VeraQualities.parse(JSONObject())))
        assertFalse(VeraQualities.canSwitch(VeraQualities.parse(stream(quality("#/player/a", "1080p", current = true)))))
        assertTrue(VeraQualities.canSwitch(VeraQualities.parse(stream(quality("#/player/a", "1080p", current = true), quality("#/player/b", "720p")))))
        assertTrue(VeraQualities.parse(null).isEmpty())
    }

    @Test
    fun qualityDetailAddsTheBitrateAfterThePagesDetail() {
        assertEquals("Ready to play · 18.2 GB · 31.4 Mbps", VeraQualities.detail(VeraQuality("#a", "4K", "Ready to play · 18.2 GB", false, 2160, 31.4)))
        assertEquals("8 Mbps", VeraQualities.detail(VeraQuality("#b", "1080p", "", true, 1080, 8.0)))
        assertEquals("Torrentio", VeraQualities.detail(VeraQuality("#c", "720p", " Torrentio ", false)))
        assertEquals("", VeraQualities.detail(VeraQuality("#d", "480p", "", false)))
    }

    @Test
    fun subtitleSourcesComeFromThePlayersTrackIds() {
        assertEquals(VeraSubtitles.IN_FILE, VeraSubtitles.sourceOf(null))
        assertEquals(VeraSubtitles.IN_FILE, VeraSubtitles.sourceOf("3"))
        assertEquals(VeraSubtitles.WITH_STREAM, VeraSubtitles.sourceOf("stream:2"))
        assertEquals(VeraSubtitles.FROM_ADDON, VeraSubtitles.sourceOf("addon:7"))
        // (Media3 puts the group's number before a side-loaded file's id)
        assertEquals(VeraSubtitles.FROM_ADDON, VeraSubtitles.sourceOf("1:addon:late:-42"))
        assertEquals(VeraSubtitles.FROM_OTHER_COPY, VeraSubtitles.sourceOf("copy:late:99"))
        assertEquals(VeraSubtitles.WITH_STREAM, VeraSubtitles.lateSource("stream"))
        assertEquals(VeraSubtitles.FROM_ADDON, VeraSubtitles.lateSource("addon"))
        assertEquals(VeraSubtitles.FROM_OTHER_COPY, VeraSubtitles.lateSource("copy"))
        assertEquals(listOf("In the file", "With this stream", "From a subtitle addon", "From another copy"), VeraSubtitles.SOURCE_NAMES)
    }

    @Test
    fun aLaterSubtitleAlreadyInTheVideoIsNotListedTwice() {
        val sub = LateSubtitle("https://subs.example/en.srt", "en", "English", source = "addon")
        val id = VeraSubtitles.lateId(sub)
        assertTrue(id.startsWith("addon:late:"))
        assertTrue(VeraSubtitles.alreadyAttached(sub, setOf(id)))
        assertTrue(VeraSubtitles.alreadyAttached(sub, setOf("2:$id")))
        assertFalse(VeraSubtitles.alreadyAttached(sub, setOf("addon:0")))
    }

    @Test
    fun subtitleNamesSayTheLanguageThenWhatElseAndWhereFrom() {
        assertEquals("English", VeraSubtitles.label("en", "English SDH"))
        assertEquals("SDH · In the file", VeraSubtitles.detail("en", "English SDH", VeraSubtitles.IN_FILE))
        assertEquals("With this stream", VeraSubtitles.detail("en", "English", VeraSubtitles.WITH_STREAM))
        // (an addon's bare file number says nothing)
        assertEquals("From a subtitle addon", VeraSubtitles.detail("en", "3", VeraSubtitles.FROM_ADDON))
        assertEquals("Signs", VeraSubtitles.label(null, " Signs "))
        assertEquals("Subtitles", VeraSubtitles.label(null, null))
    }

    @Test
    fun languagesMatchAcrossTwoAndThreeLetterCodes() {
        assertTrue(VeraSubtitles.sameLanguage("en", "eng"))
        assertTrue(VeraSubtitles.sameLanguage("FR", "fra"))
        assertFalse(VeraSubtitles.sameLanguage("en", "fr"))
        assertFalse(VeraSubtitles.sameLanguage(null, "en"))
        assertEquals(listOf("eng", "fr"), VeraSubtitles.preferredLanguages("eng", "", null, "en", "fr", "fra"))
    }

    @Test
    fun signsOnlyIsForcedOrNamedSo() {
        assertTrue(VeraSubtitles.isSigns(Sub("en", "English", VeraSubtitles.IN_FILE, forced = true)))
        assertTrue(VeraSubtitles.isSigns(Sub("en", "Signs & Songs", VeraSubtitles.IN_FILE)))
        assertTrue(VeraSubtitles.isSigns(Sub("en", "English [Signs/Songs]", VeraSubtitles.IN_FILE)))
        assertTrue(VeraSubtitles.isSigns(Sub("en", "S&S", VeraSubtitles.IN_FILE)))
        assertTrue(VeraSubtitles.isSigns(Sub("en", "English (Forced)", VeraSubtitles.FROM_ADDON)))
        assertFalse(VeraSubtitles.isSigns(Sub("en", "English SDH", VeraSubtitles.IN_FILE)))
        assertFalse(VeraSubtitles.isSigns(Sub("en", "Full Subtitles", VeraSubtitles.IN_FILE)))
        assertFalse(VeraSubtitles.isSigns(Sub("en", null, VeraSubtitles.IN_FILE)))
        // A label that also says full or dialogue is a full track that includes the signs
        assertFalse(VeraSubtitles.isSigns(Sub("en", "English (Full + Songs)", VeraSubtitles.IN_FILE)))
        assertFalse(VeraSubtitles.isSigns(Sub("en", "Signs & Dialogue", VeraSubtitles.IN_FILE)))
        assertFalse(VeraSubtitles.isSigns(Sub("en", "Dialog + Signs", VeraSubtitles.FROM_ADDON)))
        assertFalse(VeraSubtitles.isSigns(Sub("en", "Full Subtitles [Songs]", VeraSubtitles.IN_FILE)))
        // A signs-only track never ranks ahead of a full one in the same language
        val subs = listOf(Sub("en", "Signs & Songs", VeraSubtitles.IN_FILE), Sub("en", "English", VeraSubtitles.FROM_ADDON))
        assertEquals(subs[1], VeraSubtitles.best(subs, "en", null, automatic = false) { false })
    }

    @Test
    fun anUntaggedTrackNamedForALanguageIsInIt() {
        assertTrue(VeraSubtitles.inLanguage(Sub(null, "English", VeraSubtitles.IN_FILE), "eng"))
        assertTrue(VeraSubtitles.inLanguage(Sub(null, "English SDH", VeraSubtitles.IN_FILE), "en"))
        assertTrue(VeraSubtitles.inLanguage(Sub("en", null, VeraSubtitles.IN_FILE), "eng"))
        assertFalse(VeraSubtitles.inLanguage(Sub(null, "Englishman", VeraSubtitles.IN_FILE), "en"))
        assertFalse("a tagged track is its tag's language", VeraSubtitles.inLanguage(Sub("fr", "English", VeraSubtitles.IN_FILE), "en"))
        assertFalse(VeraSubtitles.inLanguage(Sub(null, null, VeraSubtitles.IN_FILE), "en"))
        assertFalse(VeraSubtitles.inLanguage(Sub(null, "English", VeraSubtitles.IN_FILE), ""))
    }

    @Test
    fun topThreeTakesTheBestOfEachWantedLanguageThenTheNextBest() {
        val subs = listOf(
            Sub("en", "English", VeraSubtitles.FROM_ADDON),
            Sub("en", "English", VeraSubtitles.FROM_ADDON, late = true),
            Sub("de", "Deutsch", VeraSubtitles.IN_FILE),
            Sub("en", "English Forced", VeraSubtitles.IN_FILE, forced = true),
            Sub("en", "English", VeraSubtitles.IN_FILE),
            Sub("fr", "Français", VeraSubtitles.WITH_STREAM),
            Sub("es", "Español", VeraSubtitles.FROM_ADDON),
        )
        val top = VeraSubtitles.top(subs, listOf("en", "fr"))
        // English from the file (not its forced one), French, then the next English place (the addons', once)
        assertEquals(listOf(subs[4], subs[0], subs[5]), top)
        assertEquals(3, top.size)
    }

    @Test
    fun topFallsBackToTheFirstOnesWhenNoneIsInAWantedLanguage() {
        val subs = listOf(Sub("ja", "日本語", VeraSubtitles.FROM_ADDON), Sub("ko", null, VeraSubtitles.IN_FILE))
        assertEquals(listOf(subs[1], subs[0]), VeraSubtitles.top(subs, listOf("en")))
        assertTrue(VeraSubtitles.top(emptyList<Sub>(), listOf("en")).isEmpty())
    }

    @Test
    fun theAutomaticPickPrefersOneThePlayerHasOverOneThatCameLater() {
        val late = Sub("en", "English", VeraSubtitles.FROM_ADDON, late = true)
        val stream = Sub("en", "English", VeraSubtitles.WITH_STREAM)
        val forced = Sub("en", "Forced", VeraSubtitles.IN_FILE, forced = true)
        val french = Sub("fr", "Français", VeraSubtitles.IN_FILE)
        val all = listOf(late, french, forced, stream)
        assertEquals(stream, VeraSubtitles.best(all, "eng", null, automatic = true) { it.late })
        assertEquals(stream, VeraSubtitles.best(all, "en", null, automatic = false) { it.late })
        assertEquals(french, VeraSubtitles.best(all, "de", "fr", automatic = true) { it.late })
        assertNull(VeraSubtitles.best(emptyList<Sub>(), "en", null, automatic = true) { it.late })
    }

    @Test
    fun allSubtitlesAreGroupedByLanguageWithRepeatsNumbered() {
        val subs = listOf(
            Sub("fr", "Français", VeraSubtitles.FROM_ADDON),
            Sub("en", "English", VeraSubtitles.FROM_ADDON),
            Sub("en", "English", VeraSubtitles.FROM_ADDON),
            Sub("en", "English", VeraSubtitles.IN_FILE),
            Sub(null, "Commentary", VeraSubtitles.IN_FILE),
        )
        val groups = VeraSubtitles.byLanguage(subs, listOf("en"))
        assertEquals(listOf(java.util.Locale.forLanguageTag("en").displayLanguage, java.util.Locale.forLanguageTag("fr").displayLanguage, "Other"), groups.map { it.first })
        val english = groups[0].second
        assertEquals(listOf(subs[3], subs[1], subs[2]), english.map { it.first })
        assertEquals(listOf("", "", " 2"), english.map { it.second })
    }

    @Test
    fun dubLanguageDetectsDubsAndBorrowAudioWithoutFalsePositives() {
        assertEquals("eng", VeraSubtitles.dubLanguage("en", "ja", borrowed = false))
        assertEquals("fra", VeraSubtitles.dubLanguage("fre", "eng", borrowed = false))
        assertNull(VeraSubtitles.dubLanguage("en", "eng", borrowed = false))
        assertNull(VeraSubtitles.dubLanguage("es-419", "es-ES", borrowed = false))
        assertNull("unknown original language is not assumed to be a dub", VeraSubtitles.dubLanguage("en", "", borrowed = false))
        assertNull(VeraSubtitles.dubLanguage(null, "ja", borrowed = false))
        assertEquals("borrowed audio always counts", "fra", VeraSubtitles.dubLanguage("fr", "", borrowed = true))
        assertEquals("eng", VeraSubtitles.dubLanguage("en", "en", borrowed = true))
    }

    @Test
    fun dubCaptionMatchesFlagsAndExplicitLabelsWithoutSignsOrUnrelatedWords() {
        assertTrue(VeraSubtitles.isDubCaption(Sub("en", null, VeraSubtitles.IN_FILE, caption = true)))
        for (label in listOf(
            "English [CC]", "English (SDH)", "Closed Captions", "English - Closed Caption",
            "Hearing Impaired", "English Hearing-Impaired", "English Dubtitles", "English (Dubtitle)",
            "English (Dub)", "English Dubbed",
        )) {
            assertTrue(label, VeraSubtitles.isDubCaption(Sub("en", label, VeraSubtitles.IN_FILE)))
        }
        for (label in listOf("English", "English (Full)", "Dublin Documentary", "English (Signs & Songs)", "English Dub (Signs & Songs)")) {
            assertFalse(label, VeraSubtitles.isDubCaption(Sub("en", label, VeraSubtitles.IN_FILE)))
        }
        assertFalse("forced signs track never counts as a dub caption", VeraSubtitles.isDubCaption(Sub("en", "English [CC]", VeraSubtitles.IN_FILE, forced = true, caption = true)))
    }
}
