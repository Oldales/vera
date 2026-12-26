package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.VeraSignLines
import com.notdxbi.dxbi.tv.playback.VeraSignSink
import com.notdxbi.dxbi.tv.playback.VeraSignStage
import com.notdxbi.dxbi.tv.playback.isFont
import kotlin.random.Random
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraSignLinesTest {
    internal class Sink : VeraSignSink {
        val told = ArrayList<String>()
        var last = ByteArray(0)
        override fun track(head: String?) { told += "track $head" }
        override fun line(startMs: Long, lengthMs: Long, line: ByteArray) { told += "line $startMs $lengthMs"; last = line }
        override fun file(name: String) { told += "file $name" }
        override fun jumped() { told += "jumped" }
    }

    private val sink = Sink()

    @Test
    fun aLineComesOutAsItWentIn() {
        val chance = Random(7)
        // every length around the packing's steps, short ones as they are and long ones packed, easy and hard to pack
        for (size in (0..64) + (195..215) + 5000 + 300_000) for (line in listOf(chance.nextBytes(size), ByteArray(size) { (it % 7).toByte() }, ByteArray(size) { -1 })) {
            val text = VeraSignLines.behind("Words", line)
            assertFalse(text.any { it.isSurrogate() })
            assertEquals("Words", VeraSignLines.take(text, 5, 6, sink))
            assertArrayEquals("$size bytes", line, sink.last)
            // (it goes through the player as UTF-8 too)
            assertEquals(text, String(text.toByteArray()))
        }
        assertEquals(setOf("line 5 6"), sink.told.toSet())
    }

    @Test
    fun aLongDrawingTravelsSmall() {
        val drawing = "{\\p1}m 0 0 l ".toByteArray() + ByteArray(100_000) { "1234567890 "[it % 11].code.toByte() }
        assertTrue(VeraSignLines.behind("", drawing).length < 5_000)
    }

    @Test
    fun aFileIsKeptByName() {
        val lines = VeraSignLines()
        val name = lines.keep("a file".toByteArray())
        assertEquals(name, lines.keep("a file".toByteArray()))
        assertEquals("a file", String(lines.file(name)!!))
        assertEquals("Hi", VeraSignLines.take(VeraSignLines.behind("Hi", name), 0, 0, sink))
        assertEquals(listOf("file $name"), sink.told)
        assertNull(lines.file("another"))
    }

    @Test
    fun plainWordsStay() {
        assertNull(VeraSignLines.take("Hello\nthere", 0, 0, sink))
        assertTrue(sink.told.isEmpty())
    }

    @Test
    fun aFilesOwnMarksAreNoLines() {
        val odd = "Hello\uE7A4\uE7A5 there\uE7A6"
        assertEquals("Hello there", VeraSignLines.clean(odd))
        assertEquals("Hello", VeraSignLines.clean("Hello"))
    }

    @Test
    fun anOldHeadGetsItsColumns() {
        val events = "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
        for (whole in listOf("[Script Info]\n\n$events", "[Script Info]\r\n[events]\r\n; a note\r\nformat : Start"))
            assertEquals(whole, VeraSignStage.withColumns(whole))
        assertEquals("[Script Info]\nPlayResX: 640\n\n$events\n", VeraSignStage.withColumns("[Script Info]\nPlayResX: 640\n"))
        assertEquals("[Events]\n\n$events\n", VeraSignStage.withColumns("[Events]\n"))
    }

    @Test
    fun fontsAreToldApart() {
        for (type in listOf("application/x-truetype-font", "font/otf", "application/vnd.ms-opentype")) assertTrue(isFont("a", type))
        assertTrue(isFont("Cabin.TTF", "application/octet-stream"))
        assertFalse(isFont("cover.jpg", "image/jpeg"))
        assertFalse(isFont("notes.txt", "application/octet-stream"))
    }
}
