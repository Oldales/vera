package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import kotlin.math.abs
import kotlin.math.exp
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

/** Whether a copy's sound fits, before it's heard (vera/proofs/BorrowSyncSpec.lean, section 5) */
class BorrowFitTest {
    private val hour = 3_600_000L

    /** Every look that was made, and what a copy says that's [shift] later at a place; null where nothing stands out */
    private class Asked(val shift: (Long) -> Long?, val heard: (Long) -> Boolean = { true }) {
        val looks = ArrayList<Triple<Long, Long, Long>>()
        fun check(video: Long, copy: Long, both: Boolean = true) = BorrowFitRules.check(video, copy, both) { place, reach, around ->
            looks += Triple(place, reach, around)
            BorrowFitRules.Look(shift(place)?.takeIf { abs(it - around) < reach }, heard(place))
        }
    }

    private fun off(fit: BorrowFit) = (fit as BorrowFit.Fits).offMs

    @Test fun localMatchCanBeHeardWhileTheThirdCheckIsStillOutstanding() {
        for (at in listOf(10_000L, hour / 4, hour / 2, hour * 7 / 10, hour - 120_000)) {
            val order = ArrayList<String>()
            val hits = HashMap<Long, Long>()
            val preview = BorrowPreview(at, { true }) { window, shift ->
                assertEquals(at, window.fromMs)
                assertEquals(at + 15_000, window.untilMs)
                assertEquals(410L, shift)
                assertTrue(window.canStart(at + 9_500))
                assertFalse(window.canStart(at + 9_501))
                assertFalse(window.canStart(at - 1))
                assertEquals(1, hits.size)
                assertTrue(BorrowListen.third(at, hour) == 1 || hits.keys.any { BorrowListen.third(it, hour) == 1 })
                order += "heard"
            }
            val ask = { placeMs: Long, aroundMs: Long ->
                assertEquals(at, placeMs)
                assertEquals(400L, aroundMs)
                order += "here"
                410L
            }
            val fit = BorrowFitRules.check(hour, hour, true, hits, preview, ask) { _, _, _ ->
                order += "distant"
                BorrowFitRules.Look(if (hits.isEmpty()) 400 else 420)
            }
            assertEquals(listOf("distant", "here", "heard", "distant", "distant"), order)
            assertEquals(420L, off(fit))
            assertEquals(setOf(hour / 10, hour / 2, hour * 85 / 100), hits.keys)
            val edge = if (at < hour / 2) hour / 10 else hour * 85 / 100
            hits.clear()
            assertSame(BorrowFit.Moves, BorrowFitRules.check(hour, hour, true, hits, preview, ask) { place, _, _ ->
                BorrowFitRules.Look(if (place == edge) 1_500 else 400)
            })
            order.clear()
            val tight = BorrowPreview(at, { false }) { _, _ -> error("no request budget") }
            assertEquals(400L, off(BorrowFitRules.check(hour, hour, true, HashMap(), tight, ask) { _, _, _ -> BorrowFitRules.Look(400) }))
            assertTrue(order.isEmpty())
        }
    }

    @Test fun oneAsLongAsTheVideoTakesThreeCheapLooks() {
        val asked = Asked({ 40 })
        assertEquals(40L, off(asked.check(hour, hour + 400)))
        assertEquals(listOf(360_000L, 1_800_000L, 3_060_000L), asked.looks.map { it.first })
        assertTrue(asked.looks.all { it.second == BorrowFitRules.NARROW_MS && it.third == 0L })
    }

    @Test fun oneThatIsShiftedIsFoundWithOneWideLook() {
        val asked = Asked({ 12_340 })
        assertEquals(12_340L, off(asked.check(hour, hour + 13_000)))
        assertEquals("the middle, then the other two near that", listOf(30_000L to 0L, 2_000L to 12_340L, 2_000L to 12_340L), asked.looks.map { it.second to it.third })
        // the same shift in a file of the same length: the cheap looks see nothing first
        val same = Asked({ -9_000 })
        assertEquals(-9_000L, off(same.check(hour, hour)))
        assertEquals(1, same.looks.count { it.second == BorrowFitRules.WIDE_MS })
    }

