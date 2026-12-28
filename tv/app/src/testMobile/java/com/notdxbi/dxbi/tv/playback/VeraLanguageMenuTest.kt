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

    private fun <T> main(rows: MenuRows, all: List<MenuLanguage<T>>) = names(VeraLanguageMenu.of(rows.main, all))
    private fun <T> more(rows: MenuRows, all: List<MenuLanguage<T>>) = names(VeraLanguageMenu.of(rows.more, all))
    private fun opened(all: List<MenuLanguage<*>>, wanted: List<String>, plays: String? = null) = VeraLanguageMenu.look(MenuRows(), all, wanted, plays)

    @Test
    fun `a few languages are all on the menu, the viewer's first`() {
        val all = rows("de", "en", "fr")
        val menu = opened(all, listOf("fre", "ja"))
        assertEquals(listOf("French", "English", "German"), main(menu, all))
        assertTrue(menu.more.isEmpty())
    }

    @Test
    fun `with many the menu has the viewer's and what plays, and More languages the rest`() {
        val all = rows("ar", "da", "nl", "en", "fr", "de", "it")
        val menu = opened(all, listOf("en", "ja", "fr"), "deu")
        assertEquals(listOf("English", "French", "German"), main(menu, all))
        assertEquals(listOf("Arabic", "Danish", "Dutch", "German", "Italian"), more(menu, all))
        // (none of the viewer's: the first there are)
        assertEquals(listOf("Arabic", "Danish", "Dutch", "Italian"), main(opened(all, emptyList(), "ita"), all))
    }

    @Test
    fun `picks and subtitles going off move no row`() {
        val all = rows("ar", "da", "nl", "en", "fr", "de", "it")
        val wanted = listOf("en", "fr")
        var menu = opened(all, wanted, "deu")
        for (plays in listOf(null, "dan", null, "ara", "eng", "deu", "ita")) {
            val next = VeraLanguageMenu.look(menu, all, wanted, plays)
            assertEquals(menu.main, next.main.take(menu.main.size))
            assertEquals(menu.more, next.more)
            assertEquals("a redraw changes nothing", next, VeraLanguageMenu.look(next, all, wanted, plays))
            menu = next
        }
        assertEquals(listOf("English", "French", "German", "Danish", "Arabic", "Italian"), main(menu, all))
    }

    @Test
    fun `languages that come in late move no row`() {
        val own = rows("en", "fr", "de", "it", "es")
        val all = rows("en", "fr", "de", "it", "es", "ja", "ar")
        val menu = VeraLanguageMenu.look(opened(own, listOf("en", "ja"), "eng"), all, listOf("en", "ja"), "eng")
        // (Japanese is one of the viewer's, so it's on the menu itself)
        assertEquals(listOf("English", "French", "German", "Italian", "Spanish", "Japanese"), main(menu, all))
        assertEquals(listOf("Arabic"), more(menu, all))
        // Room for one more
        val few = rows("en", "it")
        val three = rows("en", "it", "fr")
        assertEquals(listOf("Italian", "English", "French"), main(VeraLanguageMenu.look(opened(few, listOf("it")), three, listOf("it"), null), three))
        // More languages is by name again the next time it opens
        val many = rows("en", "de", "it", "nl", "pt", "sv")
        val late = rows("en", "de", "it", "nl", "pt", "sv", "ar")
        val grown = VeraLanguageMenu.look(opened(many, listOf("en")), late, listOf("en"), null)
        assertEquals(listOf("Dutch", "German", "Italian", "Portuguese", "Swedish", "Arabic"), more(grown, late))
        assertEquals(listOf("Arabic", "Dutch", "German", "Italian", "Portuguese", "Swedish"), more(VeraLanguageMenu.sorted(grown, late), late))
    }

    @Test
    fun `one that couldn't be had makes way for the next`() {
        val versions = listOf("a", "b").map { MenuVersion(it, it, "") }
        assertEquals("a", VeraLanguageMenu.best(versions) { false })
        assertEquals("b", VeraLanguageMenu.best(versions) { it == "a" })
        assertEquals("a", VeraLanguageMenu.best(versions) { true })
    }

    @Test
    fun `sound without a language goes with the one it names`() {
        val all = VeraLanguageMenu.audio(listOf(track("1", "en"), track("2", null, "English Stereo", 2, null), track("3", null, "Main")), "b", emptyList(), emptyList())
        assertEquals(listOf("English", "Main"), names(all))
        assertEquals(listOf("5.1 | Dolby Digital+", "Stereo"), titles(all[0]))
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
        assertEquals(listOf("French", "Other"), main(opened(several, listOf("", "und")), several))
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
            wanted = emptyList(),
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
            listOf(track("a", "es", "Audio description"), track("1", "es-ES")), "b", listOf(BorrowLanguage("Spanish (Latino)", "spa", "latin")), emptyList(),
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
