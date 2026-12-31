package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.extractor.DefaultExtractorInput
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.mkv.MatroskaExtractor
import androidx.media3.extractor.mp4.Mp4Extractor
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.ByteBuffer
import kotlin.concurrent.thread
import java.util.concurrent.CopyOnWriteArrayList
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Audio from another copy: vera/proofs/BorrowAudioSpec.lean, and the readers against the player's own on real files */
class BorrowAudioTest {
    private fun file(name: String) = javaClass.getResourceAsStream("/borrow/$name")!!.use { it.readBytes() }

    private class Bytes(private val all: ByteArray, override var left: Long = Long.MAX_VALUE, private val stretch: Int = 5000) : BorrowBytes {
        val asked = ArrayList<List<BorrowPiece>>()
        override val size get() = all.size.toLong()
        override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
            assertTrue("in order, none over another", pieces.zipWithNext().all { (a, b) -> a.end <= b.at })
            assertTrue("a hundred at most", pieces.size <= 100)
            asked += pieces
            return pieces.map { all.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
        }
        /** Where each stream began, and how much was read of all */
        val streams = ArrayList<Long>()
        var streamed = 0L
        var open = 0
        override fun stream(at: Long): BorrowStream {
            assertEquals("one at a time", 1, ++open)
            streams += at
            return object : BorrowStream {
                override var at = at
                private var closed = false
                override fun read(): ByteArray {
                    assertFalse(closed)
                    val to = minOf(this.at + stretch, size)
                    return all.copyOfRange(this.at.toInt(), to.toInt()).also { this.at = to; streamed += it.size }
                }
                override fun close() { if (!closed) open--; closed = true }
            }
        }
    }

    /**
     * An MKV with a picture and a sound every 40 ms and [blocks] of both in a cluster. The index names every [gap]th.
     * [says]: the length written on a cluster, by its number and its real length; null for one that isn't said.
     */
    private class Film(clusters: Int = 40, gap: Int = 10, blocks: Int = 12, picture: Int = 3000, sound: Int = 500, indexed: Boolean = true, says: (Int, Long) -> Long? = { _, l -> l }) {
        val sounds = ArrayList<BorrowSample>()
        val lengthMs = clusters * blocks * 40L
        /** Where each cluster begins */
        val at: List<Long>
        val bytes: ByteArray

        private fun big(v: Long) = ByteBuffer.allocate(8).putLong(v).array()
        private fun part(id: Long, body: ByteArray, says: Long? = body.size.toLong()) =
            big(id).dropWhile { it == 0.toByte() }.toByteArray() + big((1L shl 56) or (says ?: ((1L shl 56) - 1))) + body
        private fun number(id: Long, v: Long) = part(id, big(v))
        private fun text(id: Long, v: String) = part(id, v.toByteArray())
        private fun block(track: Int, after: Int, body: ByteArray) =
            part(0xA3, byteArrayOf((0x80 or track).toByte(), (after shr 8).toByte(), after.toByte(), 0x80.toByte()) + body)

        init {
            val info = part(0x1549A966, number(0x2AD7B1, 1_000_000) + part(0x4489, big(java.lang.Double.doubleToLongBits(lengthMs.toDouble()))))
            val tracks = part(0x1654AE6B,
                part(0xAE, number(0xD7, 1) + number(0x73C5, 1) + number(0x83, 1) + text(0x86, "V_VP9") + part(0xE0, number(0xB0, 640) + number(0xBA, 360))) +
                    part(0xAE, number(0xD7, 2) + number(0x73C5, 2) + number(0x83, 2) + text(0x86, "A_AC3") + text(0x22B59C, "spa") +
                        part(0xE1, part(0xB5, big(java.lang.Double.doubleToLongBits(48_000.0))) + number(0x9F, 2))))
            val parts = List(clusters) { c ->
                val body = ByteArrayOutputStream()
                body.write(number(0xE7, c * blocks * 40L))
                for (i in 0 until blocks) {
                    body.write(block(1, i * 40, ByteArray(picture + i * 7) { 0x1F }))
                    val data = ByteArray(sound + (c + i) % 3) { (c * 31 + i * 7 + it).toByte() }
                    sounds += BorrowSample((c * blocks + i) * 40_000L, data)
                    body.write(block(2, i * 40, data))
                }
                body.toByteArray().let { part(0x1F43B675, it, says(c, it.size.toLong())) }
            }
            fun cues(from: Long) = if (!indexed) ByteArray(0) else part(0x1C53BB6B, parts.indices.filter { it % gap == 0 }.map { c ->
                val at = from + parts.take(c).sumOf { it.size.toLong() }
                part(0xBB, number(0xB3, c * blocks * 40L) + part(0xB7, number(0xF7, 1) + number(0xF1, at)))
            }.reduce(ByteArray::plus))
            val head = part(0x1A45DFA3, text(0x4282, "matroska"))
            val first = (info.size + tracks.size + cues(0).size).toLong()
            val body = info + tracks + cues(first) + parts.reduce(ByteArray::plus)
            bytes = head + part(0x18538067, body)
            val start = bytes.size - body.size + first
            at = parts.indices.map { c -> start + parts.take(c).sumOf { it.size.toLong() } }
        }
    }