    @Test fun whatIsCutInBetweenDoesntFit() {
        assertSame(BorrowFit.Moves, Asked({ if (it > hour / 4) 1_500 else 0 }).check(hour, hour + 300))
        assertSame("25 frames a second", BorrowFit.Moves, Asked({ it / 25 / 60 }).check(hour, hour))
        assertSame("only near the end", BorrowFit.Moves, Asked({ if (it > hour * 6 / 10) 9_000 - 7_900 else 0 }).check(hour, hour + 300))
        assertSame("further than a cheap look sees", BorrowFit.Moves, Asked({ if (it > hour / 4) -14_000 else 0 }).check(hour, hour - 14_000))
        assertSame(BorrowFit.Moves, Asked({ if (it > hour * 6 / 10) 5_000 else 0 }).check(hour, hour))
        // so close that nobody notices
        assertEquals(50L, off(Asked({ if (it > hour / 4) 50 else 0 }).check(hour, hour)))
    }

    /** `a_shared_opening_never_fits` */
    @Test fun anotherEpisodeWithTheSameOpeningIsntTaken() {
        assertEquals(BorrowFit.Unsure(0), Asked({ if (it < hour / 5) 0 else null }).check(hour, hour))
        assertSame(BorrowFit.Another, Asked({ null }).check(hour, hour))
        assertSame(BorrowFit.Another, Asked({ null }).check(hour, hour + 60_000))
        assertEquals("too much talk in a dub to tell", BorrowFit.Unsure(null), Asked({ null }).check(hour, hour, both = false))
        assertEquals("a silent place says nothing", BorrowFit.Unsure(null), Asked({ null }, heard = { it < hour / 2 }).check(hour, hour))
    }

    @Test fun aPlaceWithNothingToGoByIsTriedOnceMore() {
        val asked = Asked({ if (it == hour / 2) null else 0 })
        assertEquals(0L, off(asked.check(hour, hour)))
        assertTrue(asked.looks.any { it.first == hour / 2 + BorrowFitRules.ON_MS })
        assertEquals("it stays at two places", BorrowFit.Unsure(0), Asked({ if (it in hour / 2..hour / 2 + 60_000) null else 0 }).check(hour, hour))
        // also the first one, when only a later one was found
        assertEquals(0L, off(Asked({ if (it == hour / 10) null else 0 }).check(hour, hour)))
    }

    /** `mostMs`: whatever comes back, it ends, and never looks more often than the proof counts */
    @Test fun itNeverLooksMoreOftenThanThat() {
        val random = java.util.Random(5)
        repeat(20_000) {
            val shifts = HashMap<Long, Long?>()
            val asked = Asked({ at -> shifts.getOrPut(at) { if (random.nextInt(3) == 0) null else listOf(0L, 60L, 150L, 5_000L, -20_000L)[random.nextInt(5)] } }, heard = { random.nextInt(4) > 0 })
            val fit = asked.check(hour, hour + if (random.nextBoolean()) 0 else 20_000, both = random.nextBoolean())
            assertTrue(asked.looks.count { it.second == BorrowFitRules.WIDE_MS } <= 2)
            assertTrue("${asked.looks.size}", asked.looks.count { it.second == BorrowFitRules.NARROW_MS } <= 9)
            if (fit is BorrowFit.Fits) assertTrue("three of them agree", shifts.values.count { it != null && abs(it - fit.offMs) <= BorrowFitRules.SAME_MS } >= 3)
        }
    }

    // ---- Which tracks

    private fun t(lang: String?, plays: Boolean = true, commentary: Boolean = false) = BorrowSpoken(lang, null, plays, commentary)

    private fun assertPair(film: Int, copy: Int, both: Boolean, got: BorrowFitRules.Pair?) = assertEquals(Triple(film, copy, both), got?.let { Triple(it.film, it.copy, it.both) })

