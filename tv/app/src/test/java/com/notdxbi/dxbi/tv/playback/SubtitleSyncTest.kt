package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Random
import kotlin.math.abs

/** Subtitles that sync themselves (vera/proofs/SubtitleSyncSpec.lean), on made-up talk */
class SubtitleSyncTest {
    // ---- The rules

    private fun sure(shift: Double) = SyncGuess(SyncTiming(shift = shift), 0.99)

    @Test
    fun onlyASureGuessThatCanBeSeenMovesThem() {
        val state = SyncState("a")
        assertEquals(state, state.guessed(SyncGuess(SyncTiming(shift = 3.0), 0.9), 10.0))
        assertEquals(state, state.guessed(sure(0.1), 10.0))
        assertEquals(SyncTiming(shift = 3.0), state.guessed(sure(3.0), 10.0).timing)
        // (at another speed the difference grows)
        val slow = SyncGuess(SyncTiming(1.04, 0.0), 0.99)
        assertEquals(state, state.guessed(slow, 2.0))
        assertEquals(slow.timing, state.guessed(slow, 100.0).timing)
    }

    @Test
    fun theViewersTimingStaysUntilReset() {
        val held = SyncState("a", SyncTiming(shift = 2.0)).pressed()
        assertEquals(held, held.guessed(sure(9.0), 10.0).better("b", 100.0, SyncTiming.OWN).heard(1000, 0))
        assertEquals(9.0, held.again().guessed(sure(9.0), 10.0).timing.shift, 0.0)
    }

    @Test
    fun whatIsOnScreen() {
        val found = SyncState("a").guessed(sure(3.0), 10.0)
        assertNull(SyncState("a").onScreen("a", null))
        assertEquals(SyncShown("a", SyncTiming(shift = 3.0)), found.onScreen("a", null))
        // pressed before what was found got there: it stays away, until Reset
        assertNull(found.pressed().onScreen("a", null))
        val shown = SyncShown("a", SyncTiming(shift = 1.0))
        assertEquals(shown, found.pressed().onScreen("a", shown))
        assertEquals(SyncShown("a", found.timing), found.pressed().again().onScreen("a", null))
        // the timing a TV had is Vera's to show from the start, so Reset has it too
        val back = SyncState("a", SyncTiming(shift = -1.5), picked = true)
        assertEquals(SyncShown("a", back.timing), back.onScreen("a", null))
        // back to the file's own
        assertEquals(SyncShown("a", SyncTiming.OWN), SyncState("a").onScreen("a", shown))
    }

    @Test
    fun aPickedFileIsNeverSwapped() {
        assertEquals("a", SyncState.picked("a").better("b", 100.0, SyncTiming.OWN).file)
        assertEquals("b", SyncState("a").better("b", 4.1, SyncTiming.OWN).file)
        assertEquals("a", SyncState("a").better("b", 4.0, SyncTiming.OWN).file)
    }

    @Test
    fun itOnlySaysTheyDontMatchAfterTenMinutes() {
        val state = SyncState("a")
        assertFalse(state.heard(119, 0).told)
        assertFalse(state.heard(500, 7).told)
        assertTrue(state.heard(120, 6).told)
        // another file starts with a clean slate
        assertFalse(state.heard(120, 0).better("b", 100.0, SyncTiming.OWN).told)
    }

    @Test
    fun whatTheMenuSays() {
        fun says(state: SyncState?, deaf: Boolean = false, waits: Boolean = false, follows: Boolean = true, found: Boolean = true) = SyncSays.of(state, "a", deaf, waits, follows, found)
        assertEquals(SyncSays.OFF, says(null))
        assertEquals(SyncSays.FITS, says(SyncState("a")))
        assertEquals(SyncSays.SWITCHED, says(SyncState("b")))
        assertEquals(SyncSays.LISTENING, says(SyncState("a"), found = false))
        assertEquals(SyncSays.LISTENING, says(SyncState("a"), waits = true, follows = false))
        assertEquals(SyncSays.FEW, says(SyncState("a"), follows = false))
        assertEquals(SyncSays.SILENT, says(SyncState("a"), deaf = true))
        assertEquals(SyncSays.HELD, says(SyncState("a").pressed(), deaf = true))
        assertEquals(SyncSays.WRONG, says(SyncState("a", told = true)))
    }

    @Test
    fun brazilsSubtitlesArentSwappedForPortugals() {
        fun sameTongue(a: String?, b: String?) = sameTongue(a, b) { x, y -> x.take(2) == y.take(2) }
        assertTrue(sameTongue("eng", "en"))
        assertTrue(sameTongue("pob", "POB"))
        assertTrue(sameTongue("fre", "fra"))
        for ((a, b) in listOf("pob" to "por", "pt-br" to "pt", "zht" to "zhx", "eng" to "fre", null to "eng", "" to "")) assertFalse("$a $b", sameTongue(a, b))
    }

    // ---- Finding the timing

