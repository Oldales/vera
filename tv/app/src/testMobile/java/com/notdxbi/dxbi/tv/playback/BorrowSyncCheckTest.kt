package com.notdxbi.dxbi.tv.playback

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.min
import kotlin.math.sin

/** Whether a borrowed sound is in time, which is only written down (vera/proofs/BorrowSyncSpec.lean, section 4) */
class BorrowSyncCheckTest {
    @Test
    fun `written only for a title the 18+ check found clean`() {
        fun may(vararg of: Pair<String, Any>) = BorrowSyncLog.mayWrite(JSONObject().apply { of.forEach { put(it.first, it.second) } })
        assertTrue(may("veraAdult" to "clean"))
        // (as the page sends it: every title has its own name there, VeraMediaGuard's)
        assertTrue(may("veraAdult" to "clean", "veraAdultAllowed" to false, "veraAdultTitle" to "Testshow\nPart 1"))
        assertFalse(may())
        assertFalse(may("veraAdult" to "adult"))
        assertFalse(may("veraAdult" to "legacy"))
        assertFalse(may("veraAdult" to "clean", "veraAdultAllowed" to true))
        assertFalse(may("veraAdult" to "legacy", "veraAdultTitle" to "Testshow"))
    }

    // ---- One window. The numbers are the prototype's for the same samples: the sounds are made by the same sum there.

    /** Knocks of noise that die away, at uneven times */
    private fun knocks(seed: Long, seconds: Int, loud: Double): DoubleArray {
        val rate = BorrowSyncMatch.RATE
        var x = seed
        fun next(): Double { x = (x * 1103515245 + 12345) and 0x7FFFFFFF; return x / 0x7FFFFFFF.toDouble() }
        val out = DoubleArray(seconds * rate)
        var at = 0.0
        while (at < seconds) {
            val begin = (at * rate).toInt()
            val size = 0.2 + 0.8 * next()
            val last = 0.03 + 0.2 * next()
            val colour = next()
            var old = 0.0
            var level = size * loud
            val fall = exp(-1 / (last * rate))
            for (i in begin until min(out.size, begin + (4 * last * rate).toInt())) {
                old = colour * old + (1 - colour) * (2 * next() - 1)
                out[i] += old * level
                level *= fall
            }
            at += 0.1 + 0.6 * next()
        }
        return out
    }

    private val shared by lazy { knocks(7, 30, 0.5) }

    /** 20 s of the video, and the copy with the same sound [later] samples later. The voices are different ones. */
    private fun look(later: Int, voice: Double = 0.1, film: DoubleArray = shared): BorrowSyncMatch.Look {
        val rate = BorrowSyncMatch.RATE
        val n = 20 * rate
        val from = 5 * rate
        val one = knocks(11, 20, voice)
        val other = knocks(13, 24, voice)
        val video = FloatArray(n) { (shared[from + it] + one[it]).toFloat() }
        val copy = FloatArray(n + 4 * rate) { (film[from - 2 * rate - later + it] + other[it]).toFloat() }
        return BorrowSyncMatch.look(video, copy)
    }

    private fun assertHit(offMs: Double, clear: Double, alike: Double, look: BorrowSyncMatch.Look) {
        val hit = look.hit!!
        assertNull(look.miss)
        assertEquals(offMs, hit.offMs, 0.01)
        assertEquals(clear, hit.clear, 0.01)
        assertEquals(alike, hit.alike, 0.001)
    }

    @Test fun itFindsHowFarTheCopyIsAsThePrototypeDoes() {
        assertHit(-0.627, 30.683, 0.5506, look(0))
        assertHit(430.230, 32.758, 0.5413, look(3444)) // 430.5 ms
        assertHit(-869.766, 36.852, 0.6104, look(-6960)) // -870 ms
    }

    @Test fun whatItCantTellItRefuses() {
        assertEquals("the voices drown it", BorrowSyncMatch.Miss.UNCLEAR, look(400, voice = 1.0).miss)
        assertEquals("another film", BorrowSyncMatch.Miss.UNCLEAR, look(0, film = knocks(99, 30, 0.5)).miss)
        assertEquals("further than it looks", BorrowSyncMatch.Miss.UNCLEAR, look(15_200).miss)
        // (the prototype has 1500 here; at the edge nobody knows how much further it goes)
        assertEquals(BorrowSyncMatch.Miss.OUTSIDE, look(12_000).miss)
        val rate = BorrowSyncMatch.RATE
        val hum = { n: Int -> FloatArray(n) { (0.3 * sin(2 * PI * 50 * it / rate)).toFloat() } }
        assertEquals(BorrowSyncMatch.Miss.QUIET, BorrowSyncMatch.look(hum(20 * rate), hum(24 * rate)).miss)
        assertEquals(BorrowSyncMatch.Miss.QUIET, BorrowSyncMatch.look(FloatArray(20 * rate), FloatArray(24 * rate)).miss)
    }

