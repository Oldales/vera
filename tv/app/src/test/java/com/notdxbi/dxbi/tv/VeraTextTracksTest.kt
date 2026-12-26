package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import com.notdxbi.dxbi.tv.playback.VeraTextTracks
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The lines a video file has loaded (vera/proofs/SubtitleKeptSpec.lean) */
class VeraTextTracksTest {
    private val tracks = VeraTextTracks(most = 1000).apply {
        has("en")
        has("fr")
        begin(0)
    }

    private fun add(start: Int, end: Int?, words: String, id: String = "en") =
        tracks.add(id, start * S, end?.let { it * S } ?: C.TIME_UNSET, words.toByteArray())

    private fun read(id: String = "en") = generateSequence { tracks.next(id) }.map { String(it.data) }.toList()

    @Test
    fun `turned on in the middle of a line, that one comes, and what is over doesn't`() {
        add(1, 3, "over")
        add(2, 60, "a sign that stays")
        add(9, 12, "said now")
        add(20, 22, "later")
        assertEquals(true, tracks.open("en", 10 * S))
        assertEquals(listOf("a sign that stays", "said now", "later"), read())
        add(30, 31, "loaded since")
        assertEquals(listOf("loaded since"), read())
        tracks.jump(21 * S)
        assertEquals(listOf("a sign that stays", "later", "loaded since"), read())
    }

    @Test
    fun `the lines of the picture on screen come too`() {
        val one = 41_708L
        for (i in 0 until 24) tracks.add("en", 9 * S + i * one, 9 * S + (i + 1) * one, byteArrayOf(i.toByte()))
        tracks.open("en", 10 * S + 3 * one)
        val first = tracks.next("en")!!
        assertEquals(true, first.end > 9.87 * S && first.end < 9.95 * S)
    }

    @Test
    fun `when the video starts over, its first lines come before the last ones there were`() {
        tracks.open("en", 0)
        tracks.add("en", 540 * S, 543 * S, byteArrayOf(9))
        tracks.next("en")
        tracks.begin(0)
        tracks.add("en", 1 * S, 3 * S, byteArrayOf(1))
        tracks.jump(0)
        tracks.add("en", 5 * S, 8 * S, byteArrayOf(2))
        assertEquals(listOf(1L, 5L, 540L), generateSequence { tracks.next("en") }.map { it.start / S }.toList())
    }

    @Test
    fun `a picture stays until the next`() {
        add(1, null, "one")
        add(5, null, "two")
        add(20, null, "three")
        tracks.open("en", 10 * S)
        assertEquals(listOf("two", "three"), read())
    }

    @Test
    fun `loaded again, nothing is read twice, and the same line twice stays two`() {
        val load = { add(9, 12, "said"); add(9, 12, "said"); add(20, 22, "later"); add(30, 32, "last") }
        load()
        tracks.open("en", 10 * S)
        repeat(3) { tracks.next("en") }
        tracks.begin(10 * S)
        load()
        assertEquals(listOf("last"), read())
        tracks.begin(10 * S)
        load()
        assertEquals(emptyList<String>(), read())
        tracks.jump(10 * S)
        assertEquals(listOf("said", "said", "later", "last"), read())
    }

    @Test
    fun `peeked at, a line stays`() {
        add(1, 2, "one")
        tracks.open("en", 0)
        assertEquals("one", tracks.next("en", keep = true)?.data?.let(::String))
        assertEquals(listOf("one"), read())
        assertNull(tracks.next("en", keep = true))
    }

    @Test
    fun `too much, and the biggest one that's off goes until the next load`() {
        tracks.open("en", 0)
        add(1, 2, "e".repeat(900))
        add(1, 2, "f".repeat(50), "fr")
        assertEquals(true, tracks.open("fr", 0))
        tracks.close("fr")
        add(2, 3, "f".repeat(60), "fr")
        assertEquals("some of it is missing", false, tracks.open("fr", 0))
        add(3, 4, "f", "fr")
        assertEquals(emptyList<String>(), read("fr"))
        assertEquals("the one that shows stays", 1, read().size)
        tracks.begin(0)
        add(3, 4, "f", "fr")
        assertEquals(listOf("f"), read("fr"))
        assertEquals(true, tracks.open("fr", 0))
    }

    @Test
    fun `what is long over goes, and a line still showing doesn't`() {
        add(1, 2, "over")
        add(1, 500, "a sign")
        add(100, 101, "said")
        tracks.passed(100 * S)
        tracks.open("en", 0)
        assertEquals(listOf("a sign", "said"), read())
    }

    @Test
    fun `a track nobody told of isn't here`() {
        add(1, 2, "one", "it")
        assertNull(tracks.open("it", 0))
        assertNull(tracks.next("it"))
    }

    private companion object {
        const val S = 1_000_000L
    }
}