    @Test fun theOriginalIsComparedWhereBothHaveIt() {
        assertPair(1, 2, true, BorrowFitRules.pair(listOf(t("de"), t("en")), listOf(t("es"), t("de"), t("en")), 0, "en"))
        assertPair(0, 1, true, BorrowFitRules.pair(listOf(t("de")), listOf(t("es"), t("de")), 0, "en"))
        assertPair(0, 1, true, BorrowFitRules.pair(listOf(t(null)), listOf(t("es"), t("ja")), 0, "ja"))
        assertPair(0, 0, false, BorrowFitRules.pair(listOf(t("en")), listOf(t("es")), 0, "en"))
        assertPair("a commentary is something else", 1, 1, true, listOf(t("en", commentary = true), t("en")), listOf(t("en", commentary = true), t("en"), t("es")), 2)
        assertPair("one that can't be heard here", 0, 1, false, listOf(t("en")), listOf(t("en", plays = false), t("es")), 1)
        assertNull(BorrowFitRules.pair(listOf(t("en", plays = false)), listOf(t("es")), 0, "en"))
        assertNull(BorrowFitRules.pair(listOf(t("en")), listOf(t("es", plays = false)), 0, "en"))
    }

    private fun assertPair(why: String, film: Int, copy: Int, both: Boolean, a: List<BorrowSpoken>, b: List<BorrowSpoken>, dub: Int) =
        BorrowFitRules.pair(a, b, dub, "en").let { assertEquals(why, Triple(film, copy, both), it?.let { p -> Triple(p.film, p.copy, p.both) }) }

    // ---- What is kept

    @Test fun whatWasFoundIsKeptAndWhatWasntIsAskedAgain() {
        fun again(fit: BorrowFit, anyway: Boolean = false) = BorrowFitRules.saved(BorrowFitRules.save(fit, null, anyway), hour)
        for (fit in listOf(BorrowFit.Fits(0), BorrowFit.Fits(-12_340), BorrowFit.Moves, BorrowFit.Another)) assertEquals(fit, again(fit)!!.fit)
        assertNull(BorrowFitRules.save(BorrowFit.Unsure(200), null))
        // (they said to play it: it does at once, and it's still listened to)
        assertEquals(BorrowFit.Unsure(200) to true, again(BorrowFit.Unsure(200), anyway = true)!!.let { it.fit to it.anyway })
        assertEquals(BorrowFit.Unsure(0) to true, again(BorrowFit.Unsure(null), anyway = true)!!.let { it.fit to it.anyway })
        assertEquals(false, again(BorrowFit.Fits(200))!!.anyway)
        assertNull("nothing agreed, so there's nothing to go on from", again(BorrowFit.Unsure(200), anyway = true)!!.pieces)
        for (bad in listOf(null, "", "fits", "fits:", "fits:x", "fits:99999999", "unsure", "moves", "cut:x", "cut:15000;2;00;1=1;")) assertNull(bad, BorrowFitRules.saved(bad, hour))
        assertEquals("a copy that has it later is heard earlier", -12_340_000L, BorrowFit.Fits(12_340).laterUs)
    }

    // ---- With sound

    private val rate = BorrowSyncMatch.RATE

    /** Knocks of noise at uneven times, the same for each [seed] */
    private fun knocks(seed: Long, seconds: Int): FloatArray {
        val r = java.util.Random(seed)
        val out = FloatArray(seconds * rate)
        var at = 0.0
        while (at < seconds) {
            val begin = (at * rate).toInt()
            val last = 0.03 + 0.2 * r.nextDouble()
            val colour = r.nextDouble()
            var old = 0.0
            var level = 0.2 + 0.5 * r.nextDouble()
            val fall = exp(-1 / (last * rate))
            for (i in begin until minOf(out.size, begin + (4 * last * rate).toInt())) {
                old = colour * old + (1 - colour) * (2 * r.nextDouble() - 1)
                out[i] += (old * level).toFloat()
                level *= fall
            }
            at += 0.1 + 0.6 * r.nextDouble()
        }
        return out
    }