    // ---- Several windows

    private fun hit(atS: Int, offMs: Double, clear: Double = 20.0) = BorrowSyncMatch.Window(atS * 1000L, BorrowSyncMatch.Look(BorrowSyncMatch.Hit(offMs, clear, 0.5), null))
    private fun miss(atS: Int, why: BorrowSyncMatch.Miss = BorrowSyncMatch.Miss.UNCLEAR) = BorrowSyncMatch.Window(atS * 1000L, BorrowSyncMatch.Look(null, why))
    private fun why(vararg of: BorrowSyncMatch.Window) = BorrowSyncMatch.verdict(of.toList()).why

    @Test fun threeWindowsOverTwoMinutesHaveToAgree() {
        val v = BorrowSyncMatch.verdict(listOf(hit(10, 100.0), hit(70, 900.0), hit(130, 112.0), miss(190), hit(250, 121.0)))
        assertNull(v.why)
        assertEquals(112.0, v.offMs!!, 1e-9)
        assertEquals(3, v.agree)
        assertEquals(21.0, v.spreadMs, 1e-9)

        assertEquals("few", why())
        assertEquals("few", why(hit(10, 100.0), hit(200, 100.0)))
        assertEquals("near", why(hit(10, 100.0), hit(70, 100.0), hit(129, 100.0)))
        assertNull(why(hit(10, 100.0), hit(70, 100.0), hit(130, 100.0)))
        assertEquals("unclear", why(hit(10, 100.0, 9.0), hit(70, 100.0, 9.0), hit(130, 100.0, 9.0)))
        assertEquals("apart", why(hit(10, 100.0), hit(70, 300.0), hit(130, 500.0)))
        assertEquals("quiet", why(miss(10, BorrowSyncMatch.Miss.QUIET), miss(70, BorrowSyncMatch.Miss.QUIET), miss(130)))
        assertEquals("outside", why(miss(10, BorrowSyncMatch.Miss.OUTSIDE), hit(70, 1400.0), miss(130, BorrowSyncMatch.Miss.OUTSIDE)))
        assertNull("nothing is said without agreement", BorrowSyncMatch.verdict(listOf(hit(10, 100.0), hit(70, 300.0), hit(130, 500.0))).offMs)
    }

    // ---- When a window is taken

    private val sound = BorrowWindow(androidx.media3.common.Format.Builder().build(), emptyList())

    /** The emulator showed it: a copy is loaded 15 s ahead, and a window reaches 21 s. Waiting for both at once, it hardly ever got one. */
    @Test fun itTakesTheVideosSoundFirstAndTheCopysWhenItsThere() {
        val take = BorrowSyncTake()
        val got = ArrayList<Pair<Long, Long>>()
        for (at in 60_000L..300_000L step 500) { // (the video, half a second at a time)
            take.played(500)
            take.next(at, { from -> got.any { abs(it.second - from) < 20_000 } },
                { from, to -> sound.takeIf { from >= (at - 2_000) * 1000 && to <= (at + 50_000) * 1000 } },
                { from, to -> sound.takeIf { from >= (at - 20_000) * 1000 && to <= (at + 15_000) * 1000 } })?.let { got += at to it.fromMs }
        }
        assertEquals("one a minute", 4, got.size)
        assertEquals(0, take.bare)
        for ((at, from) in got) assertTrue("${at - from}", at - from in 5_000L..9_000L)
    }

    @Test fun whatNeverLoadsIsLeftAfterAWhile() {
        val take = BorrowSyncTake()
        var asked = 0
        for (at in 60_000L until 120_000L step 500) {
            take.played(500)
            assertNull(take.next(at, { false }, { _, _ -> asked++; sound }, { _, _ -> null }))
        }
        assertEquals("10 s, then 12.5 s of waiting and 10 s of rest each time", 3, asked)
        assertEquals(2, take.bare)
        // at the very start there's nothing before it to compare with
        assertNull(BorrowSyncTake().run { played(10_000); next(3_000, { false }, { _, _ -> sound }, { _, _ -> sound }) })
    }

    // ---- What is heard of a window

