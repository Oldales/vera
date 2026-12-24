package com.notdxbi.dxbi.tv

import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test
import com.notdxbi.dxbi.tv.playback.VeraSubtitleStack

/** `vera/proofs/SubtitleStackSpec.lean`, on the player's own lines */
class VeraSubtitleStackTest {
    /** A line where Media3 puts one from an ASS file that names no place: [anchor] END = bottom, START = top */
    private fun ass(text: String, anchor: Int = Cue.ANCHOR_TYPE_END, position: Float = .5f) = Cue.Builder()
        .setText(text)
        .setLine(when (anchor) { Cue.ANCHOR_TYPE_END -> .95f; Cue.ANCHOR_TYPE_MIDDLE -> .5f; else -> .05f }, Cue.LINE_TYPE_FRACTION)
        .setLineAnchor(anchor)
        .setPosition(position)
        .setPositionAnchor(Cue.ANCHOR_TYPE_MIDDLE)
        .build()

    private fun srt(text: String) = Cue.Builder().setText(text).build()

    private fun texts(cues: List<Cue>) = cues.map { it.text.toString() }

    @Test
    fun twoPeopleTalkingAtOnceAreStackedWithTheOlderLineLowest() {
        // (Jujutsu Kaisen, season 3, episode 2, at 13:48)
        val older = ass("Because of me, so many people died!")
        val out = VeraSubtitleStack().stack(listOf(older, ass("Because of us.")))
        assertEquals(listOf("Because of us.\nBecause of me, so many people died!"), texts(out))
        assertEquals(older.line, out[0].line)
        assertEquals(older.lineAnchor, out[0].lineAnchor)
        assertEquals(older.position, out[0].position)
        assertEquals(older.positionAnchor, out[0].positionAnchor)
    }

    @Test
    fun linesWithNoPlaceOfTheirOwnStackUpFromTheBottomToo() {
        assertEquals(listOf("Three\nTwo\nOne"), texts(VeraSubtitleStack().stack(listOf(srt("One"), srt("Two"), srt("Three")))))
        fun vtt(text: String) = Cue.Builder().setText(text).setLine(-1f, Cue.LINE_TYPE_NUMBER).setLineAnchor(Cue.ANCHOR_TYPE_START).build()
        assertEquals(listOf("Two\nOne"), texts(VeraSubtitleStack().stack(listOf(vtt("One"), vtt("Two")))))
    }

    @Test
    fun aLineKeepsItsRowUntilItEnds() {
        val stack = VeraSubtitleStack()
        val me = ass("Because of me, so many people died!")
        val us = ass("Because of us.")
        assertEquals(listOf(me), stack.stack(listOf(me)))
        assertEquals(listOf("Because of us.\nBecause of me, so many people died!"), texts(stack.stack(listOf(me, us))))
        // the older line ends: the newer one stays a row up, over an empty one
        assertEquals(listOf("Because of us.\n"), texts(stack.stack(listOf(us))))
        // (the player says the same again)
        assertEquals(listOf("Because of us.\n"), texts(stack.stack(listOf(us))))
        // the next line takes the empty row
        assertEquals(listOf("Because of us.\nNext"), texts(stack.stack(listOf(us, ass("Next")))))
        val last = listOf(ass("Next"))
        assertSame(last, stack.stack(last))
    }

    @Test
    fun aLineOnScreenKeepsItsRowWhenTheFileListsTheNewerOneFirst() {
        val stack = VeraSubtitleStack()
        stack.stack(listOf(srt("Older")))
        assertEquals(listOf("Newer\nOlder"), texts(stack.stack(listOf(srt("Newer"), srt("Older")))))
    }

    @Test
    fun anEmptyRowIsAsHighAsItsLineWas() {
        val stack = VeraSubtitleStack()
        stack.stack(listOf(srt("Two\nrows"), srt("Newer")))
        assertEquals(listOf("Newer\n\n"), texts(stack.stack(listOf(srt("Newer")))))
    }

    @Test
    fun rowsAreForgottenOnceNothingShows() {
        val stack = VeraSubtitleStack()
        stack.stack(listOf(srt("One"), srt("Two")))
        // (a seek clears the subtitles first)
        assertEquals(emptyList<Cue>(), stack.stack(emptyList()))
        val alone = listOf(srt("Two"))
        assertSame(alone, stack.stack(alone))
        // nor does another spot's line keep them
        stack.stack(listOf(srt("One"), srt("Two")))
        stack.stack(listOf(ass("Sign", Cue.ANCHOR_TYPE_START)))
        assertSame(alone, stack.stack(alone))
    }

    @Test
    fun atTheTopTheOlderLineStaysHighest() {
        val top = Cue.ANCHOR_TYPE_START
        assertEquals(listOf("One\nTwo"), texts(VeraSubtitleStack().stack(listOf(ass("One", top), ass("Two", top)))))
    }

    @Test
    fun copiesOfALineShowOnce() {
        val sign = ass("One More Time", Cue.ANCHOR_TYPE_MIDDLE)
        val fill = ass("One More Time", Cue.ANCHOR_TYPE_MIDDLE)
        val out = VeraSubtitleStack().stack(listOf(sign, ass("Episode 49", Cue.ANCHOR_TYPE_START), sign, fill))
        assertEquals(listOf("One More Time", "Episode 49"), texts(out))
        assertSame("the last copy is the one that was on top", fill, out[0])
    }

    @Test
    fun linesOnSpotsOfTheirOwnAreLeftAlone() {
        val apart = listOf(ass("Dialogue"), ass("Sign", Cue.ANCHOR_TYPE_START), ass("Sign", position = .2f))
        assertSame(apart, VeraSubtitleStack().stack(apart))
        val group = CueGroup(apart, 42L)
        assertSame(group, VeraSubtitleStack().stack(group))
        val one = listOf(ass("Dialogue"))
        assertSame(one, VeraSubtitleStack().stack(one))
        assertEquals(emptyList<Cue>(), VeraSubtitleStack().stack(emptyList()))
    }

    @Test
    fun theMomentItShowsAtIsKept() {
        val out = VeraSubtitleStack().stack(CueGroup(listOf(srt("One"), srt("Two")), 827_730_000L))
        assertEquals(827_730_000L, out.presentationTimeUs)
        assertEquals(1, out.cues.size)
    }
}