    /** Its samples are 20 ms of plain sound. */
    private inner class Sound(val pcm: FloatArray, langs: List<String>, private val fails: () -> Boolean = { false }, private val whole: Boolean = false) :
        BorrowFile(pcm.size * 1000L / rate, langs.map { Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AAC).setLanguage(it).build() }, true) {
        var reads = 0
        var inOrder = 0
        override fun sequentialReader(sound: Int, bytes: BorrowBytes, lotBytes: Long?, subtitle: Int, onSubtitle: ((BorrowSubSample) -> Unit)?): BorrowReader? =
            if (whole) Reader { inOrder++ } else null
        override fun reader(sound: Int, subtitle: Int, onSubtitle: ((BorrowSubSample) -> Unit)?): BorrowReader = Reader {}
        private inner class Reader(private val told: () -> Unit) : BorrowReader {
            private var at = 0
            override val ended get() = at >= pcm.size
            override fun seek(timeUs: Long) { at = (timeUs / 20_000).toInt() * SAMPLE }
            override fun read(aheadMs: Long): List<BorrowSample> {
                if (fails()) throw IOException("cut off")
                reads++
                told()
                return List(50) { val from = at + it * SAMPLE; from }.filter { it < pcm.size }.map { from ->
                    val b = java.nio.ByteBuffer.allocate(2 * SAMPLE)
                    for (i in from until minOf(pcm.size, from + SAMPLE)) b.putShort((pcm[i].coerceIn(-1f, 1f) * 32_000).toInt().toShort())
                    BorrowSample(from * 1_000_000L / rate, b.array())
                }.also { at += 50 * SAMPLE }
            }
        }
    }

    private class Plain : MixDecoder {
        private val out = ArrayDeque<CastPcm>()
        override fun put(timeUs: Long, bytes: ByteArray) {
            val b = java.nio.ByteBuffer.wrap(bytes)
            out += CastPcm(timeUs, BorrowSyncMatch.RATE, 1, ShortArray(bytes.size / 2) { b.getShort() })
        }
        override fun take() = out.removeFirstOrNull()
        override fun finish() {}
        override fun reset() = out.clear()
        override fun release() {}
    }

    private val prover = BorrowProver(::plain) { true }
    private fun plain(@Suppress("UNUSED_PARAMETER") f: Format): MixDecoder = Plain()
    private class Budget(override val left: Long) : BorrowBytes {
        override val size = 1L
        override fun read(pieces: List<BorrowPiece>): List<ByteArray> = error("not here")
        override fun stream(at: Long): BorrowStream = error("not here")
    }

    /** What a first place that agreed said */
    private val found = ArrayList<Long>()
    private fun fit(film: Sound, copy: Sound, both: Boolean = true, left: Long = Long.MAX_VALUE, stop: () -> Boolean = { false }) =
        prover.check(BorrowEnd(film, 0, Budget(left)), BorrowEnd(copy, 0, Budget(left)), both, stop, HashMap()) { found += it }

    private val shared by lazy { knocks(1, 420) }

    @Test fun onlyNextCheckedStretchCanExtendPlayback() {
        val window = BorrowWindowMs(1_000, 16_000)
        assertFalse(window.extend(16_000, 999, true, 0))
        assertFalse(window.extend(16_000, 16_000, true, 0))
        assertFalse(window.extend(16_000, 12_000, false, 0))
        assertFalse(window.extend(16_000, 12_000, true, null))
        assertFalse(window.extend(16_000, 12_000, true, -101))
        assertFalse(window.extend(16_001, 12_000, true, 0))
        assertTrue(window.extend(16_000, 12_000, true, -100))
        assertFalse(window.extend(16_000, 12_000, true, 0))
        assertEquals(21_000L, window.untilMs)
    }

    @Test fun bufferedAudioConfirmsTheNextSceneWithoutReadingTheFileAgain() = runBlocking {
        // Room tone in both tracks, including 100 ms on both sides for the resampling filter.
        val pcm = knocks(17, 32).apply { fill(0.0005f, 9 * rate - rate / 10, 15 * rate + rate / 10) }
        val film = Sound(pcm, listOf("en"))
        val source = Sound(later(0.43, pcm), listOf("es"))
        val video = VeraAudioTracks(2 shl 20)
        video.has("en", film.sounds.first())
        var starts = 0
        val prover = BorrowProver({ starts++; plain(it) }, { video }) { true }
        val sound = BorrowTrack(source.reader(0), source.sounds.first(), null, null) { throw it }
        val window = BorrowWindowMs(0, 15_000)
        try {
            sound.fit(-430_000L)
            sound.start()
            sound.prime(0)
            withTimeout(5_000) { while (sound.aheadUs(0) < 32_000_000L) delay(5) }
            sound.stop() // The reader is done. Only the retained samples are available.
            assertNull("video hasn't loaded yet", prover.buffered(BorrowBufferCheck(sound, "en", 15_000)))
            assertEquals(0, starts)
            val reader = film.reader(0)
            fun loadSecond() = reader.read(0)!!.forEach { video.add("en", it.timeUs, 0, it.data) }
            repeat(18) { loadSecond() }
            val quiet = BorrowBufferCheck(sound, "en", 10_000)
            assertNull("quiet stretch needs more buffered context", prover.buffered(quiet))
            assertEquals("decode the first five seconds once per track", 2, starts)
            repeat(15) { assertNull(prover.buffered(quiet.at("en", 10_000))) }
            assertEquals("polling for more samples must not restart either decoder", 2, starts)
            assertFalse("changing the preferred track resets the check", quiet.at("fr", 10_000).needsContext)
            repeat(3) { loadSecond() }
            assertEquals(0L, prover.buffered(quiet)?.offMs)
            assertEquals("one longer comparison", 4, starts)
            // The film has 21 seconds. Only a fresh five-second check can finish here.
            val next = prover.buffered(quiet.at("en", 15_000))
            assertTrue(window.extend(15_000, 11_000, true, next?.offMs))
            assertEquals(6, starts)
            while (!reader.ended) loadSecond()
            val reads = film.reads to source.reads
            val result = prover.buffered(BorrowBufferCheck(sound, "en", 20_000))
            assertTrue(window.extend(20_000, 16_000, true, result?.offMs))
            // Same copy but the wrong timing. It must not get 430 ms further out every time.
            sound.fit(0L)
            // The dub enters and leaves the quiet scene 430 ms later. At either edge,
            // reject immediately even though matching knocks follow the quiet scene.
            fun speaks(pcm: FloatArray, start: Long) = (start * rate / 1000).toInt().let { BorrowSyncMatch.speaks(pcm.copyOfRange(it, it + 5 * rate)) }
            for (start in listOf(9_000L, 10_450L)) {
                assertTrue("exactly one side is quiet at $start", speaks(film.pcm, start) != speaks(source.pcm, start))
                val before = starts
                val rejected = requireNotNull(prover.buffered(BorrowBufferCheck(sound, "en", start)))
                assertFalse("one quiet track must stop before matching at $start", rejected.heard)
                assertNull(rejected.offMs)
                assertEquals("no longer comparison at $start", before + 2, starts)
            }
            val shifted = prover.buffered(BorrowBufferCheck(sound, "en", 25_000))
            assertEquals(430.0, shifted!!.offMs!!.toDouble(), 6.0)
            assertFalse(window.extend(25_000, 21_000, true, shifted.offMs))
            assertEquals(25_000L, window.untilMs)
            assertEquals(reads, film.reads to source.reads)
        } finally {
            sound.close()
        }
    }

    /** The track it began with has only the quiet five seconds. Another one has all ten, with sound over the dub's silence. */
    @Test fun longerReadFromAnotherTrackMustBeQuietToo() = runBlocking {
        val whole = knocks(17, 32)
        val pcm = whole.copyOf().apply { fill(0.0005f, 9 * rate, 15 * rate + rate / 10) }
        val source = Sound(pcm, listOf("es"))
        val video = VeraAudioTracks(4 shl 20)
        fun loader(id: String, sound: Sound): (Int) -> Unit {
            video.has(id, sound.sounds.first())
            val reader = sound.reader(0)
            return { seconds -> repeat(seconds) { reader.read(0)!!.forEach { video.add(id, it.timeUs, 0, it.data) } } }
        }
        val film = loader("en", Sound(pcm, listOf("en")))
        val commentary = loader("fr", Sound(whole, listOf("fr")))
        var starts = 0
        val prover = BorrowProver({ starts++; plain(it) }, { video }) { true }
        val sound = BorrowTrack(source.reader(0), source.sounds.first(), null, null) { throw it }
        try {
            sound.start()
            sound.prime(0)
            withTimeout(5_000) { while (sound.aheadUs(0) < 31_000_000L) delay(5) }
            sound.stop()
            film(18)
            val check = BorrowBufferCheck(sound, "en", 10_000)
            assertNull(prover.buffered(check))
            assertTrue(check.needsContext)
            assertEquals(2, starts)
            commentary(22)
            val other = requireNotNull(prover.buffered(check))
            assertEquals("the longer read was decoded", 4, starts)
            assertFalse("its first five seconds have sound and the dub's don't", other.heard)
            assertNull(other.offMs)
            // With the track it began with there in full, the same sounds agree.
            film(4)
            assertEquals(0L, prover.buffered(check)?.offMs)
        } finally {
            sound.close()
        }
    }

    @Test fun missedOptionalReadStillChecksAllThreePlaces() {
        var failNext = false
        val film = Sound(shared, listOf("en"))
        val copy = Sound(shared, listOf("en"), fails = { failNext.also { failNext = false } })
        val preview = BorrowPreview(30_000, { failNext = true; true }) { _, _ -> error("unverified audio") }
        val hits = HashMap<Long, Long>()
        assertEquals(BorrowFit.Fits(0), prover.check(BorrowEnd(film, 0, Budget(Long.MAX_VALUE)),
            BorrowEnd(copy, 0, Budget(Long.MAX_VALUE)), true, { false }, hits, preview) {})
        assertFalse(failNext)
        assertEquals(setOf(42_000L, 210_000L, 357_000L), hits.keys)
    }

    @Test fun realSamplesNeedIndependentAgreementAndTheThirdCanStillReject() {
        val film = Sound(shared, listOf("en"))
        val heard = ArrayList<Long>()
        fun check(pcm: FloatArray, at: Long = 30_000): BorrowFit {
            val hits = HashMap<Long, Long>()
            val preview = BorrowPreview(at, { true }) { _, shift ->
                assertEquals(1, hits.size)
                heard += shift
            }
            return prover.check(BorrowEnd(film, 0, Budget(Long.MAX_VALUE)),
                BorrowEnd(Sound(pcm, listOf("en")), 0, Budget(Long.MAX_VALUE)), true, { false }, hits, preview) {}
        }
        val wrong = knocks(3, 420)
        shared.copyInto(wrong, 0, 0, 80 * rate)
        shared.copyInto(wrong, 340 * rate, 340 * rate)
        assertTrue(check(wrong) is BorrowFit.Unsure)
        assertTrue(heard.isEmpty())
        val late = later(0.43)
        assertTrue(check(late, 415_000) is BorrowFit.Fits)
        assertTrue(heard.isEmpty())
        assertTrue(check(late) is BorrowFit.Fits)
        assertEquals(430.0, heard.single().toDouble(), 6.0)
        val cut = shared.copyOf()
        late.copyInto(cut, 320 * rate, 320 * rate, cut.size)
        assertSame(BorrowFit.Moves, check(cut))
        assertEquals(2, heard.size)
        assertSame(BorrowFit.Moves, check(cut, 350_000))
        assertEquals("conflicting local shift must stay silent", 2, heard.size)
    }
    /** The same, [by] seconds later: with something else in front (or without its beginning), and what doesn't matter over it */
    private fun later(by: Double, of: FloatArray = shared): FloatArray {
        val shift = (by * rate).toInt()
        val front = knocks(2, 40)
        return FloatArray(of.size + shift) { i -> (if (i < shift) front[i] else of[i - shift]) * .7f }
    }

    @Test fun itFindsTheShiftInTheSoundItself() {
        val film = Sound(shared, listOf("en"))
        assertEquals(0L, off(fit(film, Sound(later(0.0), listOf("en")))))
        for (by in listOf(0.43, 11.9, -8.2)) assertEquals("$by", by * 1000, off(fit(film, Sound(later(by), listOf("en")))).toDouble(), 6.0)
        assertEquals("one place of each was enough to say so", 4, found.size)
        assertEquals(11_900.0, found[2].toDouble(), 6.0)
        assertSame(BorrowFit.Another, fit(film, Sound(knocks(3, 420), listOf("en"))))
        assertEquals("nothing of another video begins to load", 4, found.size)
        val half = shared.size / 4
        assertSame("four seconds are missing", BorrowFit.Moves, fit(film, Sound(shared.copyOfRange(0, half) + shared.copyOfRange(half + 4 * rate, shared.size), listOf("en"))))
    }

    /** Two cuts in seven minutes: the sound itself says where they are */
    @Test fun itFindsTheCutsInTheSoundItself() {
        val a = 170 * rate
        val b = 280 * rate
        // the copy lacks four seconds from [a] on, and has three of its own at [b]
        val copy = shared.copyOfRange(0, a) + shared.copyOfRange(a + 4 * rate, b) + knocks(9, 3) + shared.copyOfRange(b, shared.size)
        val film = BorrowEnd(Sound(shared, listOf("en")), 0, Budget(Long.MAX_VALUE))
        val ask = prover.ask(film, BorrowEnd(Sound(copy, listOf("en")), 0, Budget(Long.MAX_VALUE)), { false })
        val pieces = BorrowPieces(420_000, 5_000)
        assertTrue(pieces.start(ask))
        while (pieces.step(ask, 0, 420_000)) Unit
        val map = pieces.map
        fun off(s: Double) = if (map.known((s * 1e6).toLong())) (map.toFile((s * 1e6).toLong()) / 1e6 - s) else null
        for ((at, want) in listOf(1.0 to 0.0, 100.0 to 0.0, 169.0 to 0.0, 175.5 to -4.0, 230.0 to -4.0, 279.0 to -4.0, 281.0 to -1.0, 415.0 to -1.0)) assertEquals("at $at", want, off(at) ?: 99.0, 0.03)
        assertEquals("what it lacks", null, off(172.0))
    }

    @Test fun silenceSaysNothing() {
        val film = Sound(shared, listOf("en"))
        assertEquals(BorrowFit.Unsure(null), fit(film, Sound(FloatArray(shared.size), listOf("en"))))
        val quiet = Sound(FloatArray(shared.size), listOf("en"))
        val copy = Sound(shared, listOf("en"))
        // (both are read at once, so the first copy is asked for it: the next one isn't)
        val heard = HashMap<Pair<Long, Long>, FloatArray?>()
        fun with(copy: Sound) = prover.check(BorrowEnd(quiet, 0, Budget(Long.MAX_VALUE), heard = heard), BorrowEnd(copy, 0, Budget(Long.MAX_VALUE)), true, { false }, HashMap()) {}
        assertEquals(BorrowFit.Unsure(null), with(Sound(shared, listOf("en"))))
        assertEquals(BorrowFit.Unsure(null), with(copy))
        assertEquals("nothing to compare it with, so it isn't asked for", 0, copy.reads)
    }

    @Test fun theVideosSoundIsReadOnceForAllCopies() {
        val film = Sound(shared, listOf("en"))
        val heard = HashMap<Pair<Long, Long>, FloatArray?>()
        fun with(copy: Sound) = prover.check(BorrowEnd(film, 0, Budget(Long.MAX_VALUE), heard = heard), BorrowEnd(copy, 0, Budget(Long.MAX_VALUE)), true, { false }, HashMap()) {}
        with(Sound(later(0.0), listOf("en")))
        val once = film.reads
        with(Sound(later(0.4), listOf("en")))
        assertEquals(once, film.reads)
        // listening on and looking for pieces know those places too, and a wide look has the narrow one's
        val ask = prover.ask(BorrowEnd(film, 0, Budget(Long.MAX_VALUE), heard = heard), BorrowEnd(Sound(later(0.4), listOf("en")), 0, Budget(Long.MAX_VALUE)), { false })
        val (place, long) = heard.keys.first()
        assertEquals(400.0, ask.look(place, long, BorrowFitRules.NARROW_MS, 0).offMs!!.toDouble(), 6.0)
        assertEquals(once, film.reads)
        ask.look(place + 7_000, long, BorrowFitRules.NARROW_MS, 9_000)
        val more = film.reads
        assertTrue(more > once)
        assertEquals(400.0, ask.look(place + 7_000, long, BorrowFitRules.WIDE_MS, 0).offMs!!.toDouble(), 6.0)
        assertEquals(more, film.reads)
    }

    @Test fun itStopsForWhatPlaysAndWhenItsTold() {
        val film = Sound(shared, listOf("en"))
        val copy = Sound(shared, listOf("en"))
        assertTrue(runCatching { fit(film, copy, left = BorrowPace.RESERVE - 1) }.exceptionOrNull() is IOException)
        assertTrue(runCatching { fit(film, copy) { true } }.exceptionOrNull() is BorrowStopped)
        assertTrue(runCatching { fit(film, Sound(shared, listOf("en"), fails = { true })) }.exceptionOrNull() is IOException)
        assertEquals(0, copy.reads)
        assertFalse(fit(film, copy).knownNot)
    }

    /** The host counts requests: an MKV's piece comes in one, with its pictures, where the line carries that */
    @Test fun aPieceIsReadInOneGoWhereTheLineCarriesIt() {
        val mb = 1L shl 20
        assertTrue(BorrowFitRules.inOneGo(true, 100_000_000, 40 * mb))
        assertFalse("longer than 4 s", BorrowFitRules.inOneGo(true, 50_000_000, 40 * mb))
        assertFalse(BorrowFitRules.inOneGo(true, 2_000_000_000, 65 * mb))
        assertTrue("not measured yet", BorrowFitRules.inOneGo(true, 0, 16 * mb))
        assertFalse(BorrowFitRules.inOneGo(true, 0, 17 * mb))
        assertFalse("data that's counted", BorrowFitRules.inOneGo(false, 1_000_000_000, 5 * mb))

        val film = Sound(shared, listOf("en"))
        fun ask(copy: Sound, sequential: Boolean, may: Boolean) = prover.check(BorrowEnd(film, 0, Budget(Long.MAX_VALUE)), BorrowEnd(copy, 0, Budget(Long.MAX_VALUE), sequential, inOneGo = { may }), true, { false }, HashMap()) {}
        val copy = Sound(shared, listOf("en"), whole = true)
        ask(copy, sequential = false, may = true)
        assertTrue(copy.inOrder > 0 && copy.reads == copy.inOrder)
        val pieces = Sound(shared, listOf("en"), whole = true)
        ask(pieces, sequential = false, may = false)
        assertEquals(0, pieces.inOrder)
        assertTrue(runCatching { ask(copy, sequential = true, may = false) }.exceptionOrNull() is IOException)
    }

    private companion object { const val SAMPLE = 160 }
}