    /** What the player's own reader makes of the whole file: every sound of the [track]th sound track */
    private fun truth(all: ByteArray, extractor: Extractor, track: Int): List<BorrowSample> {
        class Out(val type: Int) : TrackOutput {
            val held = ByteArrayOutputStream()
            val samples = ArrayList<BorrowSample>()
            override fun format(format: Format) {}
            override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
                val b = ByteArray(length)
                val n = input.read(b, 0, length)
                if (n > 0) held.write(b, 0, n)
                return n
            }
            override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) { val b = ByteArray(length); data.readBytes(b, 0, length); held.write(b) }
            override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
                val b = held.toByteArray()
                samples += BorrowSample(timeUs, b.copyOfRange(b.size - offset - size, b.size - offset))
                held.reset()
                held.write(b, b.size - offset, offset)
            }
        }
        val tracks = LinkedHashMap<Int, Out>()
        extractor.init(object : ExtractorOutput {
            override fun track(id: Int, type: Int): TrackOutput = tracks.getOrPut(id) { Out(type) }
            override fun endTracks() {}
            override fun seekMap(seekMap: SeekMap) {}
        })
        var at = 0
        val reader = DataReader { b, o, n -> if (at >= all.size) -1 else minOf(n, all.size - at).also { all.copyInto(b, o, at, at + it); at += it } }
        var input = DefaultExtractorInput(reader, 0, all.size.toLong())
        val go = PositionHolder()
        while (true) when (extractor.read(input, go)) {
            Extractor.RESULT_SEEK -> { at = go.position.toInt(); input = DefaultExtractorInput(reader, go.position, all.size.toLong()) }
            Extractor.RESULT_END_OF_INPUT -> break
        }
        return tracks.values.filter { it.type == C.TRACK_TYPE_AUDIO }[track].samples
    }

    /** Reads on until the end, as if the video stood still with [ahead] of sound in front of it */
    private fun all(reader: BorrowReader, ahead: Long = 20_000): List<BorrowSample> {
        val out = ArrayList<BorrowSample>()
        var idle = 0
        while (!reader.ended) reader.read(ahead)?.let { out += it; idle = 0 } ?: assertTrue("it rests with sound to come", ++idle < 3)
        return out
    }

    private fun same(want: List<BorrowSample>, got: List<BorrowSample>, within: Long = 0) {
        assertEquals(want.size, got.size)
        for ((a, b) in want.zip(got)) {
            assertTrue("${a.timeUs} and ${b.timeUs}", kotlin.math.abs(a.timeUs - b.timeUs) <= within)
            assertArrayEquals(a.data, b.data)
        }
    }

    private val mkv get() = MatroskaExtractor(SubtitleParser.Factory.UNSUPPORTED, 0)
    private val mp4 get() = Mp4Extractor(SubtitleParser.Factory.UNSUPPORTED, 0)

    // ---- The rules

    @Test fun onlyACopyAsLongAsTheVideoLends() {
        assertTrue(BorrowRules.sameLength(2_700_000, 2_700_500))
        assertTrue(BorrowRules.sameLength(2_700_500, 2_700_000))
        assertFalse(BorrowRules.sameLength(2_700_000, 2_700_501))
        assertFalse("an addon's two-minute placeholder", BorrowRules.sameLength(2_700_000, 120_000))
        assertFalse(BorrowRules.sameLength(0, 0))
        val good = BorrowFound(opened = true, spoken = true, lengthMs = 1000, pieces = true)
        assertTrue(BorrowRules.fits(1000, good))
        for (bad in listOf(good.copy(opened = false), good.copy(spoken = false), good.copy(lengthMs = 9000), good.copy(pieces = false))) assertFalse(BorrowRules.fits(1000, bad))
    }

    @Test fun whatIsReadNext() {
        val full = BorrowPace.FULL
        // With request allowance, hop from the start — never open a whole-file stream.
        assertEquals(BorrowRules.Read.ROUND, BorrowRules.next(0, 60_000, full, 3, true, false))
        assertEquals(BorrowRules.Read.ROUND, BorrowRules.next(0, 60_000, BorrowPace.RESERVE, 3, true, false, 0, 0))
        // A stream that's open isn't given up for the one request that came back.
        assertEquals(BorrowRules.Read.WHOLE, BorrowRules.next(0, 60_000, BorrowPace.ENOUGH - 1, 3, true, true, 0, 0))
        assertEquals(BorrowRules.Read.ROUND, BorrowRules.next(0, 60_000, BorrowPace.ENOUGH, 3, true, true, 0, 0))
        assertEquals(BorrowRules.Read.WIDEN, BorrowRules.next(0, 60_000, full, 0, true, false))
        // Low request allowance allows streaming; full film buffer keeps the 15 s / 20 s hysteresis.
        assertEquals(BorrowRules.Read.WHOLE, BorrowRules.next(14_999, 60_000, 0, 3, true, false))
        assertEquals(BorrowRules.Read.WIDEN, BorrowRules.next(0, 60_000, 0, 0, true, false))
        assertEquals("what's left is kept for when it's needed at once", BorrowRules.Read.REST, BorrowRules.next(15_000, 60_000, BorrowPace.RESERVE - 1, 3, true, false))
        assertEquals(BorrowRules.Read.WIDEN, BorrowRules.next(59_000, 60_000, full, 0, true, false))
        assertEquals(BorrowRules.Read.REST, BorrowRules.next(60_000, 60_000, full, 0, true, false))
        assertEquals(BorrowRules.Read.REST, BorrowRules.next(0, 60_000, full, 0, false, false))
        assertEquals(BorrowRules.Read.WHOLE, BorrowRules.next(BorrowRules.ENOUGH_MS - 1, 60_000, 0, 3, true, true))
        assertEquals(BorrowRules.Read.ROUND, BorrowRules.next(BorrowRules.ENOUGH_MS, 60_000, full, 3, true, true))
        assertEquals(5_000L, BorrowRules.ENOUGH_MS - BorrowRules.FRONT_MS)
        // A thin-buffer film stops streaming at READY_MARGIN_MS or MAX_STREAM_MS.
        assertEquals(BorrowRules.Read.WHOLE, BorrowRules.next(BorrowRules.READY_MARGIN_MS - 1, 60_000, 0, 3, true, true, BorrowRules.FILM_LOW_MS - 1, BorrowRules.MAX_STREAM_MS - 1))
        assertEquals(BorrowRules.Read.REST, BorrowRules.next(BorrowRules.READY_MARGIN_MS, 60_000, 0, 3, true, true, BorrowRules.FILM_LOW_MS - 1, 0))
        assertEquals(BorrowRules.Read.REST, BorrowRules.next(0, 60_000, 0, 3, true, true, BorrowRules.FILM_LOW_MS - 1, BorrowRules.MAX_STREAM_MS))
        // One that stopped there opens again two seconds later, not at once.
        assertEquals(BorrowRules.Read.REST, BorrowRules.next(BorrowRules.READY_MS, 60_000, 0, 3, true, false, BorrowRules.FILM_LOW_MS - 1, 0))
        assertEquals(BorrowRules.Read.WHOLE, BorrowRules.next(BorrowRules.READY_MS - 1, 60_000, 0, 3, true, false, BorrowRules.FILM_LOW_MS - 1, 0))
        // With 15 s of sound a thin-buffer film has the line to itself.
        assertEquals(BorrowRules.Read.ROUND, BorrowRules.next(14_999, 60_000, full, 3, true, false, BorrowRules.FILM_LOW_MS - 1, 0))
        assertEquals(BorrowRules.Read.REST, BorrowRules.next(15_000, 60_000, full, 3, true, false, BorrowRules.FILM_LOW_MS - 1, 0))
        assertEquals(BorrowRules.Read.ROUND, BorrowRules.next(15_000, 60_000, full, 3, true, false, BorrowRules.FILM_LOW_MS, 0))
        // One that's about to stop has it sooner, once there's sound to play.
        assertEquals(BorrowRules.Read.ROUND, BorrowRules.next(5_499, 60_000, full, 3, true, false, BorrowRules.FILM_EMPTY_MS - 1, 0))
        assertEquals(BorrowRules.Read.REST, BorrowRules.next(5_500, 60_000, full, 3, true, false, BorrowRules.FILM_EMPTY_MS - 1, 0))
        assertEquals(BorrowRules.Read.ROUND, BorrowRules.next(5_500, 60_000, full, 3, true, false, BorrowRules.FILM_EMPTY_MS, 0))
        assertEquals(listOf(8_000L, 8_000L, 40_000L), listOf(0L, 2_000L, 10_000L).map(BorrowRules::window))
        // Non-seek discontinuities only cancel priming when they move the position.
        assertFalse(BorrowRules.isJump(10_000, 10_000, seek = false))
        assertFalse(BorrowRules.isJump(10_000, 10_300, seek = false))
        assertTrue(BorrowRules.isJump(10_000, 10_500, seek = false))
        assertTrue(BorrowRules.isJump(10_000, 10_000, seek = true))
        assertTrue(BorrowRules.isJump(-1, 5_000, seek = false))
        assertFalse(BorrowRules.isJump(10_000, -1, seek = true))
    }

    @Test fun aHostIsNeverAskedOver210TimesAMinute() {
        for (gap in listOf(0L, 3, 200, 999)) {
            var now = 0L
            val pace = BorrowPace { now }
            val sent = ArrayList<Long>()
            while (now < 600_000) {
                val wait = pace.ask()
                if (wait == 0L) { sent += now; now += gap } else now += wait
            }
            for (i in sent.indices) assertTrue(sent.subList(i, sent.size).takeWhile { it < sent[i] + 60_000 }.size <= 210)
        }
    }

    @Test fun theRightTrack() {
        fun t(lang: String?, label: String? = null, plays: Boolean = true, commentary: Boolean = false) = BorrowSpoken(lang, label, plays, commentary)
        val spanish = BorrowLanguage("Spanish", "spa")
        val latin = BorrowLanguage("Spanish (Latino)", "spa", "latin")
        val brazil = BorrowLanguage("Portuguese (Brazil)", "por", "brazil")
        assertEquals(2, BorrowRules.track(listOf(t("eng"), t("spa", "Comentarios"), t("es-ES"), t("es-419")), spanish))
        assertEquals(3, BorrowRules.track(listOf(t("eng"), t("spa", "Comentarios"), t("es-ES"), t("es-419")), latin))
        assertEquals(1, BorrowRules.track(listOf(t("spa"), t("spa", "Latinoamérica")), latin))
        assertEquals(1, BorrowRules.track(listOf(t("pt-PT"), t("por", "Brazilian")), brazil))
        assertEquals("a track that can't play here, or is a commentary, is none", -1, BorrowRules.track(listOf(t("spa", plays = false), t("spa", commentary = true)), spanish))
        assertEquals(-1, BorrowRules.track(listOf(t("eng"), t(null)), spanish))
        assertTrue("its name said Spanish, its tracks don't", BorrowRules.lacks(listOf(t("eng"), t("spa", plays = false)), spanish))
        assertFalse("a track without a language can be it", BorrowRules.lacks(listOf(t("eng"), t(null)), spanish))
        assertFalse(BorrowRules.lacks(listOf(t("es-ES")), latin))
        assertTrue(BorrowRules.has(listOf(t("es")), spanish, ""))
        assertTrue("sound that doesn't name its language is the title's own", BorrowRules.has(listOf(t(null)), BorrowLanguage("Korean", "kor"), "ko"))
        assertFalse(BorrowRules.has(listOf(t("es-ES")), latin, ""))
    }

    @Test fun onlyTheLastChoiceCounts() {
        val t = BorrowTurns()
        val first = t.pick()
        assertEquals(BorrowTurns.Sound.GETTING, t.sound)
        t.pickOwn()
        assertFalse("the video's own track is one tap away", t.found(first, BorrowTurns.Answer.SWITCH) || t.found(first, BorrowTurns.Answer.BORROW))
        assertEquals(BorrowTurns.Sound.OWN, t.sound)
        val second = t.pick()
        assertTrue(t.found(second, BorrowTurns.Answer.BORROW))
        val third = t.pick()
        assertEquals("it plays on until the next one is there", BorrowTurns.Sound.BORROWED, t.sound)
        assertTrue(t.found(third, BorrowTurns.Answer.STAY))
        assertEquals(BorrowTurns.Sound.BORROWED, t.sound)
        assertFalse(t.lost(first))
        assertTrue(t.lost(second))
        assertEquals(BorrowTurns.Sound.OWN, t.sound)
        assertFalse(t.lost(second))
        for (a in listOf(BorrowTurns.Answer.STAY, BorrowTurns.Answer.SWITCH)) {
            assertTrue(t.found(t.pick(), a))
            assertEquals("only another stream has it: that's asked, and this one goes on", BorrowTurns.Sound.OWN, t.sound)
        }
        for (a in BorrowTurns.Answer.entries) assertTrue(BorrowTurns.byItself(a) != BorrowTurns.Answer.SWITCH)
    }

    @Test fun onlySoundThatPlaysFromAnotherCopyIsToldAsHeard() {
        val french = BorrowLanguage("French", "fra")
        val latin = BorrowLanguage("Spanish (Latino)", "spa", "latin")
        val t = BorrowTurns()
        assertEquals(null, t.heard(null, null, "own", played = false))
        val first = t.pick()
        assertEquals(null, t.heard(null, null, "own", played = false))
        t.found(first, BorrowTurns.Answer.BORROW)
        assertEquals("French", t.heard(french, "a", "a", played = true))
        assertEquals(null, t.heard(french, "a", "own", played = false))
        val second = t.pick()
        assertEquals("French", t.heard(french, "a", "a", played = true))
        t.found(second, BorrowTurns.Answer.BORROW)
        assertEquals(null, t.heard(latin, "b", "a", played = false))
        assertEquals(null, t.heard(latin, "b", "b", played = false))
        assertEquals("Spanish (Latino)", t.heard(latin, "b", "b", played = true))
        t.pickOwn()
        assertEquals(null, t.heard(latin, "b", "b", played = true))
        val third = t.pick()
        t.found(third, BorrowTurns.Answer.BORROW)
        assertTrue(t.lost(third))
        assertEquals(null, t.heard(french, "a", "a", played = true))
    }

    // ---- Reading only the sound

    @Test fun anMkvsSoundIsTheSameAsTheWholeFiles() {
        val all = file("two.mkv")
        val bytes = Bytes(all)
        val open = BorrowFile.open(bytes)
        assertEquals(24_000L, open.durationMs, 60)
        assertEquals(listOf(MimeTypes.AUDIO_AAC, MimeTypes.AUDIO_AC3), open.sounds.map { it.sampleMimeType })
        assertEquals("Español (Latinoamérica)", open.sounds[1].label)
        assertTrue(open.all)
        for (i in 0..1) same(truth(all, mkv, i), all(open.reader(i)))
        // read whole, as at the start or after a jump
        same(truth(all, mkv, 1), all(open.reader(1), ahead = 0))
    }

    @Test fun anMp4sSoundIsTheSameAsTheWholeFiles() {
        val all = file("two.mp4")
        val open = BorrowFile.open(Bytes(all))
        assertEquals(24_000L, open.durationMs, 60)
        assertEquals(listOf("en", "fr"), open.sounds.map { it.language })
        assertTrue(open.all)
        // (what the encoder put before the start is before 0 here, and dropped by the player's decoder there)
        for (i in 0..1) same(truth(all, mp4, i), all(open.reader(i)), within = 22_000)
    }

    private fun assertEquals(want: Long, got: Long, within: Long) = assertTrue("$got", kotlin.math.abs(want - got) <= within)

    @Test fun aJumpGoesOnFromThere() {
        for ((name, reader) in listOf("two.mkv" to mkv, "two.mp4" to mp4)) {
            val all = file(name)
            val open = BorrowFile.open(Bytes(all))
            val sound = open.reader(1)
            all(sound)
            val truth = truth(all, reader, 1)
            for (to in listOf(9_300_000L, 2_000_000L, 0L, 23_000_000L)) {
                sound.seek(to)
                val got = all(sound)
                assertTrue("$name $to: from ${got.first().timeUs}", got.first().timeUs <= to)
                assertArrayEquals(truth.last().data, got.last().data)
                same(truth.takeLast(got.size), got, within = 22_000)
            }
            // forward into what is being read already
            sound.seek(0)
            sound.read(20_000)
            sound.seek(8_000_000)
            assertTrue(all(sound).first().timeUs <= 8_000_000)
        }
    }

    @Test fun aSmallJumpBackStartsThatPlaceAgain() {
        val all = file("two.mkv")
        val sound = BorrowFile.open(Bytes(all)).reader(1)
        val truth = truth(all, mkv, 1)
        for (to in listOf(9_300_000L, 0L, 15_000_000L)) {
            sound.seek(to)
            // (sound of that place is handed out, and thrown away by the jump)
            var got = emptyList<BorrowSample>()
            while (got.isEmpty()) got = sound.read(20_000).orEmpty()
            sound.seek(to)
            val again = all(sound)
            assertTrue("$to: from ${again.first().timeUs}", again.first().timeUs <= to)
            same(truth.takeLast(again.size), again, within = 22_000)
        }
    }

    /** `lanes_find_the_same` in the proof, whatever the clusters say of themselves */
    @Test fun clustersBetweenKeyframesAreReadSideBySide() {
        val right = Film()
        val bytes = Bytes(right.bytes)
        same(right.sounds, all(BorrowFile.open(bytes).reader(0)))
        assertTrue("${bytes.asked.size} requests", bytes.asked.size < 45) // (240 blocks from one keyframe to the next, 24 in a cluster)
        for (says in listOf<(Int, Long) -> Long?>(
            { _, _ -> null },
            { c, l -> l.takeIf { c % 3 > 0 } },
            { c, l -> if (c % 4 == 1) l - 3000 else l },
            { c, l -> if (c % 4 == 1) l + 1234 else l },
            { c, l -> if (c == 12) l * 2 + 12 else l },
            { _, l -> l * 1000 },
        )) {
            val film = Film(says = says)
            same(film.sounds, all(BorrowFile.open(Bytes(film.bytes)).reader(0)))
            for (stretch in listOf(7, 997, 5000, 100_000)) same(film.sounds, all(BorrowFile.open(Bytes(film.bytes, stretch = stretch)).reader(0), ahead = 0))
        }
    }

    @Test fun aSeekWithLongKeyframeGapsStartsAtTheCue() {
        val film = Film(clusters = 24, gap = 12, picture = 110_000, says = { c, n -> n.takeIf { c != 8 } })
        val bytes = Bytes(film.bytes, left = 0)
        val sound = BorrowFile.open(bytes).reader(0)
        repeat(4) { sound.read(20_000) } // (some later walks may already have started)
        for ((timeUs, cue) in listOf(5_600_000L to 0, 7_000_000L to 12, 300_000L to 0)) {
            sound.seek(timeUs)
            val opens = bytes.streams.size
            same(film.sounds.drop(cue * 12), all(sound, ahead = 0))
            assertEquals(listOf(film.at[cue]), bytes.streams.drop(opens))
            assertEquals(0, bytes.open)
        }
    }

    @Test fun normalRequestsHopInsteadOfStreaming() {
        val film = Film()
        val bytes = Bytes(film.bytes, left = BorrowPace.FULL)
        val sound = BorrowFile.open(bytes).reader(0)
        val opening = bytes.asked.size
        same(film.sounds, all(sound, ahead = 0))
        assertEquals("never streams while request allowance remains", 0, bytes.streams.size)
        assertTrue(bytes.asked.size > opening)
    }

    /** The first sound comes with little else: what's far off waits until there is some */
    @Test fun theFirstRoundsStayNearWhatIsNeeded() {
        val film = Film(clusters = 100, gap = 1) // (48 s: a cluster and a cue every 480 ms)
        val bytes = Bytes(film.bytes, left = BorrowPace.FULL)
        val sound = BorrowFile.open(bytes).reader(0)
        for (to in listOf(0L, 20_000_000L)) {
            sound.seek(to)
            bytes.asked.clear()
            val got = ArrayList<BorrowSample>()
            while (got.isEmpty() || got.last().timeUs < to + 3_500_000) got += sound.read(0)!!
            assertTrue("${bytes.asked.maxOf { it.size }} places at once", bytes.asked.maxOf { it.size } in 10..40)
            assertTrue("nothing far off", bytes.asked.flatten().all { it.at < film.at[(to / 480_000).toInt() + 40] })
        }
        bytes.asked.clear()
        sound.read(15_000)
        assertTrue("with enough there it looks further", bytes.asked.single().size > 40)
    }

    @Test fun lastCueAlreadyBufferedAtEofStillFinishes() {
        // 102 cues > SIDE_BY_SIDE (100); the last 2 cues total ~5 KB, already read inside the prior 64 KB chunk.
        val film = Film(clusters = 102, gap = 1, blocks = 1, picture = 2000, sound = 500)
        val tail = film.bytes.size - film.at[100]
        assertTrue("tail should be < 64 KB, was $tail", tail < 64 * 1024)
        val bytes = Bytes(film.bytes, left = 0, stretch = 64 * 1024)
        val sound = BorrowFile.open(bytes).reader(0)
        same(film.sounds, all(sound, ahead = 0))
        assertEquals(0, bytes.open)
    }

    @Test fun anMkvWithoutCuesStillCannotBeBorrowed() {
        val e = assertThrows(BorrowRefused::class.java) { BorrowFile.open(Bytes(Film(indexed = false).bytes)) }
        assertEquals("no index", e.message)
    }

    /** A length that leads into a picture with a cluster's name in it: what's read from there on isn't sound */
    @Test fun aClusterThatIsNoneIsLeftAgain() {
        val name = byteArrayOf(0x1F, 0x43, 0xB6.toByte(), 0x75, 0x01, 0, 0, 0, 0, 0, 0, 40, 0xA3.toByte(), 0x85.toByte(), 0x82.toByte(), 0, 0, 0, 9)
        val film = Film(says = { c, l -> if (c == 11 || c == 25) l - 2000 else l })
        for (c in listOf(12, 26)) name.copyInto(film.bytes, (film.at[c] - 2000).toInt())
        // (that is in the last sound and the picture before it)
        val want = film.sounds.map { it.timeUs }
        for (ahead in listOf(0L, 20_000L)) assertEquals(want, all(BorrowFile.open(Bytes(film.bytes)).reader(0), ahead).map { it.timeUs })
    }

    @Test fun aBrokenPlaceOnlyCountsOnceItsTurnComes() {
        val film = Film()
        film.bytes.fill(0, film.at[25].toInt() + 200, film.at[25].toInt() + 9000)
        val sound = BorrowFile.open(Bytes(film.bytes)).reader(0)
        val got = ArrayList<BorrowSample>()
        assertThrows(BorrowRefused::class.java) { while (true) got += sound.read(20_000).orEmpty() }
        same(film.sounds.take(got.size), got)
        assertTrue("${got.size} sounds", got.size >= 25 * 12)
    }

    @Test fun seekingDiscardsSpeculativeWalks() {
        val film = Film()
        val sound = BorrowFile.open(Bytes(film.bytes)).reader(0)
        for ((rounds, to) in listOf(0 to 9_000_000L, 6 to 9_000_000L, 12 to 12_000_000L, 3 to 1_000_000L, 40 to 14_000_000L, 2 to 5_300_000L)) {
            repeat(rounds) { sound.read(20_000) }
            sound.seek(to)
            val got = all(sound)
            assertTrue("$to: from ${got.first().timeUs}", got.first().timeUs <= to)
            same(film.sounds.takeLast(got.size), got)
            sound.seek(to - 3_000_000)
        }
    }

    /** `next` in the proof: with low request tokens, one stream for what's needed at once, closed when there's enough */
    @Test fun whatIsNeededAtOnceComesInOneStream() {
        val film = Film()
        val bytes = Bytes(film.bytes, left = 0)
        val sound = BorrowFile.open(bytes).reader(0)
        val opening = bytes.asked.size
        sound.seek(10_000_000)
        val got = ArrayList<BorrowSample>()
        fun ahead() = got.lastOrNull()?.let { (it.timeUs - 10_000_000) / 1000 } ?: 0
        while (ahead() < 4000) got += sound.read(0)!!
        assertEquals(1, bytes.streams.size)
        assertEquals(opening, bytes.asked.size)
        assertEquals(1, bytes.open)
        bytes.left = BorrowPace.FULL
        got += sound.read(BorrowRules.ENOUGH_MS)!!
        assertEquals("there's enough: it's closed", 0, bytes.open)
        // the next ones are found side by side meanwhile, and a stream passes by what's there already
        repeat(5) { got += sound.read(BorrowRules.ENOUGH_MS)!! }
        bytes.left = 0
        while (!sound.ended) got += sound.read(0).orEmpty()
        assertEquals(2, bytes.streams.size)
        assertEquals(0, bytes.open)
        same(film.sounds.takeLast(got.size), got)
        sound.seek(0)
        sound.read(0)
        sound.read(0)
        assertEquals(1, bytes.open)
        sound.rest()
        assertEquals("the player plays another track", 0, bytes.open)
    }

    @Test fun aStreamFileSizeChangeAndCrossHostRedirectAreEnforced() {
        val all = ByteArray(200_000) { it.toByte() }
        var n = 0
        server(all, { _, _ ->
            when (++n) {
                1 -> null
                2 -> pieces(all, "bytes=0-199999").let { Answer(206, it.headers + ("Connection" to "close"), it.body, sends = 70_000) }
                else -> Answer(206, mapOf("Content-Range" to "bytes 70000-199999/250000"), all.copyOfRange(70_000, 200_000))
            }
        }) { url, _ ->
            val link = link(url)
            link.read(0, 10)
            val s = link.stream(0)
            assertThrows(BorrowRefused::class.java) { while (s.at < 200_000) if (s.read().isEmpty()) break }
        }
        val paces = HashMap<String, BorrowPace>()
        fun paceOf(host: String) = paces.getOrPut(host) { BorrowPace { 0L } }
        ServerSocket(0, 50, InetAddress.getByName("127.0.0.1")).use { ss ->
            val port = ss.localPort
            val stop = java.util.concurrent.atomic.AtomicBoolean(false)
            val t = thread(isDaemon = true) {
                while (!stop.get()) {
                    try {
                        ss.accept().use { sock ->
                            val r = sock.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                            val first = r.readLine() ?: return@use
                            val path = first.split(" ")[1]
                            while (r.readLine()?.isNotEmpty() == true) Unit
                            val resp = when (path) {
                                "/a" -> "HTTP/1.1 302 Found\r\nLocation: http://localhost:$port/b\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                                "/b" -> "HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                                else -> "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            }
                            sock.getOutputStream().apply { write(resp.toByteArray()); flush() }
                        }
                    } catch (_: Exception) {}
                }
            }
            try {
                val link = BorrowLink(
                    OkHttpClient.Builder().readTimeout(5, java.util.concurrent.TimeUnit.SECONDS),
                    "http://127.0.0.1:$port/a", "test", VeraMediaGuard(org.json.JSONObject()), {}, ::paceOf,
                )
                assertThrows(BorrowRefused::class.java) { link.stream(0).read() }
                assertEquals(BorrowPace.FULL - BorrowPace.ONE, paceOf("127.0.0.1").left())
                assertEquals(BorrowPace.FULL - BorrowPace.ONE, paceOf("localhost").left())
            } finally {
                stop.set(true)
                runCatching { ss.close() }
                t.join(500)
            }
        }
    }

    @Test fun aLinkWithNoRequestsLeftIsNotAsked() {
        val bytes = Bytes(file("two.mkv"))
        val sound = BorrowFile.open(bytes).reader(0)
        sound.read(20_000)
        bytes.left = 0
        val before = bytes.asked.size
        assertNull(sound.read(20_000))
        assertEquals(before, bytes.asked.size)
        var got = 0
        repeat(5) { got += sound.read(1000)!!.size }
        assertTrue("but it is when there's little left to hear", got > 0)
    }

    @Test fun otherFilesAreRefused() {
        assertThrows(BorrowRefused::class.java) { BorrowFile.open(Bytes(ByteArray(5000) { it.toByte() })) }
        assertThrows(BorrowRefused::class.java) { BorrowFile.open(Bytes(file("two.mkv").copyOf(3000))) }
        assertThrows(BorrowRefused::class.java) { BorrowFile.open(Bytes(file("two.mp4").copyOf(3000))) }
    }

    @Test fun severalSoundsInOneBlock() {
        fun vint(v: Int) = byteArrayOf((0x40 or (v shr 8)).toByte(), v.toByte())
        fun block(lacing: Int, vararg body: Int) = byteArrayOf(0xA3.toByte()) + vint(4 + body.size) + byteArrayOf(0x82.toByte(), 0, 10, (lacing shl 1).toByte()) + ByteArray(body.size) { body[it].toByte() }
        val cluster = byteArrayOf(0x1F, 0x43, 0xB6.toByte(), 0x75, 0x01, -1, -1, -1, -1, -1, -1, -1, 0xE7.toByte(), 0x81.toByte(), 5)
        val file = cluster + byteArrayOf(0xA3.toByte()) + vint(5) + byteArrayOf(0x81.toByte(), 0, 0, 0, 9) + // (the picture)
            block(0, 1, 2) + block(1, 2, 1, 2, 3, 4, 5, 6) + block(2, 1, 7, 7, 8, 8) + block(3, 2, 0x82, 0xC0, 1, 2, 3, 4, 5, 6, 7)
        for (step in listOf(24, 48, 4096)) {
            val walk = BorrowMkv.Walk(0, 0, file.size.toLong(), BorrowMkv.Track(2, 32_000_000, byteArrayOf(99)), 1_000_000)
            var steps = 0
            while (!walk.done) { val p = walk.want(step); walk.feed(file.copyOfRange(p.at.toInt(), p.end.toInt()), step); assertTrue(++steps < 50) }
            assertEquals(
                listOf("15000 1 2", "15000 3", "47000 4 5", "79000 6", "15000 7 7", "47000 8 8", "15000 1 2", "47000 3 4 5", "79000 6 7"),
                walk.out.map { s -> assertEquals(99, s.data[0].toInt()); "${s.timeUs} " + s.data.drop(1).joinToString(" ") },
            )
        }
    }

    // ---- The link

    /** [sends]: how much of [body] goes out before it breaks off */
    private class Answer(val code: Int, val headers: Map<String, String> = emptyMap(), val body: ByteArray = ByteArray(0), val sends: Int = body.size)

    /** What a file host answers a request for pieces of [all] */
    private fun pieces(all: ByteArray, range: String): Answer {
        val ranges = range.removePrefix("bytes=").split(",").map { r -> r.split("-").let { it[0].toInt()..minOf(it[1].toInt(), all.size - 1) } }
        if (ranges.size == 1) return Answer(206, mapOf("Content-Range" to "bytes ${ranges[0].first}-${ranges[0].last}/${all.size}"), all.copyOfRange(ranges[0].first, ranges[0].last + 1))
        val body = ByteArrayOutputStream()
        for (r in ranges) {
            body.write("\r\n--THIS_IS_IT\r\nContent-Type: video/x-matroska\r\nContent-Range: bytes ${r.first}-${r.last}/${all.size}\r\n\r\n".toByteArray())
            body.write(all, r.first, r.last + 1 - r.first)
        }
        body.write("\r\n--THIS_IS_IT--\r\n".toByteArray())
        return Answer(206, mapOf("Content-Type" to "multipart/byteranges; boundary=THIS_IS_IT"), body.toByteArray())
    }

    /** [answer]: by path and range; null as a good host does */
    private fun server(all: ByteArray, answer: (String, String) -> Answer? = { _, _ -> null }, use: (String, List<String>) -> Unit) {
        val asked = CopyOnWriteArrayList<String>()
        val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        thread(isDaemon = true) {
            while (true) {
                val socket = try { server.accept() } catch (e: java.io.IOException) { break }
                thread(isDaemon = true) {
                    try {
                        socket.use {
                            val lines = socket.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                            while (true) {
                                val path = (lines.readLine() ?: break).split(" ")[1]
                                val range = generateSequence { lines.readLine()?.ifEmpty { null } }.toList().first { it.startsWith("Range:") }.substringAfter(": ")
                                asked += path
                                val a = answer(path, range) ?: pieces(all, range)
                                val head = "HTTP/1.1 ${a.code} x\r\nContent-Length: ${a.body.size}\r\n" + a.headers.entries.joinToString("") { "${it.key}: ${it.value}\r\n" } + "\r\n"
                                socket.getOutputStream().run { write(head.toByteArray() + a.body.copyOf(a.sends)); flush() }
                                if (a.sends < a.body.size) break
                            }
                        }
                    } catch (e: java.io.IOException) { /* (the reader left) */ }
                }
            }
        }
        server.use { use("http://127.0.0.1:${server.localPort}/v", asked) }
    }

    private fun link(url: String, pace: BorrowPace = BorrowPace { System.nanoTime() / 1_000_000 }, onBlocked: () -> Unit = {}) =
        BorrowLink(OkHttpClient.Builder(), url, "test", VeraMediaGuard(JSONObject()), onBlocked, { pace })

    @Test fun blockedSoundIsNeverRetriedOrOfferedForSwitching() {
        for (redirect in listOf(true, false)) {
            server(ByteArray(1000), { _, range ->
                when {
                    range == "bytes=0-9" -> null
                    redirect -> Answer(302, mapOf("Location" to "/XXX/clip.mkv"))
                    else -> Answer(206, mapOf("Content-Disposition" to "attachment; filename=XXX.mkv"))
                }
            }) { url, asked ->
                var blocked = 0
                val link = link(url, onBlocked = { blocked++ })
                assertEquals(10, link.read(0, 10).size)
                assertThrows(BorrowRefused::class.java) { link.read(10, 10) }
                assertEquals(1, blocked)
                assertEquals(listOf("/v", "/v"), asked.toList())
            }
        }
    }

    @Test fun overALinkTooInFewRequests() {
        val all = file("two.mkv")
        server(all) { url, asked ->
            // (its minutes go by in a moment)
            val open = BorrowFile.open(link(url, BorrowPace { System.nanoTime() / 1000 }))
            val want = truth(all, mkv, 1)
            same(want, all(open.reader(1)))
            assertTrue("${asked.size} requests for ${want.size} sounds", asked.size < want.size / 2)
        }
    }

    private fun BorrowStream.until(end: Long): ByteArray {
        val out = ByteArrayOutputStream()
        while (at < end) out.write(read().also { if (it.isEmpty()) return out.toByteArray() })
        return out.toByteArray()
    }

    @Test fun aStreamIsOneRequestAsLongAsItIsRead() {
        val all = ByteArray(9_000_000) { (it / 7).toByte() }
        server(all) { url, asked ->
            val pace = BorrowPace { 0 }
            val link = link(url, pace)
            link.read(0, 10)
            val before = pace.left()
            val stream = link.stream(1000)
            val got = stream.until(8_000_000)
            assertArrayEquals(all.copyOfRange(1000, stream.at.toInt()), got)
            assertTrue(stream.at in 8_000_000..8_200_000)
            assertEquals(before - BorrowPace.ONE, pace.left())
            stream.close()
            assertEquals(2, asked.size)
            // to the end, and then nothing
            val last = link.stream(8_999_990)
            assertArrayEquals(all.copyOfRange(8_999_990, 9_000_000), last.read())
            assertEquals(0, last.read().size)
            assertEquals(0, link.stream(9_000_000).read().size)
            assertEquals(3, asked.size)
        }
    }

    /** Sends the head of an answer and some of it, and then nothing more until the reader leaves */
    private fun stuck(use: (String, () -> Boolean) -> Unit) {
        val left = java.util.concurrent.CountDownLatch(1)
        ServerSocket(0, 50, InetAddress.getByName("127.0.0.1")).use { server ->
            thread(isDaemon = true) {
                try {
                    server.accept().use { socket ->
                        val input = socket.getInputStream()
                        val lines = input.bufferedReader(Charsets.ISO_8859_1)
                        while (lines.readLine().isNotEmpty()) Unit
                        socket.getOutputStream().run {
                            write("HTTP/1.1 206 x\r\nContent-Range: bytes 0-99999999/100000000\r\nContent-Length: 100000000\r\n\r\n".toByteArray())
                            write(ByteArray(70_000))
                            flush()
                        }
                        try { while (input.read() >= 0) Unit } catch (e: java.io.IOException) { /* (it left) */ }
                        left.countDown()
                    }
                } catch (e: java.io.IOException) { /* (the test is over) */ }
            }
            use("http://127.0.0.1:${server.localPort}/v") { left.await(2, java.util.concurrent.TimeUnit.SECONDS) }
        }
    }

    @Test fun aStreamStopsAtOnce() {
        for (how in listOf("jump", "close", "enough")) stuck { url, left ->
            val link = link(url)
            val stream = link.stream(0)
            assertTrue(stream.read().size >= 60_000)
            if (how == "enough") stream.close() else {
                val out = java.util.concurrent.CompletableFuture.supplyAsync { runCatching { stream.until(1_000_000) }.exceptionOrNull() }
                Thread.sleep(100)
                assertFalse(out.isDone)
                val began = System.nanoTime()
                if (how == "jump") link.hurry() else link.close()
                assertTrue(how, out.get(2, java.util.concurrent.TimeUnit.SECONDS) is BorrowStopped)
                assertTrue(System.nanoTime() - began < 500_000_000)
            }
            assertTrue("$how: the host is left", left())
        }
    }

    @Test fun changingTracksOrSeekingCancelsAnInFlightRead() {
        for (action in listOf("deselect", "seek from buffer", "seek across file", "close")) stuck { url, left ->
            val link = link(url)
            val loading = java.util.concurrent.CountDownLatch(1)
            val reader = object : BorrowReader {
                private var stream: BorrowStream? = null
                override val ended = false
                override fun seek(timeUs: Long) { rest() }
                override fun read(aheadMs: Long): List<BorrowSample> {
                    val open = stream
                    if (open == null) {
                        stream = link.stream(0).also { it.read() }
                        return List(150) { BorrowSample(it * 20_000L, byteArrayOf(1)) }
                    }
                    loading.countDown()
                    open.read()
                    return emptyList()
                }
                override fun rest() { stream?.close(); stream = null }
            }
            val track = BorrowTrack(reader, format, null, link) { throw it }
            track.prime(0)
            track.start()
            try {
                assertTrue(loading.await(2, java.util.concurrent.TimeUnit.SECONDS))
                when (action) {
                    "deselect" -> track.rest()
                    "seek from buffer" -> track.seek(1_000_000)
                    "seek across file" -> track.seek(30_000_000)
                    "close" -> track.close()
                }
                assertTrue(action, left())
            } finally {
                track.close()
            }
        }
    }

    @Test fun aStreamThatBreaksOffGoesOnFromThere() {
        val all = ByteArray(600_000) { (it / 5).toByte() }
        // (a host that sends 200,000 bytes at most, whatever it's asked for)
        server(all, { _, range -> range.removePrefix("bytes=").split("-").let { (a, b) -> pieces(all, "bytes=$a-${minOf(b.toInt(), a.toInt() + 199_999)}") } }) { url, asked ->
            val link = link(url)
            link.read(0, 10)
            assertArrayEquals(all, link.stream(0).until(600_000))
            assertEquals(4, asked.size)
        }
        var cut = 0
        server(all, { _, range ->
            if (range == "bytes=0-9") null else pieces(all, range).let { a -> if (++cut > 2) a else Answer(206, a.headers + ("Connection" to "close"), a.body, sends = if (cut == 1) 7000 else 100_000) }
        }) { url, asked ->
            val link = link(url)
            link.read(0, 10)
            assertArrayEquals(all, link.stream(0).until(600_000))
            assertEquals(4, asked.size)
        }
    }

    /** The 18+ guard sees every open of a stream, and each place it's led to */
    @Test fun aStreamLedToABlockedPlaceIsRefused() {
        val all = ByteArray(300_000)
        for (how in listOf("path", "file")) {
            var opens = 0
            server(all, { path, range ->
                when {
                    range == "bytes=0-9" || path != "/v" -> null
                    // (the first open is fine and breaks off; the one that goes on from there is led away)
                    ++opens == 1 -> pieces(all, range).let { Answer(206, it.headers + ("Connection" to "close"), it.body, sends = 100_000) }
                    how == "path" -> Answer(302, mapOf("Location" to "/XXX/clip.mkv"))
                    else -> pieces(all, range).let { Answer(206, it.headers + ("Content-Disposition" to "attachment; filename=XXX.mkv"), it.body) }
                }
            }) { url, asked ->
                var blocked = 0
                val link = link(url, onBlocked = { blocked++ })
                link.read(0, 10)
                val stream = link.stream(0)
                assertThrows(BorrowRefused::class.java) { stream.until(300_000) }
                assertTrue(stream.at in 1..120_000)
                assertEquals(how, 1, blocked)
                assertEquals("never asked there, nor again", listOf("/v", "/v", "/v"), asked.toList())
            }
        }
    }

    @Test fun aStreamFromAnotherPlaceIsRefused() {
        val all = ByteArray(5000)
        for (answer in listOf(Answer(200, body = all), Answer(206, body = all), pieces(all, "bytes=0-4999"), Answer(429))) {
            server(all, { _, range -> if (range == "bytes=0-9") null else answer }) { url, asked ->
                val link = link(url)
                link.read(0, 10)
                assertThrows(BorrowRefused::class.java) { link.stream(100).read() }
                assertEquals(2, asked.size)
            }
        }
    }

    /** A large file whose host was asked a lot already: four megabytes a request, one a second, was all there was */
    @Test fun aLargeFileIsNotHeldBackByTheRequests() {
        val film = Film(clusters = 60, blocks = 25, picture = 20_000)
        server(film.bytes) { url, asked ->
            val pace = BorrowPace { System.nanoTime() / 1_000_000 }
            val file = BorrowFile.open(link(url, pace))
            while (pace.left() >= 2 * BorrowPace.ONE) pace.ask()
            val before = asked.size
            same(film.sounds, all(file.reader(0), ahead = 0))
            assertTrue("${film.bytes.size} bytes in ${asked.size - before}", film.bytes.size > 25_000_000 && asked.size == before + 1)
        }
    }

    @Test fun aHostThatSendsOnePieceIsRefused() {
        val all = file("two.mkv")
        server(all, { _, range -> if ("," in range) pieces(all, range.substringBefore(",")) else null }) { url, _ ->
            assertThrows(BorrowRefused::class.java) { link(url).read(listOf(BorrowPiece(0, 10), BorrowPiece(500, 10))) }
        }
    }

    @Test fun aHostThatHasEnoughIsNotAskedAgain() {
        for (code in listOf(200, 403, 429, 503)) server(ByteArray(1000), { _, _ -> Answer(code) }) { url, asked ->
            assertThrows(BorrowRefused::class.java) { link(url).read(0, 10) }
            assertEquals("$code", 1, asked.size)
        }
    }

    @Test fun aLinkThatRanOutLeadsToANewPlace() {
        var led = 0
        server(ByteArray(1000) { it.toByte() }, { path, range ->
            if (path == "/v") Answer(302, mapOf("Location" to "/to${++led}")) else if (path == "/to1" && range == "bytes=20-29") Answer(403) else null
        }) { url, asked ->
            val link = link(url)
            assertEquals(0, link.read(0, 10)[0].toInt())
            assertEquals(20, link.read(20, 10)[0].toInt())
            assertEquals(1000L, link.size)
            assertEquals(listOf("/v", "/to1", "/to1", "/v", "/to2"), asked.toList())
        }
    }

    @Test fun whoeverWaitsCanBeStopped() {
        val pace = BorrowPace { 0 }
        while (pace.ask() == 0L) Unit
        val link = link("http://127.0.0.1:9/v", pace)
        val out = java.util.concurrent.CompletableFuture.supplyAsync { runCatching { link.read(0, 10) }.exceptionOrNull() }
        Thread.sleep(100)
        link.close()
        assertTrue(out.get(2, java.util.concurrent.TimeUnit.SECONDS) is BorrowStopped)
    }

    // ---- The track the player reads

    private class Slow(private val each: Int = 10, private val fails: Boolean = false) : BorrowReader {
        @Volatile var from = 0L
        val seeks = CopyOnWriteArrayList<Long>()
        override var ended = false
        override fun seek(timeUs: Long) { from = timeUs / 20_000 * 20_000; seeks += timeUs; ended = false }
        override fun read(aheadMs: Long): List<BorrowSample>? {
            if (fails) throw BorrowRefused("no")
            if (aheadMs > 3000 || ended) return null
            val out = List(each) { BorrowSample(from + it * 20_000, byteArrayOf(1)) }.filter { it.timeUs < 60_000_000 }
            from += each * 20_000
            ended = from >= 60_000_000
            return out
        }
    }

    private fun wait(what: String, until: () -> Boolean) {
        val end = System.nanoTime() + 6_000_000_000
        while (!until()) { assertTrue(what, System.nanoTime() < end); Thread.sleep(5) }
    }

    private val format = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AAC).setLanguage("es").build()

    private fun read(stream: BorrowTrack.Stream): Long? {
        val buffer = androidx.media3.decoder.DecoderInputBuffer(androidx.media3.decoder.DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        val holder = androidx.media3.exoplayer.FormatHolder()
        while (true) when (stream.readData(holder, buffer, 0)) {
            C.RESULT_FORMAT_READ -> assertEquals(BorrowTrack.ID, holder.format!!.id)
            C.RESULT_NOTHING_READ -> return null
            else -> return if (buffer.isEndOfStream) -1 else buffer.timeUs
        }
    }

    @Test fun itLoadsAheadAndGoesWhereThePlayerGoes() {
        val reader = Slow()
        val track = BorrowTrack(reader, format, null, null) { throw it }
        track.start()
        track.prime(10_000_000)
        wait("sound ahead") { track.aheadUs(10_000_000) >= 3_000_000 }
        // the player takes it a moment later: nothing is loaded again
        track.go(11_000_000)
        val stream = track.Stream()
        assertTrue(stream.isReady)
        assertFalse(track.playedAt(11_100_000))
        assertEquals(11_000_000L, read(stream))
        assertFalse(track.playedAt(11_000_000))
        assertTrue(track.playedAt(11_020_000))
        assertEquals(11_020_000L, read(stream))
        track.go(10_500_000)
        assertFalse(track.playedAt(10_520_000))
        assertEquals("a short jump back is there already", 10_500_000L, read(stream))
        assertEquals(1, reader.seeks.size)
        track.go(40_000_000)
        wait("sound there") { stream.isReady }
        assertEquals(40_000_000L, read(stream))
        track.go(59_900_000)
        wait("the end") { track.aheadUs(59_900_000) > 3_600_000_000 }
        var last = 0L
        while (true) last = read(stream)?.takeIf { it >= 0 } ?: break
        assertEquals(59_980_000L, last)
        assertFalse(track.starving)
        track.close()
    }

    /** `again_never_stops_the_film`: the video's own sound played for a while, and what was loaded lies behind the video now */
    @Test fun pickedAgainItWaitsForItsSound() {
        val open = java.util.concurrent.atomic.AtomicBoolean(true)
        val reader = object : BorrowReader {
            var from = 0L
            override val ended = false
            val seeks = CopyOnWriteArrayList<Long>()
            override fun seek(timeUs: Long) { from = timeUs; seeks += timeUs }
            override fun read(aheadMs: Long): List<BorrowSample>? {
                if (aheadMs >= 15_000 || !open.get()) return null
                return List(50) { BorrowSample(from + it * 20_000, byteArrayOf(1)) }.also { from += 1_000_000 }
            }
        }
        val track = BorrowTrack(reader, format, null, null) { throw it }
        fun now(atUs: Long) = BorrowRules.turnsNow(false, track.aheadUs(atUs) / 1000)
        track.start()
        track.prime(0)
        wait("15 seconds") { track.aheadUs(0) >= 15_000_000 }
        track.rest()
        // soon again: it's still there
        track.prime(5_000_000)
        assertTrue(now(5_000_000))
        track.rest()
        open.set(false)
        track.prime(40_000_000)
        assertFalse("nothing for here yet", now(40_000_000))
        assertTrue("one that plays already has nothing to wait for", BorrowRules.turnsNow(true, 0))
        open.set(true)
        track.follow(40_200_000)
        wait("its sound") { now(40_200_000) }
        assertEquals("asked for once, from where the video is", 40_000_000L, reader.seeks.last())
        track.go(40_400_000)
        assertEquals(40_400_000L, read(track.Stream()))
        track.close()
    }

    /** `hurries_until_ready` in the proof: nobody reads the sound yet, and the video goes on */
    @Test fun whatIsAheadIsMeasuredFromTheVideo() {
        val asked = CopyOnWriteArrayList<Long>()
        val rests = java.util.concurrent.atomic.AtomicInteger()
        val reader = object : BorrowReader {
            var from = 0L
            override val ended = false
            val seeks = CopyOnWriteArrayList<Long>()
            override fun seek(timeUs: Long) { from = timeUs; seeks += timeUs }
            override fun read(aheadMs: Long): List<BorrowSample>? {
                asked += aheadMs
                if (aheadMs >= 15_000) return null
                return List(50) { BorrowSample(from + it * 20_000, byteArrayOf(1)) }.also { from += 1_000_000 }
            }
            override fun rest() { rests.incrementAndGet() }
        }
        val track = BorrowTrack(reader, format, null, null) { throw it }
        track.start()
        track.prime(0)
        wait("15 seconds") { track.aheadUs(0) >= 15_000_000 }
        // the line was slow: the video is nearly there by now
        track.follow(14_000_000)
        wait("it goes on from the video") { track.aheadUs(14_000_000) >= 15_000_000 }
        assertEquals("nothing it asked for was stopped", listOf(0L), reader.seeks.toList())
        track.go(14_000_000)
        assertEquals(14_000_000L, read(track.Stream()))
        // another track plays for a while: nothing stays open
        val before = rests.get()
        track.rest()
        wait("it rests") { rests.get() > before }
        track.close()
    }

    /** `ready_starts_at_once` in the proof */
    @Test fun withEnoughThereItStartsAtOnceAlsoAMomentLater() {
        assertEquals(3_500_000L, BorrowedAudio.READY_US)
        val all = List((BorrowedAudio.READY_US / 20_000).toInt() + 1) { BorrowSample(it * 20_000L, byteArrayOf(1)) }
        for (later in listOf(0L, 700_000L, BorrowedAudio.READY_US - BorrowTrack.START_US)) {
            var given = false
            val track = BorrowTrack(object : BorrowReader {
                override val ended = false
                override fun seek(timeUs: Long) {}
                override fun read(aheadMs: Long): List<BorrowSample>? = if (given) null else all.also { given = true }
            }, format, null, null) { throw it }
            track.start()
            track.prime(0)
            wait("enough of it") { track.aheadUs(0) >= BorrowedAudio.READY_US }
            track.go(later)
            assertTrue("$later us on", track.Stream().isReady)
            assertFalse(track.starving)
            track.close()
        }
    }

    @Test fun aSoundThatRanOutWaitsForABitMore() {
        val samples = java.util.concurrent.LinkedBlockingQueue<List<BorrowSample>>()
        var broken = 0
        val track = BorrowTrack(object : BorrowReader {
            override val ended = false
            override fun seek(timeUs: Long) {}
            override fun read(aheadMs: Long): List<BorrowSample>? {
                if (broken++ == 0) throw java.io.IOException("the connection")
                return samples.poll(10, java.util.concurrent.TimeUnit.MILLISECONDS)
            }
        }, format, null, null) { throw it }
        fun second(at: Int) = List(50) { BorrowSample(at * 1_000_000L + it * 20_000, byteArrayOf(1)) }
        track.start()
        track.go(0)
        val stream = track.Stream()
        samples += second(0) + second(1)
        Thread.sleep(100)
        assertFalse("not with two seconds less a bit", stream.isReady)
        assertTrue(track.starving)
        samples += second(2)
        val end = System.nanoTime() + 6_000_000_000 // (it tries again two seconds after an error)
        while (!stream.isReady) { assertTrue(System.nanoTime() < end); Thread.sleep(5) }
        repeat(150) { assertEquals(it * 20_000L, read(stream)) }
        assertNull(read(stream))
        samples += second(3)
        Thread.sleep(100)
        assertNull("it doesn't start for a second of it", read(stream))
        samples += second(4) + second(5)
        wait("sound again") { stream.isReady }
        assertEquals(3_000_000L, read(stream))
        track.close()
    }

    /** `window_has_an_end`: it's asked for on the main thread, so a file with its times out of order may not throw there */
    @Test fun aPieceOfItCanBeTakenWithTimesOutOfOrder() {
        // (the second sample says it's a minute further on)
        val all = List(200) { BorrowSample(if (it == 1) 60_000_000L else it * 20_000L, byteArrayOf(1)) }
        var given = false
        val track = BorrowTrack(object : BorrowReader {
            override val ended = false
            override fun seek(timeUs: Long) {}
            override fun read(aheadMs: Long): List<BorrowSample>? = if (given) null else all.also { given = true }
        }, format, null, null) { throw it }
        track.start()
        track.prime(0)
        wait("its sound") { track.window(0, 3_000_000) != null }
        val got = track.window(1_000_000, 2_000_000)!!.samples
        assertEquals(listOf(1_000_000L, 2_000_000L), listOf(got.first().timeUs, got.last().timeUs))
        assertNull("not all of it is there", track.window(1_000_000, 9_000_000))
        track.close()
    }

    @Test fun aSoundThatNeedsTooMuchMemoryIsLostLikeAnyOther() {
        val lost = CopyOnWriteArrayList<Throwable>()
        val track = BorrowTrack(object : BorrowReader {
            override val ended = false
            override fun seek(timeUs: Long) {}
            override fun read(aheadMs: Long): List<BorrowSample>? = throw OutOfMemoryError("too much")
        }, format, null, null) { lost += it }
        track.start()
        track.go(0)
        wait("told") { lost.isNotEmpty() }
        assertTrue(track.over)
    }

    /** `opens_only_what_plays` */
    @Test fun aSoundIsOnlyOpenedWhenThisPhoneCanPlayIt() {
        fun opens(compiled: Boolean = true, needsSetup: Boolean = false, setup: Boolean = false, output: Boolean = true) = BorrowRules.opens(compiled, needsSetup, setup, output)
        assertTrue(opens())
        assertTrue(opens(needsSetup = true, setup = true))
        assertFalse("no decoder", opens(compiled = false))
        assertFalse("AAC without its setup", opens(needsSetup = true))
        assertFalse("more channels than the phone's output takes", opens(output = false))
    }

    @Test fun itsLossIsToldOnceAndThrowsNothingAtThePlayer() {
        val lost = CopyOnWriteArrayList<Throwable>()
        val track = BorrowTrack(Slow(fails = true), format, null, null) { lost += it }
        track.start()
        track.go(0)
        wait("told") { lost.isNotEmpty() }
        val stream = track.Stream()
        stream.maybeThrowError()
        assertNull(read(stream))
        track.go(5_000_000)
        Thread.sleep(50)
        assertEquals(1, lost.size)
    }

    @Test fun whoListensHearsItFromWhereItPlays() {
        val heard = CopyOnWriteArrayList<Long>()
        var wants = false
        val listener = object : VeraSoundListener {
            override fun wants(id: String) = wants && id == BorrowTrack.ID
            override fun sound(id: String, format: Format, timeUs: Long, data: ByteArray) { heard += timeUs }
            override fun jumped() {}
        }
        val track = BorrowTrack(Slow(), format, listener, null) { throw it }
        track.start()
        track.prime(0)
        wait("sound") { track.aheadUs(0) >= 3_000_000 }
        assertTrue(heard.isEmpty())
        wants = true
        wait("heard, also what was loaded before") { heard.size > 100 }
        val told = heard.toList() // (it goes on loading)
        assertEquals(0L, told.first())
        assertEquals(told.sorted().distinct(), told)
        track.close()
    }

    // ---- Matching subtitles from the borrowed copy

    @Test fun borrowedSubtitleSelectionPrefersFullCaptionInBorrowedLanguage() {
        fun s(lang: String?, label: String? = null, supported: Boolean = true, forced: Boolean = false, caption: Boolean = false, commentary: Boolean = false) =
            BorrowTextChoice(lang, label, supported, forced, caption, commentary)
        val english = BorrowLanguage("English", "eng")
        val latin = BorrowLanguage("Spanish (Latino)", "spa", "latin")

        // Skips bitmap (supported=false), forced/signs, commentary, wrong language; picks caption ahead of regular.
        assertEquals(
            4,
            BorrowRules.subtitleTrack(
                listOf(
                    s("eng", "English", supported = false),
                    s("eng", "Signs & Songs"),
                    s("eng", "Forced", forced = true),
                    s("eng", "English", commentary = true),
                    s("eng", "English [CC]", caption = true),
                    s("eng", "English"),
                ),
                english,
            ),
        )
        // Prefers matching region when caption status ties.
        assertEquals(
            1,
            BorrowRules.subtitleTrack(
                listOf(s("es-ES", "Español"), s("es-419", "Español (Latinoamérica)")),
                latin,
            ),
        )
        // Falls back to regular full track when no caption track exists, and -1 when none matches.
        assertEquals(1, BorrowRules.subtitleTrack(listOf(s("fra", "French"), s("eng", "English")), english))
        assertEquals("und-tagged track named English [CC] still matches", 0, BorrowRules.subtitleTrack(listOf(s("und", "English [CC]")), english))
        assertEquals(-1, BorrowRules.subtitleTrack(listOf(s("fra", "French"), s("eng", "Signs & Songs")), english))
    }

    @Test fun mkvWalkExtractsSubtitleBlockGroupsAndZlibPayloads() {
        fun vint(v: Int) = byteArrayOf((0x40 or (v shr 8)).toByte(), v.toByte())
        fun blockElem(elemId: Int, trackNum: Int, relTime: Int, payload: ByteArray): ByteArray =
            byteArrayOf(elemId.toByte()) + vint(4 + payload.size) +
                byteArrayOf((0x80 or trackNum).toByte(), (relTime shr 8).toByte(), relTime.toByte(), 0) + payload
        fun durationElem(ms: Int): ByteArray =
            byteArrayOf(0x9B.toByte(), 0x82.toByte(), (ms shr 8).toByte(), ms.toByte())
        fun group(vararg parts: ByteArray): ByteArray {
            val inner = parts.fold(ByteArray(0)) { acc, p -> acc + p }
            return byteArrayOf(0xA0.toByte()) + vint(inner.size) + inner
        }
        val cluster = byteArrayOf(0x1F, 0x43, 0xB6.toByte(), 0x75, 0x01, -1, -1, -1, -1, -1, -1, -1, 0xE7.toByte(), 0x82.toByte(), 0x03, 0xE8.toByte()) // time=1000ms
        val audioBlk = blockElem(0xA3, trackNum = 2, relTime = 0, payload = byteArrayOf(7, 8))
        val sub1 = group(blockElem(0xA1, trackNum = 3, relTime = 500, payload = "Hello dub".toByteArray()), durationElem(2000))
        val sub2 = group(durationElem(1500), blockElem(0xA1, trackNum = 3, relTime = 3000, payload = "Second line".toByteArray()))
        val file = cluster + audioBlk + sub1 + sub2

        for (step in listOf(16, 48, 4096)) {
            val walk = BorrowMkv.Walk(
                0, 0, file.size.toLong(),
                track = BorrowMkv.Track(2, 0, null),
                scale = 1_000_000,
                sub = BorrowMkv.Track(3, 0, null),
            )
            var steps = 0
            while (!walk.done) {
                val p = walk.want(step)
                walk.feed(file.copyOfRange(p.at.toInt(), p.end.toInt()), step)
                assertTrue(++steps < 100)
            }
            assertEquals(1, walk.out.size)
            assertEquals(2, walk.subOut.size)
            assertEquals(1_500_000L, walk.subOut[0].timeUs)
            assertEquals(2_000_000L, walk.subOut[0].durationUs)
            assertEquals("Hello dub", String(walk.subOut[0].data))
            assertEquals(4_000_000L, walk.subOut[1].timeUs)
            assertEquals(1_500_000L, walk.subOut[1].durationUs)
            assertEquals("Second line", String(walk.subOut[1].data))
        }

        // Zlib-compressed MKV subtitle payload
        val rawText = "Compressed subtitle line".toByteArray()
        val deflater = java.util.zip.Deflater().apply { setInput(rawText); finish() }
        val buf = ByteArray(256)
        val compLen = deflater.deflate(buf)
        deflater.end()
        val compFile = cluster + group(blockElem(0xA1, trackNum = 3, relTime = 100, payload = buf.copyOf(compLen)), durationElem(1000))
        val zWalk = BorrowMkv.Walk(0, 0, compFile.size.toLong(), BorrowMkv.Track(2, 0, null), 1_000_000, sub = BorrowMkv.Track(3, 0, null, zlib = true))
        zWalk.feed(compFile, 4096)
        assertEquals(1, zWalk.subOut.size)
        assertEquals("Compressed subtitle line", String(zWalk.subOut[0].data))
    }

    @Test fun mkvSubtitlesSurviveSplitStrayAndBrokenSubtitleBlock() {
        fun big(v: Long) = ByteBuffer.allocate(8).putLong(v).array()
        fun part(id: Long, body: ByteArray, says: Long = body.size.toLong()) =
            big(id).dropWhile { it == 0.toByte() }.toByteArray() + big((1L shl 56) or says) + body
        fun number(id: Long, v: Long) = part(id, big(v))
        fun text(id: Long, v: String) = part(id, v.toByteArray())
        fun audioBlock(afterMs: Int, payload: ByteArray) =
            part(0xA3, byteArrayOf((0x80 or 2).toByte(), (afterMs shr 8).toByte(), afterMs.toByte(), 0x80.toByte()) + payload)
        fun subGroup(afterMs: Int, durMs: Int, line: String) =
            part(
                0xA0,
                part(0xA1, byteArrayOf((0x80 or 3).toByte(), (afterMs shr 8).toByte(), afterMs.toByte(), 0) + line.toByteArray()) +
                    number(0x9B, durMs.toLong()),
            )
        fun mkv(says: (Int, Long) -> Long): ByteArray {
            val info = part(0x1549A966, number(0x2AD7B1, 1_000_000) + part(0x4489, big(java.lang.Double.doubleToLongBits(10_000.0))))
            val tracks = part(
                0x1654AE6B,
                part(0xAE, number(0xD7, 1) + number(0x73C5, 1) + number(0x83, 1) + text(0x86, "V_VP9") + part(0xE0, number(0xB0, 640) + number(0xBA, 360))) +
                    part(0xAE, number(0xD7, 2) + number(0x73C5, 2) + number(0x83, 2) + text(0x86, "A_AC3") + text(0x22B59C, "eng") +
                        part(0xE1, part(0xB5, big(java.lang.Double.doubleToLongBits(48_000.0))) + number(0x9F, 2))) +
                    part(0xAE, number(0xD7, 3) + number(0x73C5, 3) + number(0x83, 17) + text(0x86, "S_TEXT/UTF8") + text(0x22B59C, "eng")),
            )
            // 6 clusters, only clusters 0 and 4 in Cues so clusters 1, 2, 3, 5 are reached via Walk.hop() / split().
            val clusters = List(6) { c ->
                val body = ByteArrayOutputStream()
                body.write(number(0xE7, c * 1500L))
                for (i in 0 until 6) {
                    body.write(part(0xA3, byteArrayOf((0x80 or 1).toByte(), (i * 200 shr 8).toByte(), (i * 200).toByte(), 0x80.toByte()) + ByteArray(600)))
                    body.write(audioBlock(i * 200, byteArrayOf(c.toByte(), i.toByte())))
                }
                body.write(subGroup(100, 1200, "Cluster $c line"))
                body.toByteArray().let { part(0x1F43B675, it, says(c, it.size.toLong())) }
            }
            fun cues(first: Long) = part(
                0x1C53BB6B,
                listOf(0, 4).map { c ->
                    val at = first + clusters.take(c).sumOf { it.size.toLong() }
                    part(0xBB, number(0xB3, c * 1500L) + part(0xB7, number(0xF7, 1) + number(0xF1, at)))
                }.reduce(ByteArray::plus),
            )
            val first = (info.size + tracks.size + cues(0).size).toLong()
            val body = info + tracks + cues(first) + clusters.reduce(ByteArray::plus)
            return part(0x1A45DFA3, text(0x4282, "matroska")) + part(0x18538067, body)
        }

        // Exact cluster lengths: triggers split() across clusters 1, 2, 3 and 5.
        val splitBytes = Bytes(mkv { _, len -> len })
        val splitOpen = BorrowFile.open(splitBytes)
        val splitSubs = ArrayList<BorrowSubSample>()
        val splitAudio = all(splitOpen.reader(sound = 0, subtitle = 0, onSubtitle = splitSubs::add))
        assertEquals(36, splitAudio.size)
        assertEquals((0..5).map { "Cluster $it line" }, splitSubs.map { String(it.data) })

        // Cluster 1 declares a wrong shorter length (points inside cluster 1, then strays past its fake end into cluster 2):
        // speculative walks after the stray must be discarded without duplicating or dropping any subtitle lines.
        val strayBytes = Bytes(mkv { c, len -> if (c == 0) len - 40 else len })
        val strayOpen = BorrowFile.open(strayBytes)
        val straySubs = ArrayList<BorrowSubSample>()
        val strayAudio = all(strayOpen.reader(sound = 0, subtitle = 0, onSubtitle = straySubs::add))
        assertEquals(36, strayAudio.size)
        assertEquals((0..5).map { "Cluster $it line" }, straySubs.map { String(it.data) })

        // A malformed subtitle block (truncated payload < 3 bytes + bad zlib) must never set walk.broken or drop audio.
        val clusterHead = byteArrayOf(0x1F, 0x43, 0xB6.toByte(), 0x75, 0x01, -1, -1, -1, -1, -1, -1, -1, 0xE7.toByte(), 0x81.toByte(), 0x00)
        val badShortSub = part(0xA3, byteArrayOf((0x80 or 3).toByte(), 0x01)) // only 1 byte after track num
        val badZlibSub = part(0xA3, byteArrayOf((0x80 or 3).toByte(), 0, 10, 0, 0x78, 0x9C.toByte(), 0xFF.toByte(), 0xFF.toByte()))
        val goodAudio = audioBlock(20, byteArrayOf(9, 8, 7))
        val badFile = clusterHead + badShortSub + badZlibSub + goodAudio
        val walk = BorrowMkv.Walk(0, 0, badFile.size.toLong(), BorrowMkv.Track(2, 0, null), 1_000_000, sub = BorrowMkv.Track(3, 0, null, zlib = true))
        walk.feed(badFile, 4096)
        assertNull("broken subtitle never breaks walk", walk.broken)
        assertEquals(1, walk.out.size)
        assertTrue(walk.subOut.isEmpty())
    }

    @Test fun borrowSeqReaderExtractsSubtitlesAlongsideAudio() {
        val raw = file("subs.mkv")
        val bytes = Bytes(raw, stretch = 4096)
        val open = BorrowFile.open(bytes)
        val gotSubs = ArrayList<BorrowSubSample>()
        val seq = open.sequentialReader(sound = 0, bytes = bytes, lotBytes = null, subtitle = 0, onSubtitle = gotSubs::add)!!
        seq.seek(0L)
        val audio = ArrayList<BorrowSample>()
        var idle = 0
        while (!seq.ended) {
            seq.read(aheadMs = 0L)?.let { audio += it; idle = 0 } ?: assertTrue(++idle < 5)
        }
        assertTrue(audio.isNotEmpty())
        assertEquals(2, gotSubs.size)
        assertEquals(1_000_000L, gotSubs[0].timeUs, 50_000)
        assertEquals(2_000_000L, gotSubs[0].durationUs, 50_000)
        assertEquals("Hello from MKV SRT", String(gotSubs[0].data).trim())
        assertEquals(5_000_000L, gotSubs[1].timeUs, 50_000)
        assertEquals("Second line in MKV", String(gotSubs[1].data).trim())
    }

    @Test fun movingBorrowedSoundMovesItsSubtitleLinesByTheSameOffset() {
        val jvmFactory = object : SubtitleParser.Factory {
            override fun supportsFormat(format: Format) = BorrowSpokenText.supports(format.sampleMimeType)
            override fun getCueReplacementBehavior(format: Format) = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun create(format: Format) = object : SubtitleParser {
                override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
                override fun parse(
                    data: ByteArray, offset: Int, length: Int,
                    outputOptions: SubtitleParser.OutputOptions,
                    output: androidx.media3.common.util.Consumer<CuesWithTiming>,
                ) {
                    val cue = androidx.media3.common.text.Cue.Builder().setText(String(data, offset, length)).build()
                    output.accept(CuesWithTiming(listOf(cue), C.TIME_UNSET, C.TIME_UNSET))
                }
            }
        }
        val encode: (List<androidx.media3.common.text.Cue>, Long) -> ByteArray = { list, _ ->
            list.joinToString("\n") { it.text?.toString().orEmpty() }.toByteArray()
        }
        val subs = BorrowSpokenText(
            Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_SUBRIP).setLanguage("en").build(),
            jvmFactory,
            encode,
        )
        val track = BorrowTrack(Slow(), format, null, null, subtitles = subs) { throw it }
        subs.add(BorrowSubSample(4_000_000L, 2_000_000L, "Synced with dub".toByteArray()))

        val holder = androidx.media3.exoplayer.FormatHolder()
        val buf = androidx.media3.decoder.DecoderInputBuffer(androidx.media3.decoder.DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)

        // Move sound +500 ms before opening the stream -> cue comes out at 4.5 s.
        track.move(500_000L)
        assertEquals(500_000L, subs.laterUs)
        val stream = subs.Stream(fromUs = 0L, delayUs = 0L)
        assertEquals(C.RESULT_FORMAT_READ, stream.readData(holder, buf, 0))
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(4_500_000L, buf.timeUs)

        // Live shift to -500 ms while the stream is open invalidates delayUs (signaling DelayedText to call move/resetPosition).
        track.move(-500_000L)
        assertEquals("stale delayUs triggers DelayedText reset", Long.MIN_VALUE, stream.delayUs)
        stream.move(0L, 0L)
        assertEquals(0L, stream.delayUs)
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(3_500_000L, buf.timeUs)

        // Shifting back to 0 restores exact file timing.
        track.move(0L)
        stream.move(0L, 0L)
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(4_000_000L, buf.timeUs)

        // stop() leaves subtitles readable while failover primes; close() closes them.
        track.stop()
        assertFalse(subs.over)
        track.close()
        assertTrue(subs.over)
    }

    @Test fun failoverPlayTextActionAndDuplicateRowRulesMatchSpec() {
        assertEquals(BorrowRules.PlayTextAction.KEEP_SPARE, BorrowRules.playTextAction(borrowSubSelected = true, isFailover = true, spareHasSub = true))
        assertEquals(BorrowRules.PlayTextAction.FALLBACK_SAME_LANG, BorrowRules.playTextAction(borrowSubSelected = true, isFailover = true, spareHasSub = false))
        assertEquals(BorrowRules.PlayTextAction.FALLBACK_SAME_LANG, BorrowRules.playTextAction(borrowSubSelected = true, isFailover = false, spareHasSub = true))
        assertEquals(BorrowRules.PlayTextAction.LEAVE_ALONE, BorrowRules.playTextAction(borrowSubSelected = false, isFailover = true, spareHasSub = true))

        assertTrue(BorrowRules.hideCopyRow(slotActive = true, sameCopy = true, sameTrack = true, rowSelected = false))
        assertFalse(BorrowRules.hideCopyRow(slotActive = false, sameCopy = true, sameTrack = true, rowSelected = false))
        assertFalse(BorrowRules.hideCopyRow(slotActive = true, sameCopy = false, sameTrack = true, rowSelected = false))
        assertFalse(BorrowRules.hideCopyRow(slotActive = true, sameCopy = true, sameTrack = false, rowSelected = false))
        assertFalse(BorrowRules.hideCopyRow(slotActive = true, sameCopy = true, sameTrack = true, rowSelected = true))
    }

    @Test fun borrowSubtitlesParsesSrtAndAssAndServesStreamWithMoveAndEos() {
        val seen = ArrayList<Pair<String, String>>()
        val jvmFactory = object : SubtitleParser.Factory {
            override fun supportsFormat(format: Format) = BorrowSpokenText.supports(format.sampleMimeType)
            override fun getCueReplacementBehavior(format: Format) = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun create(format: Format) = object : SubtitleParser {
                override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
                override fun parse(
                    data: ByteArray,
                    offset: Int,
                    length: Int,
                    outputOptions: SubtitleParser.OutputOptions,
                    output: androidx.media3.common.util.Consumer<CuesWithTiming>,
                ) {
                    val raw = String(data, offset, length, Charsets.UTF_8)
                    seen += (format.sampleMimeType.orEmpty() to raw)
                    val cue = androidx.media3.common.text.Cue.Builder().setText(raw).build()
                    output.accept(CuesWithTiming(listOf(cue), C.TIME_UNSET, C.TIME_UNSET))
                }
            }
        }
        val encode: (List<androidx.media3.common.text.Cue>, Long) -> ByteArray = { list, _ ->
            list.joinToString("\n") { it.text?.toString().orEmpty() }.toByteArray()
        }

        val srtFormat = Format.Builder()
            .setSampleMimeType(MimeTypes.APPLICATION_SUBRIP)
            .setLanguage("en")
            .setLabel("English [CC]")
            .setRoleFlags(C.ROLE_FLAG_CAPTION)
            .build()
        val subs = BorrowSpokenText(srtFormat, jvmFactory, encode)
        assertEquals(VeraStandbySlots.BORROWED_SUBTITLE_ID, subs.format.id)
        assertEquals(MimeTypes.APPLICATION_MEDIA3_CUES, subs.format.sampleMimeType)
        assertEquals(MimeTypes.APPLICATION_SUBRIP, subs.format.codecs)
        subs.add(BorrowSubSample(2_000_000L, 3_000_000L, "<i>First line</i>".toByteArray()))
        subs.add(BorrowSubSample(2_000_000L, 3_000_000L, "<i>First line</i>".toByteArray())) // deduped
        subs.add(BorrowSubSample(10_000_000L, 2_000_000L, "Second line".toByteArray()))
        assertEquals(2, subs.cueCount())
        assertTrue(seen[0].second.contains("00:00:00,000 --> 00:00:01,000\n<i>First line</i>"))

        val stream = subs.Stream(fromUs = 3_000_000L, delayUs = 0L)
        val holder = androidx.media3.exoplayer.FormatHolder()
        val buf = androidx.media3.decoder.DecoderInputBuffer(androidx.media3.decoder.DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        assertEquals(C.RESULT_FORMAT_READ, stream.readData(holder, buf, 0))
        assertEquals(VeraStandbySlots.BORROWED_SUBTITLE_ID, holder.format?.id)
        // First cue (2s..5s) is still showing at 3s
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(2_000_000L, buf.timeUs)
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(10_000_000L, buf.timeUs)
        assertEquals(C.RESULT_NOTHING_READ, stream.readData(holder, buf, 0))

        // Seek / delay move replays cues from new position
        stream.move(9_000_000L, 500_000L)
        assertEquals(500_000L, stream.delayUs)
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(10_000_000L, buf.timeUs)

        // End of stream once reader ends
        subs.markEnded()
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertTrue(buf.isEndOfStream)

        // Backward seek after EOF resets ended, drops stale future cues, and ignores late pre-seek samples until seekReady
        val epoch = subs.beginSeek()
        stream.move(1_000_000L, 0L)
        subs.add(BorrowSubSample(20_000_000L, 2_000_000L, "Stale future line".toByteArray()))
        assertEquals("not EOS and no stale cue while seek is in flight", C.RESULT_NOTHING_READ, stream.readData(holder, buf, 0))
        subs.seekReady(epoch)
        subs.add(BorrowSubSample(1_500_000L, 2_000_000L, "Line 1\n\nLine 2".toByteArray()))
        assertEquals(C.RESULT_BUFFER_READ, stream.readData(holder, buf, 0))
        assertEquals(1_500_000L, buf.timeUs)
        assertTrue("blank lines collapsed so multi-paragraph cue is kept", seen.last().second.contains("Line 1\nLine 2"))

        // ASS Matroska block formatting wraps ReadOrder,... into a timed Dialogue line
        val assHeader = "[Script Info]\nScriptType: v4.00+\n"
        val assFormatLine = "Format: Start, End, ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
        val assFormat = Format.Builder()
            .setSampleMimeType(MimeTypes.TEXT_SSA)
            .setLanguage("en")
            .setInitializationData(listOf(assFormatLine.toByteArray(), assHeader.toByteArray()))
            .build()
        val assSubs = BorrowSpokenText(assFormat, jvmFactory, encode)
        assSubs.add(BorrowSubSample(5_000_000L, 2_500_000L, "1,0,Default,,0,0,0,,Hello ASS dub".toByteArray()))
        assertEquals(1, assSubs.cueCount())
        assertEquals("Dialogue: 0:00:05.00,0:00:07.50,1,0,Default,,0,0,0,,Hello ASS dub", seen.last().second)

        // TX3G skips 2-byte empty clear samples
        val tx3gFormat = Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_TX3G).setLanguage("en").build()
        val tx3gSubs = BorrowSpokenText(tx3gFormat, jvmFactory, encode)
        tx3gSubs.add(BorrowSubSample(1_000_000L, 1_000_000L, byteArrayOf(0, 0)))
        assertEquals(0, tx3gSubs.cueCount())
        tx3gSubs.add(BorrowSubSample(2_000_000L, 2_000_000L, byteArrayOf(0, 2, 'H'.code.toByte(), 'i'.code.toByte())))
        assertEquals(1, tx3gSubs.cueCount())

        // Undetermined/empty container tag inherits fallbackLanguage so downstream menus & PlayerTrackController match it.
        val undSubs = BorrowSpokenText(
            Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_SUBRIP).setLanguage("und").setLabel("Spanish [CC]").build(),
            jvmFactory,
            encode,
            fallbackLanguage = "spa",
        )
        assertEquals("es", undSubs.format.language)
        assertEquals("spa", VeraSubtitleStart.spoken(undSubs.format.language))
        undSubs.close()

        assSubs.close()
        tx3gSubs.close()
        subs.close()
    }

    @Test fun realMkvExtractsSubtitlesAndHearingImpairedFlag() {
        val raw = file("subs.mkv")
        val open = BorrowFile.open(Bytes(raw))
        assertEquals(1, open.sounds.size)
        assertEquals(2, open.texts.size)
        val srt = open.texts[0]
        val ass = open.texts[1]
        assertEquals(MimeTypes.APPLICATION_SUBRIP, srt.sampleMimeType)
        assertEquals("en", srt.language)
        assertEquals("English [CC]", srt.label)
        assertTrue("MKV FlagHearingImpaired propagates into roleFlags", srt.roleFlags and C.ROLE_FLAG_DESCRIBES_MUSIC_AND_SOUND != 0)
        assertEquals(MimeTypes.TEXT_SSA, ass.sampleMimeType)
        assertEquals("fr", ass.language)
        assertTrue("MKV textTrackNumber exposes container track number", open.textTrackNumber(0) > 0L)

        // Read English SRT alongside audio (both ROUND and WHOLE modes)
        for (ahead in listOf(20_000L, 0L)) {
            val gotSubs = ArrayList<BorrowSubSample>()
            val reader = open.reader(sound = 0, subtitle = 0, onSubtitle = gotSubs::add)
            val audio = all(reader, ahead = ahead)
            assertTrue(audio.isNotEmpty())
            assertEquals("ahead=$ahead", 2, gotSubs.size)
            assertEquals(1_000_000L, gotSubs[0].timeUs, 50_000)
            assertEquals(2_000_000L, gotSubs[0].durationUs, 50_000)
            assertEquals("Hello from MKV SRT", String(gotSubs[0].data).trim())
            assertEquals(5_000_000L, gotSubs[1].timeUs, 50_000)
            assertEquals(2_500_000L, gotSubs[1].durationUs, 50_000)
            assertEquals("Second line in MKV", String(gotSubs[1].data).trim())
        }

        // Read French ASS alongside audio
        val gotAss = ArrayList<BorrowSubSample>()
        all(open.reader(sound = 0, subtitle = 1, onSubtitle = gotAss::add))
        assertEquals(1, gotAss.size)
        assertEquals(2_000_000L, gotAss[0].timeUs, 50_000)
        assertTrue(String(gotAss[0].data).contains("Hello from MKV ASS"))
    }

    @Test fun realMp4ExtractsMovTextSubtitlesAlongsideAudio() {
        val raw = file("subs.mp4")
        val open = BorrowFile.open(Bytes(raw))
        assertEquals(1, open.sounds.size)
        assertEquals(1, open.texts.size)
        val tx3g = open.texts[0]
        assertEquals(MimeTypes.APPLICATION_TX3G, tx3g.sampleMimeType)
        assertEquals("en", tx3g.language)

        val gotSubs = ArrayList<BorrowSubSample>()
        val audio = all(open.reader(sound = 0, subtitle = 0, onSubtitle = gotSubs::add))
        assertTrue(audio.isNotEmpty())
        val nonEmpty = gotSubs.filter { it.data.size > 2 }
        assertEquals(2, nonEmpty.size)
        assertTrue(String(nonEmpty[0].data, Charsets.UTF_8).contains("Hello from MKV SRT"))
        assertTrue(String(nonEmpty[1].data, Charsets.UTF_8).contains("Second line in MKV"))
        assertEquals(1_000_000L, nonEmpty[0].timeUs, 50_000)
        assertEquals(5_000_000L, nonEmpty[1].timeUs, 50_000)
    }

    @Test fun mp4TransientSubtitleIoErrorDoesNotDropAudioBatch() {
        val raw = file("subs.mp4")
        var subReads = 0
        val flaky = object : BorrowBytes {
            override val size = raw.size.toLong()
            override val left = Long.MAX_VALUE
            override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
                // Header probe reads once at 0; first audio read succeeds; first subtitle read fails once.
                val result = pieces.map { raw.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
                if (pieces.first().at > 0 && subReads++ == 1) throw java.io.IOException("transient subtitle glitch")
                return result
            }
            override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
        }
        val open = BorrowFile.open(flaky)
        val wantAudio = truth(raw, mp4, 0)
        val gotSubs = ArrayList<BorrowSubSample>()
        val gotAudio = all(open.reader(sound = 0, subtitle = 0, onSubtitle = gotSubs::add))
        assertTrue("subtitle IOException fired", subReads >= 2)
        same(wantAudio, gotAudio, within = 25_000)
        // Retried subtitles on the subsequent read also arrive without premature EOS
        val nonEmpty = gotSubs.filter { it.data.size > 2 }
        assertEquals(2, nonEmpty.size)
        assertTrue(String(nonEmpty[0].data, Charsets.UTF_8).contains("Hello from MKV SRT"))
        assertTrue(String(nonEmpty[1].data, Charsets.UTF_8).contains("Second line in MKV"))
    }

    @Test fun boundedFirstMkvBurstRulesAndSizeCapMatchSpec() {
        assertTrue(BorrowRules.mayBurst(aheadMs = 0L, filmBufMs = 12_500L, burstElapsedMs = 0L, lineBps = 30_000_000L, donorBps = 10_000_000L, burstDone = false))
        assertFalse("below 12.5s film buffer", BorrowRules.mayBurst(aheadMs = 0L, filmBufMs = 12_499L, burstElapsedMs = 0L, lineBps = 30_000_000L, donorBps = 10_000_000L, burstDone = false))
        assertFalse("at ready margin", BorrowRules.mayBurst(aheadMs = BorrowRules.READY_MARGIN_MS, filmBufMs = 20_000L, burstElapsedMs = 0L, lineBps = 30_000_000L, donorBps = 10_000_000L, burstDone = false))
        assertFalse("clock expired", BorrowRules.mayBurst(aheadMs = 0L, filmBufMs = 20_000L, burstElapsedMs = BorrowRules.BURST_MAX_MS, lineBps = 30_000_000L, donorBps = 10_000_000L, burstDone = false))
        assertFalse("insufficient speed headroom", BorrowRules.mayBurst(aheadMs = 0L, filmBufMs = 20_000L, burstElapsedMs = 0L, lineBps = 29_999_999L, donorBps = 10_000_000L, burstDone = false))
        assertFalse("zero donor bitrate", BorrowRules.mayBurst(aheadMs = 0L, filmBufMs = 20_000L, burstElapsedMs = 0L, lineBps = 100_000_000L, donorBps = 0L, burstDone = false))
        assertFalse("already finished burst", BorrowRules.mayBurst(aheadMs = 0L, filmBufMs = 20_000L, burstElapsedMs = 0L, lineBps = 100_000_000L, donorBps = 10_000_000L, burstDone = true))

        assertEquals(BorrowRules.BURST_MAX_BYTES, BorrowRules.burstBytes(cueSpan = 100L shl 20, lineBps = 1_000_000_000L, cap = BorrowRules.BURST_MAX_BYTES))
        assertEquals(BorrowRules.BURST_MOBILE_MAX_BYTES, BorrowRules.burstBytes(cueSpan = 100L shl 20, lineBps = 1_000_000_000L, cap = BorrowRules.BURST_MOBILE_MAX_BYTES))
        assertEquals(4_000_000L, BorrowRules.burstBytes(cueSpan = 4_000_000L, lineBps = 100_000_000L, cap = BorrowRules.BURST_MAX_BYTES))
        // At 100 Mbit/s: half the line * 2.5s = (100_000_000 * 5) / 32 = 15_625_000 bytes
        assertEquals(15_625_000L, BorrowRules.burstBytes(cueSpan = 50_000_000L, lineBps = 100_000_000L, cap = BorrowRules.BURST_MAX_BYTES))
        // Exact Lean parity: floor(39 * 5 / 32) == 6 (not (39 / 32) * 5 == 5)
        assertEquals(6L, BorrowRules.burstBytes(cueSpan = 100L, lineBps = 39L, cap = 100L))
    }

    @Test fun mkvBoundedFirstBurstReadsInOneRangeCutsMidBlockAndFallsBackWhenGated() {
        val raw = file("two.mkv")
        val want = truth(raw, mkv, 1)

        var boundedStreamCalls = 0
        var hopReadsAfterBurst = 0
        var lastRange = -1L to -1L
        val burstBytes = object : BorrowBytes {
            override val size = raw.size.toLong()
            override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
                if (boundedStreamCalls > 0) hopReadsAfterBurst++
                return pieces.map { raw.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
            }
            override fun stream(at: Long) = stream(at, size)
            override fun stream(at: Long, endExclusive: Long): BorrowStream {
                boundedStreamCalls++
                lastRange = at to endExclusive
                var pos = at
                val limit = minOf(endExclusive, size)
                return object : BorrowStream {
                    override val at get() = pos
                    override fun read(): ByteArray {
                        if (pos >= limit) return ByteArray(0)
                        val end = minOf(pos + 65_536L, limit)
                        return raw.copyOfRange(pos.toInt(), end.toInt()).also { pos = end }
                    }
                    override fun close() {}
                }
            }
        }
        val open = BorrowFile.open(burstBytes)
        // Pick a line speed >= 3 * donorBps whose 2.5s half-line byte cap cuts strictly inside the file (mid-block),
        // proving Front.more() ends cleanly at bounded EOF and hopping seamlessly completes the rest.
        val donorBps = BorrowRules.totalBitrateBps(raw.size.toLong(), open.durationMs)
        val midCutLineBps = maxOf(donorBps * 3L + 32L, 32L * (raw.size / 3L) / 5L).coerceAtMost(32L * (raw.size / 2L) / 5L)
        val expectedBurstLen = BorrowRules.burstBytes(raw.size.toLong(), midCutLineBps, BorrowRules.BURST_MAX_BYTES)
        assertTrue("test speed must cut inside file: $expectedBurstLen vs ${raw.size}", expectedBurstLen in 1L until (raw.size - 1024L))

        val midCutReader = open.reader(1, burstBytes, lineBps = { midCutLineBps }, mobileData = { false })
        val got = ArrayList<BorrowSample>()
        var steps = 0
        while (!midCutReader.ended && steps++ < 400) {
            midCutReader.read(aheadMs = 0L, filmBufMs = 20_000L)?.let { got += it }
        }
        assertEquals("bounded first burst should open exactly one bounded range", 1, boundedStreamCalls)
        assertTrue("bounded range must end strictly inside file", lastRange.second in (lastRange.first + 1) until raw.size.toLong())
        assertTrue("hopping must resume after bounded burst EOF", hopReadsAfterBurst > 0)
        same(want, got, within = 25_000)

        // When film buffer is below 12.5s, bounded burst is skipped and hopping is used instead.
        boundedStreamCalls = 0
        val gatedReader = open.reader(1, burstBytes, lineBps = { 200_000_000L }, mobileData = { false })
        val gotGated = ArrayList<BorrowSample>()
        steps = 0
        while (!gatedReader.ended && steps++ < 200) {
            gatedReader.read(aheadMs = 0L, filmBufMs = 8_000L)?.let { gotGated += it }
        }
        assertEquals("low film buffer must not start bounded burst", 0, boundedStreamCalls)
        same(want, gotGated, within = 25_000)
    }

    @Test fun mp4ReturnsFirstAudioBatchBeforeDeferredSubtitleFetch() {
        val raw = file("subs.mp4")
        val open = BorrowFile.open(Bytes(raw))
        val gotSubs = ArrayList<BorrowSubSample>()
        var reads = 0
        val counting = object : BorrowBytes {
            override val size = raw.size.toLong()
            override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
                reads++
                return pieces.map { raw.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
            }
            override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
        }
        val reader = open.reader(sound = 0, bytes = counting, subtitle = 0, onSubtitle = gotSubs::add)
        val firstAudio = reader.read(aheadMs = 0L, filmBufMs = 20_000L)
        assertTrue("first read returns audio samples", !firstAudio.isNullOrEmpty())
        assertEquals("first read must not block on a separate subtitle request", 1, reads)
        assertTrue("subtitle fetch is deferred until after first audio batch", gotSubs.isEmpty())

        // Subsequent reads drain the deferred subtitles without losing any lines.
        var steps = 0
        while (!reader.ended && steps++ < 40) reader.read(aheadMs = 4_000L, filmBufMs = 20_000L)
        assertEquals(2, gotSubs.count { it.data.size > 2 })
    }

    @Test fun openCombinesMultipartProbeWithTrailingIndexAndFallsBackOnNonBlockedRefusal() {
        // two.mkv has trailing Cues past BorrowFile.HEAD, so the combined 2-piece read MUST fire.
        val mkvRaw = file("two.mkv")
        for (err in listOf<() -> BorrowRefused>({ BorrowSinglePiece("single range") }, { BorrowRefused("the link answered 416") })) {
            var multiCalls = 0
            val bytes = object : BorrowBytes {
                override val size = mkvRaw.size.toLong()
                override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
                    if (pieces.size >= 2) {
                        multiCalls++
                        throw err()
                    }
                    return pieces.map { mkvRaw.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
                }
                override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
            }
            val opened = BorrowFile.open(bytes)
            assertTrue("combined 2-piece read must be attempted on trailing Cues", multiCalls > 0)
            assertTrue("two.mkv opened cleanly on fallback", opened.sounds.isNotEmpty())
        }

        // BorrowBlocked MUST NOT be swallowed by the combined-probe fallback.
        val blockedBytes = object : BorrowBytes {
            override val size = mkvRaw.size.toLong()
            override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
                if (pieces.size >= 2) throw BorrowBlocked("blocked audio copy")
                return pieces.map { mkvRaw.copyOfRange(it.at.toInt(), minOf(it.end, size).toInt()) }
            }
            override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
        }
        assertTrue("BorrowBlocked must propagate", runCatching { BorrowFile.open(blockedBytes) }.exceptionOrNull() is BorrowBlocked)

        // Real BorrowLink multipart response sets confirmedMultipart = true so openCandidate skips a separate probe RTT.
        val server = java.net.ServerSocket(0, 5, java.net.InetAddress.getByName("127.0.0.1"))
        val t = kotlin.concurrent.thread(isDaemon = true) {
            runCatching {
                server.accept().use { sock ->
                    val reader = sock.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) break
                    }
                    val body = "\r\n--b\r\nContent-Range: bytes 0-15/100\r\n\r\n" + "0".repeat(16) +
                        "\r\n--b\r\nContent-Range: bytes 32-47/100\r\n\r\n" + "1".repeat(16) + "\r\n--b--\r\n"
                    val out = sock.getOutputStream()
                    out.write(("HTTP/1.1 206 Partial\r\nContent-Type: multipart/byteranges; boundary=b\r\nContent-Length: ${body.length}\r\n\r\n$body").toByteArray(Charsets.ISO_8859_1))
                    out.flush()
                }
            }
        }
        try {
            val link = BorrowLink(
                okhttp3.OkHttpClient.Builder(),
                "http://127.0.0.1:${server.localPort}/movie.mkv",
                "test",
                VeraMediaGuard(org.json.JSONObject()),
                {},
            )
            assertFalse(link.confirmedMultipart)
            val got = link.read(listOf(BorrowPiece(0, 16), BorrowPiece(32, 16)))
            assertEquals(2, got.size)
            assertTrue("2-piece read must confirm multipart support on BorrowLink", link.confirmedMultipart)
            link.close()
        } finally {
            server.close()
            t.join(1000)
        }
    }

    @Test fun parallelBorrowLinkWorkersBothRecoverWhenRedirectExpiresWith4xx() {
        val expiredCount = java.util.concurrent.atomic.AtomicInteger(0)
        val bothHitExpired = java.util.concurrent.CountDownLatch(2)
        val payload = ByteArray(100) { it.toByte() }
        val server = java.net.ServerSocket(0, 16, java.net.InetAddress.getByName("127.0.0.1"))
        val redirectPhase = java.util.concurrent.atomic.AtomicInteger(0)
        val acceptThread = kotlin.concurrent.thread(isDaemon = true) {
            while (!server.isClosed) {
                val sock = try { server.accept() } catch (_: java.io.IOException) { break }
                kotlin.concurrent.thread(isDaemon = true) {
                    runCatching {
                        sock.use { s ->
                            val reader = s.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                            val out = s.getOutputStream()
                            while (true) {
                                val reqLine = reader.readLine() ?: return@use
                                val path = reqLine.split(' ')[1]
                                while (true) {
                                    val h = reader.readLine() ?: return@use
                                    if (h.isEmpty()) break
                                }
                                when (path) {
                                    "/orig" -> {
                                        val next = if (redirectPhase.get() == 0) "/cdn-old" else "/cdn-new"
                                        out.write("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:${server.localPort}$next\r\nContent-Length: 0\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
                                        out.flush()
                                    }
                                    "/cdn-old" -> {
                                        if (redirectPhase.get() == 0) {
                                            out.write("HTTP/1.1 206 Partial\r\nContent-Range: bytes 0-15/100\r\nContent-Length: 16\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
                                            out.write(payload, 0, 16)
                                            out.flush()
                                        } else {
                                            // Wait until BOTH concurrent workers hit the expired redirect before replying 410.
                                            expiredCount.incrementAndGet()
                                            bothHitExpired.countDown()
                                            bothHitExpired.await(2, java.util.concurrent.TimeUnit.SECONDS)
                                            out.write("HTTP/1.1 410 Gone\r\nContent-Length: 0\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
                                            out.flush()
                                        }
                                    }
                                    "/cdn-new" -> {
                                        out.write("HTTP/1.1 206 Partial\r\nContent-Range: bytes 0-15/100\r\nContent-Length: 16\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
                                        out.write(payload, 0, 16)
                                        out.flush()
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        try {
            val link = BorrowLink(
                okhttp3.OkHttpClient.Builder(),
                "http://127.0.0.1:${server.localPort}/orig",
                "test",
                VeraMediaGuard(org.json.JSONObject()),
                {},
            )
            // Initial read populates led = /cdn-old.
            assertEquals(16, link.read(0, 16).size)
            // Now expire /cdn-old and launch two concurrent reads on the same BorrowLink.
            redirectPhase.set(1)
            val err = java.util.concurrent.atomic.AtomicReference<Throwable?>(null)
            val w1 = kotlin.concurrent.thread { runCatching { assertEquals(16, link.read(0, 16).size) }.onFailure { err.compareAndSet(null, it) } }
            val w2 = kotlin.concurrent.thread { runCatching { assertEquals(16, link.read(0, 16).size) }.onFailure { err.compareAndSet(null, it) } }
            w1.join(5000); w2.join(5000)
            assertEquals("both workers must have hit expired /cdn-old", 2, expiredCount.get())
            assertNull("both concurrent workers must recover via /orig -> /cdn-new: ${err.get()}", err.get())
            link.close()
        } finally {
            server.close()
            acceptThread.join(1000)
        }
    }
}
