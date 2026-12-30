package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.upstream.Allocator
import com.notdxbi.dxbi.tv.playback.VeraExtractors
import com.notdxbi.dxbi.tv.playback.VeraOwnText
import com.notdxbi.dxbi.tv.playback.VeraTextTracks
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy

/** A video's own subtitles come from the lines it has loaded, and the player's picture and sound go on */
class VeraOwnTextTest {
    private val calls = ArrayList<String>()
    private var ahead = 90 * S
    private val theirs = fake<SampleStream> { name, _ -> error(name) }
    private var restartedAt = C.TIME_UNSET
    private var keyframes = emptyList<Long>()
    /** As ProgressiveMediaPeriod has it: a track it still plays can't be turned on once more */
    private val playing = HashMap<Int, String?>()

    @Suppress("UNCHECKED_CAST")
    private val inner = fake<MediaPeriod> { name, args ->
        when (name) {
            "getBufferedPositionUs" -> ahead
            "readDiscontinuity" -> restartedAt
            "getAdjustedSeekPositionUs" -> {
                // (as ProgressiveMediaPeriod: a file that can't be jumped in starts over)
                val to = args[0] as Long
                val before = keyframes.lastOrNull { it <= to } ?: keyframes.firstOrNull()
                if (before == null) 0L
                else (args[1] as SeekParameters).resolveSeekPositionUs(to, before, if (before == to) to else keyframes.firstOrNull { it > to } ?: before)
            }
            "seekToUs" -> args[0].also { calls += if ((args[0] as Long) < 0) "clear" else "seek $it" }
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

    private fun track(id: String, mime: String = CUES): ExoTrackSelection {
        val format = Format.Builder().setId(id).setSampleMimeType(mime).build()
        return fake { name, _ -> if (name == "getSelectedFormat") format else error(name) }
    }

    private val video = track("1", "video/avc")
    private val sound = track("2", "audio/mp4a-latm")
    private val english = track("3")
    private val french = track("4")
    private val captions = track("9")

    private val tracks = VeraTextTracks(most = 100).apply {
        for (id in listOf("3", "4")) {
            has(id)
            add(id, 5 * S, 9 * S, byteArrayOf(id.toByte()))
        }
    }
    private var streams = arrayOfNulls<SampleStream>(3)
    private var before = listOf<ExoTrackSelection?>(null, null, null)
    private var resets = BooleanArray(3)

    private fun period(files: Boolean = false) = VeraOwnText.Period(inner, tracks, files, { calls += "reload" }) {
        it.selectedFormat.sampleMimeType == CUES
    }

    private fun VeraOwnText.Period.pick(vararg now: ExoTrackSelection?, at: Long = 7 * S): List<String> {
        calls.clear()
        resets = BooleanArray(3)
        assertEquals(at, selectTracks(arrayOf(*now), BooleanArray(3) { before[it] === now[it] }, streams, resets, at))
        before = now.toList()
        return calls.toList()
    }

    private fun lines(): List<Int> {
        val buffer = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        val out = ArrayList<Int>()
        while (true) {
            buffer.clear()
            when (streams[2]!!.readData(FormatHolder(), buffer, 0)) {
                C.RESULT_FORMAT_READ -> continue
                C.RESULT_NOTHING_READ -> return out
                else -> if (buffer.isEndOfStream) return out + -1 else out += buffer.data!!.get(0).toInt()
            }
        }
    }

    @Test
    fun `off and on, and another language, leave the picture and sound alone`() {
        val p = period()
        assertEquals(listOf("select 12-"), p.pick(video, sound, english))
        assertEquals(listOf(3), lines())
        assertSame(theirs, streams[0])
        assertEquals(listOf("select 12-"), p.pick(video, sound, null))
        assertNull(streams[2])
        assertEquals(listOf("select 12-"), p.pick(video, sound, english))
        assertEquals("the line being said, once more", listOf(3), lines())
        assertEquals(listOf("select 12-"), p.pick(video, sound, french))
        assertEquals(listOf(4), lines())
        assertArrayEquals("only the subtitle starts again", booleanArrayOf(false, false, true), resets)
        val same = streams[2]
        assertEquals(listOf("select 12-"), p.pick(video, sound, french))
        assertSame(same, streams[2])
    }

    @Test
    fun `it ends when all is loaded and read`() {
        period().pick(video, sound, english)
        assertTrue(streams[2]!!.isReady)
        assertEquals(listOf(3), lines())
        assertFalse(streams[2]!!.isReady)
        ahead = C.TIME_END_OF_SOURCE
        assertTrue(streams[2]!!.isReady)
        assertEquals(listOf(-1), lines())
    }

    @Test
    fun `with some of it missing, the video loads again`() {
        val p = period()
        p.pick(video, sound, null)
        tracks.add("4", 10 * S, 11 * S, ByteArray(200))
        assertEquals(listOf("select 12-", "reload", "clear", "seek ${7 * S}"), p.pick(video, sound, french))
        assertArrayEquals(booleanArrayOf(true, true, true), resets)
    }

    @Test
    fun `a kind whose lines don't come here is the player's own`() {
        val p = period()
        assertEquals(listOf("select 129"), p.pick(video, sound, captions))
        p.pick(video, sound, null)
        assertEquals(listOf("select 129", "reload", "clear", "seek ${7 * S}"), p.pick(video, sound, captions))
        assertSame(theirs, streams[2])
    }

    @Test
    fun `a file next to the video is the player's own too`() {
        val p = period(files = true)
        p.pick(video, sound, track("0:3"))
        assertEquals(listOf(3), lines())
        assertEquals(listOf("select 127"), p.pick(video, sound, track("1:addon:7")))
        assertEquals(listOf("select 12-"), p.pick(video, sound, track("0:4")))
    }

    @Test
    fun `from the player's own to the video's and back`() {
        val p = period(files = true)
        val addon = track("1:addon:7")
        p.pick(video, sound, addon)
        p.pick(video, sound, track("0:3"))
        assertEquals("the player's own is off", setOf(0, 1), playing.keys)
        assertEquals(listOf(3), lines())
        p.pick(video, sound, addon)
        assertSame(theirs, streams[2])
    }

    @Test
    fun `when the video has to start over, so do they`() {
        val p = period()
        p.pick(video, sound, english)
        assertEquals(listOf(3), lines())
        assertEquals(C.TIME_UNSET, p.readDiscontinuity())
        assertEquals(emptyList<Int>(), lines())
        restartedAt = 0
        assertEquals(0L, p.readDiscontinuity())
        assertEquals(listOf(3), lines())
    }

    @Test
    fun `after a jump they come again from there`() {
        val p = period()
        p.pick(video, sound, english)
        lines()
        p.seekToUs(6 * S)
        assertEquals(listOf(3), lines())
        p.seekToUs(10 * S)
        assertEquals(emptyList<Int>(), lines())
    }

    @Test
    fun `a jump lands on a keyframe near there, or exactly there`() {
        val p = period()
        val near = SeekParameters(5 * S, 5 * S)
        for (gap in listOf(24L, 61L)) {
            // (Media3's own answer is 80 s, which is no keyframe)
            keyframes = listOf(79 - gap, 79, 79 + gap).map { it * S }
            assertEquals(80 * S, inner.getAdjustedSeekPositionUs(85 * S, near))
            assertEquals(85 * S, p.getAdjustedSeekPositionUs(85 * S, near))
            keyframes = listOf(80 - gap, 80, 80 + gap).map { it * S }
            assertEquals("80 s is one here", 80 * S, p.getAdjustedSeekPositionUs(85 * S, near))
            assertEquals(80 * S, p.getAdjustedSeekPositionUs(78 * S, near))
        }
        assertEquals(85 * S, p.getAdjustedSeekPositionUs(85 * S, SeekParameters.EXACT))
        assertEquals(80 * S, p.getAdjustedSeekPositionUs(85 * S, SeekParameters.CLOSEST_SYNC))
        keyframes = listOf(20 * S)
        assertEquals("before the first one", 2 * S, p.getAdjustedSeekPositionUs(2 * S, near))
        keyframes = emptyList()
        assertEquals("a file that can't be jumped in", 0L, p.getAdjustedSeekPositionUs(85 * S, near))
        assertEquals(0L, p.getAdjustedSeekPositionUs(5 * S, near))
    }

    /** A video of this kind. Its address is left out: that is Android's, and with a kind nobody asks for it. */
    private fun item(mime: String): MediaItem {
        val unsafe = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
        val where = unsafe.javaClass.getMethod("allocateInstance", Class::class.java).invoke(unsafe, MediaItem.LocalConfiguration::class.java)
        fun set(on: Any, name: String, to: Any) = on.javaClass.getField(name).apply { isAccessible = true }.set(on, to)
        set(where, "mimeType", mime)
        return MediaItem.Builder().setMediaId("film").build().also { set(it, "localConfiguration", where) }
    }

    @Test
    fun `a video in parts lands by the same rule, and is Media3's own otherwise`() {
        val near = SeekParameters(5 * S, 5 * S)
        for (mime in listOf(MimeTypes.APPLICATION_M3U8, MimeTypes.APPLICATION_MPD)) {
            var part = 72 * S
            var told: MediaPeriod.Callback? = null
            val asked = ArrayList<String>()
            val parts = fake<MediaPeriod> { name, args ->
                asked += name
                when (name) {
                    // (as HlsChunkSource without EXT-X-INDEPENDENT-SEGMENTS: the start of the part, twice)
                    "getAdjustedSeekPositionUs" -> (args[1] as SeekParameters).resolveSeekPositionUs(args[0] as Long, part, part)
                    "prepare" -> told = args[0] as MediaPeriod.Callback
                    "getBufferedPositionUs" -> 90 * S
                    "seekToUs" -> args[0]
                    "getStreamKeys" -> emptyList<Any>()
                    else -> error(name)
                }
            }
            var released: Any? = null
            val media3s = fake<MediaSource> { name, args ->
                when (name) {
                    "createPeriod" -> parts
                    "releasePeriod" -> released = args[0]
                    else -> error(name)
                }
            }
            val item = item(mime)
            assertFalse(VeraOwnText.hosts(item))
            val sources = fake<MediaSource.Factory> { name, _ -> if (name == "createMediaSource") media3s else error(name) }
            val source = VeraOwnText(sources, VeraExtractors(null)) {}.createMediaSource(item)
            val period = source.createPeriod(MediaSource.MediaPeriodId("film"), fake<Allocator> { name, _ -> error(name) }, 0)

            assertEquals("Media3's own", 80 * S, parts.getAdjustedSeekPositionUs(85 * S, near))
            assertEquals(mime, 85 * S, period.getAdjustedSeekPositionUs(85 * S, near))
            assertEquals(72 * S, period.getAdjustedSeekPositionUs(85 * S, SeekParameters.CLOSEST_SYNC))
            assertEquals(85 * S, period.getAdjustedSeekPositionUs(85 * S, SeekParameters.EXACT))
            part = 80 * S
            assertEquals("a part that starts there", 80 * S, period.getAdjustedSeekPositionUs(85 * S, near))

            // (the player only knows the period it was given)
            val heard = ArrayList<Any?>()
            period.prepare(object : MediaPeriod.Callback {
                override fun onPrepared(mediaPeriod: MediaPeriod) { heard += mediaPeriod }
                override fun onContinueLoadingRequested(source: MediaPeriod) { heard += source }
            }, 0)
            told!!.onPrepared(parts)
            told!!.onContinueLoadingRequested(parts)
            assertEquals(2, heard.size)
            heard.forEach { assertSame(period, it) }

            asked.clear()
            assertEquals(90 * S, period.bufferedPositionUs)
            assertEquals(6 * S, period.seekToUs(6 * S))
            period.getStreamKeys(emptyList())
            assertEquals(listOf("getBufferedPositionUs", "seekToUs", "getStreamKeys"), asked)
            source.releasePeriod(period)
            assertSame("Media3 gets its own back", parts, released)
        }
    }

    @Test
    fun `own track ids match kept tracks with or without external subtitle prefix`() {
        val tracks = VeraTextTracks(most = 4096)
        tracks.has("2")
        val extractors = VeraExtractors(null).also { it.tracks = tracks }
        val sources = fake<MediaSource.Factory> { _, _ -> error("unused") }
        val own = VeraOwnText(sources, extractors) {}

        assertEquals("2", VeraOwnText.ownTrackId("2", files = false))
        assertEquals("2", VeraOwnText.ownTrackId("0:2", files = true))
        assertNull(VeraOwnText.ownTrackId("2", files = true))
        assertTrue(own.keepsText("2"))
        assertFalse(own.keepsText("0:2"))
        assertFalse(own.keepsText("3"))
        assertFalse(own.keepsText(null))
    }

    private companion object {
        const val S = 1_000_000L
        const val CUES = "application/x-media3-cues"
    }
}