    /** A click at [clickS] of the video, in pieces of 1024 frames, from [fromS] on */
    private fun BorrowSyncEar.hear(rate: Int, channels: Int, fromS: Double, toS: Double, clickS: Double, skip: Int = -1): BorrowSyncEar {
        val total = ((toS - fromS) * rate).toInt()
        val click = ((clickS - fromS) * rate).toInt()
        for ((k, start) in (0 until total step 1024).withIndex()) {
            if (k == skip) continue
            put(CastPcm(((fromS + start / rate.toDouble()) * 1e6).toLong(), rate, channels, ShortArray(1024 * channels) { if (start + it / channels in click until click + rate / 1000) 20_000 else 0 }))
        }
        return this
    }

    @Test fun bothSoundsAreHeardAtTheSamePlaceWhateverTheirForm() {
        for ((rate, channels) in listOf(48_000 to 6, 44_100 to 2, 32_000 to 1, 8_000 to 1)) {
            val sound = BorrowSyncEar(100_000_000, 8000).hear(rate, channels, 99.8, 101.2, 100.5).sound
            val at = sound!!.indices.maxBy { abs(sound[it]) } / 8.0
            assertEquals("$rate Hz", 500.5, at, 0.7)
        }
    }

    @Test fun aWindowWithAGapIsntCompared() {
        assertNotNull(BorrowSyncEar(100_000_000, 8000).hear(48_000, 2, 99.8, 101.2, 100.5).sound)
        assertNull("begins too late", BorrowSyncEar(100_000_000, 8000).hear(48_000, 2, 100.1, 101.2, 100.5).sound)
        assertNull("ends too soon", BorrowSyncEar(100_000_000, 8000).hear(48_000, 2, 99.8, 100.9, 100.5).sound)
        assertNull("nothing came", BorrowSyncEar(100_000_000, 8000).sound)
        val holed = BorrowSyncEar(100_000_000, 8000)
        holed.hear(48_000, 2, 99.8, 100.2, 100.1).hear(48_000, 2, 100.4, 101.3, 100.5)
        assertNull("a hole in it", holed.sound)
    }

    // ---- What is written down

    private val folder = File.createTempFile("vera", "").let { it.delete(); it.mkdirs(); it }
    private val file = File(folder, "borrow-sync.jsonl")
    private val agreed = BorrowSyncMatch.verdict(listOf(hit(10, -120.0), hit(70, -118.0), hit(130, -121.0)))

    @Test fun aLineHoldsNumbersAndAFewFixedWords() {
        val good = JSONObject(BorrowSyncLog.line(3, 1, agreed, "", 100, 210, "eac3+aac"))
        assertEquals(setOf("measured", "windows", "agree", "skipped", "refused", "copyLaterMs", "clear", "spreadMs", "viewerMs", "leftMs", "forms", "cpuMs"), good.keys().asSequence().toSet())
        assertEquals(-120.0, good.getDouble("copyLaterMs"), 0.01)
        assertEquals("what's left with the viewer's own", -20.0, good.getDouble("leftMs"), 0.01)
        val refused = JSONObject(BorrowSyncLog.line(3, 0, BorrowSyncMatch.verdict(listOf(miss(1), miss(2), miss(3))), "unclear", 0, 210, "ac3+ac3"))
        assertEquals("unclear", refused.getString("refused"))
        assertTrue(refused.isNull("copyLaterMs") && refused.isNull("leftMs"))
    }

    @Test fun itStaysSmall() {
        for (i in 1..450) BorrowSyncLog.add(file, "{\"n\":$i}", BorrowSyncLog.cleared)
        val lines = file.readLines()
        assertEquals(BorrowSyncLog.MOST_LINES, lines.size)
        assertEquals("the newest stay", "{\"n\":450}", lines.last())
        repeat(100) { BorrowSyncLog.add(file, "x".repeat(2_000), BorrowSyncLog.cleared) }
        assertTrue(file.length() <= BorrowSyncLog.MOST_BYTES)
        folder.deleteRecursively()
    }

    @Test fun onceClearedNothingFromBeforeComesBack() {
        val since = BorrowSyncLog.cleared
        BorrowSyncLog.add(file, "{}", since)
        assertTrue(file.exists())
        BorrowSyncLog.clear(file)
        assertFalse(file.exists())
        BorrowSyncLog.add(file, "{}", since)
        assertFalse("a playback that began before", file.exists())
        BorrowSyncLog.add(file, "{}", BorrowSyncLog.cleared)
        assertTrue(file.exists())
        folder.deleteRecursively()
    }
}
