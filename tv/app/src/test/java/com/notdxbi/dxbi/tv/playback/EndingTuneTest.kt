package com.notdxbi.dxbi.tv.playback

import com.notdxbi.dxbi.tv.veraUpNextAt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.random.Random

/** The credits by the music two episodes share (`vera/proofs/EndingTuneSpec.lean`), on made-up music */
class EndingTuneTest {
    @get:Rule val folder = TemporaryFolder()

    private val rate = EndingTune.RATE

    /** Notes of a quarter to half a second, three at a time: another [seed] is another tune */
    private fun music(seconds: Double, seed: Int, loud: Double = 0.2): FloatArray {
        val dice = Random(seed)
        val out = FloatArray((seconds * rate).toInt())
        repeat(3) {
            var at = 0
            while (at < out.size) {
                val long = (rate * (0.25 + dice.nextDouble() * 0.25)).toInt()
                val tone = 300 * Math.pow(2.0, dice.nextDouble() * 2.6)
                for (i in at until minOf(out.size, at + long)) {
                    val fade = minOf(1.0, (i - at) / 200.0, (at + long - i) / 200.0)
                    out[i] += (loud / 3 * fade * (sin(2 * PI * tone * i / rate) + 0.4 * sin(4 * PI * tone * i / rate))).toFloat()
                }
                at += long
            }
        }
        return out
    }

    private fun noise(sound: FloatArray, seed: Int, loud: Double) = Random(seed).let { dice -> FloatArray(sound.size) { (sound[it] + (dice.nextDouble() - 0.5) * loud).toFloat() } }

    private val long = 660_000L

    /** A print of the last four minutes: [ending] is what they end with, other music before it, [after] seconds of something else behind it */
    private fun print(seed: Int, ending: FloatArray, after: Double = 0.0, until: (Int) -> Boolean = { true }): EndingPrint {
        val p = EndingPrint(EndingTune.steps(long))
        val need = EndingTune.samples(p.steps)
        val tail = music(after, seed + 500)
        val story = music((need - ending.size - tail.size) / rate.toDouble() + 1, seed)
        val all = (story + ending + tail).let { it.copyOfRange(it.size - need, it.size) }
        for (at in 0 until p.steps step 160) {
            if (!until(at)) continue
            val steps = minOf(160, p.steps - at)
            EndingTune.listen(all.copyOfRange(at * EndingTune.HOP, at * EndingTune.HOP + EndingTune.samples(steps)), p, at)
        }
        return p
    }

    private fun startS(now: EndingPrint, vararg old: EndingPrint) =
        EndingTune.creditsFrom(now, old.toList())?.let { EndingTune.stepUs(long, now.steps, it) / 1e6 }

    private val theme = music(34.0, 1)

    @Test
    fun theSharedEndingIsFoundAlsoQuieterAndWithNoiseInIt() {
        val last = print(10, theme)
        val at = startS(print(11, noise(FloatArray(theme.size) { theme[it] * 0.4f }, 5, 0.02)), last)
        assertNotNull(at)
        assertTrue("credits at 626 s, heard at $at", abs(at!! - 626) < 3)
    }

    @Test
    fun aPieceOnItsOwnHearsTheSameAsAllInOneGo() {
        val p = print(10, theme)
        val need = EndingTune.samples(p.steps)
        val story = music((need - theme.size) / rate.toDouble() + 1, 10)
        val all = (story + theme).let { it.copyOfRange(it.size - need, it.size) }
        val whole = EndingPrint(p.steps).also { EndingTune.listen(all, it, 0) }
        assertTrue(p.signs.contentEquals(whole.signs))
        assertTrue(p.state.contentEquals(whole.state))
    }

    @Test
    fun otherMusicSaysNothing() {
        assertNull(startS(print(11, music(34.0, 2)), print(10, theme)))
        assertNull(startS(print(11, theme)))
    }

    @Test
    fun aTuneInTheStoryDoesntCount() {
        // (from 15 s on; it's alike 8 s at a time, which mustn't stretch that)
        for (after in listOf(40.0, 21.0, 19.0, 17.0)) assertNull("$after s before the end", startS(print(11, theme, after), print(10, theme, after)))
        assertNotNull(startS(print(11, theme, 12.0), print(10, theme, 12.0)))
    }