    /** Talk as in an episode: lines of one to four seconds, mostly close together, and now and then a while without */
    private class Talk(seed: Long, minutes: Int = 20) {
        val lines = ArrayList<SyncLine>()
        private val length = minutes * 60

        init {
            val random = Random(seed)
            var at = 4.0
            while (at < length) {
                val lasts = 1 + random.nextDouble() * 3
                lines += SyncLine(at, at + lasts, "Line ${lines.size}")
                at += lasts + 0.2 + random.nextDouble().let { if (it > 0.85) it * 14 else it * 1.5 }
            }
        }

        /** What's heard: levels that jitter, and one sound in ten that no line has */
        fun hear(sound: SyncSound, from: Int = 0, to: Int = length / SyncEar.PIECE_S) {
            val random = Random(7)
            for (number in from until to) sound.hear(number, ByteArray(SyncEar.LOOKS) { look ->
                val t = number * SyncEar.PIECE_S + look / SyncEar.PER_S.toDouble()
                val talks = lines.any { t >= it.from && t < it.to - 0.2 }
                (if (talks != (random.nextInt(10) == 0)) 5 + random.nextInt(3) else random.nextInt(2)).toByte()
            })
        }

        /** The file for a video where everything comes [by] seconds later, at [speed] times this one's */
        fun file(speed: Double = 1.0, by: (Double) -> Double = { 0.0 }) = SyncFile(lines.map { SyncLine(speed * (it.from + by(it.from)), speed * (it.to + by(it.to)), it.text) })
    }

    private val talk = Talk(1)

    private fun off(file: SyncFile, at: Double, truth: Double): Double {
        val guess = SyncMatch(SyncSound().also { talk.hear(it) }, file).timing((at / SyncEar.PIECE_S).toInt())
        assertTrue("not sure: ${guess.certainty}", guess.sure)
        return abs(guess.timing.at(at) - truth)
    }

    @Test
    fun itFindsAShift() {
        for (by in listOf(0.0, 3.2, -11.0, 47.0)) assertTrue("$by", off(talk.file { by }, 400.0, 400.0 + by) < 0.2)
    }

    /** After a jump the video is at a piece before that is heard */
    @Test
    fun aPieceThatComesInLateCountsAsMuch() {
        val file = talk.file { 3.0 }
        val there = 40
        val inTime = SyncSound().also { talk.hear(it, 0, there + 1) }
        val late = SyncSound().also { talk.hear(it, 0, there) }
        val match = SyncMatch(late, file)
        match.timing(there)
        talk.hear(late, 0, there + 1)
        val (a, b) = SyncMatch(inTime, file).timing(there) to match.timing(there)
        assertEquals(a.certainty, b.certainty, 1e-9)
        assertEquals(a.timing.shift, b.timing.shift, 1e-9)
        assertEquals("once", b.certainty, match.timing(there).certainty, 0.0)
    }

    @Test
    fun itFindsAFileForAFasterVideo() {
        for (speed in listOf(24000.0 / 25025, 25025.0 / 24000)) assertTrue("$speed", off(talk.file(speed) { 2.0 }, 600.0, speed * 602) < 0.25)
    }

    @Test
    fun itFollowsWhenAnAdvertWasLeftOut() {
        val cut = talk.file { if (it > 600) 25.0 else 1.0 }
        assertTrue(off(cut, 500.0, 501.0) < 0.2)
        assertTrue(off(cut, 700.0, 725.0) < 0.2)
    }

    @Test
    fun aFileWithHardlyAnyLinesSaysNothing() {
        assertFalse(SyncFile(talk.lines.take(79)).usable)
        assertTrue(SyncFile(talk.lines.take(80)).usable)
        // music and adverts aren't talk
        assertFalse(SyncFile(talk.lines.map { SyncLine(it.from, it.to, "♪ la ♪") }).usable)
        assertFalse(SyncFile(talk.lines.map { SyncLine(it.from, it.to, "[door closes]") }).usable)
    }

    /** One wrong time in a file must not cost all the memory there is */
    @Test
    fun aTimeNoVideoHasIsLeftOut() {
        val size = SyncFile(talk.lines).states.map { it.size }
        for (at in listOf(24 * 3600.0, 1e7, 3.6e12, Double.MAX_VALUE, Double.POSITIVE_INFINITY)) {
            assertEquals(size, SyncFile(talk.lines + SyncLine(at, at + 2, "Hello")).states.map { it.size })
        }
        assertEquals(size, SyncFile(listOf(SyncLine(-5.0, -3.0, "Hello"), SyncLine(Double.NaN, Double.NaN, "Hello")) + talk.lines).states.map { it.size })
    }

    // ---- The whole of it

    // (one that never fits by chance: about one in ten does somewhere, and then nothing is said)
    private val other = Talk(90).file()

