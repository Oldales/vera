package com.notdxbi.dxbi.tv.playback

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.audio.AudioProcessingPipeline
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import com.google.common.collect.ImmutableList
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.math.abs

/** Borrowed sound earlier and later (vera/proofs/BorrowSyncSpec.lean, sections 1 to 3) */
class BorrowOffsetTest {
    private val format = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AAC).setLanguage("es").build()
    private val made = ArrayList<BorrowTrack>()

    /** A minute of sound, 20 ms a sample; [seeks] is where it was asked to go */
    private class Minute(private val mostAheadMs: Long = 100_000) : BorrowReader {
        val seeks = CopyOnWriteArrayList<Long>()
        private var at = 0L
        override var ended = false
        override fun seek(timeUs: Long) { seeks += timeUs; at = timeUs / 20_000 * 20_000; ended = false }
        override fun read(aheadMs: Long): List<BorrowSample>? {
            if (ended || aheadMs > mostAheadMs) return null
            val out = List(50) { BorrowSample(at + it * 20_000, byteArrayOf(1)) }.filter { it.timeUs < 60_000_000 }
            at += 1_000_000
            ended = at >= 60_000_000
            return out
        }
    }

    private fun track(reader: BorrowReader = Minute(), listener: VeraSoundListener? = null, files: String = "") =
        BorrowTrack(reader, format, listener, null, files = files) { throw it }.also { made += it }

    /** All of it loaded, and played from [atUs] */
    private fun playing(atUs: Long, laterUs: Long = 0, reader: Minute = Minute()): BorrowTrack = track(reader).apply {
        move(laterUs)
        start()
        go(atUs)
        wait("all of it") { aheadUs(atUs) > 3_600_000_000 }
    }

    @After fun closeAll() = made.forEach { it.close() }

    private fun wait(what: String, until: () -> Boolean) {
        val end = System.nanoTime() + 60_000_000_000 // (a busy PC gives the loader, a thread that steps back, little time)
        while (!until()) { assertTrue(what, System.nanoTime() < end); Thread.sleep(5) }
    }

    private fun read(stream: BorrowTrack.Stream): Long? {
        val buffer = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        while (true) when (stream.readData(FormatHolder(), buffer, 0)) {
            C.RESULT_FORMAT_READ -> continue
            C.RESULT_NOTHING_READ -> return null
            else -> return if (buffer.isEndOfStream) -1 else buffer.timeUs
        }
    }

    // ---- What the player is told

    @Test fun aStepAsksForNothingAndLeavesTheTimesAsTheyWere() {
        val reader = Minute()
        val track = playing(10_000_000, reader = reader)
        val stream = track.Stream()
        assertEquals(10_000_000L, read(stream))
        val turn = track.turn
        repeat(20) { track.move((it + 1) * 50_000L) }
        track.move(300_000)
        // the player goes on reading the next one, at the time it was told before: nothing jumps
        assertEquals(10_020_000L, read(stream))
        assertEquals(turn, track.turn)
        assertEquals(300_000L, track.moved(0))
        assertEquals(300_000L, track.moved(300_000))
        track.move(-300_000)
        assertEquals("back from what was done already", -300_000L, track.moved(300_000))
        assertTrue(stream.isReady)
        assertEquals("nothing was asked for again", listOf(10_000_000L), reader.seeks.toList())
    }

    @Test fun aJumpGoesToTheRightSoundAndNothingIsLeftToMove() {
        val track = playing(20_000_000, laterUs = 1_000_000)
        val stream = track.Stream()
        // what its file has at 19 s belongs to the video's 20 s
        assertEquals(20_000_000L, read(stream))
        assertEquals(0L, track.moved(0))
        track.move(-2_000_000)
        assertEquals(-3_000_000L, track.moved(0))
        track.seek(30_000_000)
        assertEquals(30_000_000L, read(stream))
        assertEquals("it's in the times now", 0L, track.moved(0))
    }

    /** Later at the very start: the file has nothing before its beginning, and the video isn't jumped forward for that */
    @Test fun atTheStartLaterSoundBeginsWithSilenceInsteadOfAJump() {
        val track = playing(0, laterUs = 2_000_000)
        assertEquals("its first sound is at the start", 0L, read(track.Stream()))
        assertEquals("and these two seconds are put in front", 2_000_000L, track.moved(0))
        track.seek(500_000)
        assertEquals(500_000L, read(track.Stream()))
        assertEquals(1_500_000L, track.moved(0))
    }

    @Test fun earlierWaitsForEnoughSound() {
        var given = 0
        val track = track(object : BorrowReader {
            override val ended = false
            override fun seek(timeUs: Long) {}
            override fun read(aheadMs: Long): List<BorrowSample>? =
                if (given >= 3) null else List(50) { BorrowSample(given * 1_000_000L + it * 20_000, byteArrayOf(1)) }.also { given++ }
        })
        track.start()
        track.go(0)
        wait("three seconds") { track.aheadUs(0) >= 2_900_000 }
        track.move(-500_000)
        assertEquals("half a second can go", -500_000L, track.moved(0))
        track.move(-2_000_000)
        assertEquals("two would leave it with one: the picture would stop", 0L, track.moved(0))
        track.move(3_000_000)
        assertEquals("later always can", 3_000_000L, track.moved(0))
    }

    /** `ends_with_the_film`: the next episode doesn't come later because the sound was */
    @Test fun laterSoundEndsWithTheVideo() {
        val track = playing(58_000_000, laterUs = 1_000_000)
        track.filmUs = 60_000_000
        val stream = track.Stream()
        var last = 0L
        while (true) last = read(stream)?.takeIf { it >= 0 } ?: break
        assertEquals(59_980_000L, last)
        assertFalse(track.starving)
    }

    @Test fun theSubtitlesHearItAgainAtItsNewTimes() {
        val heard = CopyOnWriteArrayList<Long>()
        var jumps = 0
        val track = track(Minute(), object : VeraSoundListener {
            override fun wants(id: String) = true
            override fun sound(id: String, format: Format, timeUs: Long, data: ByteArray) { heard += timeUs }
            override fun jumped() { jumps++; heard.clear() }
        })
        track.start()
        track.go(10_000_000)
        wait("told") { heard.lastOrNull() == 59_980_000L }
        val before = jumps
        track.move(250_000)
        wait("told again") { heard.lastOrNull() == 60_230_000L }
        assertEquals(before + 1, jumps)
        assertEquals("from where it plays", 10_250_000L, heard.first())
        assertEquals(heard.sorted().distinct(), heard.toList())
    }

    // ---- What is heard

    private val rate = 48_000
    private val frames = 1_000

    /** The shift in Media3's own line of sound. Each frame of what goes in carries its number, from 1 on: 0 is silence. */
    private inner class Line(val shift: BorrowShift, channels: Int = 2) {
        private val channels = channels
        val pipe = AudioProcessingPipeline(ImmutableList.of(shift)).apply { configure(AudioProcessor.AudioFormat(rate, channels, C.ENCODING_PCM_16BIT)); flush() }
        val out = ArrayList<Int>()
        private var sent = 0

        fun play(times: Int = 1): Line {
            repeat(times) {
                val b = ByteBuffer.allocateDirect(frames * 2 * channels).order(ByteOrder.nativeOrder())
                // (as loud as can be, so a fade shows; which frame it was is worked out from the tone)
                repeat(frames) { val v = tone(sent++); repeat(channels) { b.putShort(v) } }
                b.flip()
                while (b.hasRemaining()) { pipe.queueInput(b); take() }
                take()
            }
            return this
        }

        private fun take() {
            while (true) {
                val o = pipe.output
                if (!o.hasRemaining()) return
                while (o.hasRemaining()) { val v = o.short.toInt(); repeat(channels - 1) { assertEquals(v, o.short.toInt()) }; out += v }
            }
        }

        val went: Int get() = sent
    }

    /** Never 0, and no two places within ten seconds are alike */
    private fun tone(frame: Int): Short = (1 + (frame * 7_919L + frame.toLong() * frame % 10_007) % 30_000).toInt().toShort()

    /** Which frame of the input [at] of the output is */
    private fun List<Int>.isInput(at: Int, input: Int, count: Int = 200) = (0 until count).all { this[at + it] == tone(input + it).toInt() }

    @Test fun laterPutsInSilenceToTheSample() {
        val track = playing(10_000_000)
        val line = Line(BorrowShift().also { it.track = track }).play(3)
        assertTrue(line.out.isInput(0, 0, 3000))
        track.move(250_000)
        line.play(20)
        val more = rate / 4
        assertEquals(line.went + more, line.out.size)
        // the last of the sound fades within 5 ms, then a quarter of a second of nothing
        val quiet = line.out.indexOf(0)
        assertTrue("$quiet", quiet in 3230..3240)
        assertTrue((3240 until 3240 + more).all { line.out[it] == 0 })
        assertTrue("and it goes on where it was", line.out.isInput(3000 + 2000 + more, 5000, 2000))
        // both ends are soft: no click
        assertTrue(abs(line.out[3238]) < 400)
        assertTrue(abs(line.out[3240 + more + 1]) < 400)
        track.move(0)
        line.play(30)
        assertEquals("back again: what came later was left out", line.went, line.out.size)
        assertTrue(line.out.isInput(line.out.size - 2000, line.went - 2000, 2000))
    }

    @Test fun earlierLeavesOutSoundToTheSample() {
        val track = playing(10_000_000)
        val line = Line(BorrowShift().also { it.track = track }).play(3)
        track.move(-50_000)
        line.play(20)
        assertEquals(line.went - rate / 20, line.out.size)
        assertTrue(line.out.isInput(line.out.size - 2000, line.went - 2000, 2000))
    }

    /** `steps_add_up` */
    @Test fun manyFastPressesComeOutAsTheirSum() {
        val track = playing(10_000_000)
        val line = Line(BorrowShift().also { it.track = track }).play()
        var now = 0L
        for (i in 1..40) { now += if (i % 4 == 0) -50_000 else 50_000; track.move(now); line.play() }
        line.play(60)
        assertEquals(1_000_000L, now)
        assertTrue("${line.out.size - line.went}", abs(line.out.size - line.went - rate) <= 1)
    }

    @Test fun withRoundingItNeverRunsAway() {
        // 44.1 kHz: 50 ms isn't a whole number of microseconds for each frame
        val track = playing(10_000_000)
        val line = Line(BorrowShift().also { it.track = track }).play()
        repeat(100) { track.move(50_000L * (it % 7)); line.play(8) }
        track.move(0)
        line.play(20)
        assertTrue("${line.out.size - line.went}", abs(line.out.size - line.went) <= 1)
        val settled = line.out.size
        line.play(50)
        assertEquals("and it stays still", settled + 50 * frames, line.out.size)
    }

    @Test fun afterAJumpNothingIsMovedTwice() {
        val track = playing(10_000_000)
        val line = Line(BorrowShift().also { it.track = track }).play()
        track.move(500_000)
        line.play(10)
        assertEquals(rate / 2, line.out.size - line.went)
        // the jump has it in the times from here on
        track.seek(30_000_000)
        line.pipe.flush()
        line.play(10)
        assertEquals(rate / 2, line.out.size - line.went)
        // near the start a part of it is silence again
        track.seek(100_000)
        line.pipe.flush()
        line.play(20)
        assertEquals(rate / 2 + rate * 4 / 10, line.out.size - line.went)
    }

    /** Sound can still be on its way through when the track already reads at the new place */
    @Test fun afterAJumpNothingIsTakenBackBeforeTheClockBeginsAgain() {
        val track = playing(10_000_000)
        val line = Line(BorrowShift().also { it.track = track }).play()
        track.move(500_000)
        line.play(10)
        track.seek(30_000_000)
        line.play(40)
        assertEquals(rate / 2, line.out.size - line.went)
    }

    /** The player reads the borrowed sound, and only then resets the decoder and the line of sound of the video's own */
    @Test fun itStillMovesAfterTheTurnFromTheVideosOwn() {
        val shift = BorrowShift()
        Line(shift).play()
        val track = playing(10_000_000)
        shift.track = track
        shift.reset()
        val line = Line(shift).play()
        track.move(250_000)
        line.play(20)
        assertEquals(rate / 4, line.out.size - line.went)
    }

    /** `anew_counts_once`: another speed, or headphones that go */
    @Test fun whenTheClockBeginsAgainItsMovedAgain() {
        val track = playing(10_000_000)
        val line = Line(BorrowShift().also { it.track = track }).play()
        track.move(250_000)
        line.play(20)
        assertEquals(rate / 4, line.out.size - line.went)
        line.pipe.flush()
        line.play(20)
        assertEquals("a quarter of a second for each time the clock began", rate / 2, line.out.size - line.went)
    }

    @Test fun theVideosOwnSoundIsNeverTouched() {
        val track = playing(10_000_000)
        val shift = BorrowShift().also { it.track = track }
        val line = Line(shift, channels = 6).play()
        track.move(1_000_000)
        line.play(3)
        val moved = line.out.size - line.went
        assertTrue(moved > 0)
        shift.track = null
        val from = line.out.size
        val sent = line.went
        line.play(10)
        assertEquals(10 * frames, line.out.size - from)
        assertTrue(line.out.isInput(from, sent, 10 * frames))
    }

    // ---- Whose it is

    private val stored = HashMap<String, String>()
    private fun prefs(viewer: String = "a", title: String = "tt1") = VeraPlayerPrefs(object : ContextWrapper(null) {
        override fun getApplicationContext(): Context = this
        override fun getSharedPreferences(name: String?, mode: Int): SharedPreferences = Kept(stored)
    }, viewer, title)
    private fun timing(viewer: String = "a", video: String = "tt1:1:1", allowed: () -> Boolean = { true }) = BorrowTiming(prefs(viewer), video, allowed)
    private val spanish = BorrowLanguage("Spanish", "spa")
    private val latin = BorrowLanguage("Spanish", "spa", "419")

    @Test fun itsKeptForThisViewerVideoLanguageAndTheseFiles() {
        val files = BorrowTiming.files(1_000, 2, 5_400_000)
        timing().run {
            plays(track(files = files), spanish)
            shift(BorrowTiming.STEP_MS); shift(BorrowTiming.STEP_MS); shift(BorrowTiming.STEP_MS)
            assertEquals(150L, laterMs)
        }
        assertEquals(150L, timing().begin(spanish, files))
        assertEquals(0L, timing(viewer = "b").begin(spanish, files))
        assertEquals(0L, timing(video = "tt1:1:2").begin(spanish, files))
        assertEquals(0L, timing().begin(latin, files))
        for (other in listOf(BorrowTiming.files(1_001, 2, 5_400_000), BorrowTiming.files(1_000, 1, 5_400_000), BorrowTiming.files(1_000, 2, 5_400_500), ""))
            assertEquals("another file is off by something else", 0L, timing().begin(spanish, other))
        // Reset forgets it
        timing().run { plays(track(files = files).apply { move(begin(spanish, files) * 1000) }, spanish); reset(); assertEquals(0L, laterMs) }
        assertTrue(stored.toString(), stored.isEmpty())
    }

    /** Only for what's got ready early: a title's own pick stays its own */
    @Test fun theLanguagePickedLastIsOneForEverythingTheyWatch() {
        VeraTrackPrefsAdapter(prefs()).saveAudio("spa")
        VeraTrackPrefsAdapter(prefs()).saveAudio(null)
        val another = prefs(title = "tt2")
        assertEquals("spa", another.lastAudio)
        assertNull(another.audioLanguage)
        assertNull("another viewer", prefs(viewer = "b").lastAudio)
    }

    @Test fun itGoesWithSignOut() {
        val files = BorrowTiming.files(1_000, 2, 5_400_000)
        timing().run { plays(track(files = files), spanish); shift(50) }
        assertTrue(stored.keys.toString(), stored.keys.single().startsWith("v:"))
    }

    @Test fun itStopsAtFiveSecondsAndForWhoMayNot() {
        var may = true
        timing { may }.run {
            val track = track(files = BorrowTiming.files(1, 0, 1))
            shift(50)
            assertEquals("no sound to move", 0L, laterMs)
            plays(track, spanish)
            repeat(120) { shift(50) }
            assertEquals(5_000L, laterMs)
            assertEquals(5_000_000L, track.laterUs)
            repeat(300) { shift(-50) }
            assertEquals(-5_000L, laterMs)
            may = false
            shift(50); reset()
            assertEquals("another viewer by now, or 18+ is off", -5_000L, laterMs)
            assertEquals(-5_000_000L, track.laterUs)
        }
    }

    /** `goes_on_with_the_same_file`: also what was pressed while it was on its way */
    @Test fun aSpareFromTheSameFileGoesOnAsItWas() {
        val files = BorrowTiming.files(1_000, 2, 5_400_000)
        timing().run {
            plays(track(files = files), spanish)
            shift(400)
            val spare = track(files = files).apply { move(400_000) }
            shift(50)
            plays(spare, spanish)
            assertEquals(450L, laterMs)
            assertEquals(450_000L, spare.laterUs)
            // another file begins as its own
            val other = track(files = BorrowTiming.files(2_000, 1, 5_400_000))
            plays(other, spanish)
            assertEquals(0L, laterMs)
            assertEquals(0L, other.laterUs)
            // without knowing its size nothing is claimed to be the same
            val unknown = track()
            unknown.move(100_000)
            plays(unknown, spanish)
            plays(track(), spanish)
            assertEquals(0L, laterMs)
        }
    }

    // ---- What was found, and what the viewer sets (`Placed` in section 5)

    @Test fun whatWasFoundIsntTheViewers() {
        val files = BorrowTiming.files(1_000, 2, 5_400_000)
        timing().run {
            val track = track(files = files)
            track.fit(-12_000_000)
            plays(track, spanish)
            assertEquals("the menu begins at 0", 0L, laterMs)
            shift(100)
            assertEquals(-11_900_000L, track.laterUs)
            assertEquals(100_000L, track.viewerUs)
            // found anew, theirs stays
            track.fit(-3_000_000)
            assertEquals(-2_900_000L, track.laterUs)
            val spare = track(files = files).apply { fit(-3_000_000) }
            plays(spare, spanish)
            assertEquals(-2_900_000L, spare.laterUs)
            reset()
            assertEquals("a reset takes only theirs away", -3_000_000L, spare.laterUs)
        }
        assertTrue(stored.toString(), stored.isEmpty())
    }

    /** A copy with ten seconds in front of the film: what's heard at 20 s of the video is at 30 s of its file */
    @Test fun aShiftedCopyIsReadFromItsOwnPlace() {
        val reader = Minute()
        val track = track(reader).apply { start(); go(20_000_000) }
        wait("the first of it") { track.aheadUs(20_000_000) > 1_000_000 }
        track.fit(-10_000_000)
        track.prime(20_000_000)
        wait("from its place on") { track.askedUs == 20_000_000L && track.aheadUs(20_000_000) > 3_600_000_000 }
        val first = read(track.Stream())!!
        assertTrue("$first", first in 19_900_000..20_000_000)
        assertEquals(0L, track.moved(0))
        assertEquals("the check for the log looks at the video's times", 21_000_000L, track.window(21_000_000, 23_000_000)!!.samples.first().timeUs)
        track.move(500_000)
        assertEquals("without the viewer's own", 21_000_000L, track.window(21_000_000, 23_000_000)!!.samples.first().timeUs)
    }

    /** The copy has four seconds more from 25 s of the video on */
    @Test fun aCopyInPiecesIsReadFromWhereItGoesOn() {
        val track = track(Minute()).apply { start() }
        track.fit(BorrowMap.of(listOf(BorrowMap.Piece(-BorrowMap.FAR, 25_000_000, 0), BorrowMap.Piece(25_000_000, BorrowMap.FAR, -4_000_000))))
        track.go(20_000_000)
        assertEquals(0L, track.laterUs)
        track.follow(26_000_000)
        assertEquals("over the cut", -4_000_000L, track.laterUs)
        track.prime(30_000_000)
        wait("from its place on") { track.askedUs == 30_000_000L && track.aheadUs(30_000_000) > 1_000_000 }
        assertTrue(track.take(track.turn, Long.MIN_VALUE)!!.timeUs in 33_800_000..34_000_000)
        assertNull("not over a cut", track.window(24_000_000, 26_000_000))
        track.move(1_000_000)
        assertEquals(-3_000_000L, track.laterUs)
        assertEquals(1_000_000L, track.viewerUs)
    }

    /** Mixed in it goes as far as a copy is looked for (`most` in the proof) */
    @Test fun mixedInItGoesToThirtySeconds() {
        timing().run {
            val track = track(files = BorrowTiming.files(1, 0, 1))
            plays(track, spanish)
            far = { true }
            repeat(40) { shift(1_000) }
            assertEquals(30_000L, laterMs)
            assertEquals(30_000_000L, track.laterUs)
            repeat(80) { shift(-1_000) }
            assertEquals(-30_000L, laterMs)
        }
    }

    @Test fun brokenNotesAreNothing() {
        for (saved in listOf(null, "", "50", "x|1.0.1", "|1.0.1", "50|")) assertEquals(0L, BorrowTiming.start(saved, "1.0.1"))
        assertEquals(30_000L, BorrowTiming.start("99999|1.0.1", "1.0.1"))
        assertEquals(-50L, BorrowTiming.start("-50|1.0.1", "1.0.1"))
        assertEquals("", BorrowTiming.files(-1, 0, 5))
        assertEquals("", BorrowTiming.files(5, 0, C.TIME_UNSET))
    }

    @Test fun whatTalkBackSays() {
        assertEquals("As the file has it", BorrowTiming.said(0))
        assertEquals("0.05 seconds later", BorrowTiming.said(50))
        assertEquals("1.25 seconds earlier", BorrowTiming.said(-1250))
    }

    private class Kept(private val map: MutableMap<String, String>) : SharedPreferences {
        override fun getAll(): MutableMap<String, *> = HashMap(map)
        override fun getString(key: String?, defValue: String?): String? = map[key] ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?) = defValues
        override fun getInt(key: String?, defValue: Int) = defValue
        override fun getLong(key: String?, defValue: Long) = defValue
        override fun getFloat(key: String?, defValue: Float) = defValue
        override fun getBoolean(key: String?, defValue: Boolean) = defValue
        override fun contains(key: String?) = key in map
        override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            override fun putString(key: String?, value: String?) = apply { map[key!!] = value!! }
            override fun remove(key: String?) = apply { map.remove(key) }
            override fun clear() = apply { map.clear() }
            override fun putStringSet(key: String?, values: MutableSet<String>?) = this
            override fun putInt(key: String?, value: Int) = this
            override fun putLong(key: String?, value: Long) = this
            override fun putFloat(key: String?, value: Float) = this
            override fun putBoolean(key: String?, value: Boolean) = this
            override fun commit() = true
            override fun apply() {}
        }
    }
}