    @Test
    fun aStudiosJingleIsTooShort() {
        val jingle = music(11.0, 3)
        assertNull(startS(print(11, jingle), print(10, jingle)))
    }

    @Test
    fun theSameEpisodeOnceMoreSaysNothing() {
        assertNull(startS(print(10, theme), print(10, theme)))
        // (heard only from a jump on)
        assertNull(startS(print(10, theme) { it >= 2400 }, print(10, theme)))
        assertNull(startS(print(10, theme), print(10, theme) { it >= 2400 }))
        // (with a silence in it)
        val still = print(10, theme).also { java.util.Arrays.fill(it.state, 2200, 2400, EndingPrint.QUIET) }
        assertNull(startS(still, still))
    }

    @Test
    fun aSilenceBeforeTheCreditsIsPassedOver() {
        fun still(seed: Int) = print(seed, theme).also { java.util.Arrays.fill(it.state, it.steps - 34 * 16 - 160, it.steps - 34 * 16, EndingPrint.QUIET) }
        val at = startS(still(11), still(10))
        assertTrue("$at", at != null && abs(at - 626) < 3)
    }

    @Test
    fun theLongestEndingOfSeveralEpisodesCounts() {
        val at = startS(print(11, theme), print(12, music(34.0, 7)), print(10, theme))
        assertTrue("$at", at != null && abs(at - 626) < 3)
    }

    @Test
    fun silenceIsntAlike() {
        val silent = FloatArray(40 * rate)
        assertNull(startS(print(11, silent), print(10, silent)))
    }

    @Test
    fun aShortVideoKeepsItsLastPart() {
        assertEquals(0, EndingTune.steps(1_000))
        assertEquals(EndingTune.steps(3_600_000), EndingTune.steps(600_000))
        // (3 minutes: 72 s of them)
        assertTrue(EndingTune.stepUs(180_000, EndingTune.steps(180_000), 0) in 107_900_000L..108_100_000L)
        // (the last step ends where the video does)
        val n = EndingTune.steps(long)
        assertEquals(long * 1000, EndingTune.stepUs(long, n, n - 1) + EndingTune.WINDOW * 1_000_000L / rate)
    }

    @Test
    fun theLastThreeEpisodesOfAShowAreKept() {
        val store = EndingStore(File(folder.root, "endings"))
        val prints = List(4) { i -> EndingPrint(IntArray(5) { it * i - 7 }, ByteArray(5) { (it % 3).toByte() }) }
        assertEquals(0, store.others("tt1", "tt1:1:1").size)
        prints.forEachIndexed { i, p -> store.keep("tt1", "tt1:1:$i", p) }
        store.keep("tt2", "tt2:1:1", prints[0])
        val others = store.others("tt1", "tt1:1:3")
        assertEquals(2, others.size) // (of the three kept, one is this episode)
        assertTrue(others[0].signs.contentEquals(prints[2].signs) && others[0].state.contentEquals(prints[2].state))
        // (seen again: still once)
        store.keep("tt1", "tt1:1:3", prints[3])
        assertEquals(3, store.others("tt1", "other").size)
        // (nothing tells the show)
        assertTrue(File(folder.root, "endings").list()!!.none { it.contains("tt") })
        File(folder.root, "endings").listFiles()!!.forEach { it.writeBytes(it.readBytes().copyOf(30)) }
        assertEquals(0, store.others("tt1", "other").size)
        store.clear()
        assertEquals(false, File(folder.root, "endings").exists())
    }

    @Test
    fun theCardGoesByWhatWasHeardOnlyWhenNothingWasLookedUp() {
        fun at(online: Long?, heard: Long?, card: Long = 50_000) = veraUpNextAt(online, heard, long, card, 10, 1f)
        assertEquals(641_000L, at(null, null))
        assertEquals(636_000L, at(null, 626_000))
        assertEquals(630_000L, at(620_000, 600_000))
        // (time for the countdown before the end)
        assertEquals(648_000L, at(null, 645_000))
        assertNull("the viewer has no card", at(null, 626_000, card = 0))
        assertEquals("too early to be credits", 641_000L, at(null, 300_000))
        assertEquals(641_000L, at(null, 657_000))
    }
}
