package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.TrackGroup
import androidx.media3.common.text.Cue
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.LoadingInfo
import androidx.media3.exoplayer.RendererCapabilities
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.extractor.text.CuesWithTiming
import com.notdxbi.dxbi.tv.playback.VeraAudioTracks
import com.notdxbi.dxbi.tv.playback.VeraLateSubs
import com.notdxbi.dxbi.tv.playback.VeraOwnText
import com.notdxbi.dxbi.tv.playback.VeraStandbySlots
import com.notdxbi.dxbi.tv.playback.VeraSubtitleFile
import com.notdxbi.dxbi.tv.playback.VeraSubtitles
import com.notdxbi.dxbi.tv.playback.VeraTextTracks
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy

/**
 * Pure JVM tests for `VeraAudioTracks`, unified audio + late-subtitle handling in `VeraOwnText`,
 * and `VeraStandbySlots` (`vera/proofs/AudioKeptSpec.lean`).
 */
class VeraAudioTracksTest {
    private val calls = ArrayList<String>()
    private var ahead = 90 * S
    private val theirs = fake<SampleStream> { name, _ -> error(name) }
    private var restartedAt = C.TIME_UNSET
    private val playing = HashMap<Int, String?>()

    private val videoFormat = Format.Builder().setId("1").setSampleMimeType(MimeTypes.VIDEO_H264).build()
    private val enAudioFormat = Format.Builder().setId("2").setSampleMimeType(MimeTypes.AUDIO_AAC).build()
    private val jpAudioFormat = Format.Builder().setId("3").setSampleMimeType(MimeTypes.AUDIO_E_AC3).build()
    private val opusFormat = Format.Builder().setId("4").setSampleMimeType(MimeTypes.AUDIO_OPUS).build()
    private val trueHdFormat = Format.Builder().setId("5").setSampleMimeType(MimeTypes.AUDIO_TRUEHD).build()

    private var innerLoading = false
    private var continueLoadingRequests = 0

    @Suppress("UNCHECKED_CAST")
    private val inner = fake<MediaPeriod> { name, args ->
        when (name) {
            "getBufferedPositionUs" -> ahead
            "readDiscontinuity" -> restartedAt
            "seekToUs" -> args[0].also { calls += if ((args[0] as Long) < 0) "clear" else "seek $it" }
            "discardBuffer" -> Unit
            "continueLoading" -> {
                innerLoading = true
                calls += "continueLoading"
                true
            }
            "prepare" -> Unit
            "selectTracks" -> {
                val picked = args[0] as Array<ExoTrackSelection?>
                val streams = args[2] as Array<SampleStream?>
                val keep = args[1] as BooleanArray
                for (i in picked.indices) if (streams[i] != null && (picked[i] == null || !keep[i])) {
                    playing.remove(i)
                    streams[i] = null
                }
                for (i in picked.indices) if (streams[i] == null && picked[i] != null) {
                    val id = picked[i]!!.selectedFormat.id
                    check(id !in playing.values) { "$id plays already" }
                    playing[i] = id
                    streams[i] = theirs
                }
                calls += "select " + picked.joinToString("") { it?.selectedFormat?.id?.takeLast(1) ?: "-" }
                args[4]
            }
            else -> error(name)
        }
    }

