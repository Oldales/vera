package com.notdxbi.dxbi.tv.playback

import com.notdxbi.dxbi.tv.playback.VeraLanguageMenu.Tap
import java.util.Locale
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The cases of vera/proofs/LanguageMenuSpec.lean, and how rows are named */
class VeraLanguageMenuTest {
    private val before = Locale.getDefault()

    @Before fun english() = Locale.setDefault(Locale.US)
    @After fun back() = Locale.setDefault(before)

    private data class Sub(
        override val lang: String?, override val label: String? = null, override val source: Int = VeraSubtitles.IN_FILE, override val forced: Boolean = false,
    ) : VeraSubtitleInfo

    private fun rows(vararg tags: String) = VeraLanguageMenu.subtitles(tags.map { Sub(it) }, emptyList())
    private fun names(rows: List<MenuLanguage<*>>) = rows.map { it.name }
    private fun titles(row: MenuLanguage<*>) = row.versions.map { listOf(it.title, it.detail).filter(String::isNotEmpty).joinToString(" | ") }

    @Test
    fun `a few languages are all on the menu, the viewer's first`() {
        val pages = VeraLanguageMenu.pages(rows("de", "en", "fr"), listOf("fre", "ja"), emptySet())
        assertEquals(listOf("French", "English", "German"), names(pages.main))
        assertTrue(pages.more.isEmpty())
    }

    @Test
    fun `with many the menu has the viewer's and what plays, and More languages the rest`() {
        val all = rows("ar", "da", "nl", "en", "fr", "de", "it")
        val pages = VeraLanguageMenu.pages(all, listOf("en", "ja", "fr"), setOf("deu"))
        assertEquals(listOf("English", "French", "German"), names(pages.main))
        assertEquals(listOf("Arabic", "Danish", "Dutch", "German", "Italian"), names(pages.more))
        // (none of the viewer's: the first there are)
        assertEquals(listOf("Arabic", "Danish", "Dutch", "Italian"), names(VeraLanguageMenu.pages(all, emptyList(), setOf("ita")).main))
    }

    @Test
    fun `a pick moves no row`() {
        val all = rows("ar", "da", "nl", "en", "fr", "de", "it")
        val wanted = listOf("en", "fr")
        val was = names(VeraLanguageMenu.pages(all, wanted, setOf("eng")).main)
        for (picked in all) {
            assertEquals(was, names(VeraLanguageMenu.pages(all, wanted, setOf("eng", picked.key)).main).take(was.size))
        }
    }

    @Test
    fun `a language is one row whatever its tags say`() {
        val all = VeraLanguageMenu.subtitles(
            listOf(Sub("pt-BR"), Sub("por"), Sub("pob", "3", VeraSubtitles.FROM_ADDON), Sub("en"), Sub("eng", "eng", VeraSubtitles.FROM_ADDON), Sub(null, "English SDH")),
            listOf("en"),
        )
        assertEquals(listOf("English", "Portuguese"), names(all))
        assertEquals(listOf("In the file", "SDH | In the file", "From a subtitle addon"), titles(all[0]))
        assertEquals(listOf("Brazil | In the file", "In the file", "Brazil | From a subtitle addon"), titles(all[1]))
    }

    @Test
    fun `a tap plays a whole subtitle before signs only, and the nearest first`() {
        val all = VeraLanguageMenu.subtitles(
            listOf(
                Sub("en", "Signs & Songs"), Sub("en", null, forced = true), Sub("en", "English", VeraSubtitles.FROM_ADDON),
                Sub("en", "English", VeraSubtitles.FROM_ADDON), Sub("en", "English (SDH)", VeraSubtitles.WITH_STREAM),
            ),
            emptyList(),
        ).single()
        assertEquals(
            listOf("SDH | With this stream", "From a subtitle addon", "From a subtitle addon 2", "Signs & Songs | In the file", "Signs only | In the file"),
            titles(all),
        )
    }

    @Test
    fun `a name in the language's own words adds nothing`() {
        assertEquals(listOf("In the file"), titles(VeraLanguageMenu.subtitles(listOf(Sub("fr", "Français")), emptyList()).single()))
        assertEquals(listOf("Canada | In the file"), titles(VeraLanguageMenu.subtitles(listOf(Sub("fr", "Français (Canada)")), emptyList()).single()))
    }

    @Test
    fun `those that name no language are last`() {
        assertEquals(listOf("French", "Notes"), names(VeraLanguageMenu.subtitles(listOf(Sub("und", "Notes"), Sub("fr")), listOf("en"))))
        val several = VeraLanguageMenu.subtitles(listOf(Sub(null, "Notes"), Sub("und"), Sub("fr")), listOf("en"))
        assertEquals(listOf("French", "Other"), names(several))
        assertEquals(listOf("Notes | In the file", "In the file"), titles(several[1]))
        // (and "" is never one of the viewer's)
        assertEquals(listOf("French", "Other"), names(VeraLanguageMenu.pages(several, listOf("", "und"), emptySet()).main))
    }

    private fun track(id: String, lang: String?, label: String? = null, channels: Int = 6, mime: String? = "audio/eac3", commentary: Boolean = false, plays: Boolean = true) =
        AudioTrackOption(id, 0, 0, lang, label, channels, mime, isCommentary = commentary, isSupported = plays, detail = PlayerTrackController.audioDetail(channels, mime, plays))

    @Test
    fun `audio from another copy is a language like any other`() {
        val all = VeraLanguageMenu.audio(
            listOf(
                track("c", "en", "Director's Commentary", 2, null, commentary = true), track("t", "en", null, 8, "audio/true-hd", plays = false),
                track("1", "en"), track("2", "en", "English Stereo", 2, null), track("b", "de", channels = 2, mime = null),
            ),
            borrowed = "b",
            others = listOf(BorrowLanguage("Spanish (Latino)", "spa", "latin"), BorrowLanguage("Spanish", "spa"), BorrowLanguage("Japanese", "jpn")),
        )
        assertEquals(listOf("English", "German", "Japanese", "Spanish"), names(all))
        assertEquals(
            listOf("5.1 | Dolby Digital+", "Stereo", "Director's Commentary | Stereo", "7.1 | TrueHD · can't play here"),
            titles(all[0]),
        )
        assertEquals(listOf("Stereo | From another copy"), titles(all[1]))
        assertEquals(listOf("From another copy"), titles(all[2]))
        assertEquals(listOf("Latin America | From another copy", "From another copy"), titles(all[3]))
    }

    @Test
    fun `the video's own sound goes before another copy's, and sound for the blind after it`() {
        val spanish = VeraLanguageMenu.audio(
            listOf(track("a", "es", "Audio description"), track("1", "es-ES")), "b", listOf(BorrowLanguage("Spanish (Latino)", "spa", "latin")),
        ).single()
        assertEquals(listOf("Spain | 5.1 · Dolby Digital+", "Latin America | From another copy", "Audio description | 5.1 · Dolby Digital+"), titles(spanish))
    }

    @Test
    fun `a tap on what plays opens its versions and never starts it anew`() {
        assertEquals(Tap.PLAY, VeraLanguageMenu.tap(plays = false, getting = true, count = 3))
        assertEquals(Tap.VERSIONS, VeraLanguageMenu.tap(plays = true, getting = false, count = 2))
        assertEquals(Tap.NOTHING, VeraLanguageMenu.tap(plays = true, getting = false, count = 1))
        assertEquals("the one on its way isn't wanted any more", Tap.KEEP, VeraLanguageMenu.tap(plays = true, getting = true, count = 2))
    }
}
