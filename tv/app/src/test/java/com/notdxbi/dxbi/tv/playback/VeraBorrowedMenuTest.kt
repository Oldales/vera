package com.notdxbi.dxbi.tv.playback

import java.util.Locale
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/** The phone's Audio menu with what other copies have */
class VeraBorrowedMenuTest {
    private val before = Locale.getDefault()

    @Before fun english() = Locale.setDefault(Locale.US)
    @After fun back() = Locale.setDefault(before)

    private fun names(rows: List<MenuLanguage<*>>) = rows.map { it.name }
    private fun titles(row: MenuLanguage<*>) = row.versions.map { listOf(it.title, it.detail).filter(String::isNotEmpty).joinToString(" | ") }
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
}