    private inline fun <reified T> fake(crossinline answer: (String, Array<out Any?>) -> Any?): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, m, args -> answer(m.name, args ?: emptyArray()) } as T

    private fun selection(format: Format): ExoTrackSelection =
        fake { name, _ -> if (name == "getSelectedFormat") format else error(name) }

    private fun readTimes(stream: SampleStream): List<Long> {
        val buffer = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        val out = ArrayList<Long>()
        while (true) {
            buffer.clear()
            when (stream.readData(FormatHolder(), buffer, 0)) {
                C.RESULT_FORMAT_READ -> continue
                C.RESULT_NOTHING_READ -> return out
                else -> if (buffer.isEndOfStream) return out + -1L else out += buffer.timeUs
            }
        }
    }

    // ---- VeraAudioTracks core invariants (AudioKeptSpec.lean)

    @Test
    fun `switching between own audio tracks reads kept samples with zero reload`() {
        val audio = VeraAudioTracks(inactiveMost = 1024).apply {
            has("2", enAudioFormat)
            has("3", jpAudioFormat)
            for (t in listOf(5 * S, 6 * S, 7 * S, 8 * S)) {
                add("2", t, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(2, (t / S).toByte()))
                add("3", t, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(3, (t / S).toByte()))
            }
        }
        val period = VeraOwnText.Period(
            inner = inner,
            tracks = VeraTextTracks(most = 1024),
            files = false,
            onReload = { calls += "reload" },
            audio = audio,
            isText = { it.selectedFormat.sampleMimeType == MimeTypes.APPLICATION_MEDIA3_CUES },
            isAudio = { MimeTypes.isAudio(it.selectedFormat.sampleMimeType) },
        )
        val video = selection(videoFormat)
        val en = selection(enAudioFormat)
        val jp = selection(jpAudioFormat)
        val streams = arrayOfNulls<SampleStream>(3)
        var before = listOf<ExoTrackSelection?>(null, null, null)

        fun pick(vararg now: ExoTrackSelection?, at: Long = 7 * S): BooleanArray {
            calls.clear()
            val resets = BooleanArray(3)
            assertEquals(at, period.selectTracks(arrayOf(*now), BooleanArray(3) { before[it] === now[it] }, streams, resets, at))
            before = now.toList()
            return resets
        }

        // Initial selection: video goes to inner, audio comes from VeraAudioTracks
        pick(video, en, null, at = 6 * S)
        assertEquals(listOf("select 1--"), calls)
        assertSame(theirs, streams[0])
        assertEquals(listOf(6 * S, 7 * S, 8 * S), readTimes(streams[1]!!))

        // Switch to Japanese audio: video untouched, inner untouched, NO reload!
        val resets = pick(video, jp, null, at = 7 * S)
        assertEquals(listOf("select 1--"), calls)
        assertArrayEquals("only audio resets", booleanArrayOf(false, true, false), resets)
        assertEquals(listOf(7 * S, 8 * S), readTimes(streams[1]!!))
        assertEquals("buffered position clamps to active audio frontier", 8 * S, period.bufferedPositionUs)
    }

    /** What the check of a borrowed sound takes (BorrowSyncCheck.kt): nothing that plays or is kept may change by it */
    @Test
    fun `a window is only given when all of it is there, and looking changes nothing`() {
        val audio = VeraAudioTracks(inactiveMost = 1024).apply {
            has("2", enAudioFormat)
            has("3", jpAudioFormat)
            for (t in 5..9) {
                add("2", t * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(9))
                add("3", t * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(3))
            }
        }
        fun times(first: String?, from: Long, to: Long, plays: (Format) -> Boolean = { true }) =
            audio.window(first, from, to, plays)?.let { (f, all) -> f.id to all.map { it.timeUs } }
        assertEquals("2" to listOf(6 * S, 7 * S, 8 * S), times("2", 6 * S + 1, 8 * S))
        assertEquals("the smallest, when the first isn't known", "3" to listOf(5 * S, 6 * S), times(null, 5 * S, 6 * S))
        assertEquals("one that can be read", "3" to listOf(5 * S), times("2", 5 * S, 5 * S) { it.id == "3" })
        assertNull("before what's loaded", times("2", 4 * S, 6 * S))
        assertNull("after it", times("2", 8 * S, 9 * S + 1))
        assertEquals(true, audio.open("2", 5 * S))
        times("2", 5 * S, 9 * S)
        assertEquals("the player still gets all of it", 5 * S, audio.next("2")!!.timeUs)
    }

    @Test
    fun `TrueHD open backs up to latest major sync keyframe and Opus backs up 80 ms`() {
        val audio = VeraAudioTracks(inactiveMost = 4096).apply {
            has("5", trueHdFormat)
            add("5", 10_000_000L, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(1))
            add("5", 10_050_000L, 0, byteArrayOf(2))
            add("5", 10_080_000L, 0, byteArrayOf(3))
            add("5", 10_120_000L, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(4))

            has("4", opusFormat)
            add("4", 10_000_000L, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(10))
            add("4", 10_020_000L, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(11))
            add("4", 10_060_000L, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(12))
            add("4", 10_100_000L, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(13))
        }
        assertEquals(true, audio.open("5", 10_080_000L))
        assertEquals(10_000_000L, audio.next("5")!!.timeUs)
        assertEquals(10_050_000L, audio.next("5")!!.timeUs)
        assertEquals(10_080_000L, audio.next("5")!!.timeUs)

        // Opus preroll is 80 ms: opening at 10.100 s starts at <= 10.020 s
        assertEquals(true, audio.open("4", 10_100_000L))
        assertEquals(10_020_000L, audio.next("4")!!.timeUs)
    }

    @Test
    fun `the track left last goes after the others, unless it is too large by itself`() {
        fun leaves(english: Int): VeraAudioTracks = VeraAudioTracks(inactiveMost = 100, activeMost = 1000).apply {
            has("2", enAudioFormat); has("3", jpAudioFormat); has("5", trueHdFormat)
            begin(0)
            open("2", 0, expectSeek = false)
            add("2", 0, C.BUFFER_FLAG_KEY_FRAME, ByteArray(english)); add("3", 0, C.BUFFER_FLAG_KEY_FRAME, ByteArray(10)); add("5", 0, C.BUFFER_FLAG_KEY_FRAME, ByteArray(50))
            // (from English to the video's own Japanese: together with "5" that's over the budget)
            open("3", 0); close("2")
        }
        leaves(80).run {
            assertEquals("the smaller one went", false, open("5", 0))
            close("5")
            assertEquals(true, open("2", 0))
        }
        leaves(120).run {
            assertEquals("nothing would save it", false, open("2", 0))
            assertEquals(true, open("5", 0))
        }
    }

    @Test
    fun `a phone with much memory keeps more sound`() {
        val mib = 1L shl 20
        assertEquals((64 * mib).toInt(), VeraOwnText.defaultAudioBudget(maxHeapBytes = 512 * mib))
        assertEquals((32 * mib).toInt(), VeraOwnText.defaultAudioBudget(maxHeapBytes = 384 * mib))
        assertEquals((256 * mib / 12).toInt(), VeraOwnText.defaultAudioBudget(maxHeapBytes = 256 * mib))
        assertEquals((12 * mib).toInt(), VeraOwnText.defaultAudioBudget(lowRam = true, maxHeapBytes = 512 * mib))
        assertEquals((12 * mib).toInt(), VeraOwnText.defaultAudioBudget(tv = true, maxHeapBytes = 512 * mib))
    }

    @Test
    fun `eviction drops largest inactive track, never active track, and evicted track triggers reload`() {
        val audio = VeraAudioTracks(inactiveMost = 100, activeMost = 4096).apply {
            has("2", enAudioFormat)
            has("3", jpAudioFormat)
            add("2", 5 * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(40))
            add("3", 5 * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(40))
        }
        val period = VeraOwnText.Period(
            inner = inner,
            tracks = VeraTextTracks(most = 1024),
            files = false,
            onReload = { calls += "reload" },
            audio = audio,
            isText = { false },
            isAudio = { MimeTypes.isAudio(it.selectedFormat.sampleMimeType) },
        )
        val video = selection(videoFormat)
        val en = selection(enAudioFormat)
        val jp = selection(jpAudioFormat)
        val streams = arrayOfNulls<SampleStream>(3)
        val resets = BooleanArray(3)
        period.selectTracks(arrayOf(video, en, null), booleanArrayOf(false, false, false), streams, resets, 5 * S)

        // Active track growth does NOT count toward inactive cap
        audio.add("2", 6 * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(80))
        // Exceed inactive budget on "3": "3" (inactive) is evicted, "2" stays whole
        audio.add("3", 6 * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(80))
        assertEquals(listOf(5 * S, 6 * S), readTimes(streams[1]!!))

        // Switching to evicted "3" triggers a clean reload fallback
        calls.clear()
        val r2 = BooleanArray(3)
        period.selectTracks(arrayOf(video, jp, null), booleanArrayOf(true, false, false), streams, r2, 6 * S)
        assertEquals(listOf("select 1--", "reload", "clear", "seek ${6 * S}"), calls)
    }

    /** English is large and plays; the other two are small. 10 s of each, one sample a second. */
    private fun largeEnglish(activeMost: Int = 4096) = VeraAudioTracks(inactiveMost = 200, activeMost = activeMost).apply {
        has("2", enAudioFormat)
        has("3", jpAudioFormat)
        has("4", opusFormat)
        open("2", 0L, expectSeek = false)
        for (sec in 0..9) load(sec)
    }

    private fun VeraAudioTracks.load(sec: Int) {
        add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(50))
        add("3", sec * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(5))
        add("4", sec * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(5))
    }

    @Test
    fun `the video's own sound left for another copy's is there to go back to, however large it is`() {
        val audio = largeEnglish()
        audio.close("2") // (another copy's plays)
        for (sec in 10..30) { audio.passed((sec - 9) * S); audio.load(sec) }
        assertEquals(true, audio.open("2", 21 * S))
        assertEquals(21 * S, audio.next("2")!!.timeUs)
        // and the small ones weren't dropped for it
        audio.close("2")
        assertEquals(true, audio.open("3", 21 * S))
    }

    @Test
    fun `it's still there after a jump and after its file was loaded again`() {
        val audio = largeEnglish()
        audio.close("2")
        audio.begin(100 * S)
        for (sec in 100..112) audio.load(sec)
        audio.passed(103 * S)
        assertEquals(true, audio.open("2", 103 * S))
        assertEquals(103 * S, audio.next("2")!!.timeUs)
    }

    @Test
    fun `its memory has the limit of the one that plays`() {
        val audio = largeEnglish(activeMost = 800)
        assertFalse(audio.activeFull("2", 0L))
        audio.close("2")
        assertFalse("500 bytes", audio.activeFull(null, 0L))
        for (sec in 10..16) audio.load(sec)
        assertTrue("850 bytes, 16 s ahead", audio.activeFull(null, 0L))
        audio.passed(8 * S)
        assertFalse("less than 10 s ahead goes on loading", audio.activeFull(null, 8 * S))
    }

    @Test
    fun `from one of the video's own to another the first counts as any other again`() {
        for (closeFirst in listOf(true, false)) {
            val audio = largeEnglish()
            if (closeFirst) { audio.close("2"); audio.open("3", 5 * S) } else { audio.open("3", 5 * S); audio.close("2") }
            assertFalse(audio.activeFull(null, 5 * S))
            audio.load(10)
            assertEquals("over the 200 bytes, so dropped", false, audio.open("2", 5 * S))
            audio.close("2")
            audio.close("3")
            assertEquals("and the one that played wasn't", true, audio.open("3", 5 * S))
        }
    }

    @Test
    fun `in-buffer seek behind discarded audio floor forces reload while within 15s stays in buffer`() {
        val audio = VeraAudioTracks(inactiveMost = 4096).apply {
            has("2", enAudioFormat)
            for (sec in 0..40) add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(sec.toByte()))
        }
        val period = VeraOwnText.Period(
            inner = inner,
            tracks = VeraTextTracks(most = 1024),
            files = false,
            onReload = { calls += "reload" },
            audio = audio,
            isText = { false },
            isAudio = { MimeTypes.isAudio(it.selectedFormat.sampleMimeType) },
        )
        val streams = arrayOfNulls<SampleStream>(2)
        period.selectTracks(arrayOf(selection(videoFormat), selection(enAudioFormat)), booleanArrayOf(false, false), streams, BooleanArray(2), 30 * S)
        // Discards samples strictly before 30 - 15 = 15s
        period.discardBuffer(30 * S, false)

        // -10s seek (to 20s) is within retained [15s, 40s]: no reload!
        calls.clear()
        period.seekToUs(20 * S)
        assertEquals(listOf("seek ${20 * S}"), calls)
        assertEquals(20 * S, audio.next("2")!!.timeUs)

        // Seek to 5s (before 15s discarded floor): forces clean reload!
        calls.clear()
        period.seekToUs(5 * S)
        assertEquals(listOf("seek ${5 * S}", "reload", "clear", "seek ${5 * S}"), calls)
    }

    @Test
    fun `reload deduplicates already-read audio samples`() {
        val audio = VeraAudioTracks(inactiveMost = 4096).apply {
            has("2", enAudioFormat)
            add("2", 5 * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(1, 2))
            add("2", 6 * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(3, 4))
        }
        assertEquals(true, audio.open("2", 5 * S))
        assertEquals(5 * S, audio.next("2")!!.timeUs)
        // Extractor reloads from 5s and sends 5s again plus new 7s
        audio.begin(5 * S)
        audio.add("2", 5 * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(1, 2))
        audio.add("2", 7 * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(5, 6))
        // 5s must NOT be re-delivered; 7s is delivered
        assertEquals(7 * S, audio.next("2")!!.timeUs)
        assertNull(audio.next("2"))
    }

    @Test
    fun `audio-only streams pass through to inner period untouched`() {
        val audio = VeraAudioTracks(inactiveMost = 4096).apply {
            has("2", enAudioFormat)
            add("2", 5 * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(1))
        }
        val period = VeraOwnText.Period(
            inner = inner,
            tracks = VeraTextTracks(most = 1024),
            files = false,
            onReload = { calls += "reload" },
            audio = audio,
            isText = { false },
            isAudio = { MimeTypes.isAudio(it.selectedFormat.sampleMimeType) },
        )
        val streams = arrayOfNulls<SampleStream>(2)
        period.selectTracks(arrayOf(null, selection(enAudioFormat)), booleanArrayOf(false, false), streams, BooleanArray(2), 5 * S)
        assertEquals(listOf("select -2"), calls)
        assertSame(theirs, streams[1])
    }

    @Test
    fun `maskStandby hides standby slots from automatic selection without mutating input`() {
        val handled = RendererCapabilities.create(C.FORMAT_HANDLED)
        val unsupported = RendererCapabilities.create(C.FORMAT_UNSUPPORTED_TYPE)
        val original = arrayOf(
            arrayOf(intArrayOf(handled), intArrayOf(handled), intArrayOf(handled)),
        )
        val info = object : VeraStandbySlots.MappingTrackSelectorInfo {
            override val rendererCount = 1
            override fun groupIds(rendererIndex: Int) = listOf("2", VeraStandbySlots.BORROW_FF_IDS[0], VeraStandbySlots.TEXT_IDS[0])
        }
        val masked = VeraStandbySlots.maskStandby(info, original)
        assertEquals(handled, masked[0][0][0])
        assertEquals(unsupported, masked[0][1][0])
        assertEquals(unsupported, masked[0][2][0])
        assertEquals("original array is untouched for overrides", handled, original[0][1][0])
    }

    // ---- Regression tests for Round 1 review findings

    @Test
    fun `seek back after resume at 20m never plays stale 20m samples and waits for extractor`() {
        val audio = VeraAudioTracks(inactiveMost = 8192).apply {
            has("2", enAudioFormat)
            begin(1200 * S) // resumed at 20:00
            for (sec in 1200..1215) add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf((sec - 1200).toByte()))
        }
        assertEquals(true, audio.open("2", 1200 * S))
        assertEquals(1200 * S, audio.next("2")!!.timeUs)

        // Seek back to 5:00 (300s): MUST NOT be covered, MUST clear unread (no stale 20:00 samples!)
        assertFalse("5:00 is not covered by 20:00 buffer", audio.jump(300 * S))
        assertNull("no stale future audio queued while extractor seeks", audio.next("2", keep = true))

        // Stale in-flight 20:16 sample arriving before extractor seek commits is dropped by expectFromUs barrier
        audio.add("2", 1216 * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(99))
        assertNull("stale in-flight sample must be ignored", audio.next("2", keep = true))

        // Extractor seeks to 5:00 and delivers 5:00 sample
        audio.begin(300 * S)
        audio.add("2", 300 * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(5))
        assertEquals(300 * S, audio.next("2")!!.timeUs)
    }

    @Test
    fun `forward seek slightly past buffer clears old island so no interior gap remains`() {
        val audio = VeraAudioTracks(inactiveMost = 8192).apply {
            has("2", enAudioFormat)
            for (sec in 0..60) add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(sec.toByte()))
        }
        assertEquals(true, audio.open("2", 50 * S))

        // Seek 10s past buffer frontier (60s -> 70s): old 55..60s island must be dropped so 65s is NOT falsely covered
        audio.begin(70 * S)
        for (sec in 70..90) audio.add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(sec.toByte()))
        assertFalse("seek into gap [60..70s] must not be covered", audio.jump(65 * S))
        assertNull("no future 70s samples queued for 65s target", audio.next("2", keep = true))
    }

    @Test
    fun `active track byte ceiling pauses continueLoading when ahead is sufficient and resumes after discard`() {
        val audio = VeraAudioTracks(inactiveMost = 200, activeMost = 100).apply {
            has("2", enAudioFormat)
            // Buffer 15 seconds ahead totaling 150 bytes (>= activeMost=100, ahead=15s >= 10s)
            for (sec in 0..15) add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(10))
        }
        val period = VeraOwnText.Period(
            inner = inner,
            tracks = VeraTextTracks(most = 1024),
            files = false,
            onReload = { calls += "reload" },
            audio = audio,
            isText = { false },
            isAudio = { MimeTypes.isAudio(it.selectedFormat.sampleMimeType) },
        )
        period.prepare(
            object : MediaPeriod.Callback {
                override fun onPrepared(mediaPeriod: MediaPeriod) = Unit
                override fun onContinueLoadingRequested(source: MediaPeriod) { continueLoadingRequests++ }
            },
            0L,
        )
        val streams = arrayOfNulls<SampleStream>(2)
        period.selectTracks(arrayOf(selection(videoFormat), selection(enAudioFormat)), booleanArrayOf(false, false), streams, BooleanArray(2), 0L)

        // At playbackPos=0s, active has 160 bytes (>= 100) and 15s ahead (>= 10s) -> continueLoading MUST pause!
        calls.clear()
        val infoAt0 = LoadingInfo.Builder().setPlaybackPositionUs(0L).setPlaybackSpeed(1f).build()
        assertFalse("active cap pauses continueLoading", period.continueLoading(infoAt0))
        assertEquals(emptyList<String>(), calls)

        // At playbackPos=10s, ahead is only 5s (< 10s min safety margin) -> continueLoading MUST allow loading!
        val infoAt10 = LoadingInfo.Builder().setPlaybackPositionUs(10 * S).setPlaybackSpeed(1f).build()
        assertTrue("low ahead buffer never starves", period.continueLoading(infoAt10))
        assertEquals(listOf("continueLoading"), calls)

        // Pause again at 0s, then discardBuffer advances past 25s (dropping behind bytes) -> wakes loader callback!
        assertFalse(period.continueLoading(infoAt0))
        continueLoadingRequests = 0
        period.discardBuffer(25 * S, false)
        assertEquals("discardBuffer resumes paused loader", 1, continueLoadingRequests)
    }

    @Test
    fun `inactive tracks trim behind to 2s so TV cap survives without evicting`() {
        // Inactive cap = 100 bytes; 10 bytes/sec -> 8s window fits (80B <= 100B), 25s window would exceed cap (260B)
        val audio = VeraAudioTracks(inactiveMost = 100, activeMost = 500).apply {
            has("2", enAudioFormat)
            has("3", jpAudioFormat)
            for (sec in 0..4) {
                add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(10))
                add("3", sec * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(10))
            }
        }
        assertEquals(true, audio.open("2", 0L))
        // Advance playback to 20s one second at a time: inactive "3" trims behind (now - 2s) and stays <= 100B!
        for (sec in 5..25) {
            audio.passed((sec - 5) * S)
            audio.add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(10))
            audio.add("3", sec * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(10))
        }
        // Inactive track "3" must STILL be whole and cover current playback at 20s!
        assertEquals(true, audio.open("3", 20 * S))
        assertEquals(20 * S, audio.next("3")!!.timeUs)
    }

    @Test
    fun `open-ended subtitle cues encode a finite positive duration for MergingCuesResolver`() {
        val openLine = CuesWithTiming(listOf(Cue.Builder().setText("hello").build()), 10 * S, C.TIME_UNSET)
        val nextLine = CuesWithTiming(listOf(Cue.Builder().setText("world").build()), 14 * S, C.TIME_UNSET)
        val file = VeraSubtitleFile(listOf(openLine, nextLine), replaces = true)
        val durations = file.encodedDurationsUs()
        assertEquals(2, durations.size)
        assertEquals("replace-style first cue ends at next cue start", 4 * S, durations[0])
        assertTrue("last open-ended cue uses finite positive duration, never TIME_UNSET", durations[1] > 0L && durations[1] != C.TIME_UNSET)
    }

    // ---- Regression tests for Round 2 review findings (S1 & S2)

    @Test
    fun `seek back out of buffer drops already-played future block so watching forward never skips or stalls`() {
        val audio = VeraAudioTracks(inactiveMost = 8192, activeMost = 100).apply {
            has("2", enAudioFormat)
            begin(1785 * S) // 29:45
            for (sec in 1785..1800) add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf((sec - 1785).toByte()))
        }
        // Play through 29:45..30:00 so all 16 samples are marked ALREADY READ (unread = false)
        assertEquals(true, audio.open("2", 1785 * S))
        for (sec in 1785..1800) assertEquals(sec * S, audio.next("2")!!.timeUs)
        assertNull(audio.next("2"))

        // Seek back out of buffer to 10:00 (600s)
        assertFalse(audio.jump(600 * S))
        audio.begin(600 * S)
        // S1(c): leftover 30:00 block must be gone immediately
        assertEquals(C.TIME_UNSET, audio.bufferedUs("2"))

        // Extractor buffers 10:00..10:05
        for (sec in 600..605) audio.add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(sec.toByte()))
        assertEquals("buffered frontier reflects 10:05, never leftover 30:00", 605 * S, audio.bufferedUs("2"))
        assertFalse("activeFull never falsely pauses from leftover 30:00 block", audio.activeFull("2", 600 * S))

        // S1(b): scrub forward to 20:00 (1200s) must NOT falsely cover or queue leftover 29:45 samples
        assertFalse("20:00 must not be covered", audio.jump(1200 * S))
        assertNull("no leftover 29:45 audio queued on scrub to 20:00", audio.next("2", keep = true))

        // S1(a): seek back to 29:40 and watch straight through 29:45..30:00 with IDENTICAL bytes -> zero 15s skip!
        audio.begin(1780 * S)
        for (sec in 1785..1800) audio.add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf((sec - 1785).toByte()))
        for (sec in 1785..1800) {
            val s = audio.next("2")
            assertEquals("sample at ${sec}s must be delivered fresh, not swallowed by stale dedup", sec * S, s?.timeUs)
        }
    }

    @Test
    fun `active byte cap counts only ahead unread bytes, never behind-playhead back-buffer`() {
        val audio = VeraAudioTracks(inactiveMost = 4096, activeMost = 100).apply {
            has("2", enAudioFormat)
            // Add 12s behind (120 bytes) + 15s ahead (50 bytes): total 170B >= 100B, but ahead is only 50B < 100B!
            for (sec in 0..11) add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(10))
            for (sec in 12..26) add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(3))
        }
        assertEquals(true, audio.open("2", 0L))
        // Consume 0..11s (now those 120 bytes are behind-playhead, already read)
        for (sec in 0..11) assertEquals(sec * S, audio.next("2")!!.timeUs)
        // Ahead unread bytes = 15 * 3 = 45 bytes (< activeMost = 100), even though total bytes = 165 >= 100!
        assertFalse("behind-playhead bytes must not pause continueLoading", audio.activeFull("2", 11 * S))

        // Adding 60 more unread bytes ahead pushes ahead bytes to 105 >= 100 with > 10s ahead -> pauses!
        audio.add("2", 27 * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(60))
        assertTrue("ahead bytes reaching activeMost pauses continueLoading", audio.activeFull("2", 11 * S))
    }

    @Test
    fun `single-audio TV file passes through to inner period and disables audio buffer`() {
        val audio = VeraAudioTracks(inactiveMost = 4096, activeMost = 4096).apply {
            has("2", enAudioFormat)
            add("2", 0L, C.BUFFER_FLAG_KEY_FRAME, ByteArray(64))
        }
        val period = VeraOwnText.Period(
            inner = inner,
            tracks = VeraTextTracks(most = 1024),
            files = false,
            onReload = { calls += "reload" },
            audio = audio,
            requireMultipleAudio = true,
            isText = { false },
            isAudio = { MimeTypes.isAudio(it.selectedFormat.sampleMimeType) },
        )
        val streams = arrayOfNulls<SampleStream>(2)
        period.selectTracks(arrayOf(selection(videoFormat), selection(enAudioFormat)), booleanArrayOf(false, false), streams, BooleanArray(2), 0L)
        assertEquals(listOf("select 12"), calls)
        assertSame("single-audio TV uses inner MediaPeriod directly", theirs, streams[1])
        // Further samples added to disabled buffer are ignored
        audio.add("2", 5 * S, C.BUFFER_FLAG_KEY_FRAME, ByteArray(64))
        assertEquals(C.TIME_UNSET, audio.bufferedUs("2"))
    }

    // ---- Regression tests for Round 3 review findings (startup delay & out-of-order back-scrub)

    @Test
    fun `startup at zero never hangs when delayed audio starts after 1s`() {
        val audio = VeraAudioTracks(inactiveMost = 4096).apply {
            has("2", enAudioFormat)
        }
        val period = VeraOwnText.Period(
            inner = inner,
            tracks = VeraTextTracks(most = 1024),
            files = false,
            onReload = { calls += "reload" },
            audio = audio,
            isText = { false },
            isAudio = { MimeTypes.isAudio(it.selectedFormat.sampleMimeType) },
        )
        val streams = arrayOfNulls<SampleStream>(2)
        // Initial selectTracks at 0:00 before any audio samples arrive (expectSeek = false)
        period.selectTracks(arrayOf(selection(videoFormat), selection(enAudioFormat)), booleanArrayOf(false, false), streams, BooleanArray(2), 0L)
        assertFalse(streams[1]!!.isReady)

        // First audio sample arrives at 1.5s (> MAX_GAP_US = 1s) with no seek/begin(): must queue immediately!
        audio.add("2", 1_500_000L, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(1))
        audio.add("2", 2_000_000L, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(2))
        assertTrue("delayed audio stream becomes ready without hanging", streams[1]!!.isReady)
        assertEquals(listOf(1_500_000L, 2_000_000L), readTimes(streams[1]!!))
    }

    @Test
    fun `back-scrub reload from earlier keyframe never delivers out-of-order audio frames`() {
        val audio = VeraAudioTracks(inactiveMost = 8192).apply {
            has("2", enAudioFormat)
            for (sec in 1788..1810) add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf((sec - 1780).toByte()))
        }
        // Scrub back to 29:49 (1789s): covered by audio buffer (firstKey = 1788s)
        assertEquals(true, audio.open("2", 1789 * S))
        // Renderer reads 29:49 and 29:50 immediately before extractor reload arrives
        assertEquals(1789 * S, audio.next("2")!!.timeUs)
        assertEquals(1790 * S, audio.next("2")!!.timeUs)

        // Video back-buffer missed 29:49 so extractor seeks to preceding keyframe 29:45 (1785s) and emits 29:45..29:52
        audio.begin(1789 * S)
        for (sec in 1785..1792) audio.add("2", sec * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf((sec - 1780).toByte()))

        // Renderer MUST only receive strictly newer samples (29:51, 29:52), NEVER out-of-order 29:45..29:50!
        assertEquals(1791 * S, audio.next("2")!!.timeUs)
        assertEquals(1792 * S, audio.next("2")!!.timeUs)
        assertNull(audio.next("2"))
    }

    @Test
    fun `whole track empty after seek or silent over 1s near playhead never reloads on open`() {
        val audio = VeraAudioTracks(inactiveMost = 4096).apply {
            has("2", enAudioFormat)
            has("3", jpAudioFormat)
            begin(10 * S)
        }
        // Track "3" is whole and empty right after seek (floorUs = 10s): open() waits without reloading.
        assertEquals(true, audio.open("3", 10 * S))
        assertFalse("out-of-buffer jump still requires coverage", audio.jump(10 * S))

        // Track "3" has samples at 5s and 20s (15s silent gap around 12s): open() must NOT reload!
        audio.begin(5 * S)
        audio.add("3", 5 * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(1))
        audio.add("3", 20 * S, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(2))
        assertEquals(true, audio.open("3", 12 * S))
        assertEquals(20 * S, audio.next("3")!!.timeUs)

        // Target below floorUs STILL requires a reload.
        assertEquals(false, audio.open("3", 2 * S))
    }

    @Test
    fun `Opus 80 ms preroll near seek lowers floorUs in add and avoids false reload`() {
        val audio = VeraAudioTracks(inactiveMost = 4096).apply {
            has("4", opusFormat)
            begin(10_000_000L)
        }
        // Extractor emits keyframe/preroll samples slightly before the seek target (9.900s < 10.000s).
        audio.add("4", 9_900_000L, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(1))
        audio.add("4", 9_940_000L, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(2))
        audio.add("4", 10_000_000L, C.BUFFER_FLAG_KEY_FRAME, byteArrayOf(3))

        // Opening Opus at 10.000s backs up 80 ms to 9.920s, which is >= lowered floorUs (9.900s) -> NO reload!
        assertEquals(true, audio.open("4", 10_000_000L))
        assertEquals(9_900_000L, audio.next("4")!!.timeUs)
    }

    @Test
    fun `TV with borrowPossible keeps single own audio track instead of disabling VeraAudioTracks`() {
        assertFalse(com.notdxbi.dxbi.tv.playback.BorrowRules.tvRequireMultipleAudio(isTv = true, borrowPossible = true))
        assertTrue(com.notdxbi.dxbi.tv.playback.BorrowRules.tvRequireMultipleAudio(isTv = true, borrowPossible = false))
        assertFalse(com.notdxbi.dxbi.tv.playback.BorrowRules.tvRequireMultipleAudio(isTv = false, borrowPossible = false))

        val audio = VeraAudioTracks(inactiveMost = 4096, activeMost = 4096).apply {
            has("2", enAudioFormat)
            add("2", 0L, C.BUFFER_FLAG_KEY_FRAME, ByteArray(64))
        }
        val period = VeraOwnText.Period(
            inner = inner,
            tracks = VeraTextTracks(most = 1024),
            files = false,
            onReload = { calls += "reload" },
            audio = audio,
            requireMultipleAudio = com.notdxbi.dxbi.tv.playback.BorrowRules.tvRequireMultipleAudio(isTv = true, borrowPossible = true),
            isText = { false },
            isAudio = { MimeTypes.isAudio(it.selectedFormat.sampleMimeType) },
        )
        val streams = arrayOfNulls<SampleStream>(2)
        period.selectTracks(arrayOf(selection(videoFormat), selection(enAudioFormat)), booleanArrayOf(false, false), streams, BooleanArray(2), 0L)
        assertEquals(listOf("select 1-"), calls)
        assertTrue("single-audio TV with borrow possible keeps VeraAudioTracks", streams[1] != null && streams[1] !== theirs)
    }

    private companion object {
        const val S = 1_000_000L
    }
}