    /** Plays it to the end with a minute loaded ahead, and says where [files] put it on the way */
    private fun play(director: SyncDirector, files: Map<String, SyncFile?>, from: Int = 0, to: Int = 240, each: (Int, SyncState) -> Unit = { _, _ -> }): SyncState {
        for (piece in from until to) {
            talk.hear(director.sound, 0, minOf(240, piece + 13))
            for (name in director.wanted()) director.fetched(name, files[name])
            director.step(piece * SyncEar.PIECE_S + 1.0)
            each(piece, director.state!!)
        }
        return director.state!!
    }

    @Test
    fun aFileThatIsOffIsPutRight() {
        val director = SyncDirector()
        director.show("a", false, emptyList())
        val end = play(director, mapOf("a" to talk.file { 3.2 })) { piece, state ->
            if (piece > 20) assertEquals(3.2, state.timing.shift, 0.2)
        }
        assertFalse(end.told)
        assertTrue(director.found)
    }

    /** Vera was closed and opened again, with another file on the TV than the one that was asked for */
    @Test
    fun aFileVeraHadSwappedInStays() {
        val files = mapOf("a" to talk.file { 9.0 }, "b" to talk.file { 2.0 })
        val director = SyncDirector()
        director.show("a", picked = false, others = listOf("b"), timing = SyncTiming(shift = 2.0), shows = "b")
        val state = play(director, files)
        assertEquals("b", state.file)
        assertEquals(2.0, state.timing.shift, 0.2)
        assertEquals("a", director.asked)
        // and when that one can't be had any more, it's the one that was asked for
        val gone = SyncDirector()
        gone.show("a", picked = false, others = listOf("b"), timing = SyncTiming(shift = 2.0), shows = "b")
        assertEquals("a", play(gone, files + ("b" to null)).file)
    }

    @Test
    fun aFileOfAnotherEpisodeMakesWayForOneOfThis() {
        val files = mapOf("wrong" to other, "right" to talk.file { -2.0 }, "unread" to null)
        val director = SyncDirector()
        director.show("wrong", false, listOf("unread", "right"))
        val end = play(director, files)
        assertEquals("right", end.file)
        assertEquals(-2.0, end.timing.shift, 0.2)
        assertFalse(end.told)
        // the player goes on asking for the first: that changes nothing
        director.show("wrong", false, listOf("unread", "right"))
        assertEquals("right", director.state!!.file)
        // but the viewer's pick does, and stays
        director.show("wrong", true, listOf("unread", "right"))
        assertEquals("wrong", play(director, files).file)
        assertTrue(director.state!!.told)
    }

    @Test
    fun withNothingElseToShowItSaysSo() {
        val director = SyncDirector()
        director.show("wrong", false, emptyList())
        play(director, mapOf("wrong" to other)) { piece, state -> if (piece < 118) assertFalse(state.told) }
        assertTrue(director.state!!.told)
    }

    @Test
    fun afterPlusOrMinusItOnlyListens() {
        val files = mapOf("a" to talk.file { 5.0 }, "b" to talk.file())
        val director = SyncDirector()
        director.show("a", false, listOf("b"), SyncTiming(shift = 1.0))
        director.press()
        assertEquals(SyncTiming(shift = 1.0), play(director, files, to = 60).timing)
        director.again()
        assertTrue(play(director, files, from = 60, to = 62).let { it.file == "b" || abs(it.timing.shift - 5.0) < 0.2 })
    }

    @Test
    fun oneWithTheSoundsWrittenOutIsntSwappedIn() {
        val described = SyncFile(talk.lines.map { SyncLine(it.from, it.to, "[laughs] " + it.text) })
        assertTrue(described.describes)
        val director = SyncDirector()
        director.show("plain", false, listOf("described"))
        assertEquals("plain", play(director, mapOf("plain" to talk.file { if (it % 200 > 100) 4.0 else 0.0 }, "described" to described), to = 110).file)
    }

    @Test
    fun aFileThatCantBeReadIsLeftAlone() {
        val director = SyncDirector()
        director.show("a", false, emptyList())
        assertTrue(director.waits)
        val end = play(director, mapOf("a" to null))
        assertFalse(director.waits)
        assertFalse(director.follows)
        assertEquals(SyncState("a"), end)
        director.off()
        assertNull(director.state)
    }

    @Test
    fun aSwappedInFileThatCantBeReadAgainMakesWayForTheFirst() {
        val files = mapOf("wrong" to other, "right" to talk.file { -2.0 })
        val director = SyncDirector()
        director.show("wrong", false, listOf("right"))
        assertEquals("right", play(director, files).file)
        // the viewer's − or + stays theirs meanwhile
        director.press()
        director.fetched("right", null)
        assertEquals("right", director.state!!.file)
        assertTrue(director.state!!.held)
        director.again()
        assertEquals("wrong", director.state!!.file)
        assertFalse(director.state!!.held)
        assertFalse(director.found)
        // and it isn't chosen again
        assertEquals("wrong", play(director, files).file)
        // one that couldn't be read at first can be later
        director.fetched("right", files["right"])
        director.show("right", true, listOf("wrong"))
        assertTrue(director.follows)
    }
}
