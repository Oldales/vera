package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import com.notdxbi.dxbi.tv.playback.VeraTextReload
import com.notdxbi.dxbi.tv.playback.veraReload
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy

/** Which choices of tracks load the video again (vera/proofs/SubtitleReloadSpec.lean) */
class VeraTextReloadTest {
    private val calls = ArrayList<String>()
    private var ahead = 90_000_000L

    private val inner = fake<MediaPeriod> { name, args ->
        when (name) {
            "getBufferedPositionUs" -> ahead
            "seekToUs" -> args[0].also { calls += if ((args[0] as Long) < 0) "clear" else "seek" }
            "selectTracks" -> args[4].also { calls += "select $it" }
            else -> error(name)
        }
    }

    private inline fun <reified T> fake(crossinline answer: (String, Array<out Any?>) -> Any?): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, m, args -> answer(m.name, args ?: emptyArray()) } as T

    private fun track(id: String, mime: String): ExoTrackSelection {
        val format = Format.Builder().setId(id).setSampleMimeType(mime).build()
        return fake { name, _ -> if (name == "getSelectedFormat") format else error(name) }
    }

    private val video = track("1", "video/avc")
    private val sound = track("2", "audio/mp4a-latm")
    private val english = track("3", "application/x-media3-cues")
    private val french = track("4", "application/x-media3-cues")
    private val stream = fake<SampleStream> { name, _ -> error(name) }

    /** Turns on [now] where [before] was on, and says what the video was asked */
    private fun VeraTextReload.Period.pick(before: List<ExoTrackSelection?>, now: List<ExoTrackSelection?>, at: Long): List<String> {
        calls.clear()
        val streams = Array<SampleStream?>(now.size) { i -> before.getOrNull(i)?.let { stream } }
        val same = BooleanArray(now.size) { i -> before.getOrNull(i) === now[i] }
        assertEquals(at, selectTracks(now.toTypedArray(), same, streams, BooleanArray(now.size), at))
        return calls.toList()
    }

    private fun started(files: Boolean = false) =
        VeraTextReload.Period(inner, files, { calls += "reload" }) { it.selectedFormat.sampleMimeType == "application/x-media3-cues" }
            .also { assertEquals(listOf("select 0"), it.pick(emptyList(), listOf(video, sound, english), 0)) }

    @Test
    fun `turned off and on again, they load again from where the video is`() {
        val p = started()
        assertEquals(listOf("select 5000000"), p.pick(listOf(video, sound, english), listOf(video, sound, null), 5_000_000))
        assertEquals(listOf("reload", "clear", "select 9000000"), p.pick(listOf(video, sound, null), listOf(video, sound, english), 9_000_000))
    }

    @Test
    fun `another language loads again too`() {
        assertEquals(listOf("reload", "clear", "select 7"), started().pick(listOf(video, sound, english), listOf(video, sound, french), 7))
    }

    @Test
    fun `nothing else does`() {
        val on = listOf(video, sound, english)
        assertEquals(listOf("select 7"), started().pick(on, on, 7))
        assertEquals(listOf("select 7"), started().pick(on, listOf(video, track("5", "audio/ac3"), english), 7))
    }

    @Test
    fun `a file next to the video doesn't, and the video's own track still does`() {
        val own = track("0:3", "application/x-media3-cues")
        val file = track("1:addon:0", "application/x-media3-cues")
        assertEquals(listOf("select 7"), started(files = true).pick(listOf(video, sound, own), listOf(video, sound, file), 7))
        assertEquals(listOf("reload", "clear", "select 7"), started(files = true).pick(listOf(video, sound, file), listOf(video, sound, own), 7))
    }

    @Test
    fun `only with something loaded ahead`() {
        assertFalse(veraReload(own = true, starting = false, now = 5, ahead = 5))
        assertTrue(veraReload(own = true, starting = false, now = 5, ahead = 6))
        assertTrue("all of it is", veraReload(own = true, starting = false, now = 5, ahead = C.TIME_END_OF_SOURCE))
        assertFalse(veraReload(own = false, starting = false, now = 5, ahead = 6))
    }

    @Test
    fun `a start with a second loaded goes on as it is`() {
        val on = listOf(video, sound, english)
        ahead = 1_000_000
        assertEquals(listOf("select 0"), started().pick(on, listOf(video, sound, french), 0))
        assertEquals("it played", listOf("reload", "clear", "select 1"), started().pick(on, listOf(video, sound, french), 1))
        ahead++
        assertEquals(listOf("reload", "clear", "select 0"), started().pick(on, listOf(video, sound, french), 0))
    }
}
