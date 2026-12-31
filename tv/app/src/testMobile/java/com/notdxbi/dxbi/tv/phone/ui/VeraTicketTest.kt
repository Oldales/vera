package com.notdxbi.dxbi.tv.phone.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.ui.shared.TicketPaper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a stream's ticket says, and that it can be read on its paper */
class VeraTicketTest {
    private fun contrast(a: Color, b: Color): Float {
        val (x, y) = listOf(a.luminance(), b.luminance()).sortedDescending()
        return (x + .05f) / (y + .05f)
    }

    /** On the paper where it is lightest and where it is darkest, the stub's own shade with it */
    @Test fun theInkCanBeReadOnEveryPaper() {
        for ((name, look) in listOf("dark" to TicketPaper.Dark, "best" to TicketPaper.Best, "dark, spent" to TicketPaper.Dark.spent, "best, spent" to TicketPaper.Best.spent)) {
            val face = listOf(Color.White.copy(alpha = look.light).compositeOver(look.paper), look.paper, Color.Black.copy(alpha = look.dark).compositeOver(look.paper))
            val stub = face.map { Color.Black.copy(alpha = look.stub).compositeOver(it) }
            fun check(what: String, ink: Color, alpha: Float, on: List<Color>) = on.forEach {
                val c = contrast(ink.copy(alpha = alpha).compositeOver(it), it)
                assertTrue("$name: $what has $c", c >= 4.5f)
            }
            check("title", look.ink, 1f, face)
            check("facts", look.ink, .86f, face)
            check("file", look.ink, if ("spent" in name) .86f else .76f, face)
            if ("spent" in name) continue // (a torn one says only "Didn’t play", and has no stub)
            check("good", look.good, .86f, face)
            check("bad", look.bad, .86f, face)
            check("quality", look.ink, 1f, stub)
            check("HDR", look.ink, .82f, stub)
        }
    }

    private fun words(best: Boolean = false, change: (StreamOption) -> StreamOption = { it }) = change(STREAM).ticketWords(best, TicketPaper.Dark)

    @Test fun aTicketSaysWhatTheStreamIs() {
        val web = words(best = true)
        assertEquals("4K", web.quality)
        assertEquals("HDR", web.under)
        assertEquals("Web", web.title)
        assertEquals("Best pick · Instant · HEVC · 18.4 GB · English, French", web.facts.text)
        assertEquals("Fixture · First Addon\nThe.Long.Orbit.mkv", web.file)
        assertEquals("no file name known", "Fixture · First Addon", words { it.copy(filename = "") }.file)
        assertFalse(web.poor)
        val torrent = words { it.copy(source = "HDTV", torrent = true, seeds = 148, instant = false, pending = true, hdr = false, dv = true) }
        assertEquals("HDTV torrent", torrent.title)
        assertEquals("Dolby Vision", torrent.under)
        assertTrue(torrent.facts.text.startsWith("Not cached · ") && torrent.facts.text.endsWith(" · 148 seeds"))
    }

    @Test fun aPoorOrUnknownOneSaysSo() {
        val cam = words { it.copy(source = "CAM") }
        assertEquals("Filmed in a cinema", cam.title)
        assertTrue(cam.poor)
        assertEquals("nothing known: where it's from", "Fixture", words { it.copy(source = "") }.title)
        assertEquals(1, words { it.copy(lesser = true) }.notes.size)
        assertEquals("Torrent", words { it.copy(source = "Other", torrent = true) }.title)
        assertEquals("a clip isn't the film", "Clip · Instant · HEVC · 18.4 GB · English", words { it.copy(clip = true, langs = listOf("English", "Not listed (maybe more)")) }.facts.text)
    }

    @Test fun aTicketSaysOnlyWhatIsKnown() {
        assertEquals("Instant · HEVC", words { it.copy(size = 0.0, seeds = -1, langs = emptyList()) }.facts.text)
        assertEquals("Instant · HEVC · 0 seeds", words { it.copy(size = 0.0, seeds = 0, langs = emptyList()) }.facts.text)
    }

    /** Its stub is gone, and what that said with it */
    @Test fun oneThatDidntPlayStillSaysWhatItWas() {
        assertEquals("Didn’t play · 4K HDR · HEVC · 18.4 GB · English, French", words(best = true).spent)
        assertEquals("Didn’t play · HEVC", words { it.copy(res = 0, hdr = false, size = 0.0, langs = emptyList()) }.spent)
        assertEquals("Didn’t play · 4K HDR · Fixture · 18.4 GB", STREAM.bestWords("Play the best stream", TicketPaper.Best).spent)
    }

    @Test fun verasOwnPickHasThePlayMarkForAQuality() {
        val best = STREAM.bestWords("Play the best stream", TicketPaper.Best)
        assertNull(best.quality)
        assertEquals("Play the best stream", best.title)
        assertTrue(best.facts.text.startsWith("Instant · 4K HDR"))
    }

    @Test fun theLoadingScreenSaysWhichItIs() {
        assertEquals("4K HDR · Fixture", STREAM.ticketLine())
        assertEquals("4K Dolby Vision · Fixture", STREAM.copy(dv = true).ticketLine())
        assertEquals("Fixture", STREAM.copy(res = 0, hdr = false).ticketLine())
    }

    private companion object {
        val STREAM = StreamOption(
            index = 0, play = "#/player/fixture/0", addon = "First Addon", filename = "The.Long.Orbit.mkv", label = "4K HDR", torrent = false,
            provider = "Fixture", site = "", codec = "HEVC", instant = true, pending = false, lesser = false, res = 2160, hdr = true, dv = false,
            size = 18.4e9, seeds = -1, source = "WEB", langs = listOf("English", "French"),
        )
    }
}
